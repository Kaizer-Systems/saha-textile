import type { SiteSettingKey } from '@saha-textile/contracts';
import { StaleRevisionError, type TransactionContext } from '@saha-textile/core-domain';

import { SiteSettingModel } from '../models/index';
import { sessionFrom } from '../transaction-manager';

/**
 * Saves a settings record kept with the site settings over the revision it was read at, in the caller's transaction when
 * there is one. A save over a newer one is refused (`StaleRevisionError`), whichever copy of the API made it.
 */
export async function writeSetting<T extends { revision: number }>(
	key: SiteSettingKey,
	value: T,
	expectedRevision: number,
	context?: TransactionContext,
): Promise<T> {
	const next = { ...value, revision: expectedRevision + 1 };
	const session = sessionFrom(context);
	if (expectedRevision === 0) {
		// The first save, when the record may not exist yet, is one guarded write: it matches a record still at revision 0,
		// or one whose revision is missing or cannot be read, and inserts when there is none. A record someone saved a
		// moment ago no longer matches, and the insert this then tries is refused by its `_id`, so two first saves at
		// once save one.
		try {
			await SiteSettingModel.updateOne(
				{ _id: key, 'value.revision': { $not: { $gt: 0 } } },
				{ $set: { value: next } },
				{ upsert: true, session },
			).exec();
		} catch (error) {
			if ((error as { code?: number }).code !== 11000) throw error;
			throw new StaleRevisionError('setting', key);
		}
		return next;
	}
	const result = await SiteSettingModel.updateOne(
		{ _id: key, 'value.revision': expectedRevision },
		{ $set: { value: next } },
		{ session },
	).exec();
	if (result.matchedCount === 0) throw new StaleRevisionError('setting', key);
	return next;
}
