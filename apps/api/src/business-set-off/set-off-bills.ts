import { ConflictException, Inject, Injectable } from '@nestjs/common';
import type {
	BusinessSetOffShare,
	ExpenseBill,
	PartyOpening,
	PurchaseEntry,
	SelfInvoice,
	SetOffBillKind,
	SetOffChoices,
} from '@saha-textile/contracts';
import {
	beforeGst,
	billLeft,
	entryOutstanding,
	isOpeningBillOwed,
	entryPaymentStatus,
	openingDueOn,
	openingLeft,
	roundMoney,
	selfInvoiceLeft,
	standingSetOffs,
	supplierAdvanceHeld,
	supplierOwedINR,
	type ExpenseBillRepository,
	type GstReturnRepository,
	type PartyOpeningRepository,
	type PaymentVoucherRepository,
	type PurchaseEntryRepository,
	type SelfInvoiceRepository,
	type TransactionContext,
	withoutSetOff,
	withSetOff,
} from '@saha-textile/core-domain';

import { AccountsTemplatesService } from '../accounts-templates/accounts-templates.service';
import {
	EXPENSE_BILL_REPOSITORY,
	GST_RETURN_REPOSITORY,
	PARTY_OPENING_REPOSITORY,
	PAYMENT_VOUCHER_REPOSITORY,
	PURCHASE_ENTRY_REPOSITORY,
	SELF_INVOICE_REPOSITORY,
} from '../infra/tokens';
import { codedRefusal } from '../common/coded-refusal';
import { OpeningBills } from '../party-openings/opening-bills';
import { BillTaxDay, taxDayOf } from '../self-invoices/reverse-charge-tax-day';

/** Whoever settles or undoes, and when. */
export interface SetOffBy {
	by: string | null;
	at: string;
}

/**
 * One bill of a business still to be paid, as a set-off sees it. `beforeGstINR`: the whole paper before GST, its credit
 * notes taken off, paid or not.
 */
export type OpenBill = SetOffChoices['bills'][number] & { locationId: string | null; beforeGstINR: number };

/** What we owe a business, bill by bill, on the day a set-off is dated. */
export interface SupplierSide {
	bills: OpenBill[];
	leftOut: SetOffChoices['leftOut'];
	/** Every paper netted, one we overpaid included as a minus. */
	netINR: number;
	/** Money of ours the supplier holds that is not set against a bill yet. */
	advanceINR: number;
}

/** The later of two days. */
const later = (a: string, b: string): string => (a > b ? a : b);

/**
 * The supplier side of a set-off: the purchase entries, expense bills, self-invoices and opening bills a business is
 * still owed on, and the set-off kept on each as one more payment. Every read here joins the caller's transaction (the store's reads do),
 * and every paper is saved against the version read in it, so a payment, an edit or a cancel at the same moment never
 * settles a paper twice: one of the two starts again and reads what the other left.
 */
@Injectable()
export class SetOffBills {
	constructor(
		@Inject(PURCHASE_ENTRY_REPOSITORY)
		private readonly entries: Pick<PurchaseEntryRepository, 'findById' | 'forSupplier' | 'save'>,
		@Inject(EXPENSE_BILL_REPOSITORY)
		private readonly expenses: Pick<ExpenseBillRepository, 'get' | 'list' | 'save'>,
		@Inject(SELF_INVOICE_REPOSITORY)
		private readonly selfInvoices: Pick<SelfInvoiceRepository, 'get' | 'forSupplier' | 'save'>,
		@Inject(PAYMENT_VOUCHER_REPOSITORY)
		private readonly vouchers: Pick<PaymentVoucherRepository, 'forSupplier' | 'forDocument'>,
		@Inject(BillTaxDay) private readonly taxDays: Pick<BillTaxDay, 'follow'>,
		@Inject(GST_RETURN_REPOSITORY) private readonly filings: Pick<GstReturnRepository, 'list'>,
		@Inject(AccountsTemplatesService) private readonly templates: Pick<AccountsTemplatesService, 'ruleSetEntries'>,
		@Inject(PARTY_OPENING_REPOSITORY) private readonly openings: Pick<PartyOpeningRepository, 'forBusiness'>,
		@Inject(OpeningBills) private readonly openingBills: Pick<OpeningBills, 'settle' | 'unsettle'>,
	) {}

	/**
	 * What we owe the business, its papers in the order they entered the books. A paper dated after `on` is left out (the
	 * books held nothing to settle yet), and so is a bill in another currency, which is settled at its own rate by its
	 * payment.
	 */
	async open(businessId: string, on: string): Promise<SupplierSide> {
		// One read after the other: they join the caller's transaction, which takes one operation at a time.
		const allEntries = await this.entries.forSupplier(businessId);
		const entries = allEntries.filter((entry) => entry.status === 'posted');
		const expenses = await this.expenses.list({ supplierId: businessId, status: 'posted' });
		// A self-invoice made for a bill is that bill's tax document: the bill is what the supplier is owed.
		const invoices = (await this.selfInvoices.forSupplier(businessId)).filter(
			(invoice) => invoice.status === 'issued' && !invoice.expenseBillId,
		);
		const vouchers = await this.vouchers.forSupplier(businessId);
		const openings = await this.openings.forBusiness(businessId);
		const papers = [
			...entries.map((entry) => ({ paper: this.ofEntry(entry), foreign: false })),
			...expenses.map((bill) => ({
				paper: this.ofExpense(bill),
				foreign: !!bill.currency && bill.currency !== 'INR',
			})),
			...invoices.map((invoice) => ({ paper: this.ofSelfInvoice(invoice), foreign: false })),
			...openings
				.filter(isOpeningBillOwed)
				.map((opening) => ({ paper: this.ofOpening(opening), foreign: false })),
		].sort(
			// Bills of one day in the order they were entered, as their numbers run.
			(a, b) => a.paper.date.localeCompare(b.paper.date) || a.paper.number.localeCompare(b.paper.number),
		);
		const unpaid = papers.filter(({ paper }) => paper.leftINR > 0);
		return {
			bills: unpaid.filter(({ paper, foreign }) => !foreign && paper.date <= on).map(({ paper }) => paper),
			leftOut: unpaid.flatMap(({ paper, foreign }) =>
				foreign || paper.date > on
					? [
							{
								id: paper.id,
								number: paper.number,
								why: foreign ? ('currency' as const) : ('after_day' as const),
							},
						]
					: [],
			),
			netINR: supplierOwedINR(papers.map(({ paper }) => paper)),
			advanceINR: supplierAdvanceHeld({ vouchers, expenseBills: expenses, entries: allEntries, openings }),
		};
	}

	/** Dated the day it entered the books: a set-off before the goods came in would settle what was not owed yet. */
	private ofEntry(entry: PurchaseEntry): OpenBill {
		const leftINR = entryOutstanding(entry);
		return {
			kind: 'purchaseEntry',
			id: entry.id,
			// A posted entry always has its number.
			number: String(entry.number),
			billNumber: entry.billNumber,
			date: later(entry.billDate, entry.goodsReceivedOn),
			dueOn: entry.dueOn,
			leftINR,
			leftBeforeGstINR: beforeGst(leftINR, entry.totals),
			beforeGstINR: beforeGst(roundMoney(leftINR + entry.paidINR), entry.totals),
			locationId: entry.locationId,
		};
	}

	private ofExpense(bill: ExpenseBill): OpenBill {
		const leftINR = billLeft(bill);
		return {
			kind: 'expenseBill',
			id: bill.id,
			number: String(bill.number),
			billNumber: bill.billNumber,
			date: bill.billDate,
			dueOn: bill.dueOn ?? bill.billDate,
			leftINR,
			leftBeforeGstINR: beforeGst(leftINR, bill),
			beforeGstINR: beforeGst(roundMoney(leftINR + bill.paidINR), bill),
			locationId: bill.locationId,
		};
	}

	/** Owed at its taxable value: the tax on it is ours to pay to the Government. */
	private ofSelfInvoice(invoice: SelfInvoice): OpenBill {
		const leftINR = selfInvoiceLeft(invoice);
		const date = String(invoice.date);
		return {
			kind: 'selfInvoice',
			id: invoice.id,
			number: String(invoice.number),
			billNumber: invoice.supplierBillNumber ?? '',
			date,
			dueOn: date,
			leftINR,
			leftBeforeGstINR: leftINR,
			beforeGstINR: invoice.taxableINR,
			locationId: invoice.locationId,
		};
	}

	/** A bill from before the books: its TDS was due when it was entered there, so none is worked on it here. */
	private ofOpening(opening: PartyOpening): OpenBill {
		return {
			kind: 'openingBill',
			id: opening.id,
			number: opening.number,
			billNumber: opening.number,
			date: opening.date,
			dueOn: openingDueOn(opening),
			leftINR: openingLeft(opening),
			leftBeforeGstINR: 0,
			beforeGstINR: 0,
			locationId: opening.locationId,
		};
	}

	/** Keeps a set-off on one paper: its row, what is paid on it, and the day its reverse-charge tax counts on. */
	async settle(
		kind: SetOffBillKind,
		id: string,
		share: BusinessSetOffShare,
		who: SetOffBy,
		context: TransactionContext,
	): Promise<void> {
		if (kind === 'openingBill') await this.openingBills.settle(id, share, who.at, context);
		else await this.change(kind, id, who, context, (paper) => withSetOff(paper, share));
	}

	/** Takes it off again, the row marked undone; a paper that holds none of it any more is refused, never skipped. */
	async undo(
		kind: SetOffBillKind,
		id: string,
		setOffId: string,
		undone: NonNullable<BusinessSetOffShare['undone']>,
		who: SetOffBy,
		context: TransactionContext,
	): Promise<void> {
		if (kind === 'openingBill') {
			await this.openingBills.unsettle(id, setOffId, undone, who.at, context);
			return;
		}
		await this.change(kind, id, who, context, (paper) => {
			const next = withoutSetOff(paper, setOffId, undone);
			if (!next)
				throw new ConflictException(
					codedRefusal('setoff_paper_changed', 'A bill this set-off settled has changed', 'documentId'),
				);
			return next;
		});
	}

	private async change(
		kind: Exclude<SetOffBillKind, 'openingBill'>,
		id: string,
		who: SetOffBy,
		context: TransactionContext,
		to: <T extends PurchaseEntry | ExpenseBill | SelfInvoice>(paper: T) => T,
	): Promise<void> {
		const gone = () =>
			new ConflictException(codedRefusal('setoff_paper_changed', 'A bill of this set-off has changed', 'bills'));
		if (kind === 'purchaseEntry') {
			const entry = await this.entries.findById(id, context);
			if (!entry) throw gone();
			const next = { ...to(entry), updatedAt: who.at, updatedBy: who.by };
			await this.entries.save({ ...next, paymentStatus: entryPaymentStatus(next) }, entry.version, context);
			return;
		}
		if (kind === 'expenseBill') {
			const bill = await this.expenses.get(id);
			if (!bill) throw gone();
			const saved = await this.expenses
				.save({ ...to(bill), updatedAt: who.at }, bill.version, context)
				.catch((error: Error) => {
					// Somebody saved the bill since it was read above.
					throw error.message === 'expense_bill_changed' ? gone() : error;
				});
			// Reverse charge: the tax on it falls due by the day it is paid, and a set-off pays it.
			await this.taxDays.follow(saved, {}, who, context);
			return;
		}
		const invoice = await this.selfInvoices.get(id, context);
		if (!invoice?.date) throw gone();
		const next = to(invoice);
		const paid = (await this.vouchers.forDocument('selfInvoice', id))
			.filter((voucher) => voucher.status === 'paid')
			.map((voucher) => voucher.date);
		const setOff = standingSetOffs(next.businessSetOffs).map((row) => row.on);
		// Copied value: the day follows the payments in this same transaction, until the return holding it is filed.
		const taxOn = await taxDayOf(
			{ templates: this.templates, filings: this.filings },
			{ gstRegistrationId: invoice.gstRegistrationId, date: invoice.date, taxOn: invoice.taxOn ?? invoice.date },
			[...paid, ...setOff],
		);
		await this.selfInvoices.save(
			{ ...next, taxOn, updatedAt: who.at, updatedBy: who.by },
			invoice.version,
			context,
		);
	}
}
