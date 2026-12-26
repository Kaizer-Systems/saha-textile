import { FEATURES_ON_AT_START, FeatureSwitches } from '@saha-textile/contracts';

import { GstRegistrationModel, FeatureSwitchesModel } from '../models/company.model';
import { OrderModel } from '../models/index';

/**
 * Migration 0059 (owner, 24 Dec 2026, to "Should a new database start with Tax invoices on?": "on."): a NEW database
 * starts with the switches of `FEATURES_ON_AT_START` (Tax invoices) on in Settings › Features, so a new shop can
 * invoice, pack and sell at the counter from its first order.
 *
 * A database is new when Settings › Features was never saved, no GST registration was added and no order exists.
 * Only then is the one Features record written, with those switches on. A database in use is never changed: one
 * that has Tax invoices off keeps it off, and its Worklist › Setup to finish row goes on asking an administrator
 * (nobody's invoices start without a person switching them on).
 *
 * Safe to run twice, and by two runners at once: the record is written only when it is missing (an insert on its one
 * id), so a second run finds it, and a database that was new on the first run is left as the first run made it.
 */
export async function startNewDatabaseWithFeaturesOn(): Promise<string> {
	const [saved, registration, order] = await Promise.all([
		FeatureSwitchesModel.exists({ _id: 'features' }).exec(),
		GstRegistrationModel.exists({}).exec(),
		OrderModel.exists({}).exec(),
	]);
	const names = FEATURES_ON_AT_START.join(', ');
	if (saved) return `Settings › Features is already saved here: left as it is (${names} not touched)`;
	if (registration || order)
		return `this database is in use (it has ${registration ? 'a GST registration' : 'orders'}) and Settings › Features was never saved: left as it is, and Worklist › Setup to finish asks for ${names}`;
	const { on, revision, updatedAt, updatedBy } = FeatureSwitches.parse({
		on: Object.fromEntries(FEATURES_ON_AT_START.map((key) => [key, true])),
	});
	const done = await FeatureSwitchesModel.updateOne(
		{ _id: 'features' },
		{ $setOnInsert: { on, revision, updatedAt, updatedBy } },
		{ upsert: true },
	)
		.exec()
		// Two runners inserting the one id at the same moment: the second finds it there.
		.catch((error: unknown) => {
			if ((error as { code?: number }).code === 11000) return { upsertedCount: 0 };
			throw error;
		});
	return done.upsertedCount
		? `a new database: Settings › Features starts with ${names} on`
		: `Settings › Features was saved meanwhile: left as it is (${names} not touched)`;
}
