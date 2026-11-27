import type { TdsChallan, TdsDeduction } from '@saha-textile/contracts';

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
	insertChallan(challan: TdsChallan, context?: TransactionContext): Promise<void>;
	challans(): Promise<TdsChallan[]>;
}
