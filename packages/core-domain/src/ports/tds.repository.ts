import type { TdsChallan, TdsDeduction, TdsReceivable } from '@saha-textile/contracts';

import type { TransactionContext } from './transaction-manager.port';

/** Brief 26 B2, B3: TDS deducted on payments (`tdsDeductions`) and the challans that paid it (`tdsChallans`). */
export interface TdsRepository {
	insertDeduction(deduction: TdsDeduction, context?: TransactionContext): Promise<void>;
	/** Deductions dated from–to (inclusive), oldest first. */
	deductions(from: string, to: string): Promise<TdsDeduction[]>;
	/** The deduction made with a payment, if any. */
	forSource(
		type: TdsDeduction['source']['type'],
		id: string,
		context?: TransactionContext,
	): Promise<TdsDeduction | null>;
	/** Marks the deduction of a reversed or cancelled payment. */
	markReversed(id: string, context?: TransactionContext): Promise<void>;
	/**
	 * Keeps a challan. One stands once for its month, section and CIN as compared (`cinKey`): a second one is refused
	 * with `tds_challan_already_recorded`, whatever the caller read before.
	 */
	insertChallan(challan: TdsChallan, context?: TransactionContext): Promise<void>;
	/** Audit 2, C-12: the challan that paid these deductions (only those not tied to one yet). */
	tieChallan(deductionIds: readonly string[], challanId: string, context?: TransactionContext): Promise<void>;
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
	/** Revision 10, H7: TDS customers deducted from what they paid us. */
	insertReceivable(receivable: TdsReceivable, context?: TransactionContext): Promise<void>;
	/** Dated from–to (inclusive), oldest first. */
	receivables(from: string, to: string): Promise<TdsReceivable[]>;
	/** A-31: marks the TDS rows of a receipt found entered wrongly as reversed (the receipt never happened). */
	reverseReceivables(receiptId: string, context?: TransactionContext): Promise<void>;
	/** Ticks (or unticks) that a deduction shows in our 26AS; refused with `tds_receivable_unknown`. */
	markIn26as(id: string, in26as: boolean, on: string | null): Promise<TdsReceivable>;
}
