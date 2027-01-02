import 'reflect-metadata';

import {
	CommunicationSwitchModel,
	MessageOutboxModel,
	MongoCommunicationSwitchRepository,
	MongoMessageOutboxRepository,
	MongoTaxInvoiceRepository,
	MongoTransactionManager,
	MongoWaitingMessageRepository,
	TaxInvoiceModel,
	WaitingMessageModel,
	buildMongoConfig,
	connectMongo,
	disconnectMongo,
	getMongoose,
} from '@saha-textile/adapters-db-mongo';
import type { InvoiceReminder } from '@saha-textile/contracts';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { raceAtOnce } from '../../../scripts/test-support/race.mjs';
import { type Asked, messagesOfACopy } from './message-copies';
import { type Mailed, reminderServer } from './reminder-servers';
import { wholeRound } from './waiting-messages-copy';

/**
 * Payment reminders switched on in a shop in use, on the real replica set: four servers, each with its own repositories,
 * run the hourly round at the same moment. One message at most leaves for an invoice on a day, whichever server is
 * first, and an invoice nobody sent gets none. A server that stops while it sends leaves no invoice marked as sent whose
 * email never went. The schedule itself, day by day: `reminders-switched-on.test.ts`.
 *
 *   node scripts/secrets/test-login.mjs run saha_textile_test -- pnpm --filter @saha-textile/api exec vitest run test/reminders-switched-on-replica-set.test.ts
 */
process.env.MONGODB_DB_NAME = 'saha_textile_reminders_on_test';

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
	/** What MSG91 was asked by the servers that send through the real send record (`sender`). */
	const asked: Asked[] = [];
	const outcomes = new MongoMessageOutboxRepository();
	/** What every server has of its own on the shared database. */
	const ofADatabase = (waiting = messagesOfACopy(asked).waiting) => ({
		invoices: new MongoTaxInvoiceRepository(),
		switches: new MongoCommunicationSwitchRepository(),
		mailed,
		dueINR: () => 11_548,
		stores: { transactions: new MongoTransactionManager(), waiting, outcomes },
	});
	/** The hourly round on every server at the same moment. */
	const round = async (day: string, hour: number) => {
		const runs = await raceAtOnce(SERVERS, () => reminderServer(ofADatabase()).sweep(at(day, hour)));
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
		await Promise.all([MessageOutboxModel.syncIndexes(), WaitingMessageModel.syncIndexes()]);
	});
	beforeEach(async () => {
		mailed.length = 0;
		asked.length = 0;
		await Promise.all([WaitingMessageModel.deleteMany({}), MessageOutboxModel.deleteMany({})]);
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

	describe('"Send tax invoice" on servers that stop', () => {
		const NEVER = new Promise<never>(() => undefined);
		const staff = { id: 'adm_1', name: 'Staff' };
		/** A server of its own with the real send record and MSG91 sender; `stops` names where it stops for good. */
		const server = (stops?: 'before the email' | 'after the email') => {
			const { notifications, waiting } = messagesOfACopy(asked);
			if (stops === 'before the email') vi.spyOn(notifications, 'send').mockReturnValue(NEVER);
			if (stops === 'after the email') vi.spyOn(waiting, 'done').mockReturnValue(NEVER);
			const orders = reminderServer({ ...ofADatabase(waiting), sender: notifications });
			return {
				press: () => orders.sendInvoice('ord_one', 'one', staff, at(TODAY, 11)),
				round: () => waiting.round(wholeRound),
			};
		};
		const keys = async () => (await kept('one')).map(({ key }) => key);
		const waits = () => WaitingMessageModel.countDocuments({});
		/** The time the stopped server had for it passes, and another one looks. */
		const anotherLooks = async () => {
			await WaitingMessageModel.updateMany({}, { $set: { heldUntil: new Date(Date.now() - 1_000) } });
			await server().round();
		};
		beforeEach(() => invoice('one', '2026-12-20', '2027-01-19'));

		it('is claimed with its place on the waiting list, or not at all', async () => {
			const stop = vi
				.spyOn(MongoWaitingMessageRepository.prototype, 'add')
				.mockRejectedValue(new Error('the server stopped'));
			await expect(server().press()).rejects.toThrow('the server stopped');
			stop.mockRestore();
			expect([await keys(), asked]).toEqual([[], []]);
		});

		it('pressed on four servers at once goes once', async () => {
			const presses = await raceAtOnce(SERVERS, () => server().press());
			expect(presses.filter(({ ok }) => ok)).toHaveLength(1);
			expect([asked.length, await keys(), await waits()]).toEqual([1, ['first'], 0]);
		});

		it('says again that it was not sent when its server stopped before the email, and the next press sends it', async () => {
			void server('before the email').press();
			await vi.waitFor(async () => expect([await keys(), await waits()]).toEqual([['first'], 1]), {
				timeout: 30_000,
			});
			// Until then the server that claimed it may still be sending.
			await server().round();
			expect(await keys()).toEqual(['first']);
			await anotherLooks();
			expect([await keys(), await waits(), asked]).toEqual([[], 0, []]);
			await server().press();
			expect([await keys(), await waits(), asked.map(({ template }) => template)]).toEqual([
				['first'],
				0,
				['tax_invoice'],
			]);
		});

		it('stays sent when its server stopped after the email', async () => {
			void server('after the email').press();
			await vi.waitFor(async () => expect(await MessageOutboxModel.countDocuments({ status: 'sent' })).toBe(1), {
				timeout: 30_000,
			});
			await anotherLooks();
			expect([await keys(), await waits(), asked.length]).toEqual([['first'], 0, 1]);
			await expect(server().press()).rejects.toMatchObject({
				response: { issues: [{ code: 'invoice_send_already_today' }] },
			});
			expect(asked).toHaveLength(1);
		});
	});
});
