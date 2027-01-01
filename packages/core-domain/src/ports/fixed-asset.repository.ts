import type { FixedAsset, RecurringEntry } from '@saha-textile/contracts';

import type { TransactionContext } from './transaction-manager.port';

/** Fixed assets (accounts brief R1–R4). */
export interface FixedAssetRepository {
	/**
	 * The register, by tag. An asset taken out of it (its bill cancelled, or entered by mistake) is left out unless
	 * asked for: nothing that counts or depreciates assets reads one.
	 */
	list(options?: { cancelled?: boolean }): Promise<FixedAsset[]>;
	get(id: string, context?: TransactionContext): Promise<FixedAsset | null>;
	/**
	 * The assets with a sale that carried GST under a registration, standing or taken back, by tag; one taken out of the
	 * register since is kept (its earlier sale is still in a filed return).
	 */
	soldUnder(gstRegistrationId: string): Promise<FixedAsset[]>;
	/** How many assets were ever added (the next tag is one more). */
	count(context?: TransactionContext): Promise<number>;
	/** Refused with `fixed_asset_tag_taken` when another asset has the tag. */
	insert(asset: FixedAsset, context?: TransactionContext): Promise<void>;
	/** Refused with `fixed_asset_changed` when someone saved since `expectedVersion`; stored one higher. */
	save(asset: FixedAsset, expectedVersion: number, context?: TransactionContext): Promise<FixedAsset>;
}

/** Rent and recurring entries (accounts brief R5). */
export interface RecurringEntryRepository {
	list(): Promise<RecurringEntry[]>;
	get(id: string, context?: TransactionContext): Promise<RecurringEntry | null>;
	insert(entry: RecurringEntry, context?: TransactionContext): Promise<void>;
	/** Refused with `recurring_entry_changed` when someone saved since `expectedVersion`; stored one higher. */
	save(entry: RecurringEntry, expectedVersion: number, context?: TransactionContext): Promise<RecurringEntry>;
	remove(id: string, context?: TransactionContext): Promise<boolean>;
}
