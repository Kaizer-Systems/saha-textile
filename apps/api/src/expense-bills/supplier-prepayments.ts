import { BadRequestException, ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import {
	PaymentVoucher,
	type ExpenseBill,
	type ExpenseBillSetOffWrite,
	type PrepaidUseWrite,
	type Supplier,
	type SupplierAdvanceWrite,
	type SupplierPrepayments,
} from '@saha-textile/contracts';
import {
	billLeft,
	advanceHeld,
	advancePaymentPosting,
	advanceSetOffPosting,
	defaultStockLocation,
	istDay,
	prepaidUsePosting,
	rolesOf,
	VOUCHER_TITLES,
	type ExpenseBillRepository,
	type LocationRepository,
	type PaymentVoucherRepository,
	roundMoney,
	type SupplierRepository,
	type TransactionContext,
	type TransactionManagerPort,
} from '@saha-textile/core-domain';

import type { AuthenticatedPrincipal } from '../auth/session.guard';
import { CashPayments, overLimitFacts } from '../cash/cash-payments';
import {
	EXPENSE_BILL_REPOSITORY,
	LOCATION_REPOSITORY,
	PAYMENT_VOUCHER_REPOSITORY,
	SUPPLIER_REPOSITORY,
	TRANSACTION_MANAGER,
} from '../infra/tokens';
import { accountsRefusal } from '../ledger/accounts-refusal';
import { EditLogService } from '../ledger/edit-log';
import { LedgerService } from '../ledger/ledger.service';
import { DocumentNumbersService } from '../orders-setup/document-numbers.service';
import { BillTaxDay } from '../self-invoices/reverse-charge-tax-day';

const refuse = (code: string) => new BadRequestException(accountsRefusal(code));
/** The form's key already booked something else: the person changed the form after an answer that never came. */
const bookedAlready = (code: string, params: Record<string, string | number>) =>
	new ConflictException(accountsRefusal(code, params));
/** To the paisa, half away from zero (owner's money rule, 19 Dec 2026). */
const round2 = (value: number): number => roundMoney(value);

/** The ledgers revision 10 adds (CH-COMMON v10), made at first use on books set up before it. */
export const ADVANCES_TO_SUPPLIERS = ['advances_to_suppliers', 'Advances to suppliers', 'loans_and_advances'] as const;
export const PREPAID_EXPENSES = ['prepaid_expenses', 'Prepaid expenses', 'loans_and_advances'] as const;

/**
 * Brief 26 revision 10, H3: paying a supplier before their bill, chosen per supplier (R10-D3). A recharge held as an
 * advance (Shiprocket) is a payment voucher to Advances to suppliers, and their monthly bill is set against it; a
 * recharge billed at once (MSG91) is a bill whose line goes to Prepaid expenses, and "Used this month" moves what was
 * used to the supplier's expense ledger. Every step follows the month locks and is in the edit log.
 */
@Injectable()
export class SupplierPrepaymentsService {
	constructor(
		@Inject(SUPPLIER_REPOSITORY)
		private readonly suppliers: Pick<SupplierRepository, 'findById' | 'claimPrepayments' | 'addPrepaidUse'>,
		@Inject(EXPENSE_BILL_REPOSITORY) private readonly bills: Pick<ExpenseBillRepository, 'list' | 'get' | 'save'>,
		@Inject(PAYMENT_VOUCHER_REPOSITORY)
		private readonly vouchers: Pick<PaymentVoucherRepository, 'get' | 'insert' | 'forSupplier'>,
		@Inject(LOCATION_REPOSITORY) private readonly locations: Pick<LocationRepository, 'list'>,
		@Inject(LedgerService)
		private readonly ledger: Pick<LedgerService, 'post' | 'ensureRoleLedger' | 'chart'>,
		@Inject(DocumentNumbersService) private readonly numbers: Pick<DocumentNumbersService, 'issueMoney'>,
		@Inject(TRANSACTION_MANAGER) private readonly transactions: TransactionManagerPort,
		@Inject(EditLogService) private readonly log: Pick<EditLogService, 'append'>,
		/** A-70: the income-tax limit on cash to one person in a day; without it an advance in cash is refused. */
		@Inject(CashPayments) private readonly cashPayments: Pick<CashPayments, 'answerFor'> | null = null,
		/** NB-09: the day a reverse-charge bill's tax counts on follows an advance set against it; without it, refused. */
		@Inject(BillTaxDay) private readonly billTaxDay: Pick<BillTaxDay, 'follow'> | null = null,
	) {}

	/** A supplier's advance or prepaid use has no store of its own: it is booked where stock is kept by default. */
	private async bookedAt(): Promise<string> {
		const locationId = defaultStockLocation(await this.locations.list());
		if (!locationId) throw refuse('books_need_a_location');
		return locationId;
	}

	private async supplier(id: string): Promise<Supplier> {
		const supplier = await this.suppliers.findById(id);
		if (!supplier) throw new NotFoundException(accountsRefusal('supplier_unknown'));
		return supplier;
	}

	/** The supplier page's figures: advances held and set off, and prepaid recharges and their use. */
	async view(supplierId: string): Promise<SupplierPrepayments> {
		const supplier = await this.supplier(supplierId);
		const [vouchers, bills, chart] = await Promise.all([
			this.vouchers.forSupplier(supplierId),
			this.bills.list({ supplierId, status: 'posted' }),
			this.ledger.chart(),
		]);
		const advances = vouchers.filter((v) => v.against.kind === 'supplierAdvance');
		const setOffs = bills.flatMap((bill) =>
			(bill.setOffs ?? []).map((s) => ({
				billId: bill.id,
				billNumber: bill.number ?? bill.billNumber,
				date: s.date,
				amountINR: s.amountINR,
			})),
		);
		const prepaid = chart.ledgers.find((l) => l.active && rolesOf(l).includes('prepaid_expenses')) ?? null;
		const put = prepaid ? prepaidPut(bills, prepaid.id) : 0;
		const used = (supplier.prepaidUses ?? []).reduce((sum, u) => sum + u.amountINR, 0);
		return {
			advanceHeldINR: advanceHeld(advances, setOffs),
			advances: advances.map((v) => ({
				voucherId: v.id,
				number: v.number,
				date: v.date,
				amountINR: v.amountINR,
				status: v.status,
			})),
			setOffs,
			prepaidLedgerId: prepaid?.id ?? null,
			prepaidINR: round2(put - used),
			used: supplier.prepaidUses ?? [],
		};
	}

	/**
	 * What is held, read once this transaction has the supplier's money paid ahead to itself: every step that uses it
	 * (a bill set against it, "Used this month", an advance cancelled) takes the same claim, so two at once can't both
	 * use the same money.
	 */
	private async held(supplierId: string, context: TransactionContext): Promise<SupplierPrepayments> {
		await this.suppliers.claimPrepayments(supplierId, context);
		return this.view(supplierId);
	}

	/**
	 * "Pay in advance": a supplier payment (SP) to Advances to suppliers, from the bank or cash. The key the form made
	 * when it opened names the voucher, so a double press or a retry is answered with the first one's; the same key with
	 * other details is refused with the number already booked.
	 */
	async payAdvance(
		supplierId: string,
		write: SupplierAdvanceWrite,
		paidFrom: { role: string } | { id: string },
		principal: AuthenticatedPrincipal | undefined,
		now = new Date(),
	): Promise<PaymentVoucher> {
		const supplier = await this.supplier(supplierId);
		if (write.paidOn > istDay(now)) throw refuse('paid_in_future');
		const by = principal?.userId ?? null;
		const advancesId = await this.ledger.ensureRoleLedger(...ADVANCES_TO_SUPPLIERS, by);
		const locationId = await this.bookedAt();
		const at = now.toISOString();
		if (write.mode === 'cash' && !this.cashPayments) throw refuse('cash_limit_unavailable');
		const voucherId = `pv_${write.requestKey}`;
		const paidFromLedgerId = 'id' in paidFrom ? paidFrom.id : null;
		const { voucher, made } = await this.transactions.withTransaction(async (context) => {
			await this.suppliers.claimPrepayments(supplierId, context);
			const earlier = await this.vouchers.get(voucherId, context);
			if (earlier) return { voucher: earlier, made: false };
			const cashOverLimit =
				write.mode === 'cash' && this.cashPayments
					? await this.cashPayments.answerFor(
							{
								day: write.paidOn,
								to: { supplierId, name: supplier.legalName },
								cashINR: write.amountINR,
								pick: write.cashOverLimit,
								by,
								at,
							},
							context,
						)
					: null;
			// N4: an advance to a supplier is not a payment under reverse charge, so it takes a supplier payment number,
			// which the company counts (core `MONEY_PAPERS`, where the CA's answer on advances would move it).
			const issued = await this.numbers.issueMoney(
				{ money: 'supplierAdvance' },
				// N7: the day it was paid, as typed; core `PAPER_KINDS` says which day dates and numbers the paper.
				{ date: write.paidOn, locationId, holder: { kind: 'paymentVoucher', id: voucherId }, by },
				context,
			);
			const number = issued.number;
			const posted = await this.ledger.post(
				{
					date: write.paidOn,
					narration: `${VOUCHER_TITLES[issued.paper]} ${number} · ${supplier.legalName} · advance`,
					lines: advancePaymentPosting(write.amountINR, advancesId, paidFrom).map((line) => ({
						...line,
						locationId,
					})),
					source: { type: 'paymentVoucher', id: voucherId, number },
					idempotencyKey: `paymentVoucher:${voucherId}`,
					mayPostWhenClosed: !!principal?.permissions.includes('accounts.lock'),
				},
				context,
				by,
			);
			const paid = PaymentVoucher.parse({
				id: voucherId,
				number,
				// Copied values: the paper and the registration are kept as issued on purpose.
				paper: issued.paper,
				gstRegistrationId: issued.gstRegistrationId,
				date: write.paidOn,
				supplierId,
				payeeName: supplier.legalName,
				payeeAddress: [
					supplier.address.line,
					[supplier.address.city, supplier.address.pin].filter(Boolean).join(' '),
				]
					.filter(Boolean)
					.join(', '),
				against: { kind: 'supplierAdvance', id: supplierId, number: number, detail: 'advance' },
				amountINR: write.amountINR,
				mode: write.mode,
				reference: write.reference,
				paidFromLedgerId,
				reverseChargeTaxINR: null,
				supplierPaymentId: null,
				cashOverLimit,
				journalVoucherId: posted.id,
				locationId,
				createdAt: at,
				createdBy: by,
			});
			await this.vouchers.insert(paid, context);
			return { voucher: paid, made: true };
		});
		if (!made) {
			const same =
				voucher.supplierId === supplierId &&
				voucher.amountINR === write.amountINR &&
				voucher.date === write.paidOn &&
				voucher.mode === write.mode &&
				(voucher.reference ?? null) === (write.reference ?? null) &&
				(voucher.paidFromLedgerId ?? null) === paidFromLedgerId;
			if (!same) throw bookedAlready('supplier_advance_already_booked', { number: voucher.number });
			return voucher;
		}
		await this.log.append(by, 'paymentVoucher.advance', 'paymentVoucher', voucher.id, [], {
			number: voucher.number,
			supplier: supplier.legalName,
			amountINR: voucher.amountINR,
			...overLimitFacts(voucher.cashOverLimit),
		});
		return voucher;
	}

	/** "Set against the advance": settles the bill from what the supplier's advances still hold. */
	async setOff(
		billId: string,
		write: ExpenseBillSetOffWrite,
		principal: AuthenticatedPrincipal | undefined,
		now = new Date(),
	): Promise<ExpenseBill> {
		const bill = await this.bills.get(billId);
		if (!bill) throw new NotFoundException(accountsRefusal('expense_bill_not_found'));
		if (bill.status !== 'posted') throw new ConflictException(accountsRefusal('expense_bill_not_posted'));
		if (write.version !== bill.version) throw new ConflictException(accountsRefusal('expense_bill_changed'));
		if (write.amountINR > billLeft(bill) + 0.005) throw refuse('overpayment');
		if (write.date > istDay(now)) throw refuse('paid_in_future');
		if (write.date < bill.billDate) throw refuse('expense_bill_paid_before_bill');
		const by = principal?.userId ?? null;
		const advancesId = await this.ledger.ensureRoleLedger(...ADVANCES_TO_SUPPLIERS, by);
		const { billTaxDay } = this;
		if (bill.selfInvoiceId && !billTaxDay) throw refuse('self_invoices_unavailable');
		const at = now.toISOString();
		const saved = await this.transactions.withTransaction(async (context) => {
			const { advanceHeldINR } = await this.held(bill.supplierId, context);
			if (write.amountINR > advanceHeldINR + 0.005) throw refuse('expense_bill_advance_short');
			const posted = await this.ledger.post(
				{
					date: write.date,
					narration: `Set against the advance · ${bill.supplierName} · ${bill.number ?? bill.billNumber}`,
					lines: advanceSetOffPosting(write.amountINR, advancesId).map((line) => ({
						...line,
						locationId: bill.locationId,
					})),
					source: { type: 'advanceSetOff', id: bill.id, number: bill.number },
					idempotencyKey: `advanceSetOff:${bill.id}:${bill.version}`,
					mayPostWhenClosed: !!principal?.permissions.includes('accounts.lock'),
				},
				context,
				by,
			);
			const kept = await this.bills.save(
				{
					...bill,
					paidINR: round2(bill.paidINR + write.amountINR),
					setOffs: [
						...(bill.setOffs ?? []),
						{ date: write.date, amountINR: write.amountINR, journalVoucherId: posted.id },
					],
					updatedAt: at,
				},
				bill.version,
				context,
			);
			await billTaxDay?.follow(kept, {}, { at, by }, context);
			return kept;
		});
		await this.log.append(by, 'expenseBill.setOff', 'expenseBill', bill.id, [], {
			number: bill.number,
			amountINR: write.amountINR,
		});
		return saved;
	}

	/**
	 * "Used this month": moves what was used of the supplier's prepaid recharges to their expense ledger. Booked once for
	 * the key the form made when it opened, as `payAdvance`.
	 */
	async useUp(
		supplierId: string,
		write: PrepaidUseWrite,
		principal: AuthenticatedPrincipal | undefined,
		now = new Date(),
	): Promise<SupplierPrepayments> {
		const supplier = await this.supplier(supplierId);
		if (supplier.rechargeStyle !== 'prepaid' || !supplier.usedUpLedgerId) throw refuse('supplier_not_prepaid');
		if (write.date > istDay(now)) throw refuse('paid_in_future');
		const by = principal?.userId ?? null;
		const locationId = await this.bookedAt();
		const id = `ppu_${write.requestKey}`;
		const expenseId = supplier.usedUpLedgerId;
		const earlier = await this.transactions.withTransaction(async (context) => {
			const { prepaidLedgerId, prepaidINR, used } = await this.held(supplierId, context);
			const booked = used.find((use) => use.id === id);
			if (booked) return booked;
			if (!prepaidLedgerId || write.amountINR > prepaidINR + 0.005) throw refuse('supplier_prepaid_short');
			const posted = await this.ledger.post(
				{
					date: write.date,
					narration: `Used this month · ${supplier.legalName}${write.note ? ` · ${write.note}` : ''}`,
					lines: prepaidUsePosting(write.amountINR, prepaidLedgerId, expenseId).map((line) => ({
						...line,
						locationId,
					})),
					source: { type: 'prepaidUse', id, number: null },
					idempotencyKey: `prepaidUse:${id}`,
					mayPostWhenClosed: !!principal?.permissions.includes('accounts.lock'),
				},
				context,
				by,
			);
			await this.suppliers.addPrepaidUse(
				supplierId,
				{ id, date: write.date, amountINR: write.amountINR, note: write.note, journalVoucherId: posted.id },
				now.toISOString(),
				context,
			);
			return null;
		});
		if (earlier) {
			const same =
				earlier.date === write.date && earlier.amountINR === write.amountINR && earlier.note === write.note;
			if (!same)
				throw bookedAlready('supplier_prepaid_already_used', { date: earlier.date, amount: earlier.amountINR });
			return this.view(supplierId);
		}
		await this.log.append(by, 'supplier.prepaidUse', 'supplier', supplierId, [], { amountINR: write.amountINR });
		return this.view(supplierId);
	}
}

/** A bill as far as Prepaid expenses goes: its lines and what its credit notes took off each (H4). */
export type PrepaidBill = Pick<ExpenseBill, 'lines'> & {
	creditNotes?: readonly { lines: readonly { line: number; taxableINR: number }[] }[];
};

/**
 * H3: what a supplier's posted bills put into Prepaid expenses (the line's value with any tax kept in its cost), less
 * what their credit notes took off those lines.
 */
export function prepaidPut(bills: readonly PrepaidBill[], prepaidLedgerId: string): number {
	let paise = 0;
	for (const bill of bills)
		bill.lines.forEach((line, index) => {
			if (line.expenseLedgerId !== prepaidLedgerId) return;
			const credited = (bill.creditNotes ?? [])
				.flatMap((note) => note.lines)
				.filter((taken) => taken.line === index)
				.reduce((sum, taken) => sum + taken.taxableINR, 0);
			const taxable = line.taxableINR - credited;
			const blocked = line.credit === 'blocked' ? (taxable * line.gstRatePct) / 100 : 0;
			paise += Math.round((taxable + blocked) * 100);
		});
	return paise / 100;
}
