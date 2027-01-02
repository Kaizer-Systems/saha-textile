import { SITE_SETTING_SCHEMAS, type SiteSettingKey, type SiteSettingValue } from '@saha-textile/contracts';
import type { SiteSettingsRepository, StoredSetting, TransactionContext } from '@saha-textile/core-domain';

import { SiteSettingModel, type SiteSettingDoc } from '../models/index';
import { sessionFrom } from '../transaction-manager';

/** A read or write joins a transaction only when the caller hands its context over (see `role.repository.ts`). */
const within = (context?: TransactionContext) => (context ? sessionFrom(context) : undefined);

/**
 * Typed settings store. Values are validated by their key's schema on the way IN and on the
 * way OUT, so a document edited by hand in Compass cannot hand a reader a shape it does not
 * understand — an unparseable value reads as unset and the caller's default applies.
 */
export class MongoSiteSettingsRepository implements SiteSettingsRepository {
	async get<K extends SiteSettingKey>(key: K, context?: TransactionContext): Promise<SiteSettingValue<K> | null> {
		return (await this.stored(key, context)).value;
	}

	async stored<K extends SiteSettingKey>(key: K, context?: TransactionContext): Promise<StoredSetting<K>> {
		const doc = await SiteSettingModel.findById(key)
			.session(within(context) ?? null)
			.lean<SiteSettingDoc>()
			.exec();
		if (!doc) return { value: null, updatedAt: null };
		const parsed = SITE_SETTING_SCHEMAS[key].safeParse(doc.value);
		return {
			value: parsed.success ? (parsed.data as SiteSettingValue<K>) : null,
			updatedAt: doc.updatedAt?.toISOString() ?? null,
		};
	}

	async set<K extends SiteSettingKey>(
		key: K,
		value: SiteSettingValue<K>,
		context?: TransactionContext,
	): Promise<void> {
		const parsed = SITE_SETTING_SCHEMAS[key].parse(value);
		// Only by the context given: a setting saved in the middle of somebody else's step stands whatever becomes of it.
		await SiteSettingModel.updateOne(
			{ _id: key },
			{ $set: { value: parsed } },
			{ upsert: true, session: within(context) },
		).exec();
	}
}
