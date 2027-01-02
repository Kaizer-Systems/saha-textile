import type { SiteSettingKey, SiteSettingValue } from '@saha-textile/contracts';

import type { TransactionContext } from './transaction-manager.port';

/** A setting with the moment it was last saved: the copy a form names. Both null before the first save. */
export interface StoredSetting<K extends SiteSettingKey> {
	value: SiteSettingValue<K> | null;
	updatedAt: string | null;
}

/** Typed site settings (`siteSettings`): one document per key, validated by the key's schema. */
export interface SiteSettingsRepository {
	/** The stored value, or null when the key has never been written; read in the caller's step when it passes one. */
	get<K extends SiteSettingKey>(key: K, context?: TransactionContext): Promise<SiteSettingValue<K> | null>;
	/** The value as `get` reads it, and when it was last saved, in one reading. */
	stored<K extends SiteSettingKey>(key: K, context?: TransactionContext): Promise<StoredSetting<K>>;
	/** Joins a transaction only by the context given. */
	set<K extends SiteSettingKey>(key: K, value: SiteSettingValue<K>, context?: TransactionContext): Promise<void>;
}
