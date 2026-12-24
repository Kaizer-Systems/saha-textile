import type { FeeInvoice, Settlement, SettlementKind, SettlementListQuery } from '@saha-textile/contracts';

import type { TransactionContext } from './transaction-manager.port';

/** Another payout holds one of these references: the same payout is in the books already (core `payoutHolds`). */
export class PayoutHeldError extends Error {
	constructor(options?: { cause?: unknown }) {
		super('payout_held', options);
		this.name = 'PayoutHeldError';
	}
}

/** Gateway payouts and courier COD remittances (accounts brief Q10). */
export interface SettlementRepository {
	/**
	 * Saves a payout with the references it holds (core `payoutHolds`), each kept by one payout only. Refused with
	 * `PayoutHeldError` when a payout already holds one, so two imports of one file at once make one payout.
	 */
	insert(settlement: Settlement, context?: TransactionContext): Promise<void>;
	get(id: string): Promise<Settlement | null>;
	/**
	 * A page of one kind's payouts in the period (only those that differ, for `show: 'differences'`), and the counts.
	 * Revision 11 (K8): with `query.locationId`, only that store's payouts and those matched to `machineIds`.
	 */
	list(
		query: SettlementListQuery,
		machineIds?: readonly string[],
	): Promise<{
		items: Settlement[];
		total: number;
		counts: Record<SettlementKind, number>;
		/** Revision 8 (E4): the kind's payouts in the period that differ from what was expected. */
		differences: number;
	}>;
	/** The payouts that hold any of these references (core `payoutHolds`), each with the holds it was found by. */
	payoutsHolding(
		holds: readonly string[],
		context?: TransactionContext,
	): Promise<{ id: string; provider: string; date: string; holds: string[] }[]>;
	/** Which of these order payments some payout has paid. */
	settledPaymentIds(paymentIds: readonly string[]): Promise<Set<string>>;
	/**
	 * Brief "Refunds, fees and draft entries" F1: which of these refunds (refund voucher or credit note ids) a payout's
	 * refund row took already.
	 */
	refundDocumentsTaken(documentIds: readonly string[]): Promise<Set<string>>;
	/** Brief 26 revision 8 (E3): the payout that paid each of these payments, for those a payout has paid. */
	payoutsOf(paymentIds: readonly string[]): Promise<
		{
			paymentId: string;
			payoutReference: string;
			date: string;
			bankAccountId: string;
			/** The payout's books entry, which its bank line is matched to. */
			voucherId: string | null;
		}[]
	>;
	/** Revision 10, H8: providers' monthly fee invoices, a month's (or all), newest first. */
	feeInvoices(month?: string): Promise<FeeInvoice[]>;
	feeInvoice(id: string): Promise<FeeInvoice | null>;
	/** Refused with `fee_invoice_month_taken` when the provider's month has one already. */
	insertFeeInvoice(invoice: FeeInvoice): Promise<void>;
	saveFeeInvoice(invoice: FeeInvoice, context?: TransactionContext): Promise<void>;
	/**
	 * NB-01: saves a fee invoice whose match was undone, only while it is still matched on the run read (`run`). False
	 * when someone undid it first: nothing is changed then.
	 */
	unmatchFeeInvoice(invoice: FeeInvoice, run: number, context?: TransactionContext): Promise<boolean>;
}
