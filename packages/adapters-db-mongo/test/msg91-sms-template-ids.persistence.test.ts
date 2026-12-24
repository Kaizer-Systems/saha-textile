import mongoose from 'mongoose';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { TEST_DATABASE_NAME } from '../src/config';
import { connectMongo, disconnectMongo } from '../src/connection';
import { REGISTERED_MESSAGES, splitMessageTemplatesByChannel } from '../src/migrations/message-templates-per-channel';
import { fillMsg91SmsTemplateIds, SMS_IN_MSG91 } from '../src/migrations/msg91-sms-template-ids';
import { NotificationTemplateModel } from '../src/models/index';
import { hasMongoEnv, insertRaw } from './mongo-test-env';

/**
 * Migration 0087 writes the real message keys, so the suite runs in a database of its own, dropped at the start and the
 * end, never beside another suite's rows.
 *
 *   node scripts/secrets/test-login.mjs run saha_textile_test -- pnpm --filter @saha-textile/adapters-db-mongo exec vitest run test/msg91-sms-template-ids.persistence.test.ts
 */
const base = process.env.MONGODB_DB_NAME ?? '';
const ownDatabase = TEST_DATABASE_NAME.test(base);
if (ownDatabase) process.env.MONGODB_DB_NAME = `${base}_sms_in_msg91`;

const AT = new Date('2026-12-23T00:00:00.000Z');
const NOW = new Date('2026-12-24T01:00:00.000Z');
const DONE = 'every SMS in MSG91 already has its template ID here';
const OFFERS = ['sale_announcement', 'new_launch_announcement'];

type Row = { dltTemplateId: string | null; status: string; msg91SmsTemplateId: string | null; updatedAt: Date };

const row = async (key: string, channel = 'sms') =>
	(await NotificationTemplateModel.collection.findOne({ key, channel })) as unknown as Row | null;

/** One SMS added to MSG91, by its message key. */
const inMsg91 = (key: string) => {
	const found = SMS_IN_MSG91.find((sms) => sms.key === key);
	if (!found) throw new Error(`${key} is not one of the SMS added to MSG91`);
	return found;
};

const smsRow = (key: string, extra: Record<string, unknown> = {}) =>
	insertRaw(NotificationTemplateModel, {
		_id: `tpl_${key}_sms`,
		key,
		channel: 'sms',
		category: 'transactional',
		name: key,
		dltHeaderId: 'SAHAT',
		dltTemplateId: inMsg91(key).dltTemplateId,
		msg91SmsTemplateId: null,
		status: 'pending_approval',
		updatedAt: AT,
		...extra,
	});

/**
 * Migration 0087 against the replica set: every SMS row waiting for its MSG91 template ID gets it and is approved once
 * MSG91 verified it, a row staff changed is left as they set it, and a second run changes nothing.
 */
describe.skipIf(!hasMongoEnv() || !ownDatabase)('MSG91 SMS template IDs (rs0)', () => {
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

	it('gives every waiting SMS its ID once, and leaves the offers waiting for MSG91’s check', async () => {
		await splitMessageTemplatesByChannel(() => AT);

		expect(await fillMsg91SmsTemplateIds(() => NOW)).toBe(
			`gave 20 SMS their MSG91 template ID: ${SMS_IN_MSG91.map((sms) => sms.key).join(', ')}`,
		);
		for (const sms of SMS_IN_MSG91)
			expect(await row(sms.key)).toMatchObject({
				dltTemplateId: sms.dltTemplateId,
				msg91SmsTemplateId: sms.msg91SmsTemplateId,
				status: OFFERS.includes(sms.key) ? 'pending_approval' : 'approved',
				updatedAt: NOW,
			});
		// The five the DLT portal rejected are not in MSG91, so they stay without an ID.
		const without = REGISTERED_MESSAGES.filter((message) => message.sms).map((message) => message.key);
		const left = [];
		for (const key of without) if (!(await row(key))?.msg91SmsTemplateId) left.push(key);
		expect(left.sort()).toEqual([
			'back_in_stock',
			'customer_activation',
			'gift_card_received',
			'gift_card_reminder',
			'product_question_answered',
		]);

		expect(await fillMsg91SmsTemplateIds()).toBe(DONE);
		expect(await row('otp_login')).toMatchObject({ updatedAt: NOW });
	});

	it('keeps an ID staff entered, another DLT template and a disabled status, and adds no row', async () => {
		await smsRow('order_shipped', { msg91SmsTemplateId: 'entered_by_staff' });
		await smsRow('order_delivered', { dltTemplateId: '1777179899999999999' });
		await smsRow('order_cancelled', { status: 'disabled' });
		await insertRaw(NotificationTemplateModel, {
			_id: 'tpl_tax_invoice_email',
			key: 'tax_invoice',
			channel: 'email',
			category: 'transactional',
			name: 'Tax invoice',
			dltTemplateId: inMsg91('tax_invoice').dltTemplateId,
			msg91SmsTemplateId: null,
			status: 'approved',
			updatedAt: AT,
		});

		expect(await fillMsg91SmsTemplateIds(() => NOW)).toBe('gave 1 SMS their MSG91 template ID: order_cancelled');
		expect(await row('order_shipped')).toMatchObject({ msg91SmsTemplateId: 'entered_by_staff', updatedAt: AT });
		expect(await row('order_delivered')).toMatchObject({ msg91SmsTemplateId: null, updatedAt: AT });
		expect(await row('order_cancelled')).toMatchObject({
			msg91SmsTemplateId: inMsg91('order_cancelled').msg91SmsTemplateId,
			status: 'disabled',
			updatedAt: NOW,
		});
		expect(await row('tax_invoice', 'email')).toMatchObject({ msg91SmsTemplateId: null, updatedAt: AT });
		expect(await row('tax_invoice')).toBeNull();
		expect(await NotificationTemplateModel.collection.countDocuments()).toBe(4);
	});

	it('carries the DLT template each message is registered with, and no ID twice', () => {
		for (const sms of SMS_IN_MSG91)
			expect(REGISTERED_MESSAGES.find((message) => message.key === sms.key)?.sms?.dltTemplateId).toBe(
				sms.dltTemplateId,
			);
		expect(new Set(SMS_IN_MSG91.map((sms) => sms.msg91SmsTemplateId)).size).toBe(20);
	});
});
