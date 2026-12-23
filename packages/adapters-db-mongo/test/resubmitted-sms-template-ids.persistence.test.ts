import mongoose from 'mongoose';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { TEST_DATABASE_NAME } from '../src/config';
import { connectMongo, disconnectMongo } from '../src/connection';
import { REGISTERED_MESSAGES, splitMessageTemplatesByChannel } from '../src/migrations/message-templates-per-channel';
import { RESUBMITTED_SMS, replaceResubmittedSmsTemplateIds } from '../src/migrations/resubmitted-sms-template-ids';
import { NotificationTemplateModel } from '../src/models/index';
import { hasMongoEnv, insertRaw } from './mongo-test-env';

/**
 * Migration 0041 writes the real message keys, so the suite runs in a database of its own, dropped at the start and the
 * end, never beside another suite's rows.
 *
 *   node scripts/secrets/test-login.mjs run saha_textile_test -- pnpm --filter @saha-textile/adapters-db-mongo exec vitest run test/resubmitted-sms-template-ids.persistence.test.ts
 */
const base = process.env.MONGODB_DB_NAME ?? '';
const ownDatabase = TEST_DATABASE_NAME.test(base);
if (ownDatabase) process.env.MONGODB_DB_NAME = `${base}_sms_resubmitted`;

const AT = new Date('2026-12-23T00:00:00.000Z');
const NOW = new Date('2026-12-23T07:00:00.000Z');

type Row = { dltTemplateId: string | null; status: string; msg91SmsTemplateId: string | null; updatedAt: Date };

const row = async (key: string, channel = 'sms') =>
	(await NotificationTemplateModel.collection.findOne({ key, channel })) as unknown as Row | null;

/** One of the five re-submitted SMS, by its message key. */
const resubmitted = (key: string) => {
	const found = RESUBMITTED_SMS.find((sms) => sms.key === key);
	if (!found) throw new Error(`${key} is not a re-submitted SMS`);
	return found;
};

const smsRow = (key: string, dltTemplateId: string | null, extra: Record<string, unknown> = {}) =>
	insertRaw(NotificationTemplateModel, {
		_id: `tpl_${key}_sms`,
		key,
		channel: 'sms',
		category: 'transactional',
		name: key,
		dltHeaderId: 'SAHAT',
		dltTemplateId,
		msg91SmsTemplateId: null,
		status: 'pending_approval',
		updatedAt: AT,
		...extra,
	});

/**
 * Migration 0041 against the replica set: an SMS row of the five re-submitted messages that still holds its rejected DLT
 * template ID takes the new one; a row staff changed, another message's row, an email row and a missing row stay as they
 * are; a second run changes nothing; and a new database, where 0031 writes the new IDs, is left alone.
 */
describe.skipIf(!hasMongoEnv() || !ownDatabase)('re-submitted SMS template IDs (rs0)', () => {
	beforeAll(async () => {
		await connectMongo({ autoIndex: false });
		await mongoose.connection.db?.dropDatabase();
		await NotificationTemplateModel.syncIndexes();
	}, 120_000);

	beforeEach(async () => {
		await NotificationTemplateModel.collection.deleteMany({});
	});

	afterAll(async () => {
		await mongoose.connection.db?.dropDatabase();
		await disconnectMongo();
	}, 120_000);

	it('gives each SMS row still holding its rejected ID the re-submitted one, once', async () => {
		for (const sms of RESUBMITTED_SMS) await smsRow(sms.key, sms.rejected);

		expect(await replaceResubmittedSmsTemplateIds(() => NOW)).toBe(
			'gave gift_card_received, gift_card_reminder, product_question_answered, back_in_stock, customer_activation the re-submitted DLT template ID',
		);
		for (const sms of RESUBMITTED_SMS)
			expect(await row(sms.key)).toMatchObject({
				dltTemplateId: sms.resubmitted,
				status: 'pending_approval',
				msg91SmsTemplateId: null,
				updatedAt: NOW,
			});

		expect(await replaceResubmittedSmsTemplateIds()).toBe('no SMS row holds a rejected DLT template ID');
		for (const sms of RESUBMITTED_SMS) expect(await row(sms.key)).toMatchObject({ updatedAt: NOW });
	});

	it('leaves an ID staff set, another message’s rejected ID, an email row and a missing row alone', async () => {
		const received = resubmitted('gift_card_received');
		const reminder = resubmitted('gift_card_reminder');
		const question = resubmitted('product_question_answered');
		await smsRow(received.key, '1777179899999999999', {
			status: 'approved',
			msg91SmsTemplateId: 'chosen_by_staff',
		});
		await smsRow(reminder.key, received.rejected);
		await insertRaw(NotificationTemplateModel, {
			_id: `tpl_${question.key}_email`,
			key: question.key,
			channel: 'email',
			category: 'transactional',
			name: question.key,
			dltTemplateId: question.rejected,
			emailTemplateId: `saha_textile_email_${question.key}`,
			status: 'approved',
			updatedAt: AT,
		});

		expect(await replaceResubmittedSmsTemplateIds(() => NOW)).toBe('no SMS row holds a rejected DLT template ID');
		expect(await row(received.key)).toMatchObject({
			dltTemplateId: '1777179899999999999',
			status: 'approved',
			msg91SmsTemplateId: 'chosen_by_staff',
			updatedAt: AT,
		});
		expect(await row(reminder.key)).toMatchObject({ dltTemplateId: received.rejected, updatedAt: AT });
		expect(await row(question.key, 'email')).toMatchObject({ dltTemplateId: question.rejected, updatedAt: AT });
		expect(await row(question.key)).toBeNull();
	});

	it('ends a new database where it ends an old one: 0031 writes the new IDs and 0041 changes nothing', async () => {
		for (const sms of RESUBMITTED_SMS)
			expect(REGISTERED_MESSAGES.find((message) => message.key === sms.key)?.sms?.dltTemplateId).toBe(
				sms.resubmitted,
			);

		await splitMessageTemplatesByChannel(() => AT);
		expect(await replaceResubmittedSmsTemplateIds(() => NOW)).toBe('no SMS row holds a rejected DLT template ID');
		for (const sms of RESUBMITTED_SMS)
			expect(await row(sms.key)).toMatchObject({ dltTemplateId: sms.resubmitted, updatedAt: AT });
	});
});
