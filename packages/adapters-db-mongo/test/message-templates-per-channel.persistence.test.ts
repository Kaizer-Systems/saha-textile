import mongoose from 'mongoose';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { TEST_DATABASE_NAME } from '../src/config';
import { connectMongo, disconnectMongo } from '../src/connection';
import { splitMessageTemplatesByChannel } from '../src/migrations/message-templates-per-channel';
import { NotificationTemplateModel } from '../src/models/index';
import { MongoNotificationTemplateRepository } from '../src/repositories/index';
import { hasMongoEnv, insertRaw } from './mongo-test-env';

/**
 * Migration 0031 and the template store on the real replica set (templates brief question f): one row per message
 * and channel. The migration writes the real message keys, so it runs in a database of its own, dropped at the start
 * and the end, never beside another suite's rows.
 *
 *   node scripts/secrets/test-login.mjs run saha_textile_test -- pnpm --filter @saha-textile/adapters-db-mongo exec vitest run test/message-templates-per-channel.persistence.test.ts
 */
const base = process.env.MONGODB_DB_NAME ?? '';
const ownDatabase = TEST_DATABASE_NAME.test(base);
if (ownDatabase) process.env.MONGODB_DB_NAME = `${base}_msg_channels`;

const AT = new Date('2026-12-23T00:00:00.000Z');
const LATER = new Date('2026-12-24T00:00:00.000Z');

type Row = {
	_id: string;
	key: string;
	channel: string;
	category: string;
	name: string;
	status: string;
	dltHeaderId: string | null;
	dltTemplateId: string | null;
	msg91SmsTemplateId: string | null;
	emailTemplateId: string | null;
	whatsappTemplateId: string | null;
	updatedAt: Date;
};

const rows = () => NotificationTemplateModel.collection.find({}).toArray() as unknown as Promise<Row[]>;
const row = async (key: string, channel: string) =>
	(await NotificationTemplateModel.collection.findOne({ key, channel })) as unknown as Row | null;
const indexNames = async () => (await NotificationTemplateModel.collection.indexes()).map((index) => index.name);
const count = (all: Row[], channel: string, status?: string) =>
	all.filter((r) => r.channel === channel && (status === undefined || r.status === status)).length;

describe.skipIf(!hasMongoEnv() || !ownDatabase)('message templates per channel (integration, rs0)', () => {
	beforeAll(async () => {
		await connectMongo({ autoIndex: false });
		await mongoose.connection.db?.dropDatabase();
	}, 120_000);

	afterAll(async () => {
		await mongoose.connection.db?.dropDatabase();
		await disconnectMongo();
	}, 120_000);

	it('on a new database: the message and channel index, and every registered row', async () => {
		expect(await splitMessageTemplatesByChannel(() => AT)).toBe(
			'index on message and channel in place; added 31 email rows and 26 SMS rows; filled 0 empty IDs; moved 0 MSG91 SMS template IDs; renamed 0 rows',
		);
		expect(await indexNames()).toEqual(['_id_', 'key_1_channel_1']);
		const all = await rows();
		expect([count(all, 'email', 'approved'), count(all, 'email', 'pending_approval')]).toEqual([28, 3]);
		expect([count(all, 'sms', 'approved'), count(all, 'sms', 'pending_approval')]).toEqual([1, 25]);
		expect(await row('contact_change_requested', 'sms')).toMatchObject({
			_id: 'tpl_contact_change_requested_sms',
			name: 'Contact change warning',
			status: 'approved',
			dltHeaderId: 'SAHAT',
			dltTemplateId: '1777179604061255868',
			msg91SmsTemplateId: '6b2a490febc674636b0e7e53',
			emailTemplateId: null,
			whatsappTemplateId: null,
			createdAt: AT,
			updatedAt: AT,
		});
		// A DLT-approved SMS not yet in MSG91 waits, with nothing to send by.
		expect(await row('otp_login', 'sms')).toMatchObject({
			status: 'pending_approval',
			dltTemplateId: '1777179795237915356',
			msg91SmsTemplateId: null,
		});
		expect(await row('sale_announcement', 'email')).toMatchObject({
			category: 'marketing',
			status: 'pending_approval',
			emailTemplateId: 'saha_textile_email_shop_event_announcement',
		});
		expect(await row('order_shipped_part', 'email')).toMatchObject({
			emailTemplateId: 'saha_textile_email_order_shipped',
		});
		expect(await row('verify_email', 'sms')).toBeNull();
	});

	it('on an older database: swaps the index, moves a typed MSG91 ID, fills only empty IDs, keeps what staff set', async () => {
		await NotificationTemplateModel.collection.drop();
		await NotificationTemplateModel.collection.createIndex({ key: 1 }, { unique: true, name: 'key_1' });
		const old = (doc: Record<string, unknown>) =>
			insertRaw(NotificationTemplateModel, {
				category: 'transactional',
				dltHeaderId: null,
				dltTemplateId: null,
				whatsappTemplateId: null,
				status: 'approved',
				createdAt: AT,
				updatedAt: AT,
				...doc,
			});
		await old({
			_id: 'tpl_back_in_stock',
			key: 'back_in_stock',
			channel: 'email',
			name: 'Back in stock',
			emailTemplateId: 'saha_textile_email_back_in_stock',
		});
		await old({
			_id: 'tpl_product_question_answered',
			key: 'product_question_answered',
			channel: 'email',
			name: 'Product question answered',
		});
		// Typed into the old "MSG91 Flow ID (SMS)" field, on the one row the key could have.
		await old({
			_id: 'tpl_order_shipped',
			key: 'order_shipped',
			channel: 'sms',
			name: 'Shipped by text',
			status: 'draft',
			dltTemplateId: 'flow_64a1',
		});
		// All digits: a DLT template ID, left where it is.
		await old({
			_id: 'tpl_staff_text',
			key: 'staff_text',
			channel: 'sms',
			name: 'Staff text',
			dltTemplateId: '1707000000000000001',
		});

		expect(await splitMessageTemplatesByChannel(() => LATER)).toBe(
			'replaced the key-only unique index with message and channel; added 29 email rows and 25 SMS rows; filled 3 empty IDs; moved 1 MSG91 SMS template ID; renamed 1 row',
		);
		expect(await indexNames()).toEqual(['_id_', 'key_1_channel_1']);
		expect(await row('order_shipped', 'sms')).toMatchObject({
			_id: 'tpl_order_shipped',
			name: 'Shipped by text',
			status: 'draft',
			dltHeaderId: 'SAHAT',
			dltTemplateId: '1777179795511148022',
			msg91SmsTemplateId: 'flow_64a1',
			updatedAt: LATER,
		});
		expect(await row('order_shipped', 'email')).toMatchObject({ _id: 'tpl_order_shipped_email', updatedAt: LATER });
		expect(await row('staff_text', 'sms')).toMatchObject({ dltTemplateId: '1707000000000000001', updatedAt: AT });
		expect(await row('product_question_answered', 'email')).toMatchObject({
			name: 'Question answered',
			emailTemplateId: 'saha_textile_email_product_question_answered',
		});
		expect(await row('back_in_stock', 'email')).toMatchObject({ name: 'Back in stock', updatedAt: AT });
		expect(await row('back_in_stock', 'sms')).toMatchObject({
			_id: 'tpl_back_in_stock_sms',
			status: 'pending_approval',
		});
	});

	it('a second run changes nothing', async () => {
		const before = await rows();
		expect(await splitMessageTemplatesByChannel()).toBe(
			'index on message and channel in place; added 0 email rows and 0 SMS rows; filled 0 empty IDs; moved 0 MSG91 SMS template IDs; renamed 0 rows',
		);
		expect(await rows()).toEqual(before);
	});

	it('stops on an index read that fails for another reason', async () => {
		const spy = vi
			.spyOn(NotificationTemplateModel.collection, 'indexes')
			.mockRejectedValueOnce(Object.assign(new Error('not allowed'), { code: 13 }));
		await expect(splitMessageTemplatesByChannel()).rejects.toThrow('not allowed');
		spy.mockRestore();
	});

	it('the store keeps one row per message and channel, even when two saves race', async () => {
		const repo = new MongoNotificationTemplateRepository();
		const template = (id: string, channel: 'email' | 'sms', extra: Record<string, unknown> = {}) =>
			({
				id,
				key: 'race_message',
				channel,
				category: 'transactional',
				name: 'Race',
				dltHeaderId: null,
				dltTemplateId: null,
				msg91SmsTemplateId: null,
				whatsappTemplateId: null,
				emailTemplateId: null,
				status: 'draft',
				...extra,
			}) as never;
		const saved = await Promise.all([
			repo.upsert(template('tpl_race_a', 'email')),
			repo.upsert(template('tpl_race_b', 'email', { status: 'approved' })),
			repo.upsert(template('tpl_race_sms', 'sms', { msg91SmsTemplateId: 'm1' })),
		]);
		expect(new Set(saved.slice(0, 2).map((t) => t.id)).size).toBe(1);
		expect(
			(await rows())
				.filter((r) => r.key === 'race_message')
				.map((r) => r.channel)
				.sort(),
		).toEqual(['email', 'sms']);
		expect(await repo.findByKey('race_message', 'sms')).toMatchObject({
			id: 'tpl_race_sms',
			msg91SmsTemplateId: 'm1',
		});
		// A later save of a stored row keeps the row's own id and returns the row as stored.
		const again = await repo.upsert(template('tpl_other', 'sms', { status: 'approved' }));
		expect(again).toMatchObject({ id: 'tpl_race_sms', status: 'approved', msg91SmsTemplateId: null });
		await expect(
			insertRaw(NotificationTemplateModel, { _id: 'tpl_dup', key: 'race_message', channel: 'sms' }),
		).rejects.toThrow(/duplicate key/);
	});

	it('writes only the changes named on a stored row, and adds a message’s missing row as a draft', async () => {
		const repo = new MongoNotificationTemplateRepository();
		const row = { id: 'tpl_part_a', key: 'part_message', channel: 'sms' as const };
		const named = { category: 'transactional' as const, name: 'Part' };
		expect(await repo.saveChanges(row, { ...named, dltTemplateId: '17' })).toMatchObject({
			...row,
			...named,
			dltTemplateId: '17',
			dltHeaderId: null,
			msg91SmsTemplateId: null,
			whatsappTemplateId: null,
			emailTemplateId: null,
			status: 'draft',
		});
		await repo.saveChanges(
			{ ...row, id: 'tpl_part_b' },
			{ ...named, msg91SmsTemplateId: 'm1', status: 'approved' },
		);
		expect(await repo.saveChanges({ ...row, id: 'tpl_part_c' }, { ...named, name: 'Part 2' })).toMatchObject({
			id: 'tpl_part_a',
			name: 'Part 2',
			dltTemplateId: '17',
			msg91SmsTemplateId: 'm1',
			status: 'approved',
		});
	});

	it('finds in a transaction what the transaction itself wrote', async () => {
		const repo = new MongoNotificationTemplateRepository();
		const row = { id: 'tpl_seen', key: 'seen_message', channel: 'email' as const };
		const session = await mongoose.startSession();
		try {
			await session.withTransaction(async () => {
				await repo.saveChanges(row, { category: 'transactional', name: 'Seen' }, { session });
				expect(await repo.findByKey('seen_message', 'email', { session })).toMatchObject(row);
				expect(await repo.findByKey('seen_message', 'email')).toBeNull();
			});
		} finally {
			await session.endSession();
		}
	});

	it('writes inside a transaction and leaves nothing when it aborts', async () => {
		const repo = new MongoNotificationTemplateRepository();
		const session = await mongoose.startSession();
		try {
			await session
				.withTransaction(async () => {
					await repo.upsert(
						{
							id: 'tpl_tx',
							key: 'tx_message',
							channel: 'email',
							category: 'transactional',
							name: 'Tx',
							dltHeaderId: null,
							dltTemplateId: null,
							msg91SmsTemplateId: null,
							whatsappTemplateId: null,
							emailTemplateId: 'saha_textile_email_tx',
							status: 'draft',
						},
						{ session },
					);
					throw new Error('abort');
				})
				.catch(() => undefined);
		} finally {
			await session.endSession();
		}
		expect(await repo.findByKey('tx_message', 'email')).toBeNull();
	});
});
