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
	/** A message that went on `sentOn` (India day). */
	const reminder = (key: string, sentOn = '2027-01-21'): InvoiceReminder => ({
		key,
		stage: key === 'first' ? 'first' : 'due',
		on: sentOn,
		at: `${sentOn}T05:00:00.000Z`,
		by: null,
		sentOn,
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

	it('six copies claim the same message at once: one gets it, and the invoice keeps one', async () => {
		const runs = await raceAtOnce(6, () => copy().claimReminder(id('one'), reminder('first', '2026-12-22')));
		expect(runs.every((run) => run.ok)).toBe(true);
		expect(runs.filter((run) => run.ok && run.value === true)).toHaveLength(1);
		expect((await kept('one')).map((row) => row.key)).toEqual(['first']);
		// A later run of the same message is answered false too, on any day.
		expect(await copy().claimReminder(id('one'), reminder('first', '2026-12-23'))).toBe(false);
	});

	it('an invoice gets one message a day: of four different messages on one day, one is claimed', async () => {
		// The day of the first send is taken: a reminder or a second press that day sends nothing.
		expect(await copy().claimReminder(id('one'), reminder('before:7', '2026-12-22'))).toBe(false);
		const keys = ['weekly:1', 'asked:2026-12-29', 'again:2026-12-29', 'before:3'];
		const runs = await raceAtOnce(4, (n) =>
			copy().claimReminder(id('one'), reminder(keys[n] as string, '2026-12-29')),
		);
		expect(runs.filter((run) => run.ok && run.value === true)).toHaveLength(1);
		expect(await kept('one')).toHaveLength(2);
		// The next day another one goes.
		expect(await copy().claimReminder(id('one'), reminder('due', '2026-12-30'))).toBe(true);
		expect((await kept('one')).map((row) => row.sentOn)).toEqual(['2026-12-22', '2026-12-29', '2026-12-30']);
	});

	it('a claim given back frees its key and its day, for one copy', async () => {
		expect(await copy().claimReminder(id('two'), reminder('first'))).toBe(true);
		// Given back for another day, this day's claim stays.
		await copy().releaseReminder(id('two'), { key: 'first', sentOn: '2026-01-01' });
		expect(await kept('two')).toHaveLength(1);
		await copy().releaseReminder(id('two'), { key: 'first', sentOn: '2027-01-21' });
		expect(await kept('two')).toEqual([]);
		const runs = await raceAtOnce(4, () => copy().claimReminder(id('two'), reminder('first')));
		expect(runs.filter((run) => run.ok && run.value === true)).toHaveLength(1);
		expect(await kept('two')).toHaveLength(1);
	});

	it('a cancelled invoice gives no claim', async () => {
		expect(await copy().claimReminder(id('cancelled'), reminder('first'))).toBe(false);
		expect(await kept('cancelled')).toEqual([]);
	});

	it('lists invoices on credit that were sent, and those nobody has sent; one found settled leaves both', async () => {
		const mine = async (sent: boolean) =>
			(await copy().listOnCredit({ sent, limit: 500 }))
				.map((row) => row.id)
				.filter((rowId) => rowId.startsWith(scope))
				.sort();
		// "one" and "two" hold their first send; "later" was never sent; a cancelled or paid invoice is in neither.
		expect(await mine(true)).toEqual([id('one'), id('two')].sort());
		expect(await mine(false)).toEqual([id('later')]);
		// Only the invoices of the locations asked for; none of them, none.
		const at = async (locationIds: string[]) =>
			(await copy().listOnCredit({ sent: true, locationIds, limit: 500 })).map((row) => row.id).sort();
		expect(await at([id('location')])).toEqual([id('one'), id('two')].sort());
		expect(await at([id('elsewhere')])).toEqual([]);
		expect(await at([])).toEqual([]);
		// Page by page after the last one read: the same due day is told apart by the invoice, and none is read twice.
		const paged: string[] = [];
		let after: { dueOn: string; id: string } | null = null;
		for (;;) {
			const [row] = await copy().listOnCredit({
				sent: true,
				locationIds: [id('location')],
				after,
				limit: 1,
			});
			if (!row) break;
			paged.push(row.id);
			after = { dueOn: row.credit?.dueOn ?? '', id: row.id };
			// One that leaves the list between two pages hides none behind it.
			if (paged.length === 1) await copy().markCreditSettled(row.id, '2027-01-20');
		}
		expect(paged).toEqual([id('one'), id('two')].sort());
		await copy().reopenCredit(id('order'));
		await Promise.all([
			copy().markCreditSettled(id('two'), '2027-01-22'),
			copy().markCreditSettled(id('two'), '2027-01-23'),
		]);
		expect(await mine(true)).toEqual([id('one')]);
		const two = (await TaxInvoiceModel.findById(id('two')).lean().exec()) as { credit?: { settledOn?: string } };
		expect(['2027-01-22', '2027-01-23']).toContain(two.credit?.settledOn);
		// An invoice that is not on credit is never marked.
		await copy().markCreditSettled(id('paid'), '2027-01-22');
		const paid = (await TaxInvoiceModel.findById(id('paid')).lean().exec()) as { credit?: unknown };
		expect(paid.credit ?? null).toBeNull();
	});
});
