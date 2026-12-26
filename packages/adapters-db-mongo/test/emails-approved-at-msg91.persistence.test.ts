import mongoose from 'mongoose';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { TEST_DATABASE_NAME } from '../src/config';
import { connectMongo, disconnectMongo } from '../src/connection';
import { approveEmailsMsg91Approved, EMAILS_APPROVED_AT_MSG91 } from '../src/migrations/emails-approved-at-msg91';
import { splitMessageTemplatesByChannel } from '../src/migrations/message-templates-per-channel';
import { NotificationTemplateModel } from '../src/models/index';
import { CATALOG_NOTIFICATION_TEMPLATES } from '../src/seed/notification-templates';
import { hasMongoEnv, insertRaw } from './mongo-test-env';

/**
 * Migration 0094 writes the real message keys, so the suite runs in a database of its own, dropped at the start and the
 * end, never beside another suite's rows.
 *
 *   node scripts/secrets/test-login.mjs run saha_textile_test -- pnpm --filter @saha-textile/adapters-db-mongo exec vitest run test/emails-approved-at-msg91.persistence.test.ts
 */
const base = process.env.MONGODB_DB_NAME ?? '';
const ownDatabase = TEST_DATABASE_NAME.test(base);
if (ownDatabase) process.env.MONGODB_DB_NAME = `${base}_emails_approved`;

const AT = new Date('2026-12-23T00:00:00.000Z');
const NOW = new Date('2026-12-24T01:00:00.000Z');
const DONE = 'no email approved at MSG91 is still waiting here';

type Row = { status: string; emailTemplateId: string | null; updatedAt: Date };

const row = async (key: string, channel = 'email') =>
	(await NotificationTemplateModel.collection.findOne({ key, channel })) as unknown as Row | null;

const emailRow = (key: string, extra: Record<string, unknown> = {}) =>
	insertRaw(NotificationTemplateModel, {
		_id: `tpl_${key}_email`,
		key,
		channel: 'email',
		category: 'marketing',
		name: key,
		emailTemplateId: EMAILS_APPROVED_AT_MSG91.find((email) => email.key === key)?.emailTemplateId,
		status: 'pending_approval',
		updatedAt: AT,
		...extra,
	});

/**
 * Migration 0094 against the replica set: the four email rows waiting on a template MSG91 has approved become approved, a
 * row staff changed is left as they set it, and a second run changes nothing.
 */
describe.skipIf(!hasMongoEnv() || !ownDatabase)('emails approved at MSG91 (rs0)', () => {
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

	it('approves the four waiting emails once, and leaves their SMS rows waiting', async () => {
		await splitMessageTemplatesByChannel(() => AT);
		await emailRow('newsletter_confirm');

		expect(await approveEmailsMsg91Approved(() => NOW)).toBe(
			'approved 4 emails MSG91 has approved: newsletter_confirm, newsletter_issue, sale_announcement, new_launch_announcement',
		);
		for (const { key, emailTemplateId } of EMAILS_APPROVED_AT_MSG91)
			expect(await row(key)).toMatchObject({ emailTemplateId, status: 'approved', updatedAt: NOW });
		expect(await row('sale_announcement', 'sms')).toMatchObject({ status: 'pending_approval', updatedAt: AT });
		expect(await row('new_launch_announcement', 'sms')).toMatchObject({
			status: 'pending_approval',
			updatedAt: AT,
		});

		expect(await approveEmailsMsg91Approved()).toBe(DONE);
		expect(await row('newsletter_issue')).toMatchObject({ updatedAt: NOW });
	});

	it('keeps a disabled row and another template, and adds no row', async () => {
		await emailRow('newsletter_issue', { status: 'disabled' });
		await emailRow('sale_announcement', { emailTemplateId: 'entered_by_staff' });

		expect(await approveEmailsMsg91Approved(() => NOW)).toBe(DONE);
		expect(await row('newsletter_issue')).toMatchObject({ status: 'disabled', updatedAt: AT });
		expect(await row('sale_announcement')).toMatchObject({ status: 'pending_approval', updatedAt: AT });
		expect(await NotificationTemplateModel.collection.countDocuments()).toBe(2);
	});

	it('names the template first-run setup gives the newsletter confirmation', () => {
		expect(CATALOG_NOTIFICATION_TEMPLATES).toContainEqual(
			expect.objectContaining({ ...EMAILS_APPROVED_AT_MSG91[0], channel: 'email' }),
		);
	});
});
