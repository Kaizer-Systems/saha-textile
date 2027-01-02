import type { TdsChallan, TdsDeduction, TdsFiledReturn, TdsFiling, TdsReceivable } from '@saha-textile/contracts';

import type { TransactionContext } from './transaction-manager.port';

/** Brief 26 B2, B3: TDS deducted on payments (`tdsDeductions`) and the challans that paid it (`tdsChallans`). */
export interface TdsRepository {
	insertDeduction(deduction: TdsDeduction, context?: TransactionContext): Promise<void>;
	/** Deductions dated from–to (inclusive), oldest first; with a context, as that transaction sees them. */
	deductions(from: string, to: string, context?: TransactionContext): Promise<TdsDeduction[]>;
	/** The deduction made with a payment, if any. */
	forSource(
		type: TdsDeduction['source']['type'],
		id: string,
		context?: TransactionContext,
	): Promise<TdsDeduction | null>;
	/** Marks the deduction of a reversed or cancelled payment, with when, by whom and why. */
	markReversed(id: string, undone: NonNullable<TdsDeduction['undone']>, context?: TransactionContext): Promise<void>;
	/**
	 * Keeps a challan. One stands once for its month, section, line, payees and CIN as compared (`cinKey`): a second is refused
	 * with `tds_challan_already_recorded`, whatever the caller read before.
	 */
	insertChallan(challan: TdsChallan, context?: TransactionContext): Promise<void>;
	/** Audit 2, C-12: the challan that paid these deductions (only those not tied to one yet). */
	tieChallan(deductionIds: readonly string[], challanId: string, context?: TransactionContext): Promise<void>;
	/**
	 * Audit C-12: a month's deductions of one section with its challans, as the transaction sees them, claimed for working
	 * out which challan pays which: every one of those deductions is written to, so of two transactions at the same moment
	 * (two challans, a challan and a payment) the second waits its turn and runs again on what the first left.
	 */
	claimMonth(
		month: string,
		code: string,
		context: TransactionContext,
	): Promise<{ deductions: TdsDeduction[]; challans: TdsChallan[] }>;
	challans(): Promise<TdsChallan[]>;
	/**
	 * NB-01: marks a challan undone and frees the deductions tied to it, only while it is not undone yet. The challan
	 * as it then stands; null when there is none, or when someone undid it first (nothing is changed then).
	 */
	undoChallan(
		id: string,
		undone: NonNullable<TdsChallan['undone']>,
		context?: TransactionContext,
	): Promise<TdsChallan | null>;
	/** The quarters marked as filed, the latest first. */
	filings(): Promise<TdsFiling[]>;
	/** Keeps a quarter's return as filed, unless the quarter already has one; whether it was kept. */
	insertFiling(filing: TdsFiling, context?: TransactionContext): Promise<boolean>;
	/** Adds a correction, only while the quarter holds `filed` returns (the return and its corrections); whether it was added. */
	addCorrection(
		quarter: string,
		filed: number,
		correction: TdsFiledReturn,
		context?: TransactionContext,
	): Promise<boolean>;
	/** Revision 10, H7: TDS customers deducted from what they paid us. */
	insertReceivable(receivable: TdsReceivable, context?: TransactionContext): Promise<void>;
	/** Dated from–to (inclusive), oldest first. */
	receivables(from: string, to: string): Promise<TdsReceivable[]>;
	receivable(id: string): Promise<TdsReceivable | null>;
	/** A-31: marks the TDS rows of a receipt found entered wrongly as reversed (the receipt never happened). */
	reverseReceivables(receiptId: string, context?: TransactionContext): Promise<void>;
	/** Ticks (or unticks) that a deduction shows in our 26AS; refused with `tds_receivable_unknown`. */
	markIn26as(id: string, in26as: boolean, on: string | null, context?: TransactionContext): Promise<TdsReceivable>;
}
