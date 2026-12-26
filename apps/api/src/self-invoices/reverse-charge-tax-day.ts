import { ConflictException, Inject, Injectable } from '@nestjs/common';
import { type ExpenseBill, filingMonths, type SelfInvoice } from '@saha-textile/contracts';
import {
	advanceDaysOf,
	type ExpenseBillRepository,
	GST_RETURNS_SET,
	type GstReturnRepository,
	isOpeningAdvancePaid,
	type PartyOpeningRepository,
	type PaymentVoucherRepository,
	reverseChargeTaxDay,
	type SelfInvoiceRepository,
	standingSetOffs,
	type TransactionContext,
} from '@saha-textile/core-domain';

import { AccountsTemplatesService } from '../accounts-templates/accounts-templates.service';
import {
	EXPENSE_BILL_REPOSITORY,
	GST_RETURN_REPOSITORY,
	PARTY_OPENING_REPOSITORY,
	PAYMENT_VOUCHER_REPOSITORY,
	SELF_INVOICE_REPOSITORY,
} from '../infra/tokens';
import { accountsRefusal } from '../ledger/accounts-refusal';

/** What the stores throw when someone else's save came first. */
const SAVED_FIRST = ['self_invoice_changed', 'payment_voucher_changed'] as const;

/** Someone else's save came first: refused by its code. Any other error of the store is a fault and stays one. */
export function changedMeanwhile(error: unknown): never {
	const code = SAVED_FIRST.find((one) => error instanceof Error && error.message === one);
	throw code ? new ConflictException(accountsRefusal(code)) : error;
}

/** What the day is worked out from: the GST return rules and the returns filed. */
export interface TaxDaySources {
	templates: Pick<AccountsTemplatesService, 'ruleSetEntries'>;
	filings: Pick<GstReturnRepository, 'list'>;
}

/** And, for a bill's self-invoice, the bill's payments and the money its supplier was paid ahead. */
export interface BillTaxDaySources extends TaxDaySources {
	invoices: Pick<SelfInvoiceRepository, 'get' | 'save'>;
	vouchers: Pick<PaymentVoucherRepository, 'forDocument' | 'forSupplier'>;
	bills: Pick<ExpenseBillRepository, 'list'>;
	openings: Pick<PartyOpeningRepository, 'forBusiness'>;
}

/** The months whose return holding reverse-charge tax (GSTR-3B, or CMP-08) is filed for a registration. */
async function filedMonths(from: TaxDaySources, gstRegistrationId: string | null): Promise<Set<string>> {
	return new Set(
		(await from.filings.list())
			.filter(
				(f) =>
					f.gstRegistrationId === gstRegistrationId &&
					(f.returnType === 'GSTR-3B' || f.returnType === 'CMP-08'),
			)
			.flatMap(filingMonths),
	);
}

/**
 * Audit C4-1.11: the day a self-invoice's tax counts on in the GST returns (core `reverseChargeTaxDay`): the rule is the
 * GST return rules' (RS-GST-RETURNS), and a month whose return is filed is never touched. The filings are read inside
 * the caller's transaction step, just before the day is written with the self-invoice.
 */
export async function taxDayOf(
	from: TaxDaySources,
	invoice: Pick<SelfInvoice, 'gstRegistrationId'> & { date: string; taxOn: string },
	paidOn: readonly string[],
): Promise<string> {
	const rules = await from.templates.ruleSetEntries(GST_RETURNS_SET);
	const filed = await filedMonths(from, invoice.gstRegistrationId);
	return reverseChargeTaxDay({
		issuedOn: invoice.date,
		paidOn,
		current: invoice.taxOn,
		rules,
		filed: (month) => filed.has(month),
	});
}

/** What just happened to a bill's payments, in the transaction the reads below cannot see into. */
export interface BillPaymentChange {
	/** The day of the payment just made. */
	paidOn?: string;
	/** The payment voucher just cancelled. */
	without?: string;
}

/**
 * NB-09: a bill under reverse charge is paid through the bill, so its self-invoice's tax follows the bill's payments: the
 * days of its payment vouchers and of the advances set against it. Copied value: the day is written with the payment, in
 * the same transaction, until the return holding it is filed. `bill`: as the transaction has just saved it.
 */
export async function followBillPayments(
	from: BillTaxDaySources,
	bill: ExpenseBill,
	change: BillPaymentChange,
	save: { at: string; by: string | null },
	context: TransactionContext,
): Promise<void> {
	if (!bill.selfInvoiceId) return;
	const invoice = await from.invoices.get(bill.selfInvoiceId, context);
	if (invoice?.status !== 'issued' || !invoice.date) return;
	const paidOn = (await from.vouchers.forDocument('expenseBill', bill.id))
		.filter((voucher) => voucher.status === 'paid' && voucher.id !== change.without)
		.map((voucher) => voucher.date);
	if (change.paidOn) paidOn.push(change.paidOn);
	// A set-off between the supplier's two accounts pays the bill on its own day, until it is undone.
	paidOn.push(...standingSetOffs(bill.businessSetOffs).map(({ on }) => on));
	if (bill.setOffs?.length) {
		const advances = (await from.vouchers.forSupplier(bill.supplierId)).filter(
			(voucher) => voucher.against.kind === 'supplierAdvance' && voucher.status === 'paid',
		);
		// Money that stood when the books started is used first, and its own day lies in the earlier books' returns: it
		// gives this bill no day here.
		const before = (await from.openings.forBusiness(bill.supplierId)).filter(isOpeningAdvancePaid);
		const earlier = new Set(before.map((opening) => opening.date));
		const others = (await from.bills.list({ supplierId: bill.supplierId, status: 'posted' })).filter(
			(other) => other.id !== bill.id,
		);
		const setOffs = [...others, bill].flatMap(({ id, setOffs: rows }) =>
			(rows ?? []).map(({ date, amountINR }) => ({ billId: id, date, amountINR })),
		);
		paidOn.push(...advanceDaysOf(bill.id, [...before, ...advances], setOffs).filter((day) => !earlier.has(day)));
	}
	const current = invoice.taxOn ?? invoice.date;
	const taxOn = await taxDayOf(from, { ...invoice, date: invoice.date, taxOn: current }, paidOn);
	if (taxOn === current) return;
	await from.invoices
		.save({ ...invoice, taxOn, updatedAt: save.at, updatedBy: save.by }, invoice.version, context)
		.catch(changedMeanwhile);
}

/** The same for a service that pays bills: the day its self-invoice's tax counts on, kept in step. */
@Injectable()
export class BillTaxDay {
	private readonly from: BillTaxDaySources;

	constructor(
		@Inject(SELF_INVOICE_REPOSITORY) invoices: Pick<SelfInvoiceRepository, 'get' | 'save'>,
		@Inject(PAYMENT_VOUCHER_REPOSITORY) vouchers: Pick<PaymentVoucherRepository, 'forDocument' | 'forSupplier'>,
		@Inject(EXPENSE_BILL_REPOSITORY) bills: Pick<ExpenseBillRepository, 'list'>,
		@Inject(GST_RETURN_REPOSITORY) filings: Pick<GstReturnRepository, 'list'>,
		@Inject(AccountsTemplatesService) templates: Pick<AccountsTemplatesService, 'ruleSetEntries'>,
		@Inject(PARTY_OPENING_REPOSITORY) openings: Pick<PartyOpeningRepository, 'forBusiness'>,
	) {
		this.from = { invoices, vouchers, bills, filings, templates, openings };
	}

	follow(
		bill: ExpenseBill,
		change: BillPaymentChange,
		save: { at: string; by: string | null },
		context: TransactionContext,
	): Promise<void> {
		return followBillPayments(this.from, bill, change, save, context);
	}

	/** Whether the return that holds a bill's reverse-charge tax is filed: such a bill keeps it. */
	async inFiledReturn(bill: Pick<ExpenseBill, 'selfInvoiceId'>): Promise<boolean> {
		const invoice = bill.selfInvoiceId ? await this.from.invoices.get(bill.selfInvoiceId) : null;
		const day = invoice?.taxOn ?? invoice?.date;
		if (!invoice || !day) return false;
		return (await filedMonths(this.from, invoice.gstRegistrationId)).has(day.slice(0, 7));
	}
}
