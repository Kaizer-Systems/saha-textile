import type { GovCorrection, GovCorrectionListFilter } from '@saha-textile/contracts';

import type { TransactionContext } from './transaction-manager.port';

/** One page of the register and the count behind every chip, over the same search. */
export interface GovCorrectionPage {
	items: GovCorrection[];
	total: number;
	counts: Record<GovCorrectionListFilter, number>;
}

/**
 * Accounts › Government corrections (E7): the register. A save replaces only the copy that was read (its version);
 * every write takes the transaction of the posting it goes with.
 */
export interface GovCorrectionRepository {
	get(id: string, context?: TransactionContext): Promise<GovCorrection | null>;
	insert(correction: GovCorrection, context?: TransactionContext): Promise<void>;
	/** Refused with `gov_correction_changed` when the stored version is not `expectedVersion`. */
	save(correction: GovCorrection, expectedVersion: number, context?: TransactionContext): Promise<GovCorrection>;
	list(query: {
		filter: GovCorrectionListFilter;
		search: string;
		page: number;
		pageSize: number;
		/** Only corrections at these locations: absent or null is every location, an EMPTY list is nothing (IB-1). */
		locationIds?: readonly string[] | null;
	}): Promise<GovCorrectionPage>;
	/** Every correction with an appeal or an entry: what the statements read (contingent liabilities, prior periods). */
	forStatements(): Promise<GovCorrection[]>;
}
