import 'reflect-metadata';

import {
	CommunicationSwitchModel,
	MongoCommunicationSwitchRepository,
	MongoTaxInvoiceRepository,
	TaxInvoiceModel,
	buildMongoConfig,
	connectMongo,
	disconnectMongo,
	getMongoose,
} from '@saha-textile/adapters-db-mongo';
import type { InvoiceReminder } from '@saha-textile/contracts';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { raceAtOnce } from '../../../scripts/test-support/race.mjs';
import { type Mailed, reminderServer } from './reminder-servers';

/**
 * Payment reminders switched on in a shop in use, on the real replica set: four servers, each with its own repositories,
 * run the hourly round at the same moment. One message at most leaves for an invoice on a day, whichever server is
 * first, and an invoice nobody sent gets none. The schedule itself, day by day: `reminders-switched-on.test.ts`.
 *
 *   node scripts/secrets/test-login.mjs run saha_textile_test -- pnpm --filter @saha-textile/api exec vitest run test/reminders-switched-on-replica-set.test.ts
 */
process.env.MONGODB_DB_NAME = 'saha_textile_it_reminders_on';

function hasMongoEnv(): boolean {
	if (process.env.RUN_DB_IT !== '1') return false;
	try {
		buildMongoConfig();
		return true;
	} catch {
		return false;
	}
}

const SERVERS = 4;
/** The day of the release, and its first round inside the sending hours. */
const TODAY = '2026-12-25';
const at = (day: string, hour: number) => new Date(`${day}T${String(hour).padStart(2, '0')}:00:00+05:30`);

describe.skipIf(!hasMongoEnv())('payment reminders switched on, four servers on the replica set', () => {
	const mailed: Mailed[] = [];
	/** The hourly round on every server at the same moment. */
	const round = async (day: string, hour: number) => {
		const runs = await raceAtOnce(SERVERS, () =>
			reminderServer({
				invoices: new MongoTaxInvoiceRepository(),
				switches: new MongoCommunicationSwitchRepository(),
				mailed,
				dueINR: () => 11_548,
			}).sweep(at(day, hour)),
		);
		expect(runs.every((run) => run.ok)).toBe(true);
	};
	const first = (day: string): InvoiceReminder => ({
		key: 'first',
		stage: 'first',
		on: day,
		sentOn: day,
		at: `${day}T06:00:00.000Z`,
		by: 'adm_1',
		to: 'accounts@example.test',
	});
	const invoice = async (id: string, date: string, dueOn: string, ...reminders: InvoiceReminder[]) => {
		const party = { name: 'Nandini Boutique', gstin: null, address: '', stateCode: '19' };
		await TaxInvoiceModel.collection.insertOne({
			_id: id,
			number: `TI/${id}`,
			date,
			gstRegistrationId: 'gst_1',
			gstin: '',
			locationId: 'loc_1',
			orderId: `ord_${id}`,
			orderNumber: `ST-${id}`,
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
			credit: { days: 30, dueOn },
			...(reminders.length ? { reminders } : {}),
			createdAt: `${date}T06:00:00.000Z`,
		} as never);
	};
	const kept = async (id: string) =>
		((await TaxInvoiceModel.findById(id).lean().exec()) as { reminders?: InvoiceReminder[] } | null)?.reminders ??
		[];
	const mailedFor = (id: string) => mailed.filter((mail) => mail.invoice === `TI/${id}`).length;

	beforeAll(async () => {
		await connectMongo({ autoIndex: false });
		await getMongoose().connection.db?.dropDatabase();
	});
	beforeEach(async () => {
		mailed.length = 0;
		await TaxInvoiceModel.deleteMany({});
		await CommunicationSwitchModel.deleteMany({});
	});
	afterAll(async () => {
		await getMongoose().connection.db?.dropDatabase();
		await disconnectMongo();
	});

	it('one message a day for an invoice sent before, none for one nobody sent, and no backlog', async () => {
		// Due 1 December: overdue reminders fell on 3, 5, 7 … 25 December, none of them sent.
		await invoice('late', '2026-11-01', '2026-12-01', first('2026-11-01'));
		// Due 31 December: 8, 15 and 22 (weekly) and 24 December (7 days before) went by.
		await invoice('soon', '2026-12-01', '2026-12-31', first('2026-12-01'));
		await invoice('unsent', '2026-11-01', '2026-12-01');

		const switches = new MongoCommunicationSwitchRepository();
		await switches.save({
			use: 'payment_reminder',
			channel: 'email',
			on: false,
			updatedBy: 'adm_1',
			updatedAt: null,
		});
		await round(TODAY, 9);
		expect(mailed).toEqual([]);
		expect([(await kept('late')).length, (await kept('soon')).length]).toEqual([1, 1]);

		// On: no row, as in a database where nobody touched the switch, so it reads its starting state.
		await CommunicationSwitchModel.deleteMany({});
		for (const hour of [10, 11, 12, 19]) await round(TODAY, hour);
		expect([mailedFor('late'), mailedFor('soon'), mailedFor('unsent')]).toEqual([1, 1, 0]);
		expect((await kept('late')).map((row) => row.key)).toEqual(['first', 'overdue:12']);
		expect((await kept('soon')).map((row) => row.key)).toEqual(['first', 'before:7']);

		// 26 December: nothing falls. 27: every other day past 1 December. 28: 3 days before 31 December.
		await round('2026-12-26', 10);
		expect(mailed).toHaveLength(2);
		await round('2026-12-27', 10);
		await round('2026-12-28', 10);
		expect([mailedFor('late'), mailedFor('soon'), mailedFor('unsent')]).toEqual([2, 2, 0]);
		expect((await kept('soon')).at(-1)?.key).toBe('before:3');
		expect(await kept('unsent')).toEqual([]);

		for (const id of ['late', 'soon']) {
			const days = (await kept(id)).map((row) => row.sentOn);
			expect(new Set(days).size).toBe(days.length);
		}
		expect(new Set(mailed.map((mail) => mail.key)).size).toBe(mailed.length);
		expect(mailed.every((mail) => mail.template === 'payment_reminder')).toBe(true);
	});
});
