import { OrderSettings } from '@saha-textile/contracts';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { TEST_DATABASE_NAME } from '../src/config';
import { connectMongo, disconnectMongo } from '../src/connection';
import { followFirstSendForPaymentReminders } from '../src/migrations/payment-reminder-schedule';
import { NotificationTemplateModel, SiteSettingModel } from '../src/models/index';
import { MongoOrderSettingsRepository } from '../src/repositories/index';

import { hasMongoEnv } from './mongo-test-env';

/**
 * Release step 0072 run twice, and by two runners at once: order settings that hold the first reminder numbers take the
 * schedule's own shape once, keeping what staff set, and the payment reminder email has one row. It writes the real
 * setting and message keys, so it runs in a database of its own, where it writes its one settings record over again
 * and leaves its two records behind.
 *   node scripts/secrets/test-login.mjs run saha_textile_it_s11 -- pnpm --filter @saha-textile/adapters-db-mongo exec vitest run test/payment-reminder-schedule.persistence.test.ts
 */
const base = process.env.MONGODB_DB_NAME ?? '';
const ownDatabase = TEST_DATABASE_NAME.test(base);
if (ownDatabase) process.env.MONGODB_DB_NAME = `${base}_reminder_schedule`;

describe.skipIf(!hasMongoEnv() || !ownDatabase)('release step 0072: payment reminders (integration, rs0)', () => {
	const start = OrderSettings.parse({}).creditReminders;
	/** The one settings record, written whole, with these reminder numbers. */
	const save = (creditReminders: Record<string, unknown>) =>
		SiteSettingModel.replaceOne(
			{ _id: 'orders.settings' },
			{ value: { ...OrderSettings.parse({ paymentLinkDays: 5, revision: 4 }), creditReminders } },
			{ upsert: true },
		).exec();
	const stored = async () =>
		(
			await SiteSettingModel.findById('orders.settings')
				.lean<{ value: { creditReminders: unknown; paymentLinkDays: number; revision: number } }>()
				.exec()
		)?.value;
	const rows = () =>
		NotificationTemplateModel.find({ key: 'payment_reminder' }).lean<Record<string, unknown>[]>().exec();

	beforeAll(async () => {
		await connectMongo({ autoIndex: false });
		await NotificationTemplateModel.createIndexes();
	});
	afterAll(async () => {
		await disconnectMongo();
	});

	it('two runners at once, then a third run: the settings take the new shape once, and there is one row', async () => {
		await save({ daysBefore: 5, daysAfter: 7, repeatEveryDays: 7, sendFromHour: 10, sendUntilHour: 18 });
		const said = await Promise.all([followFirstSendForPaymentReminders(), followFirstSendForPaymentReminders()]);
		const after = { ...start, sendFromHour: 10, sendUntilHour: 18 };
		expect((await stored())?.creditReminders).toEqual(after);
		// What was there is said by the one runner that changed it, and nothing else of the settings moved.
		expect(said.filter((words) => words.includes('daysBefore 5, daysAfter 7, repeatEveryDays 7'))).toHaveLength(1);
		expect(await stored()).toMatchObject({ paymentLinkDays: 5, revision: 4 });
		expect((await new MongoOrderSettingsRepository().get()).creditReminders).toEqual(after);
		expect(await rows()).toHaveLength(1);
		// Staff change both afterwards: a third run leaves them as they are.
		await SiteSettingModel.updateOne(
			{ _id: 'orders.settings' },
			{ $set: { 'value.creditReminders.weeklyEveryDays': 10 } },
		).exec();
		await NotificationTemplateModel.updateOne({ key: 'payment_reminder' }, { $set: { status: 'approved' } }).exec();
		const third = await followFirstSendForPaymentReminders();
		expect(third).toContain('no order settings hold the first payment reminder numbers');
		expect(third).toContain('already there');
		expect((await stored())?.creditReminders).toEqual({ ...after, weeklyEveryDays: 10 });
		expect(await rows()).toMatchObject([
			{ channel: 'email', status: 'approved', emailTemplateId: 'saha_textile_email_payment_reminder' },
		]);
	});

	it('settings already in the new shape are left alone, and a record with both keeps the new numbers it has', async () => {
		await save({ ...start, beforeDueDays: [5], onDueDay: false });
		await followFirstSendForPaymentReminders();
		expect((await stored())?.creditReminders).toEqual({ ...start, beforeDueDays: [5], onDueDay: false });
		await save({ daysBefore: 3, weeklyEveryDays: 14, onDueDay: false });
		await followFirstSendForPaymentReminders();
		expect((await stored())?.creditReminders).toEqual({ ...start, weeklyEveryDays: 14, onDueDay: false });
	});

	it('a row another runner adds at the same moment is found there; any other database error stops the step', async () => {
		const write = vi.spyOn(NotificationTemplateModel.collection, 'updateOne');
		write.mockRejectedValueOnce(Object.assign(new Error('E11000 duplicate key'), { code: 11000 }));
		expect(await followFirstSendForPaymentReminders()).toContain('the payment reminder email row is already there');
		write.mockRejectedValueOnce(new Error('down'));
		await expect(followFirstSendForPaymentReminders()).rejects.toThrow('down');
		write.mockRestore();
	});
});
