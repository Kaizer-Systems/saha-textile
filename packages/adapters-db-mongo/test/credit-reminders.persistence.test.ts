import type { InvoiceReminder } from '@saha-textile/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { raceAtOnce } from '../../../scripts/test-support/race.mjs';
import { connectMongo, disconnectMongo } from '../src/connection';
import { TaxInvoiceModel } from '../src/models/ledger.model';
import { MongoTaxInvoiceRepository } from '../src/repositories/ledger.repository';

import { hasMongoEnv, insertRaw, runPrefix } from './mongo-test-env';

/**
 * A payment reminder is claimed once (Order to Invoice brief, picture 18): of several API copies, or several presses of
 * "Send a reminder now", exactly one records the reminder on the invoice and so sends its email; a claim given back
 * can be taken again, once; a cancelled invoice gives none; and an invoice found settled leaves the round's list.
 * On a test database only:
 *   node scripts/secrets/test-login.mjs run saha_textile_it_s11 -- pnpm --filter @saha-textile/adapters-db-mongo exec vitest run test/credit-reminders.persistence.test.ts
 */
describe.skipIf(!hasMongoEnv())('payment reminders claimed once (integration, rs0)', () => {
	const scope = runPrefix('k');
	const id = (name: string) => `${scope}${name}`;
	const reminder = (key: string): InvoiceReminder => ({
		key,
		stage: 'due',
		on: '2027-01-21',
		at: '2027-01-21T05:00:00.000Z',
		by: null,
	});
	/** Each caller is its own repository: one API copy. */
	const copy = () => new MongoTaxInvoiceRepository();
	/** A whole tax invoice as the repository reads it back, on credit unless `over` says otherwise. */
	const invoice = (name: string, over: Record<string, unknown> = {}) => {
		const party = { name: 'Nandini Boutique', gstin: null, address: '', stateCode: '19' };
		return insertRaw(TaxInvoiceModel, {
			_id: id(name),
			number: `TI/${scope}/${name}`,
			date: '2026-12-22',
			gstRegistrationId: id('registration'),
			gstin: `${scope}gstin`,
			locationId: id('location'),
			orderId: id('order'),
			orderNumber: `ST-${name}`,
			shipmentId: null,
			seller: party,
			buyer: party,
			placeOfSupply: '19',
			interState: false,
			lines: [
				{
					lineId: 'line_1',
					sku: 'TANT-MAR-01',
					title: 'Maroon Handloom Tant Saree',
					hsn: '520852',
					quantity: 6,
					unit: 'PCS',
					unitPriceINR: 1_924.65,
					ratePercent: 5,
					taxableINR: 10_998,
					cgstINR: 274.95,
					sgstINR: 274.95,
					igstINR: 0,
					totalINR: 11_547.9,
				},
			],
			taxableINR: 10_998,
			cgstINR: 274.95,
			sgstINR: 274.95,
			igstINR: 0,
			roundOffINR: 0.1,
			totalINR: 11_548,
			status: 'issued',
			credit: { days: 30, dueOn: '2027-01-21' },
			createdAt: '2026-12-22T06:00:00.000Z',
			...over,
		});
	};
	const kept = async (name: string) =>
		((await TaxInvoiceModel.findById(id(name)).lean().exec()) as { reminders?: InvoiceReminder[] } | null)
			?.reminders ?? [];

	beforeAll(async () => {
		await connectMongo();
		await invoice('one');
		await invoice('two');
		await invoice('cancelled', { status: 'cancelled' });
		await invoice('later', { credit: { days: 60, dueOn: '2027-02-20' } });
		await invoice('paid', { credit: null });
	});
	afterAll(async () => {
		await TaxInvoiceModel.deleteMany({ _id: { $regex: `^${scope}` } });
		await disconnectMongo();
	});

	it('six copies claim the same reminder at once: one gets it, and the invoice keeps one', async () => {
		const runs = await raceAtOnce(6, () => copy().claimReminder(id('one'), reminder('due')));
		expect(runs.every((run) => run.ok)).toBe(true);
		expect(runs.filter((run) => run.ok && run.value === true)).toHaveLength(1);
		expect((await kept('one')).map((row) => row.key)).toEqual(['due']);
		// A later run of the same reminder is answered false too.
		expect(await copy().claimReminder(id('one'), reminder('due'))).toBe(false);
	});

	it('another reminder of the same invoice is claimed on its own, once', async () => {
		const runs = await raceAtOnce(4, () => copy().claimReminder(id('one'), reminder('overdue:0')));
		expect(runs.filter((run) => run.ok && run.value === true)).toHaveLength(1);
		expect((await kept('one')).map((row) => row.key)).toEqual(['due', 'overdue:0']);
	});

	it('a claim given back can be taken again, by one copy', async () => {
		expect(await copy().claimReminder(id('two'), reminder('before'))).toBe(true);
		await copy().releaseReminder(id('two'), 'before');
		expect(await kept('two')).toEqual([]);
		const runs = await raceAtOnce(4, () => copy().claimReminder(id('two'), reminder('before')));
		expect(runs.filter((run) => run.ok && run.value === true)).toHaveLength(1);
		expect(await kept('two')).toHaveLength(1);
	});

	it('a cancelled invoice gives no claim', async () => {
		expect(await copy().claimReminder(id('cancelled'), reminder('due'))).toBe(false);
		expect(await kept('cancelled')).toEqual([]);
	});

	it('the round lists issued invoices on credit due by a day, and one found settled leaves the list', async () => {
		const mine = async (dueBy: string) =>
			(await copy().listOnCredit({ dueBy, page: 1, pageSize: 500 }))
				.map((row) => row.id)
				.filter((rowId) => rowId.startsWith(scope))
				.sort();
		expect(await mine('2027-01-24')).toEqual([id('one'), id('two')].sort());
		expect(await mine('2027-03-01')).toEqual([id('later'), id('one'), id('two')].sort());
		expect(await mine('2027-01-20')).toEqual([]);
		await Promise.all([
			copy().markCreditSettled(id('two'), '2027-01-22'),
			copy().markCreditSettled(id('two'), '2027-01-23'),
		]);
		expect(await mine('2027-01-24')).toEqual([id('one')]);
		const two = (await TaxInvoiceModel.findById(id('two')).lean().exec()) as { credit?: { settledOn?: string } };
		expect(['2027-01-22', '2027-01-23']).toContain(two.credit?.settledOn);
		// An invoice that is not on credit is never marked.
		await copy().markCreditSettled(id('paid'), '2027-01-22');
		const paid = (await TaxInvoiceModel.findById(id('paid')).lean().exec()) as { credit?: unknown };
		expect(paid.credit ?? null).toBeNull();
	});
});
