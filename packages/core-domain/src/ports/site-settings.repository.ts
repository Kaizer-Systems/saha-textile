import type { SiteSettingKey, SiteSettingValue } from '@saha-textile/contracts';

import type { TransactionContext } from './transaction-manager.port';

/** Typed site settings (`siteSettings`): one document per key, validated by the key's schema. */
export interface SiteSettingsRepository {
	/** The stored value, or null when the key has never been written; read in the caller's step when it passes one. */
	get<K extends SiteSettingKey>(key: K, context?: TransactionContext): Promise<SiteSettingValue<K> | null>;
	/** Joins a transaction only by the context given. */
	set<K extends SiteSettingKey>(key: K, value: SiteSettingValue<K>, context?: TransactionContext): Promise<void>;
}
