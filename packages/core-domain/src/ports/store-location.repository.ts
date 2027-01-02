import type { StoreLocation } from '@saha-textile/contracts';

import type { TransactionContext } from './transaction-manager.port';

/** The shop's physical stores (`storeLocations`). Lists come in display order. */
export interface StoreLocationRepository {
	list(context?: TransactionContext): Promise<StoreLocation[]>;
	findById(id: string, context?: TransactionContext): Promise<StoreLocation | null>;
	save(store: StoreLocation, context?: TransactionContext): Promise<StoreLocation>;
	remove(id: string, context?: TransactionContext): Promise<void>;
	/** Writes `displayOrder` 0, 1, 2… in the order of `ids`. Ids not stored are ignored. */
	setOrder(ids: readonly string[], context?: TransactionContext): Promise<void>;
}
