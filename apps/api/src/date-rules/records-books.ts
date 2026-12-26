import { Inject, Injectable } from '@nestjs/common';
import {
	type BOOKS_DATE_FIELDS,
	type CashSheet,
	type ExpenseBill,
	filingMonths,
	type FixedAsset,
	type GovCorrection,
	type GstReturnFiling,
	type JournalVoucher,
	PaymentGatewayId,
	PaymentRoutingSettings,
	type PermissionCode,
	type PurchaseEntry,
	type PurchaseReturn,
	type SelfInvoice,
	type TaxRuleEntry,
	type TdsReceivable,
} from '@saha-textile/contracts';
import {
	addDays,
	booksEve,
	type CashRepository,
	type DateRecordFacts,
	dayAfter,
	type ExpenseBillRepository,
	type GeneralLedgerRepository,
	GST_YEAR_SET,
	type GstReturnRepository,
	gstYearOf,
	istDay,
	monthEnd,
	monthPlus,
	type PartyOpeningRepository,
	type PaymentMethodRepository,
	type PurchaseEntryRepository,
	type PurchaseReturnRepository,
	type SelfInvoiceRepository,
	type SettlementRepository,
	type SiteSettingsRepository,
	type TdsRepository,
} from '@saha-textile/core-domain';

import { AccountsTemplatesService } from '../accounts-templates/accounts-templates.service';
import {
	CASH_REPOSITORY,
	EXPENSE_BILL_REPOSITORY,
	GENERAL_LEDGER_REPOSITORY,
	GST_RETURN_REPOSITORY,
	PARTY_OPENING_REPOSITORY,
	PAYMENT_METHOD_REPOSITORY,
	PURCHASE_ENTRY_REPOSITORY,
	PURCHASE_RETURN_REPOSITORY,
	SELF_INVOICE_REPOSITORY,
	SETTLEMENT_REPOSITORY,
	SITE_SETTINGS_REPOSITORY,
	TDS_REPOSITORY,
} from '../infra/tokens';
import type { PlaceKind } from '../locations/place.decorator';
import { gatewayBankFacts, methodBankFacts, methodPlaceFacts } from './bank-switch';
import type { DateReader } from './date-records';

/** A reversal is dated on or after its voucher: up to today, or on the voucher's own day when that lies ahead. */
export const reversalFacts = (voucher: Pick<JournalVoucher, 'date'>): DateRecordFacts => ({
	follows: [{ event: 'voucher', on: voucher.date }],
	ownDay: voucher.date,
});

/** An entry turns itself round on a later day than its own. */
export const reverseOnFacts = (day: string): DateRecordFacts => ({
	follows: [{ event: 'after_voucher', on: dayAfter(day) }],
});

/** A provider's invoice for a month is dated on that month's last day or after it. */
export const billedMonthFacts = (month: string): DateRecordFacts => ({
	follows: [{ event: 'billed_month', on: monthEnd(month) }],
});

/** A loan is due, and a deposit matures, on or after the day it was opened. */
export const maturesFacts = (openedOn: string | null): DateRecordFacts => ({
	follows: [{ event: 'account_opened', on: openedOn }],
});

/** Cash goes to the bank on or after the day it was counted. */
export const depositFacts = (sheet: Pick<CashSheet, 'date'>): DateRecordFacts => ({
	follows: [{ event: 'cash_sheet', on: sheet.date }],
});

/** A gateway or a machine pays out on or after the day the money was taken, for each payment or sale it pays. */
export const payoutFacts = (takenOn: readonly string[]): DateRecordFacts => ({
	follows: takenOn.map((on) => ({ event: 'taken', on })),
});

/** A month's tax (its TDS, its GST) is paid from the first day of that month on. */
export const taxPaidFacts = (month: string): DateRecordFacts => ({
	follows: [{ event: 'tax_month', on: `${month}-01` }],
});

/** A deduction shows in our 26AS on or after the day the customer deducted it. */
export const deductedFacts = (row: Pick<TdsReceivable, 'date'>): DateRecordFacts => ({
	follows: [{ event: 'deducted', on: row.date }],
});

/** An asset leaves the register, or is moved out as a mistake, on or after the day it was put to use. */
export const inUseFacts = (asset: Pick<FixedAsset, 'putToUseOn'>): DateRecordFacts => ({
	follows: [{ event: 'put_to_use', on: asset.putToUseOn }],
});

/** The credit note for a sold asset is dated on or after the sale. */
export const soldFacts = (soldOn: string): DateRecordFacts => ({ follows: [{ event: 'sold', on: soldOn }] });

/** A department's order comes after the period it is about. */
export const orderedFacts = (periodLastDay: string): DateRecordFacts => periodOverFacts(periodLastDay);

/** The day in India of the moment a calendar is asked for, the present one when none is said. */
const dayAt = (now = new Date()): string => istDay(now);

/** An appeal is filed on or after the day of the order it is against. */
export const appealFacts = (orderOn: string | null): DateRecordFacts => ({
	follows: [{ event: 'assessed', on: orderOn }],
});

/** Tax is paid, or paid back, on or after the order, and what the decision left on or after the decision. */
export const demandPaidFacts = (correction: Pick<GovCorrection, 'order' | 'decision'>): DateRecordFacts => ({
	follows: [
		{ event: 'assessed', on: correction.order?.date ?? null },
		{ event: 'decided', on: correction.decision?.decidedOn ?? null },
	],
});

/** An appeal is decided on or after the day it was filed. */
export const decidedFacts = (correction: Pick<GovCorrection, 'appeal'>): DateRecordFacts => ({
	follows: [{ event: 'appealed', on: correction.appeal?.filedOn ?? null }],
});

/** A return to the supplier is settled on or after the day the goods went back. */
export const sentBackFacts = (doc: Pick<PurchaseReturn, 'sentAt'>): DateRecordFacts => ({
	follows: [{ event: 'sent_back', on: doc.sentAt ? istDay(doc.sentAt) : null }],
});

/** The supplier's credit note comes on or after their bill. */
export const supplierNoteFacts = (entry: Pick<PurchaseEntry, 'billDate'> | null): DateRecordFacts => ({
	follows: [{ event: 'bill', on: entry?.billDate ?? null }],
});

/** A return is filed, and a year signed off, from the day after its last day on. */
export const periodOverFacts = (lastDay: string): DateRecordFacts => ({
	follows: [{ event: 'period_over', on: dayAfter(lastDay) }],
});

/** A TDS return is filed after its quarter; a correction of it on or after the day of what it puts right. */
export const tdsFiledFacts = (quarterEnd: string, lastFiledOn: string | null): DateRecordFacts =>
	lastFiledOn ? { follows: [{ event: 'return_filed', on: lastFiledOn }] } : periodOverFacts(quarterEnd);

/** The last GSTR-3B filed elsewhere is for a month before the first return here. */
export const beforeReturnFacts = (month: string): DateRecordFacts => ({
	precedes: [{ event: 'before_return', on: monthPlus(month, -1) }],
});

/** A self-invoice is for a month up to the one its supply was received in. */
export const suppliedMonthFacts = (receivedOn: string): DateRecordFacts => ({
	precedes: [{ event: 'supplied', on: receivedOn }],
});

/** The supplier's credit note on an expense bill is dated, and an advance set against it, on or after the bill's own day. */
export const billPaidFacts = (bill: Pick<ExpenseBill, 'billDate'>): DateRecordFacts => ({
	follows: [{ event: 'bill', on: bill.billDate }],
});

/** A bill is settled from an advance on or after both: the bill's own day and the day money was first paid ahead. */
export const setOffFacts = (bill: Pick<ExpenseBill, 'billDate'>, advancesFrom: string | null): DateRecordFacts => ({
	follows: [
		{ event: 'bill', on: bill.billDate },
		{ event: 'advance', on: advancesFrom },
	],
});

/** Nothing is owed on a purchase entry before the day on its bill, nor before its goods came. */
export const entryOwedFacts = (entry: Pick<PurchaseEntry, 'billDate' | 'goodsReceivedOn'>): DateRecordFacts => ({
	follows: [
		{ event: 'bill', on: entry.billDate },
		{ event: 'supplied', on: entry.goodsReceivedOn },
	],
});

/** An advance goes on a bill once the bill is owed and money was first paid ahead. */
export const advanceUseFacts = (owed: DateRecordFacts, advancesFrom: string | null): DateRecordFacts => ({
	follows: [...(owed.follows ?? []), { event: 'advance', on: advancesFrom }],
});

/** A cheque comes back on or after the day it was received. */
export const receivedFacts = (receivedOn: string): DateRecordFacts => ({
	follows: [{ event: 'received', on: receivedOn }],
});

/** A balance the books opened with is of a day before they start. */
export const openingFacts = (booksStartOn: string): DateRecordFacts => ({
	precedes: [{ event: 'books_eve', on: booksEve(booksStartOn) }],
});

/** A look at the books goes back to the oldest entry that still stands, where that is older than their eve. */
export async function viewedBooks(books: Pick<GeneralLedgerRepository, 'postedDays'>): Promise<DateRecordFacts> {
	const days = (await books.postedDays()).map(({ first }) => first).sort();
	return { oldestOn: days[0] ?? null };
}

/** A one-off set-off stands on an agreement signed by the day it is made. */
export const signedFacts = (setOffOn: string): DateRecordFacts => ({
	precedes: [{ event: 'set_off', on: setOffOn }],
});

/** A recharge is used on or after the day of the first bill for one. */
export const prepaidUseFacts = (prepaidFrom: string | null): DateRecordFacts => ({
	follows: [{ event: 'bill', on: prepaidFrom }],
});

/** A purchase entry not posted yet: store staff write the day its goods truly came, and whoever posts it is judged on it. */
export const DRAFT_FACTS: DateRecordFacts = { draft: true };

/** A self-invoice is paid on or after the day of its supply, also before the self-invoice was made (audit C4-1.11). */
export const supplyPaidFacts = (invoice: Pick<SelfInvoice, 'receivedOn'>): DateRecordFacts => ({
	follows: [{ event: 'supplied', on: invoice.receivedOn }],
});

/** New terms never start in a month whose return the GSTIN has filed: it was worked out by the terms of then. */
export const termsFacts = (
	filings: readonly Pick<GstReturnFiling, 'gstRegistrationId' | 'month' | 'months'>[],
	registrationId: string | undefined,
): DateRecordFacts => ({
	shut: [...new Set(filings.filter((f) => f.gstRegistrationId === registrationId).flatMap(filingMonths))]
		.sort()
		.map((month) => ({ from: `${month}-01`, to: monthEnd(month), why: 'gst_filed' })),
});

/**
 * A letter for exports (LUT) covers a GST year: it runs to the last day of this one, or of the next when it is furnished
 * early. `years`: RS-YEARS as the company has it; with no year in force there is nothing to go by.
 */
export function lutFacts(years: readonly TaxRuleEntry[], today: string): DateRecordFacts {
	const year = gstYearOf(years, today);
	if (!year) return {};
	const next = gstYearOf(years, dayAfter(year.to))?.to ?? year.to;
	const between = { from: dayAfter(year.to), to: addDays(next, -1), why: 'not_year_end' as const };
	return {
		first: [{ on: year.to, why: 'not_year_end' }],
		last: [{ on: next, why: 'not_year_end' }],
		shut: between.from <= between.to ? [between] : [],
	};
}

/** The days of the books: vouchers, suppliers' bills, and money paid, moved or owed. */
@Injectable()
export class BooksDateRecords {
	readonly readers: Readonly<Record<(typeof BOOKS_DATE_FIELDS)[number], DateReader>>;

	constructor(
		@Inject(GENERAL_LEDGER_REPOSITORY) books: Pick<GeneralLedgerRepository, 'getVoucher' | 'postedDays'>,
		@Inject(CASH_REPOSITORY) cash: Pick<CashRepository, 'sheet'>,
		@Inject(EXPENSE_BILL_REPOSITORY) expenseBills: Pick<ExpenseBillRepository, 'get'>,
		@Inject(SELF_INVOICE_REPOSITORY) selfInvoices: Pick<SelfInvoiceRepository, 'get'>,
		@Inject(PURCHASE_RETURN_REPOSITORY) returns: Pick<PurchaseReturnRepository, 'findById'>,
		@Inject(PURCHASE_ENTRY_REPOSITORY) entries: Pick<PurchaseEntryRepository, 'findById'>,
		@Inject(PARTY_OPENING_REPOSITORY) openings: Pick<PartyOpeningRepository, 'get'>,
		@Inject(TDS_REPOSITORY) tds: Pick<TdsRepository, 'receivable'>,
		@Inject(GST_RETURN_REPOSITORY) filings: Pick<GstReturnRepository, 'list'>,
		@Inject(AccountsTemplatesService) templates: Pick<AccountsTemplatesService, 'ruleSetEntries'>,
		@Inject(PAYMENT_METHOD_REPOSITORY) methods: Pick<PaymentMethodRepository, 'list' | 'lastTaken'>,
		@Inject(SETTLEMENT_REPOSITORY) payouts: Pick<SettlementRepository, 'lastPaidInto'>,
		@Inject(SITE_SETTINGS_REPOSITORY) settings: Pick<SiteSettingsRepository, 'get'>,
	) {
		/** A field its record says nothing about: what limits it beside the rules stands in the same form. */
		const plain = (enter: PermissionCode, place: PlaceKind | null = null, ask = [enter]): DateReader => ({
			ask,
			enter,
			place,
			read: async () => ({}),
		});
		const rules = plain('accounts_template.edit', null, ['accounts.index']);
		/** A field whose limits lie in its own record; with none named there is nothing to go by. */
		const by = async <T extends object>(
			record: string | undefined,
			get: (id: string) => Promise<T | null>,
			facts: (saved: T) => DateRecordFacts,
		): Promise<DateRecordFacts | null> => {
			const saved = record ? await get(record) : null;
			return saved ? facts(saved) : null;
		};
		const bill = plain('expense_bill.create', 'expenseBill', ['expense_bill.create', 'accounts.post']);
		const bank = plain('accounts.edit', 'bankAccount');
		const payout = plain('accounts.edit');
		this.readers = {
			'voucher.date': plain('accounts.post', 'voucher'),
			// The voucher's own day comes from the form it is typed in.
			'voucher.reverseOn': plain('accounts.post', 'voucher'),
			'voucherReversal.date': {
				...plain('accounts.post', 'voucher'),
				read: ({ record }) => by(record, (id) => books.getVoucher(id), reversalFacts),
			},
			'purchase.billDate': plain('purchase.create', 'purchaseEntry', ['purchase.create', 'purchase.post']),
			// Its calendar opens on a draft. Only posting refuses an older day, so the refusal names who may post one.
			'purchase.goodsReceivedOn': {
				...plain('purchase.post', 'purchaseEntry', ['purchase.create', 'purchase.post']),
				read: async () => DRAFT_FACTS,
			},
			'purchasePayment.paidOn': plain('purchase.payment', 'purchaseEntry'),
			'purchaseOrder.expectedBy': plain('purchase_order.create'),
			'purchaseReturn.settledOn': {
				...plain('purchase_return.settle', 'purchaseReturn'),
				read: ({ record }) => by(record, (id) => returns.findById(id), sentBackFacts),
			},
			'purchaseReturn.noteDate': {
				...plain('purchase_return.settle', 'purchaseReturn'),
				read: async ({ record }) => {
					const doc = record ? await returns.findById(record) : null;
					return doc && supplierNoteFacts(await entries.findById(doc.purchaseEntryId));
				},
			},
			'selfInvoice.receivedOn': plain('accounts.post', 'selfInvoice'),
			'selfInvoice.forMonth': plain('accounts.post', 'selfInvoice'),
			'selfInvoicePayment.paidOn': {
				...plain('purchase.payment', 'selfInvoice'),
				read: ({ record }) => by(record, (id) => selfInvoices.get(id), supplyPaidFacts),
			},
			'expenseBill.billDate': bill,
			'expenseBill.assetPutToUseOn': bill,
			'expenseBillPayment.paidOn': plain('purchase.payment', 'expenseBill'),
			// The advance's day comes from the form that shows what is held.
			'expenseBillSetOff.date': {
				...plain('accounts.edit', 'expenseBill'),
				read: ({ record }) => by(record, (id) => expenseBills.get(id), billPaidFacts),
			},
			'expenseBillNote.date': {
				...plain('accounts.edit', 'expenseBill'),
				read: ({ record }) => by(record, (id) => expenseBills.get(id), billPaidFacts),
			},
			'feeInvoice.month': plain('accounts.edit'),
			// The month it bills comes from the form it is typed in.
			'feeInvoice.date': plain('accounts.edit'),
			'supplierAdvance.paidOn': plain('accounts.edit'),
			'supplierPrepaidUse.date': plain('accounts.edit'),
			// The record is the paper the advance goes on: a purchase entry, or a bill still owed when the books started.
			'advanceUse.date': {
				...plain('accounts.edit'),
				read: async ({ record }) => {
					const entry = record ? await entries.findById(record) : null;
					if (entry) return entryOwedFacts(entry);
					return by(
						record,
						(id) => openings.get(id),
						({ date }) => billPaidFacts({ billDate: date }),
					);
				},
			},
			// The papers it settles are those of its day or before, so they set no first day of their own.
			'businessSetOff.on': plain('business.settle'),
			// The day it was received stands on the page its form opens from.
			'businessReceipt.returnedOn': plain('order.payment'),
			// Its last day, the books' eve, stands on the page its form opens from.
			'partyOpening.billDate': plain('accounts.edit'),
			'partyOpening.date': plain('accounts.edit'),
			'partyOpening.dueOn': plain('accounts.edit'),
			'partyOpeningPayment.paidOn': plain('accounts.edit'),
			// The days stand in a sheet, which has no box: the load's own check says what each row may be.
			'openingStock.receivedOn': plain('stock.opening'),
			'bankTransfer.date': bank,
			'bankStatement.lineDate': bank,
			'bankAccount.openingOn': bank,
			'bankAccount.maturesOn': bank,
			'settlement.date': payout,
			'settlement.salesDate': payout,
			'cashSheet.depositDate': {
				...plain('cash.manage', 'cashSheet'),
				read: ({ record }) => by(record, (id) => cash.sheet(id), depositFacts),
			},
			'petty.billDate': plain('cash.count', 'cashBox'),
			'expenseClaim.spentOn': {
				...plain('expense_claim.create'),
				// `about`: somebody else, whom a manager claims for; the claimant's own limit isn't the manager's.
				read: async ({ about }) => ({ forAnother: !!about }),
			},
			'tdsChallan.month': plain('accounts.edit'),
			'tdsChallan.paidOn': plain('accounts.edit'),
			'tdsReceivable.in26asOn': {
				...plain('accounts.edit'),
				read: ({ record }) => by(record, (id) => tds.receivable(id), deductedFacts),
			},
			// The month or year each is for comes from the page it is on.
			'gstFiling.filedOn': plain('accounts.lock'),
			'tdsFiling.filedOn': plain('accounts.edit'),
			'gstOpening.lastPeriod': plain('accounts.edit'),
			'gstr2b.month': plain('accounts.index'),
			'bookPeriod.month': plain('accounts.lock'),
			'yearClose.finalisedOn': plain('accounts.lock'),
			'companyConversion.month': plain('accounts_template.edit'),
			'gstRegistration.from': {
				...plain('company.edit'),
				read: async ({ record }) => termsFacts(record ? await filings.list() : [], record),
			},
			'gstRegistration.lutValidTill': {
				...plain('company.edit'),
				read: async (_asked, now) => lutFacts(await templates.ruleSetEntries(GST_YEAR_SET), dayAt(now)),
			},
			// The period, the order and the appeal stand in the same form, or on the page it opens from.
			'govCorrection.month': plain('accounts.post'),
			'govCorrection.year': plain('accounts.post'),
			'govCorrection.quarterYear': plain('accounts.post'),
			'govCorrection.quarter': plain('accounts.post'),
			'govCorrection.orderDate': plain('accounts.post'),
			'govCorrection.appealOn': plain('accounts.post'),
			'govCorrection.paidOn': plain('accounts.post'),
			'govCorrection.decidedOn': plain('accounts.lock'),
			'gstSetOff.paidOn': plain('accounts.post'),
			'asset.putToUseOn': plain('accounts.post'),
			// The asset's own days stand on the page its form is on.
			'assetDisposal.on': plain('accounts.post'),
			'assetSaleNote.on': plain('accounts.post'),
			'assetCorrection.on': plain('accounts.post'),
			'assetFirstMonth.from': plain('company.edit'),
			'recurring.startOn': plain('accounts.edit'),
			'recurring.endOn': plain('accounts.edit'),
			'yearTurnover.financialYear': plain('company.edit'),
			'booksImport.startOn': plain('accounts.post'),
			'booksView.asAt': { ...plain('accounts.index'), read: () => viewedBooks(books) },
			'booksView.month': { ...plain('accounts.index'), read: () => viewedBooks(books) },
			'purchaseDifference.billedOn': plain('purchase.index'),
			'feeInvoiceList.month': plain('accounts.index'),
			'inventory.booksClosedUpTo': plain('setting.edit', null, ['setting.index']),
			// The record is the gateway.
			'gatewayBank.from': {
				...plain('setting.edit'),
				read: async ({ record }, now) => {
					const gateway = PaymentGatewayId.safeParse(record);
					if (!gateway.success) return null;
					const { paysInto } = PaymentRoutingSettings.parse((await settings.get('payments.routing')) ?? {});
					return gatewayBankFacts(payouts, gateway.data, paysInto[gateway.data], dayAt(now));
				},
			},
			// A new row has no record yet, and no bank before its first.
			'paymentMethod.bankFrom': {
				...plain('setting.edit'),
				read: async ({ record }, now) => {
					if (!record) return {};
					const rows = await methods.list();
					return rows.some(({ id }) => id === record)
						? methodBankFacts(methods, rows, record, dayAt(now))
						: null;
				},
			},
			'paymentMethod.movesOn': {
				...plain('setting.edit'),
				read: async ({ record }) => {
					const rows = await methods.list();
					const row = rows.find(({ id }) => id === record);
					return row ? methodPlaceFacts(methods, rows, row) : null;
				},
			},
			'stockReport.asOn': plain('stock_report.index'),
			'stockReport.month': plain('stock_report.index'),
			'ruleData.validFrom': rules,
			'ruleData.from': rules,
			'ruleData.to': rules,
			'ruleData.duePeriod': rules,
			'depreciation.month': plain('accounts.post'),
		};
	}
}
