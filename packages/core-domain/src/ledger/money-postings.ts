import type {
	ChartOfAccounts,
	MoneyLanding,
	PaymentMethod,
	PaymentMode,
	PurchaseReturnReason,
} from '@saha-textile/contracts';

import { reversesInputTax, stockAdjustmentPosting } from '../invoicing/stock-adjustment-rules';
import { RETURN_REASON_AS_LOSS } from '../purchasing/kept-out-rules';
import { ledgerClass } from './ledger-rules';

/**
 * Receipts and purchases in the books (Postings and Convert brief P1, approved 24 Nov): the debits and credits of a
 * payment received on an order, a purchase entry, a payment to a supplier and a purchase return. Rows name roles, or a
 * ledger by id where "Where money lands" (P2) chose one.
 */

const paise = (rupees: number): number => Math.round(rupees * 100);

export type LedgerRef = { role: string } | { id: string };
export interface MoneyRow {
	ledger: LedgerRef;
	debitPaise?: number;
	creditPaise?: number;
}

const either = (id: string | null, role: string): LedgerRef => (id ? { id } : { role });

/**
 * Where a payment received on an order landed. On account and set-off move no money (null). A bank transfer or cheque
 * needs the bank account set in "Where money lands": refused with `money_lands_not_set:received_by_bank` otherwise.
 */
export function receiptLanding(method: PaymentMethod, landing: MoneyLanding): LedgerRef | null {
	switch (method) {
		case 'gateway':
			return either(landing.receivedByGateway, 'gateway_clearing');
		case 'upi':
			return upiLanding(landing);
		case 'cashOnDelivery':
			return either(landing.cashOnDelivery, 'cod_receivable');
		case 'bankTransfer':
			return bankLanding(landing);
		// Order to Invoice brief, picture 4: money held on another order of the buyer is already in Customer advances, and
		// stays there; only the order it counts for changes.
		case 'heldMoney':
			return { role: 'customer_advances' };
		default:
			return null;
	}
}

/** Where money received by UPI lands: the ledger set, else UPI and card clearing. */
export function upiLanding(landing: MoneyLanding): LedgerRef {
	return either(landing.receivedByUpi, 'upi_card_clearing');
}

/** The bank account money received by transfer or cheque lands in (refused when none is set). */
export function bankLanding(landing: MoneyLanding): LedgerRef {
	if (!landing.receivedByBank) throw new Error('money_lands_not_set:received_by_bank');
	return { id: landing.receivedByBank };
}

/**
 * A payment received: where it landed, against the customer's advance for the part given (all of it before the
 * invoice; after it, what the invoice already took from the advance) and their debt for the rest.
 */
export function receiptPosting(amountINR: number, landed: LedgerRef, toAdvanceINR: number): MoneyRow[] {
	const total = paise(amountINR);
	const advance = Math.min(total, Math.max(0, paise(toAdvanceINR)));
	const rows: MoneyRow[] = [{ ledger: landed, debitPaise: total }];
	if (advance > 0) rows.push({ ledger: { role: 'customer_advances' }, creditPaise: advance });
	if (total > advance) rows.push({ ledger: { role: 'debtors_control' }, creditPaise: total - advance });
	return rows;
}

/**
 * Brief 26 revision 10, H7: TDS a customer deducted from a receipt: TDS receivable debited, and the customer credited
 * that much more, so their orders are settled in full.
 */
export function tdsDeductedPosting(tdsINR: number, tdsReceivableLedgerId: string): MoneyRow[] {
	return [
		{ ledger: { id: tdsReceivableLedgerId }, debitPaise: paise(tdsINR) },
		{ ledger: { role: 'debtors_control' }, creditPaise: paise(tdsINR) },
	];
}

/** Why no bank can be said for money moved by transfer, UPI or cheque. */
export type BankProblem = 'payment_needs_a_bank_ledger' | 'payment_choose_bank_ledger';

/**
 * The bank money left from or arrived in by transfer, UPI or cheque: the one named, when it is an active bank or
 * overdraft ledger; with none named, the only one the books have. With several and none named it is never guessed.
 */
export function bankMoved(
	chart: Pick<ChartOfAccounts, 'ledgers' | 'groups'>,
	named: string | null | undefined,
): { id: string } | { problem: BankProblem } {
	const banks = chart.ledgers.filter((ledger) => ledger.active && ledgerClass(ledger, chart.groups) === 'bank');
	const [first, second] = named ? banks.filter((ledger) => ledger.id === named) : banks;
	if (!first) return { problem: 'payment_needs_a_bank_ledger' };
	return second ? { problem: 'payment_choose_bank_ledger' } : { id: first.id };
}

/** Where a payment to a supplier that names no ledger left from: cash, or the bank account set (refused when none is). */
export function supplierPaymentFrom(mode: PaymentMode, landing: MoneyLanding): LedgerRef {
	if (mode === 'cash') return either(landing.paidInCash, 'cash');
	if (!landing.paidByBank) throw new Error('money_lands_not_set:paid_by_bank');
	return { id: landing.paidByBank };
}

/** Money a supplier paid back on a debit note: where it landed against their account (payments: self-invoice rules). */
export function supplierRefundPosting(amountINR: number, landed: LedgerRef): MoneyRow[] {
	return [
		{ ledger: landed, debitPaise: paise(amountINR) },
		{ ledger: { role: 'creditors_control' }, creditPaise: paise(amountINR) },
	];
}

export interface BillTotals {
	taxableINR: number;
	cgstINR: number;
	sgstINR: number;
	igstINR: number;
	totalINR: number;
}

/** A bill whose input tax can't be claimed (P5) carries that tax in the cost of its stock. */
export function billTotals(totals: BillTotals, itcClaimable: boolean): BillTotals {
	if (itcClaimable) return totals;
	return {
		taxableINR: totals.taxableINR + totals.cgstINR + totals.sgstINR + totals.igstINR,
		cgstINR: 0,
		sgstINR: 0,
		igstINR: 0,
		totalINR: totals.totalINR,
	};
}

/** The goods and input tax of a bill or a return, and the rounding that makes up its total. */
function goodsAndTax(totals: BillTotals): { role: string; paise: number }[] {
	const rows = [
		{ role: 'stock_in_hand', paise: paise(totals.taxableINR) },
		{ role: 'input_cgst', paise: paise(totals.cgstINR) },
		{ role: 'input_sgst', paise: paise(totals.sgstINR) },
		{ role: 'input_igst', paise: paise(totals.igstINR) },
	].filter((row) => row.paise > 0);
	const rounding = paise(totals.totalINR) - rows.reduce((sum, row) => sum + row.paise, 0);
	return rounding ? [...rows, { role: 'rounding_off', paise: rounding }] : rows;
}

/** A purchase entry posted: stock and input tax against the supplier (rounding either way). */
export function purchaseEntryPosting(totals: BillTotals): MoneyRow[] {
	return [
		...goodsAndTax(totals).map((row) =>
			row.paise > 0
				? { ledger: { role: row.role }, debitPaise: row.paise }
				: { ledger: { role: row.role }, creditPaise: -row.paise },
		),
		{ ledger: { role: 'creditors_control' }, creditPaise: paise(totals.totalINR) },
	];
}

/** A purchase return sent: the supplier owes back its total, against the stock and input tax. */
export function purchaseReturnPosting(totals: BillTotals): MoneyRow[] {
	return reversed(purchaseEntryPosting(totals));
}

/**
 * What the goods check kept out and the supplier will neither take back nor give credit for: written off as a stock
 * adjustment is. `stock`: its cost, out of Stock in hand into Stock loss. `tax`: the input tax claimed on it, taken back
 * from the heads the bill charged (s.17(5)(h) for goods lost or destroyed; goods that never came give no credit either),
 * empty when none was claimed, that tax being in the cost.
 */
export function keptOutWriteOffPosting(
	totals: BillTotals,
	itcClaimable: boolean,
	reason: PurchaseReturnReason,
): { valueINR: number; inputTaxINR: number; stock: MoneyRow[]; tax: MoneyRow[] } {
	const cost = billTotals(totals, itcClaimable);
	const heads = reversesInputTax('remove', null, RETURN_REASON_AS_LOSS[reason])
		? [
				{ role: 'input_cgst', paise: paise(cost.cgstINR) },
				{ role: 'input_sgst', paise: paise(cost.sgstINR) },
				{ role: 'input_igst', paise: paise(cost.igstINR) },
			].filter((head) => head.paise > 0)
		: [];
	const taxPaise = heads.reduce((sum, head) => sum + head.paise, 0);
	return {
		valueINR: paise(cost.taxableINR) / 100,
		inputTaxINR: taxPaise / 100,
		stock: stockAdjustmentPosting('remove', cost.taxableINR).map(({ role, ...amounts }) => ({
			ledger: { role },
			...amounts,
		})),
		tax: taxPaise
			? [
					{ ledger: { role: 'stock_loss' }, debitPaise: taxPaise },
					...heads.map((head) => ({ ledger: { role: head.role }, creditPaise: head.paise })),
				]
			: [],
	};
}

/** The same rows with debits and credits swapped (a void, a reversal, a cancel). */
export function reversed(rows: readonly MoneyRow[]): MoneyRow[] {
	return rows.map((row) =>
		row.debitPaise
			? { ledger: row.ledger, creditPaise: row.debitPaise }
			: { ledger: row.ledger, debitPaise: row.creditPaise },
	);
}
