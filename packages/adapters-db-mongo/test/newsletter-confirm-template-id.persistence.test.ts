import mongoose from 'mongoose';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { TEST_DATABASE_NAME } from '../src/config';
import { connectMongo, disconnectMongo } from '../src/connection';
import { addNewsletterConfirmTemplate } from '../src/migrations/newsletter-confirm-template';
import { fillNewsletterConfirmTemplateId } from '../src/migrations/newsletter-confirm-template-id';
import { NotificationTemplateModel } from '../src/models/index';
import { MongoNotificationTemplateRepository } from '../src/repositories/index';
import { CATALOG_NOTIFICATION_TEMPLATES } from '../src/seed/notification-templates';
import { hasMongoEnv, insertRaw } from './mongo-test-env';

/**
 * Migration 0034 writes the message's real key, so the suite runs in a database of its own, dropped at the start and the
 * end, never beside another suite's rows.
 *
 *   node scripts/secrets/test-login.mjs run saha_textile_test -- pnpm --filter @saha-textile/adapters-db-mongo exec vitest run test/newsletter-confirm-template-id.persistence.test.ts
 */
const base = process.env.MONGODB_DB_NAME ?? '';
const ownDatabase = TEST_DATABASE_NAME.test(base);
if (ownDatabase) process.env.MONGODB_DB_NAME = `${base}_nl_confirm_id`;

const KEY = 'newsletter_confirm';
const ID = 'saha_textile_email_newsletter_confirm';
const NOW = new Date('2026-12-23T07:30:00.000Z');

type Row = { emailTemplateId?: string | null; status?: string; updatedAt?: Date };

/**
 * Migration 0034 against the replica set: the newsletter confirmation email row 0033 left as a draft with no MSG91 template
 * ID takes `saha_textile_email_newsletter_confirm` and "pending_approval"; an ID or status staff set stays, the SMS row is
 * never touched, a second run changes nothing, and a new database's first-run row ends the same.
 */
describe.skipIf(!hasMongoEnv() || !ownDatabase)('newsletter confirmation email template ID (rs0)', () => {
	const row = async (channel = 'email') =>
		NotificationTemplateModel.findOne({ key: KEY, channel }).lean<Row>().exec();
	const clear = () => NotificationTemplateModel.deleteMany({ key: KEY }).exec();

	beforeAll(async () => {
		await connectMongo({ autoIndex: false });
		await mongoose.connection.db?.dropDatabase();
		await NotificationTemplateModel.syncIndexes();
	}, 120_000);

	beforeEach(async () => {
		await clear();
	});

	afterAll(async () => {
		await mongoose.connection.db?.dropDatabase();
		await disconnectMongo();
	}, 120_000);

	it('gives 0033’s draft row its MSG91 template ID and the waiting status, once', async () => {
		await addNewsletterConfirmTemplate(() => new Date('2026-12-23T06:00:00.000Z'));
		await insertRaw(NotificationTemplateModel, {
			_id: 'tpl_newsletter_confirm_sms_it',
			key: KEY,
			channel: 'sms',
			category: 'transactional',
			name: 'Newsletter: confirm (SMS)',
			emailTemplateId: null,
			status: 'draft',
		});

		expect(await fillNewsletterConfirmTemplateId(() => NOW)).toBe(
			`gave the newsletter confirmation email its MSG91 template ID (${ID})`,
		);
		expect(await row()).toMatchObject({ emailTemplateId: ID, status: 'pending_approval', updatedAt: NOW });
		expect(await row('sms')).toMatchObject({ emailTemplateId: null, status: 'draft' });

		expect(await fillNewsletterConfirmTemplateId()).toBe(
			'no newsletter confirmation email row without an MSG91 template ID',
		);
		expect(await row()).toMatchObject({ emailTemplateId: ID, status: 'pending_approval', updatedAt: NOW });
	});

	it('fills an empty ID but keeps a status staff chose', async () => {
		await addNewsletterConfirmTemplate();
		await NotificationTemplateModel.updateOne(
			{ key: KEY, channel: 'email' },
			{ $set: { emailTemplateId: '', status: 'disabled' } },
		).exec();

		await fillNewsletterConfirmTemplateId(() => NOW);
		expect(await row()).toMatchObject({ emailTemplateId: ID, status: 'disabled' });
	});

	it('leaves an ID staff already entered, and does nothing when the row is not there', async () => {
		expect(await fillNewsletterConfirmTemplateId()).toBe(
			'no newsletter confirmation email row without an MSG91 template ID',
		);
		expect(await row()).toBeNull();

		await addNewsletterConfirmTemplate();
		await NotificationTemplateModel.updateOne(
			{ key: KEY, channel: 'email' },
			{ $set: { emailTemplateId: 'email_chosen_by_staff', status: 'approved' } },
		).exec();
		expect(await fillNewsletterConfirmTemplateId()).toMatch(/^no newsletter/);
		expect(await row()).toMatchObject({ emailTemplateId: 'email_chosen_by_staff', status: 'approved' });
	});

	it('ends a new database where it ends an old one: first-run setup’s row, then 0033 and 0034 change nothing', async () => {
		const seeded = CATALOG_NOTIFICATION_TEMPLATES.filter((template) => template.key === KEY);
		expect(seeded).toEqual([
			expect.objectContaining({ channel: 'email', emailTemplateId: ID, status: 'pending_approval' }),
		]);
		for (const template of seeded) await new MongoNotificationTemplateRepository().upsert(template);

		expect(await addNewsletterConfirmTemplate()).toMatch(/already there$/);
		expect(await fillNewsletterConfirmTemplateId()).toMatch(/^no newsletter/);
		expect(await row()).toMatchObject({ emailTemplateId: ID, status: 'pending_approval' });
	});
});
