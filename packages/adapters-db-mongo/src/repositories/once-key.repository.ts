import {
	type OnceAdded,
	OnceKeyBusyError,
	type OnceKeyOf,
	type OnceKeyRepository,
	type OnceKeyRow,
	OnceKeyTakenError,
	type TransactionContext,
} from '@saha-textile/core-domain';

import { OnceKeyModel, type OnceKeyDoc } from '../models/once-key.model';
import { sessionFrom } from '../transaction-manager';

const DUPLICATE_KEY = 11000;
/** Another step has written the same key and is not saved yet: MongoDB refuses at once and never waits for it. */
const WRITE_CONFLICT = 112;

/** Once-only keys in MongoDB (`onceKeys`). */
export class MongoOnceKeyRepository implements OnceKeyRepository {
	async find({ person, route, key }: OnceKeyOf): Promise<OnceKeyRow | null> {
		const doc = await OnceKeyModel.findOne({ person, route, key }).lean<OnceKeyDoc>().exec();
		if (!doc) return null;
		const { contents, added, savedAt } = doc;
		return {
			person,
			route,
			key,
			contents,
			added: added.map(({ id, number }) => ({ id, number })),
			savedAt: savedAt.toISOString(),
		};
	}

	/**
	 * Both refusals leave without the driver's own "run it again" mark, so a step that meets another one at work ends here
	 * instead of being repeated for minutes: how long to wait is the caller's to say.
	 */
	async keep(row: Omit<OnceKeyRow, 'added'>, context: TransactionContext): Promise<void> {
		try {
			await OnceKeyModel.create([{ ...row, added: [], savedAt: new Date(row.savedAt) }], {
				session: sessionFrom(context),
			});
		} catch (error) {
			const code = (error as { code?: number }).code;
			if (code === DUPLICATE_KEY) throw new OnceKeyTakenError();
			if (code === WRITE_CONFLICT) throw new OnceKeyBusyError();
			throw error;
		}
	}

	async made(
		{ person, route, key }: OnceKeyOf,
		added: readonly OnceAdded[],
		context: TransactionContext,
	): Promise<void> {
		await OnceKeyModel.updateOne(
			{ person, route, key },
			{ $set: { added: added.map(({ id, number }) => ({ id, number })) } },
			{ session: sessionFrom(context) },
		).exec();
	}

	async forget({ person, route, key }: OnceKeyOf, context: TransactionContext): Promise<void> {
		await OnceKeyModel.deleteOne({ person, route, key }, { session: sessionFrom(context) }).exec();
	}
}
