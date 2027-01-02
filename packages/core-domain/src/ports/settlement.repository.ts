import type {
	FeeInvoice,
	PaymentGatewayId,
	Settlement,
	SettlementKind,
	SettlementListQuery,
} from '@saha-textile/contracts';

import type { PaidByPayout } from '../settlements/payout-paid';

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
	get(id: string, context?: TransactionContext): Promise<Settlement | null>;
	/** A-11: standing payouts with money still waiting in Suspense for its payments, oldest first. */
	waiting(): Promise<Settlement[]>;
	/**
	 * A-11: saves a payout whose waiting row was cleared, only while it stands with as much waiting as was read
	 * (`waitingPaise`). False when somebody cleared a row or undid it first: nothing is changed then.
	 */
	saveCleared(settlement: Settlement, waitingPaise: number, context: TransactionContext): Promise<boolean>;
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
	/** The day of the last standing payout of a gateway into a bank account; null when there is none. */
	lastPaidInto(gateway: PaymentGatewayId, bankAccountId: string): Promise<string | null>;
	/** Which of these order payments some standing payout has paid. */
	settledPaymentIds(paymentIds: readonly string[]): Promise<Set<string>>;
	/**
	 * C-13: what each standing payout paid of these order payments, oldest payout first, one entry for each of its rows:
	 * always read from the payouts, never from a figure kept on the payment. Joins the caller's transaction.
	 */
	paidOutOf(paymentIds: readonly string[], context?: TransactionContext): Promise<PaidByPayout[]>;
	/**
	 * C-13: marks a payout undone and lets go of the references it held, so its file can be imported again; only while it
	 * stands. False when somebody undid it first: nothing is changed then.
	 */
	markUndone(id: string, undone: NonNullable<Settlement['undone']>, context: TransactionContext): Promise<boolean>;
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
	insertFeeInvoice(invoice: FeeInvoice, context?: TransactionContext): Promise<void>;
	saveFeeInvoice(invoice: FeeInvoice, context?: TransactionContext): Promise<void>;
	/**
	 * NB-01: saves a fee invoice whose match was undone, only while it is still matched on the run read (`run`). False
	 * when someone undid it first: nothing is changed then.
	 */
	unmatchFeeInvoice(invoice: FeeInvoice, run: number, context?: TransactionContext): Promise<boolean>;
}
