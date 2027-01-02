import {
	AuditLogModel,
	BillParcelRowModel,
	BillParcelsModel,
	buildMongoConfig,
	connectMongo,
	DeliveryListColumnsModel,
	disconnectMongo,
	ExpenseBillModel,
	FileImportModel,
	FileImportRowModel,
	getMongoose,
	MongoAuditLogRepository,
	MongoBillParcelRowRepository,
	MongoBillParcelsRepository,
	MongoExpenseBillRepository,
	MongoFileImportRepository,
	MongoFileImportRowRepository,
	MongoShipmentRepository,
	MongoSupplierRepository,
	MongoTaxInvoiceRepository,
	MongoTransactionManager,
	SupplierModel,
	TaxInvoiceModel,
} from '@saha-textile/adapters-db-mongo';
import { AuditLog, ExpenseBill, type FileImport, type KeptParcelRow } from '@saha-textile/contracts';
import { ParcelListWork, shownParcelRow } from '@saha-textile/core-domain';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { DAY, due, INVOICES, madeList, SHIPMENTS } from '../../../packages/core-domain/test/file-import-made-parcels';
import { MadeStorage } from '../../../packages/core-domain/test/file-import-store';
import { expectOneWinner, raceAtOnce } from '../../../scripts/test-support/race.mjs';
import type { AuthenticatedPrincipal } from '../src/auth/session.guard';
import { CourierBills } from '../src/delivery-bills/courier-bills';
import { DeliveryBillsService } from '../src/delivery-bills/delivery-bills.service';
import { ParcelListsService } from '../src/delivery-bills/parcel-lists.service';
import { FileImportRounds } from '../src/file-imports/file-import-rounds';
import { FileImportsService } from '../src/file-imports/file-imports.service';
import { fileImportRound } from '../src/worker/file-import-round';

/**
 * A courier's list on its bill, from the file to the card, and the three changes a person makes to it there, on the real
 * replica set: pressed by several at one moment, ended after each of the writes of a step, and with the bill or its parcels
 * changed beside it. What is to stand for each row is told by whoever made the list.
 *
 *   node scripts/secrets/test-login.mjs run saha_textile_test -- pnpm --filter @saha-textile/api exec vitest run test/parcel-lists-replica-set.test.ts
 */
process.env.MONGODB_DB_NAME = 'saha_textile_parcel_lists_test';

function hasMongoEnv(): boolean {
	if (process.env.RUN_DB_IT !== '1') return false;
	try {
		buildMongoConfig();
		return true;
	} catch {
		return false;
	}
}

const BY = 'adm_1';
const MAY = { userId: BY, permissions: ['expense_bill.create'] } as unknown as AuthenticatedPrincipal;
const BILL = ExpenseBill.parse({
	id: 'eb_1',
	supplierId: 'sup_1',
	billNumber: 'DL/2612/001',
	billDate: '2026-12-18',
	locationId: 'loc',
	lines: [{ expenseLedgerId: 'courier', what: 'Freight', taxableINR: 300, gstRatePct: 0 }],
	number: 'EB/26-27/000001',
	status: 'posted',
	interState: true,
	taxableINR: 300,
	cgstINR: 0,
	sgstINR: 0,
	igstINR: 0,
	blockedTaxINR: 0,
	totalINR: 300,
	createdAt: DAY,
	updatedAt: DAY,
	version: 0,
});
const textOf = (rows: readonly string[]) =>
	new TextEncoder().encode(['Order,AWB,Zone,Charge', ...rows].join('\n').concat('\n'));

/** The same store on a server that may end right after a write of it. */
const ending = <Store extends object>(store: Store, writes: readonly string[], after: () => void): Store =>
	new Proxy(store, {
		get: (target, name) => {
			const method: unknown = Reflect.get(target, name);
			if (typeof method !== 'function') return method;
			return async (...given: unknown[]) => {
				const answer: unknown = await method.apply(target, given);
				if (writes.includes(String(name))) after();
				return answer;
			};
		},
	});

describe.skipIf(!hasMongoEnv())('a courier’s list on its bill (integration, rs0)', { timeout: 240_000 }, () => {
	const storage = new MadeStorage();
	const transactions = new MongoTransactionManager();
	const imports = new MongoFileImportRepository();
	const waiting = new MongoFileImportRowRepository();
	const links = new MongoBillParcelsRepository();
	const rows = new MongoBillParcelRowRepository();
	const bills = new MongoExpenseBillRepository();
	const suppliers = new MongoSupplierRepository();
	const shipments = new MongoShipmentRepository();
	const invoices = new MongoTaxInvoiceRepository();
	const log = new MongoAuditLogRepository();
	const ours = [BillParcelsModel, BillParcelRowModel, DeliveryListColumnsModel, AuditLogModel];
	const going = new AbortController().signal;
	const faults: unknown[] = [];
	let files = 0;

	beforeAll(async () => {
		await connectMongo({ autoIndex: false });
		for (const model of [...ours, FileImportModel, FileImportRowModel, ExpenseBillModel]) {
			await model.createCollection();
			await model.syncIndexes();
		}
		await SupplierModel.collection.insertOne({
			_id: BILL.supplierId as never,
			deletedAt: null,
			legalName: 'Delhivery Ltd',
			shortName: 'Delhivery',
			kind: 'regular',
			gstin: null,
			pan: null,
			stateCode: '06',
			stateName: 'Haryana',
			address: { line: 'Plot 5', city: 'Gurugram', pin: '122001' },
			contactName: null,
			phone: null,
			email: null,
			paymentTermsDays: 15,
			usesItemCodes: false,
			deliversParcels: true,
			notes: null,
			active: true,
			taxType: 'inter_state',
			createdAt: DAY,
			updatedAt: DAY,
		});
		for (const parcel of SHIPMENTS) await shipments.save(parcel);
		await TaxInvoiceModel.collection.insertMany(INVOICES.map(({ id, ...rest }) => ({ _id: id, ...rest })) as never);
	});
	beforeEach(async () => {
		for (const model of [...ours, FileImportModel, FileImportRowModel, ExpenseBillModel])
			await model.collection.deleteMany({});
		await bills.save(BILL, null);
		faults.length = 0;
	});
	afterAll(async () => {
		await getMongoose().connection.dropDatabase();
		await disconnectMongo();
	});

	/** One copy of the API. `after`: its server, which may end after any write of a step. */
	function copy(after: () => void = () => undefined) {
		const own = {
			imports: ending(imports, ['change'], after),
			links: ending(links, ['save', 'saveColumns'], after),
			rows: ending(rows, ['add', 'replace', 'giveReason', 'dropPicked', 'takeAway'], after),
			log: ending(log, ['append'], after),
		};
		const brought = new FileImportsService(
			own.imports,
			waiting,
			{ namesOf: async () => new Map() },
			{ isAdministrator: async () => false },
			storage as never,
			transactions,
		);
		const courierBills = new CourierBills(bills, suppliers, own.links, own.rows);
		const lists = new ParcelListsService(brought, courierBills, own.links, own.rows, own.imports, own.log);
		lists.onModuleInit();
		// What only the month's page reads isn't asked for here.
		const card = new DeliveryBillsService(
			own.links,
			own.rows,
			own.imports,
			courierBills,
			lists,
			bills,
			suppliers,
			shipments,
			invoices,
			{} as never,
			{} as never,
			own.log,
			{} as never,
			{} as never,
			transactions,
		);
		const rounds = new FileImportRounds(own.imports, brought, { register: () => undefined } as never);
		return { brought, lists, card, rounds };
	}
	const copies = [copy(), copy()] as const;
	const [one, other] = copies;
	const at = (index: number) => (index % 2 ? one : other);

	/** What workers do until nothing is left to do: two of them at once. */
	const work = async () => {
		const worker = () =>
			fileImportRound(
				{
					imports,
					rows: waiting,
					files: storage as never,
					transactions,
					database: { room: async () => null },
					works: [new ParcelListWork(links, rows, shipments, invoices)],
					onFault: (error) => faults.push(error),
				},
				(_bytes, round) => round(),
			)(going);
		await raceAtOnce(2, worker);
		expect(faults).toEqual([]);
	};
	const find = async (id: string) => (await imports.find(id)) as FileImport;

	/** A list whose rows are read and matched: only "Bring in" is left. */
	async function placed(bytes: Uint8Array): Promise<FileImport> {
		const list = { name: 'list.csv', bytes: bytes.byteLength, sameness: `file ${(files += 1)}` };
		const { id } = await one.lists.start(BILL.id, list, BY);
		storage.uploads.get(String((await find(id)).file.uploadId))?.parts.push(bytes);
		await one.brought.fileFinished(id, MAY);
		await work();
		await one.brought.pickColumns(id, { tracking: 1, amount: 3 }, MAY);
		await work();
		return find(id);
	}
	/** All of its rows are written and checked: only its last step is left. */
	async function checked(bytes: Uint8Array): Promise<FileImport> {
		const { id, choices } = await placed(bytes);
		await one.brought.bringIn(id, choices, MAY);
		await work();
		const file = await find(id);
		expect(file.state).toBe('last_step');
		return file;
	}
	async function counted(bytes: Uint8Array): Promise<FileImport> {
		const { id } = await checked(bytes);
		expect(await one.rounds.lastSteps(new Date())).toBe(1);
		await work();
		return find(id);
	}

	/** The card with every one of its pages. */
	async function card() {
		const first = await one.card.view(BILL.id);
		const all = [...first.rows];
		for (let page = 2; all.length < first.totals.rows; page += 1) {
			const { rows: more } = await one.card.view(BILL.id, page);
			expect(more.length).toBeGreaterThan(0);
			all.push(...more);
		}
		return { ...first, rows: all };
	}
	/** What the card is to say under its rows, added up another way. */
	const totalsOf = (kept: readonly KeptParcelRow[]) => {
		const plain = kept.filter(({ shipmentId, reason }) => shipmentId && !reason);
		const repeated = plain.filter((row) => plain.filter((twin) => twin.shipmentId === row.shipmentId).length > 1);
		const withReason = kept.filter(({ reason }) => reason).length;
		const paise = kept.reduce((sum, { amountPaise }) => sum + (amountPaise ?? 0), 0);
		return {
			rows: kept.length,
			matched: plain.length - repeated.length,
			withReason,
			repeated: repeated.length,
			open: kept.length - plain.length - withReason,
			rowsINR: paise / 100,
			differenceINR: (paise - BILL.taxableINR * 100) / 100,
		};
	};
	const standsAs = async (kept: readonly KeptParcelRow[]) => {
		const shown = await card();
		expect(shown.rows).toEqual(kept.map(shownParcelRow));
		expect(shown.totals).toEqual(totalsOf(kept));
		return shown;
	};
	const logged = async () =>
		(await AuditLogModel.find({ entityId: BILL.id }).sort({ $natural: 1 }).lean().exec()).map((line) =>
			AuditLog.pick({ action: true, metadata: true }).parse(line),
		);
	const actions = async () => (await logged()).map(({ action }) => action.replace('expenseBill.parcels.', ''));
	/** Everything a step of this bill writes, as it stands. */
	const everything = async () => {
		const all = [];
		for (const model of ours) all.push(await model.collection.find({}).sort({ _id: 1 }).toArray());
		return JSON.stringify(all);
	};
	const changedFirst = (error: unknown) => (error as Error).message === 'bill_parcels_changed';

	it('comes in once, whoever presses, and its card says what its maker knows of every row', async () => {
		const { bytes, rows: listed } = madeList(7, 230);
		const list = { name: 'list.csv', bytes: bytes.byteLength, sameness: 'the same' };
		const begun = await raceAtOnce(4, (index) => at(index).lists.start(BILL.id, list, BY));
		const ids = new Set(begun.map((end) => (end.ok ? end.value.id : String(end.error))));
		expect(ids.size).toBe(1);
		const [id] = [...ids] as [string];
		storage.uploads.get(String((await find(id)).file.uploadId))?.parts.push(bytes);
		await one.brought.fileFinished(id, MAY);
		await work();
		await raceAtOnce(4, (index) => at(index).brought.pickColumns(id, { tracking: 1, amount: 3 }, MAY));
		await work();
		const { choices, rows: count } = await find(id);
		expect(count).toBe(listed.length);
		await raceAtOnce(4, (index) => at(index).brought.bringIn(id, choices, MAY));
		await work();
		// Written and checked, and nobody sees a row of it yet.
		expect(await BillParcelRowModel.countDocuments({ listId: id })).toBe(listed.length);
		const before = await one.card.view(BILL.id);
		expect(before).toMatchObject({ match: null, rows: [], totals: { rows: 0 }, importing: { id } });

		const steps = await raceAtOnce(4, (index) => at(index).rounds.lastSteps(new Date()));
		expect(steps.map((step) => step.ok && step.value).sort()).toEqual([0, 0, 0, 1]);
		const shown = await standsAs(due(id, listed, new Map(), []));
		expect(shown).toMatchObject({
			match: { listId: id, mode: 'itemised', version: 0, updatedBy: BY },
			columns: { tracking: 'AWB', amount: 'Charge' },
			importing: null,
		});
		expect(await BillParcelsModel.countDocuments({})).toBe(1);
		const lines = await AuditLogModel.find({}).lean().exec();
		expect(lines).toMatchObject([
			{ action: 'expenseBill.parcels.upload', actorUserId: BY, metadata: { rows: listed.length, importId: id } },
		]);
		await work();
		expect(await find(id)).toMatchObject({ state: 'brought_in', tidied: true });
		expect(await standsAs(due(id, listed, new Map(), []))).toMatchObject({ match: { version: 0 } });
	});

	/** A first list, two reasons given on it and two parcels picked by hand. */
	const FIRST = ['1,DL10001,N,100', '2,dl-10001,N,40', '3,RTO7,N,55.50', '4,RTO7,N,5'];
	const withReasons = async () => {
		const { id } = await counted(textOf(FIRST));
		await one.card.reason(BILL.id, { row: `${id}:2`, reason: 'weight_difference', note: null, version: 0 }, BY);
		await one.card.reason(BILL.id, { row: `${id}:3`, reason: 'return_to_us', note: null, version: 1 }, BY);
		const parcels = [
			{ shipmentId: 'b', amountINR: 70 },
			{ shipmentId: 'early', amountINR: 12 },
		];
		const shown = await one.card.pick(BILL.id, { parcels, version: 2 }, BY);
		expect(shown.rows.map(({ trackingNumber, reason }) => [trackingNumber, reason])).toEqual([
			['DL10001', null],
			['dl-10001', 'weight_difference'],
			['RTO7', 'return_to_us'],
			['RTO7', 'return_to_us'],
			['DL10002', null],
			['dl10003', null],
		]);
		return { id };
	};
	const SECOND = ['1,RTO7,N,60', '2,DL10001,N,100', '3,DL10002,N,70.25', '4,DL10001,N,41', '5,DL99,N,7'];

	it('takes the place of the list before it, keeps its reasons, and leaves no row of it', async () => {
		const { id: before } = await withReasons();
		const { id } = await checked(textOf(SECOND));
		expect(await one.rounds.lastSteps(new Date())).toBe(1);
		// From that moment the first list is gone for every reader, though its rows go batch by batch afterwards.
		const say = async () => {
			const { match, rows: standing, totals } = await card();
			expect(match).toMatchObject({ listId: id, version: 4 });
			expect(standing.map((row) => [row.trackingNumber, row.amountINR, row.shipmentId, row.reason])).toEqual([
				['RTO7', 60, null, 'return_to_us'],
				['DL10001', 100, 'a', null],
				['DL10002', 70.25, 'b', null],
				['DL10001', 41, 'a', 'weight_difference'],
				['DL99', 7, null, null],
				['dl10003', 12, 'early', null],
			]);
			// 60 + 100 + 70.25 + 41 + 7 + 12 = 290.25, and the bill says 300.
			expect(totals).toEqual({
				rows: 6,
				matched: 3,
				withReason: 2,
				repeated: 0,
				open: 1,
				rowsINR: 290.25,
				differenceINR: -9.75,
			});
		};
		await say();
		expect(await find(before)).toMatchObject({ state: 'undone', tidied: false });
		await work();
		await say();
		const [, , given, picked, took] = (await logged()).map(({ metadata }) => metadata);
		expect(given).toMatchObject({ trackingNumber: 'RTO7', rows: 2, reasonBefore: null, reason: 'return_to_us' });
		// ₹70 and ₹12.
		expect(picked).toMatchObject({ parcels: 2, amountINR: 82 });
		expect(took).toMatchObject({ rows: SECOND.length, importId: id, listBefore: (await find(before)).file.name });
		expect(await find(before)).toMatchObject({ state: 'undone', tidied: true });
		expect(await BillParcelRowModel.countDocuments({ listId: before })).toBe(0);
		expect(await BillParcelRowModel.countDocuments({})).toBe(6);
		expect(await actions()).toEqual(['upload', 'reason', 'reason', 'pick', 'upload']);
	});

	it('doesn’t come over a reason given since its rows were matched, and has it once they are matched again', async () => {
		const { id: before } = await withReasons();
		const { id } = await checked(textOf(SECOND));
		const given = await other.card.reason(
			BILL.id,
			{ row: `${before}:2`, reason: 'other', note: 'Weighed again', version: 3 },
			'adm_2',
		);
		expect(given.match?.version).toBe(4);
		const stands = await everything();
		expect(await one.rounds.lastSteps(new Date())).toBe(0);
		expect(await find(id)).toMatchObject({ state: 'needs_you', trouble: { code: 'bill_parcels_changed' } });
		expect(await everything()).toBe(stands);

		await one.brought.chooseAgain(id, MAY);
		await work();
		await one.brought.bringIn(id, (await find(id)).choices, MAY);
		await work();
		expect(await one.rounds.lastSteps(new Date())).toBe(1);
		const { match, rows: standing } = await card();
		expect(match).toMatchObject({ listId: id, version: 5 });
		expect(standing[3]).toMatchObject({ trackingNumber: 'DL10001', reason: 'other', note: 'Weighed again' });
	});

	it('counts nowhere when its bill was cancelled meanwhile', async () => {
		const { id } = await checked(textOf(SECOND));
		await bills.save({ ...BILL, status: 'cancelled', cancelledAt: DAY, cancelReason: 'Twice' }, 0);
		const stands = await everything();
		expect(await one.rounds.lastSteps(new Date())).toBe(0);
		expect(await find(id)).toMatchObject({
			state: 'needs_you',
			trouble: { code: 'bill_parcels_bill_not_posted' },
		});
		expect(await everything()).toBe(stands);
		await one.brought.giveUp(id, MAY);
		await work();
		expect(await BillParcelRowModel.countDocuments({})).toBe(0);
	});

	/** A server that ends after the given write; `met` says whether there was one. */
	const endsAfter = (write: number) => {
		const count = { writes: 0, met: false };
		const server = copy(() => {
			count.writes += 1;
			if (count.writes !== write) return;
			count.met = true;
			throw new Error('the server went away');
		});
		return { ...server, count };
	};

	it('has nothing of a last step that ends after any of its writes, and does it whole afterwards', async () => {
		const { id: before } = await withReasons();
		const { id } = await checked(textOf(SECOND));
		const stands = await everything();
		let now = new Date();
		let write = 1;
		for (; ; write += 1) {
			const server = endsAfter(write);
			const step = await server.rounds.lastSteps(now);
			if (!server.count.met) {
				expect(step).toBe(1);
				break;
			}
			expect(step, `write ${write}`).toBe(0);
			expect(await everything(), `write ${write}`).toBe(stands);
			expect((await find(before)).state, `write ${write}`).toBe('brought_in');
			const file = await find(id);
			expect(file, `write ${write}`).toMatchObject({ state: 'last_step', waiting: { for: 'again' } });
			now = new Date(String(file.waiting?.again));
		}
		// The import, the link, the parcels picked by hand, the list before it, the headings and the line in the log.
		expect(write).toBe(7);
		expect((await card()).match).toMatchObject({ listId: id, version: 4 });
		expect(await actions()).toEqual(['upload', 'reason', 'reason', 'pick', 'upload']);
	});

	it('has nothing of a pick, a reason or "one sum" that ends after any of its writes, and does it whole afterwards', async () => {
		const { id } = await withReasons();
		type Server = ReturnType<typeof copy>;
		const parcels = [
			{ shipmentId: 'a', amountINR: 90 },
			{ shipmentId: 'same-1', amountINR: 3 },
		];
		const back = { row: `${id}:3`, reason: 'other' as const, note: 'Sent back' };
		const presses = [
			{ what: 'pick', writes: 4, press: ({ card: on }: Server) => on.pick(BILL.id, { parcels, version: 3 }, BY) },
			{
				what: 'reason',
				writes: 3,
				press: ({ card: on }: Server) => on.reason(BILL.id, { ...back, version: 4 }, BY),
			},
			{
				what: 'oneSum',
				writes: 4,
				press: ({ card: on }: Server) => on.mode(BILL.id, { mode: 'one_sum', version: 5 }, BY),
			},
		];
		for (const { what, writes, press } of presses) {
			const stands = await everything();
			for (let write = 1; write <= writes; write += 1) {
				const server = endsAfter(write);
				await expect(press(server), `${what}, write ${write}`).rejects.toThrow('the server went away');
				expect(await everything(), `${what}, write ${write}`).toBe(stands);
				expect((await find(id)).state, `${what}, write ${write}`).toBe('brought_in');
			}
			// There is no write after these.
			const server = endsAfter(writes + 1);
			await press(server);
			expect([server.count.writes, server.count.met], what).toEqual([writes, false]);
			expect((await actions()).at(-1)).toBe(what);
		}
		expect(await card()).toMatchObject({ match: { mode: 'one_sum', version: 6, listId: null }, rows: [] });
		expect((await find(id)).state).toBe('undone');
		await work();
		expect(await BillParcelRowModel.countDocuments({})).toBe(0);
	});

	it('takes one of several changes pressed at the same moment, and tells the others', async () => {
		const pick = (version: number | null, amountINR: number) => ({
			parcels: [{ shipmentId: 'a', amountINR }],
			version,
		});
		// The first change of a bill nobody has matched: there is no link yet to hold it back.
		const first = await expectOneWinner(4, (index) => at(index).card.pick(BILL.id, pick(null, 10 + index), BY), {
			lost: changedFirst,
		});
		expect(await BillParcelRowModel.countDocuments({})).toBe(1);
		expect((await card()).rows).toMatchObject([{ amountINR: 10 + first.winner.index }]);
		const second = await expectOneWinner(4, (index) => at(index).card.pick(BILL.id, pick(0, 20 + index), BY), {
			lost: changedFirst,
		});
		expect((await card()).rows).toMatchObject([{ amountINR: 20 + second.winner.index }]);
		await expectOneWinner(4, (index) => at(index).card.mode(BILL.id, { mode: 'one_sum', version: 1 }, BY), {
			lost: changedFirst,
		});
		expect(await card()).toMatchObject({ match: { mode: 'one_sum', version: 2 }, rows: [] });
		expect(await BillParcelRowModel.countDocuments({})).toBe(0);
		expect(await actions()).toEqual(['pick', 'pick', 'oneSum']);
	});

	it('either counts or finds the bill changed, when its last step and a person’s change meet', async () => {
		const ends = new Set<string>();
		for (let time = 0; time < 6; time += 1) {
			for (const model of [...ours, FileImportModel, FileImportRowModel]) await model.collection.deleteMany({});
			const { id } = await checked(textOf(SECOND));
			const [step, pressed] = await raceAtOnce<unknown>(2, (index) =>
				index
					? other.card.pick(BILL.id, { parcels: [{ shipmentId: 'early', amountINR: 1 }], version: null }, BY)
					: one.rounds.lastSteps(new Date()),
			);
			const { match, rows: standing } = await card();
			expect(match?.version).toBe(0);
			expect(await actions()).toHaveLength(1);
			if (pressed?.ok) {
				ends.add('the person');
				expect(step).toMatchObject({ ok: true, value: 0 });
				expect(await find(id)).toMatchObject({
					state: 'needs_you',
					trouble: { code: 'bill_parcels_changed' },
				});
				expect(standing).toMatchObject([{ shipmentId: 'early', amountINR: 1 }]);
			} else {
				ends.add('the list');
				expect(step).toMatchObject({ ok: true, value: 1 });
				expect(pressed).toMatchObject({ error: { message: 'bill_parcels_changed' } });
				expect(standing).toHaveLength(5);
				expect(match?.listId).toBe(id);
			}
		}
		expect(ends.size).toBeGreaterThan(0);
	});
});
