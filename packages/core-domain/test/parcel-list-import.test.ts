import type { FileImport, KeptParcelRow } from '@saha-textile/contracts';
import { describe, expect, it } from 'vitest';

import {
	FileImportDesk,
	FileImportEngine,
	hasWork,
	PARCEL_LIST,
	parcelsBasis,
	ParcelListWork,
	type GivenReasons,
	type RawRow,
} from '../src/index';
import { chance, readLetters } from './file-import-made-files';
import { DAY, due, INVOICES, madeList, SHIPMENTS } from './file-import-made-parcels';
import { Hands, MadeDatabase, MadeStorage } from './file-import-store';

/**
 * A delivery partner's list as a file of any length. That the batches, the stops and the check hold is proved in
 * `file-import-engine.test.ts`; here it is what this kind reads, matches and writes, held against what whoever made the
 * list knows of each row.
 */

/** The rows that stand, in the plainest way there is. */
class Kept {
	constructor(readonly rows: KeptParcelRow[] = []) {}

	async add(rows: readonly KeptParcelRow[]) {
		for (const row of rows) {
			if (this.rows.some(({ id }) => id === row.id)) throw new Error(`${row.id} is there`);
			this.rows.push(structuredClone(row));
		}
	}
	private of = (listId: string, from = 1, to = Infinity) =>
		this.rows.filter((row) => row.listId === listId && row.place >= from && row.place <= to);
	async between(listId: string, from: number, to: number) {
		return this.of(listId, from, to);
	}
	async totalsBetween(listId: string, from: number, to: number) {
		const rows = this.of(listId, from, to);
		return { rows: rows.length, paise: String(rows.reduce((sum, row) => sum + (row.amountPaise ?? 0), 0)) };
	}
	async ends(listId: string) {
		const places = this.of(listId).map(({ place }) => place);
		return places.length ? { first: Math.min(...places), last: Math.max(...places) } : { first: null, last: null };
	}
	async takeAway(listId: string, atMost: number) {
		const gone = this.of(listId).slice(0, atMost);
		for (const row of gone) this.rows.splice(this.rows.indexOf(row), 1);
		return gone.length;
	}
	async given({ listId }: { listId: string | null }, keys: readonly string[]): Promise<GivenReasons[]> {
		const standing = this.rows.filter((row) => row.listId === listId || row.listId === null);
		return keys.flatMap((key) => {
			const given = standing.filter((row) => row.key === key && row.reason !== null);
			const last = given.at(-1);
			return last ? [{ key, last, again: given.filter((row) => row.shipmentId !== null) }] : [];
		});
	}
}

/** Brings a list in with the real engine and the real desk, as a person and the jobs would. */
function world(kept: Kept, link: { listId: string | null; version: number } | null, most: number) {
	const storage = new MadeStorage();
	storage.pieceBytes = 50;
	const database = new MadeDatabase(storage);
	const hands = new Hands(database);
	const stands = link && {
		...link,
		id: 'bpl_1',
		expenseBillId: 'eb_1',
		supplierId: 'sup_1',
		month: '2026-12',
		mode: 'itemised' as const,
		source: null,
		updatedAt: DAY,
		updatedBy: null,
	};
	const asked: string[][] = [];
	const work = new ParcelListWork(
		{ forBill: async () => stands },
		kept,
		{
			findByTrackingNumbers: async (numbers) => {
				asked.push([...numbers]);
				return SHIPMENTS.filter(({ trackingNumber }) =>
					numbers.some((number) => number === trackingNumber.toUpperCase().replace(/[ -]/g, '')),
				);
			},
		},
		{
			findByShipments: async (ids) =>
				INVOICES.filter(({ shipmentId }) => shipmentId !== null && ids.includes(shipmentId)),
		},
	);
	const now = () => database.now;
	const common = { imports: hands.imports, rows: hands.rows, files: storage, transactions: hands, now };
	const faults: unknown[] = [];
	const engine = new FileImportEngine({
		...common,
		database: { room: async () => null },
		works: [work],
		read: readLetters,
		rest: async () => undefined,
		onFault: (error) => faults.push(error),
		most,
	});
	let ids = 0;
	const desk = new FileImportDesk({
		...common,
		kinds: [PARCEL_LIST],
		countings: [{ kind: 'parcels', count: async () => null, uncount: async () => null }],
		newId: () => `list${kept.rows.length}_${(ids += 1)}`,
	});
	const find = (id: string) => database.imports().find((file) => file.id === id) as FileImport;
	const rounds = async (id: string) => {
		while (hasWork(find(id))) await engine.round(() => false);
		return find(id);
	};
	const brought = async (bytes: Uint8Array) => {
		const list = { kind: 'parcels' as const, placeId: 'eb_1', name: 'list.csv', bytes: bytes.byteLength };
		const { id, file } = await desk.start({ ...list, sameness: 'same', by: 'adm_1' });
		storage.uploads.get(String(file.uploadId))?.parts.push(bytes);
		await desk.fileFinished(id);
		await rounds(id);
		await desk.pickColumns(id, { tracking: 1, amount: 3 });
		return rounds(id);
	};
	const counted = async (id: string) => {
		await desk.bringIn(id, find(id).choices, 'adm_1');
		await rounds(id);
		for (const one of await hands.imports.atLastStep(now().toISOString())) await desk.lastStep(one);
		return rounds(id);
	};
	/** A person types an amount for a row they just looked at. */
	const typed = async (id: string, row: number, amountINR: number) => {
		const expectedUpdatedAt = database.rowsOf(id).find((one) => one.row === row)?.answer?.at ?? null;
		return desk.answer(id, row, { says: { amountINR }, expectedUpdatedAt }, 'adm_2');
	};
	return { database, desk, work, asked, faults, rounds, brought, counted, typed };
}

describe('a delivery partner’s list, brought in as a file', () => {
	it('stands row by row as it was written, matched and answered, however the batches are cut', async () => {
		for (let start = 1; start <= 40; start += 1) {
			const list = madeList(start, 1 + (start % 29));
			const ends = [];
			for (const most of [1, 2, 7, 1000]) {
				const kept = new Kept();
				const { database, faults, brought, counted, typed: type } = world(kept, null, most);
				const file = await brought(list.bytes);
				const place = `start ${start}, batches of ${most}`;
				expect(file, place).toMatchObject({ state: 'placing', rows: list.rows.length, open: 0 });
				const waiting = database.rowsOf(file.id);
				expect(
					waiting.map(({ marks }) => marks.map(({ code }) => code)),
					place,
				).toEqual(list.rows.map(({ marks }) => marks));
				// Every other row without an amount gets one: nobody has to, since it is only marked.
				const typed = new Map<number, number>();
				for (const [at, { paise }] of list.rows.entries())
					if (paise === null && at % 2) typed.set(at + 1, at % 4 === 1 ? 1_050 + at : -1_050 - at);
				for (const [row, paise] of typed) await type(file.id, row, paise / 100);
				const end = await counted(file.id);
				expect(end, place).toMatchObject({ state: 'brought_in', trouble: null });
				expect(kept.rows, place).toEqual(due(file.id, list.rows, typed, []));
				// What the pop-up shows before "Match" is what stands on the bill, in the made list and as it was kept.
				const comesIn = Number(end.sums.amount ?? 0) + Number(end.answered.amount ?? 0);
				const typedIn = [...typed.values()].reduce((all, paise) => all + paise, 0);
				expect(Number(end.answered.amount ?? 0), place).toBe(typedIn);
				expect(comesIn, place).toBe(kept.rows.reduce((all, { amountPaise }) => all + (amountPaise ?? 0), 0));
				expect(faults, place).toEqual([]);
				const sum = list.rows.reduce((all, { paise }) => all + (paise ?? 0), 0);
				expect(Number(file.sums.amount ?? 0), place).toBe(sum);
				ends.push(JSON.stringify([file.sums, file.marks]));
			}
			expect(new Set(ends).size).toBe(1);
		}
	}, 60_000);

	it('keeps the reasons of the list before it, on the same charge, and goes away whole when it is undone', async () => {
		for (let start = 101; start <= 130; start += 1) {
			const [one, other] = [madeList(start, 25), madeList(start + 1_000, 30)];
			const kept = new Kept();
			const first = world(kept, null, 1000);
			const before = await first.counted((await first.brought(one.bytes)).id);
			const next = chance(start);
			for (const row of kept.rows)
				if (next(3) === 0) {
					row.reason = next(2) ? 'weight_difference' : 'other';
					row.note = row.reason === 'other' ? `said of row ${row.place}` : null;
				}
			const given = structuredClone(kept.rows);
			const again = world(kept, { listId: before.id, version: 4 }, 1 + next(9));
			const file = await again.brought(other.bytes);
			expect(file.basis).toBe('version 4');
			await again.counted(file.id);
			const stands = kept.rows.filter(({ listId }) => listId === file.id);
			expect(stands, `start ${start}`).toEqual(due(file.id, other.rows, new Map(), given));
			expect(stands.some(({ reason }) => reason)).toBe(true);
			await again.desk.undo(file.id, 'adm_1');
			expect(await again.rounds(file.id)).toMatchObject({ state: 'undone', tidied: true });
			expect(kept.rows).toEqual(given);
		}
	}, 60_000);

	it('asks for each number once a batch, and for none where a row has none', async () => {
		const kept = new Kept();
		const { asked, brought } = world(kept, null, 1000);
		await brought(new TextEncoder().encode('Order,AWB,Zone,Charge\n1,DL10002,N,5\n2,dl-10002,N,6\n3,,N,7\n'));
		expect(asked).toEqual([['DL10002']]);
	});
});

describe('a partner’s list with a row whose cells can’t be told apart', () => {
	it('waits for its amount, and never takes the part before the comma for it', async () => {
		const kept = new Kept();
		const { database, desk, faults, brought, counted, typed } = world(kept, null, 7);
		const text = 'Order,AWB,Zone,Charge\n1,DL10002,N,1,250.00\n2,DL10001,"N",5.00\n3,DL99,N,7.00\n';
		const file = await brought(new TextEncoder().encode(text));
		expect(file).toMatchObject({ state: 'placing', rows: 3, open: 1, sums: { amount: '1200' } });
		expect(database.rowsOf(file.id)[0]).toMatchObject({
			needs: true,
			key: null,
			values: { tracking: '', paise: null },
			marks: [{ code: 'cells_differ', said: '1,DL10002,N,1,250.00', made: null, stops: true }],
		});
		await expect(desk.bringIn(file.id, file.choices, 'adm_1')).rejects.toMatchObject({ code: 'import_rows_open' });
		await typed(file.id, 1, 1_250);
		expect(await counted(file.id)).toMatchObject({ state: 'brought_in' });
		// It stands as a charge nobody can match yet: on the card it takes a reason or a parcel picked by hand.
		expect(kept.rows.map(({ trackingNumber, amountPaise }) => [trackingNumber, amountPaise])).toEqual([
			['', 125_000],
			['DL10001', 500],
			['DL99', 700],
		]);
		expect(faults).toEqual([]);
	});

	it('says what comes in after each answer, also one that is changed and typed again as the file has it', async () => {
		const kept = new Kept();
		const { faults, brought, counted, typed } = world(kept, null, 2);
		// 250.00, 75.255 that is taken as 75.26, "1,00" that can't be read, and a row whose cells can't be told apart.
		const text = 'Order,AWB,Zone,Charge\n1,DL1,N,250.00\n2,DL2,N,75.255\n3,DL3,N,"1,00"\n4,DL4,N,1,49.00\n';
		const file = await brought(new TextEncoder().encode(text));
		expect(file).toMatchObject({ rows: 4, open: 1, sums: { amount: '32526' }, answered: {} });
		const comesIn = async (row: number, amountINR: number) => {
			const { sums, answered } = await typed(file.id, row, amountINR);
			expect(sums.amount).toBe('32526');
			return Number(sums.amount) + Number(answered.amount);
		};
		expect(await comesIn(4, 49)).toBe(37_426);
		expect(await comesIn(3, 100)).toBe(47_426);
		expect(await comesIn(3, 1)).toBe(37_526);
		expect(await comesIn(3, -1)).toBe(37_326);
		expect(await comesIn(2, 75.25)).toBe(37_325);
		expect(await comesIn(2, 75.26)).toBe(37_326);
		expect(await comesIn(3, 0)).toBe(37_426);
		expect(await counted(file.id)).toMatchObject({ state: 'brought_in', answered: { amount: '4900' } });
		expect(kept.rows.map(({ amountPaise }) => amountPaise)).toEqual([25_000, 7_526, 0, 4_900]);
		expect(faults).toEqual([]);
	});

	it('never takes the GST for the charge where a cell was left out', async () => {
		const kept = new Kept();
		const { database, faults, brought, counted, typed } = world(kept, null, 7);
		const rows = [
			'1,DL10002,Nila,250.00,45.00',
			'2,DL10001,Anu,90.00,16.20',
			'3,DL99,70.00,12.60',
			'4,DL98,Ram,80.00',
		];
		const file = await brought(new TextEncoder().encode(`No,AWB,Consignee,Charge,GST\n${rows.join('\n')}\n`));
		// In the third row the consignee was left out, so its GST stands under "Charge". The fourth has no GST.
		expect(file).toMatchObject({ state: 'placing', rows: 4, open: 1, sums: { amount: '42000' } });
		const found = database
			.rowsOf(file.id)
			.map(({ values, marks }) => [values.paise, marks.map(({ code }) => code)]);
		expect(found).toEqual([
			[25_000, []],
			[9_000, []],
			[null, ['cells_differ']],
			[8_000, ['cells_fewer']],
		]);
		await typed(file.id, 3, 70);
		expect(await counted(file.id)).toMatchObject({ state: 'brought_in' });
		expect(kept.rows.map(({ amountPaise }) => amountPaise)).toEqual([25_000, 9_000, 7_000, 8_000]);
		expect(faults).toEqual([]);
	});
});

describe('what a partner’s list is read by', () => {
	const { work } = world(new Kept(), null, 1);
	const columns = { columns: { tracking: 1, amount: 0 } };
	const raw = (cells: string[], over: Partial<RawRow> = {}): RawRow => ({
		line: 2,
		lines: 1,
		number: 2,
		from: 10,
		to: 20,
		cells,
		fault: null,
		said: '',
		doubt: null,
		cutOff: false,
		...over,
	});

	it('takes two different headings of the file, and nothing else', () => {
		const heading = ['Charge', 'AWB', 'Zone'];
		const fits = (picked: Record<string, number>) => PARCEL_LIST.columnsFit(picked, heading);
		expect(fits({ tracking: 1, amount: 0 })).toBe(true);
		const wrong: Record<string, number>[] = [
			{},
			{ tracking: 1 },
			{ amount: 1 },
			{ tracking: 1, amount: 1 },
			{ tracking: 1, amount: 3 },
			{ tracking: -1, amount: 0 },
			{ tracking: 1, amount: 0, zone: 2 },
		];
		for (const picked of wrong) expect(fits(picked), JSON.stringify(picked)).toBe(false);
	});

	it('takes an amount of rupees with two decimals at most as an answer, and nothing else', () => {
		for (const amountINR of [0, 12.34, -5, 10_000_000_000])
			expect(PARCEL_LIST.answerFits({ amountINR }), String(amountINR)).toBe(true);
		for (const says of [
			{},
			{ amountINR: '5' },
			{ amountINR: 1.005 },
			{ amountINR: 10_000_000_000.01 },
			{ amountINR: -1e21 },
			{ amountINR: 5, leaveOut: true },
			{ leaveOut: true },
		])
			expect(PARCEL_LIST.answerFits(says), JSON.stringify(says)).toBe(false);
	});

	it('marks what it can’t read or had to round, and takes nothing from a row that couldn’t be taken apart', () => {
		const read = (cells: string[], over: Partial<RawRow> = {}) => work.read(raw(cells, over), columns);
		expect(read(['1,250.455', " 'DL 1 "])).toEqual({
			key: 'DL1',
			values: { tracking: 'DL 1', paise: 125_046 },
			marks: [{ code: 'amount_rounded', said: '1,250.455', made: '1250.46', stops: false }],
			sums: { amount: 125_046n },
		});
		// Fewer cells than the heading, and a dash where a number should be.
		expect(read([])).toMatchObject({
			key: null,
			values: { tracking: '', paise: null },
			marks: [{ code: 'tracking_missing' }, { code: 'amount_missing' }],
			sums: { amount: 0n },
		});
		expect(read(['5', '—']).marks).toEqual([{ code: 'tracking_missing', said: '—', made: null, stops: false }]);
		// More than the books hold on one line isn't taken for an amount.
		expect(read(['10000000000', 'DL1']).values.paise).toBe(1_000_000_000_000);
		expect(read(['-10000000000.01', 'DL1'])).toMatchObject({
			values: { paise: null },
			marks: [{ code: 'amount_unreadable' }],
		});
		expect(read(['5', 'DL1'], { fault: 'too_long', said: '5,DL1' })).toEqual({
			key: null,
			values: { tracking: '', paise: null },
			marks: [],
			sums: {},
		});
		expect(work.wrong()).toBeNull();
	});

	it('tells a bill nobody has matched yet from any version of one', () => {
		expect([parcelsBasis(null), parcelsBasis({ version: 0 })]).toEqual(['none yet', 'version 0']);
	});
});
