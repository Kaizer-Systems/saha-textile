import type { Settlement, SettlementKind, SettlementListQuery } from '@saha-textile/contracts';

import type { TransactionContext } from './transaction-manager.port';

/** Gateway payouts and courier COD remittances (accounts brief Q10). */
export interface SettlementRepository {
	insert(settlement: Settlement, context?: TransactionContext): Promise<void>;
	get(id: string): Promise<Settlement | null>;
	/** A page of one kind's payouts in the period (only those that differ, for `show: 'differences'`), and the counts. */
	list(query: SettlementListQuery): Promise<{
		items: Settlement[];
		total: number;
		counts: Record<SettlementKind, number>;
		/** Revision 8 (E4): the kind's payouts in the period that differ from what was expected. */
		differences: number;
	}>;
	/** Which of these payout references of a provider are imported already. */
	payoutReferencesIn(kind: SettlementKind, provider: string, references: readonly string[]): Promise<Set<string>>;
	/** Which of these order payments some payout has paid. */
	settledPaymentIds(paymentIds: readonly string[]): Promise<Set<string>>;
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
}
