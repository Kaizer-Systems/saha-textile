import { COMMUNICATION_USES } from '@saha-textile/contracts';
import { CommunicationSendGate } from '@saha-textile/core-domain';
import mongoose from 'mongoose';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { TEST_DATABASE_NAME } from '../src/config';
import { connectMongo, disconnectMongo } from '../src/connection';
import { approveInvoiceEmails } from '../src/migrations/invoice-emails-approved';
import { CommunicationSwitchModel, NotificationTemplateModel } from '../src/models/index';
import { DATA_MIGRATIONS } from '../src/release/data-migrations';
import { MongoCommunicationSwitchRepository } from '../src/repositories/communication-switch.repository';
import { seedFirstRun } from '../src/seed/first-run';
import { hasMongoEnv, insertRaw } from './mongo-test-env';

/**
 * Release step 0131 against the replica set. It works on the real message keys, so the suite runs in a database of its
 * own, dropped at the start and the end, never beside another suite's rows.
 *
 *   node scripts/secrets/test-login.mjs run saha_textile_test -- pnpm --filter @saha-textile/adapters-db-mongo exec vitest run test/invoice-emails-approved.persistence.test.ts
 */
const base = process.env.MONGODB_DB_NAME ?? '';
const ownDatabase = TEST_DATABASE_NAME.test(base);
if (ownDatabase) process.env.MONGODB_DB_NAME = `${base}_invoice_emails`;

const AT = new Date('2026-12-24T00:30:00.000Z');
const NOW = new Date('2026-12-25T04:00:00.000Z');
const APPROVED = 'approved the payment reminder email, as it is at MSG91';
const NOT_WAITING = 'no payment reminder email is waiting for approval here';
const BOTH_ON = 'Tax invoice and Payment reminder are on by email in Settings › Communications';

type Row = { status: string; emailTemplateId: string | null; updatedAt: Date };

describe.skipIf(!hasMongoEnv() || !ownDatabase)('release step 0131: both invoice emails on (rs0)', () => {
	const switches = new MongoCommunicationSwitchRepository();
	const row = async (key: string) =>
		(await NotificationTemplateModel.collection.findOne({ key, channel: 'email' })) as unknown as Row | null;
	/** What every sender asks before one of the two emails leaves. */
	const mayGo = async () => {
		const gate = new CommunicationSendGate(COMMUNICATION_USES, switches);
		return [await gate.allows('tax_invoice', 'email'), await gate.allows('payment_reminder', 'email')];
	};
	/** A release's own run of the steps that write message rows, in the listed order, up to 0131 or with it. */
	const release = async (last: string) => {
		const steps = ['0031', '0033', '0034', '0072', '0094', '0131'].filter((number) => number <= last);
		for (const step of DATA_MIGRATIONS) if (steps.includes(step.id.slice(0, 4))) await step.up();
	};
	/** The reminder's row as 0072 wrote it before the approval, with `extra` changed by staff. */
	const reminderRow = (extra: Record<string, unknown> = {}) =>
		insertRaw(NotificationTemplateModel, {
			_id: 'tpl_payment_reminder_email',
			key: 'payment_reminder',
			channel: 'email',
			category: 'transactional',
			name: 'Payment reminder',
			emailTemplateId: 'saha_textile_email_payment_reminder',
			status: 'pending_approval',
			updatedAt: AT,
			...extra,
		});

	beforeAll(async () => {
		await connectMongo({ autoIndex: false });
		await mongoose.connection.db?.dropDatabase();
		await NotificationTemplateModel.syncIndexes();
	}, 120_000);

	beforeEach(async () => {
		await NotificationTemplateModel.collection.deleteMany({});
		await CommunicationSwitchModel.collection.deleteMany({});
	});

	afterAll(async () => {
		await mongoose.connection.db?.dropDatabase();
		await disconnectMongo();
	}, 120_000);

	it('a database in use: the waiting reminder email is approved once, and both emails may go', async () => {
		await release('0094');
		expect(await row('payment_reminder')).toMatchObject({ status: 'pending_approval' });
		// The tax invoice's row was approved already, under the name its version 1.1 keeps.
		const invoice = await row('tax_invoice');
		expect(invoice).toMatchObject({ status: 'approved', emailTemplateId: 'saha_textile_email_tax_invoice' });

		expect(await approveInvoiceEmails(() => NOW)).toBe(`${APPROVED}; ${BOTH_ON}`);
		const after = {
			status: 'approved',
			emailTemplateId: 'saha_textile_email_payment_reminder',
			updatedAt: NOW,
		};
		expect(await row('payment_reminder')).toMatchObject(after);
		expect(await row('tax_invoice')).toEqual(invoice);
		expect(await mayGo()).toEqual([true, true]);
		// Nobody touched a switch, so none is stored.
		expect(await switches.list()).toEqual([]);

		expect(await approveInvoiceEmails()).toBe(`${NOT_WAITING}; ${BOTH_ON}`);
		expect(await row('payment_reminder')).toMatchObject(after);
	});

	it('two runners at once: one approves the row, the other finds it done', async () => {
		await reminderRow();
		const said = await Promise.all([approveInvoiceEmails(() => NOW), approveInvoiceEmails(() => NOW)]);
		expect([...said].sort()).toEqual([`${APPROVED}; ${BOTH_ON}`, `${NOT_WAITING}; ${BOTH_ON}`]);
		expect(await row('payment_reminder')).toMatchObject({ status: 'approved', updatedAt: NOW });
	});

	it('a new database ends the same: first-run setup, then every step that writes message rows', async () => {
		await seedFirstRun();
		await release('0131');
		for (const key of ['tax_invoice', 'payment_reminder'])
			expect(await row(key)).toMatchObject({
				status: 'approved',
				emailTemplateId: `saha_textile_email_${key}`,
			});
		expect(await NotificationTemplateModel.countDocuments({ key: 'payment_reminder' })).toBe(1);
		expect(await switches.list()).toEqual([]);
		expect(await mayGo()).toEqual([true, true]);
	});

	it('a switch a person changed stays as they left it, and one that is off is named', async () => {
		const byHand = (use: string, on: boolean) =>
			switches.save({ use, channel: 'email', on, updatedBy: 'adm_1', updatedAt: null });
		await reminderRow();
		await byHand('payment_reminder', false);
		await byHand('tax_invoice', true);
		const before = await switches.list();

		expect(await approveInvoiceEmails(() => NOW)).toBe(
			`${APPROVED}; left as a person switched it off in Settings › Communications: Payment reminder for an invoice on credit`,
		);
		expect(await switches.list()).toEqual(before);
		expect(await mayGo()).toEqual([true, false]);

		await byHand('tax_invoice', false);
		expect(await approveInvoiceEmails()).toBe(
			`${NOT_WAITING}; left as a person switched it off in Settings › Communications: Tax invoice, Payment reminder for an invoice on credit`,
		);
		expect(await mayGo()).toEqual([false, false]);
	});

	it('leaves a row staff disabled or gave another template, and adds none', async () => {
		await reminderRow({ status: 'disabled' });
		expect(await approveInvoiceEmails(() => NOW)).toContain(NOT_WAITING);
		expect(await row('payment_reminder')).toMatchObject({ status: 'disabled', updatedAt: AT });

		await NotificationTemplateModel.collection.deleteMany({});
		await reminderRow({ emailTemplateId: 'entered_by_staff' });
		expect(await approveInvoiceEmails(() => NOW)).toContain(NOT_WAITING);
		expect(await row('payment_reminder')).toMatchObject({ status: 'pending_approval', updatedAt: AT });

		await NotificationTemplateModel.collection.deleteMany({});
		expect(await approveInvoiceEmails(() => NOW)).toContain(NOT_WAITING);
		expect(await NotificationTemplateModel.countDocuments({})).toBe(0);
	});
});
