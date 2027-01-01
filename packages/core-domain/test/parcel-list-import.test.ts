import type { FileImport, Shipment, TaxInvoice } from '@saha-textile/contracts';
import { describe, expect, it } from 'vitest';

import {
	FileImportDesk,
	FileImportEngine,
	hasWork,
	PARCEL_LIST,
	parcelsBasis,
	ParcelListWork,
	type GivenReasons,
	type KeptParcelRow,
	type RawRow,
} from '../src/index';
import { chance, readLetters } from './file-import-made-files';
import { Hands, MadeDatabase, MadeStorage } from './file-import-store';

/**
 * A delivery partner's list as a file of any length. That the batches, the stops and the check hold is proved in
 * `file-import-engine.test.ts`; here it is what this kind reads, matches and writes, held against what whoever made the
 * list knows of each row.
 */

const DAY = '2026-12-18T06:00:00.000Z';
const shipment = (id: string, trackingNumber: string, shippedOn: string): Shipment => ({
	id,
	orderId: `ord_${id}`,
	number: `ST-${id}/P1`,
	lineIds: ['a'],
	pieces: [{ lineId: 'a', quantity: 1 }],
	mode: 'manual',
	provider: null,
	courierName: 'Delhivery',
	trackingNumber,
	trackingUrl: null,
	shippedOn,
	deliveredOn: null,
	pod: null,
	events: [],
	status: 'shipped',
	endedOn: null,
	corrections: [],
	extraDeliveryINR: 0,
	extraBilledBy: null,
	challans: [],
	createdBy: null,
	createdAt: DAY,
});
/** An invoice at 12 per cent, so a delivery charge of ₹112 is ₹100 before GST. */
const invoice = (shipmentId: string, shippingINR: number, status: TaxInvoice['status']): TaxInvoice => {
	const party = { name: 'Saha Textile', gstin: null, address: '', stateCode: '19' };
	const money = { taxableINR: 1_000, cgstINR: 60, sgstINR: 60, igstINR: 0, totalINR: 1_120 };
	return {
		id: `ti_${shipmentId}_${status}`,
		number: `TI/${shipmentId}`,
		date: '2026-12-18',
		gstRegistrationId: 'gst_wb',
		gstin: '19DBYPS6736R1ZZ',
		locationId: 'loc',
		orderId: `ord_${shipmentId}`,
		orderNumber: 'ST-1',
		shipmentId,
		seller: { ...party, gstin: '19DBYPS6736R1ZZ' },
		buyer: party,
		placeOfSupply: '19',
		interState: false,
		lines: [
			{
				...money,
				lineId: 'a',
				sku: 'S',
				title: 'Saree',
				hsn: '50072010',
				quantity: 1,
				unit: 'PCS',
				unitPriceINR: 1_120,
				ratePercent: 12,
			},
		],
		...money,
		shippingINR,
		extraDeliveryINR: 0,
		roundOffINR: 0,
		ratesPendingCa: false,
		billOfSupply: false,
		status,
		cancellation: null,
		voucherId: null,
		createdBy: null,
		createdAt: DAY,
	};
};

const SHIPMENTS = [
	shipment('a', 'DL 100-01', '2026-12-01'),
	shipment('b', 'DL10002', '2026-12-02'),
	// The partner used a number a second time: the list means the parcel sent last, whichever comes first here.
	shipment('late', 'DL10003', '2026-12-09'),
	shipment('early', 'dl10003', '2026-12-03'),
	shipment('same-1', 'DL10004', '2026-12-04'),
	shipment('same-2', 'DL10004', '2026-12-04'),
];
const INVOICES = [
	invoice('a', 112, 'issued'),
	invoice('a', 560, 'cancelled'),
	invoice('b', 0, 'issued'),
	invoice('late', 224, 'cancelled'),
];
/** What the shop knows of each number, written down by hand. */
const KNOWN: Record<string, { id: string; sentOn: string; chargedPaise: number | null }> = {
	DL10001: { id: 'a', sentOn: '2026-12-01', chargedPaise: 10_000 },
	DL10002: { id: 'b', sentOn: '2026-12-02', chargedPaise: 0 },
	DL10003: { id: 'late', sentOn: '2026-12-09', chargedPaise: null },
	DL10004: { id: 'same-2', sentOn: '2026-12-04', chargedPaise: null },
};

/** One row as whoever made the list knows it. */
interface Listed {
	tracking: string;
	key: string | null;
	paise: number | null;
	marks: readonly string[];
}

/** A list made by chance: numbers written in many ways, some of them twice, amounts that are none or go beyond the paisa. */
function madeList(start: number, count: number): { bytes: Uint8Array; rows: Listed[] } {
	const next = chance(start);
	const one = <T>(of: readonly T[]) => of[next(of.length)] as T;
	let text = 'Order,AWB,Zone,Charge\n';
	const rows: Listed[] = [];
	for (let at = 0; at < count; at += 1) {
		if (next(9) === 0) text += '\n';
		const number = one([...Object.keys(KNOWN), 'DL99', 'RTO7', null]);
		const tracking = number ? one([number, `${number.slice(0, 2)}-${number.slice(2)}`, number.toLowerCase()]) : '';
		const paise = next(9) * 1_234 - 3_000;
		const plain = (Math.abs(paise) / 100).toFixed(2);
		const sign = paise < 0 ? '-' : '';
		const [amount, read, mark] = one<[string, number | null, string | null]>([
			[`${sign}${plain}`, paise, null],
			[paise < 0 ? `(${plain})` : `₹ ${plain}`, paise, null],
			[`${sign}${plain}04`, paise, 'amount_rounded'],
			['as agreed', null, 'amount_unreadable'],
			['', null, 'amount_missing'],
		]);
		const before = one(['', "'", '  ']);
		text += `ST-${at},${number ? before : ''}${tracking}${number ? one(['', ' ']) : ''},"A, B",${amount}\n`;
		const marks = [number ? [] : ['tracking_missing'], mark ? [mark] : []].flat();
		rows.push({ tracking, key: number, paise: read, marks });
	}
	return { bytes: new TextEncoder().encode(text), rows };
}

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
	return { database, desk, work, asked, faults, rounds, brought, counted };
}

/** What is to stand for each row of a list, told from what its maker knows and the reasons given before. */
function due(
	listId: string,
	rows: readonly Listed[],
	typed: ReadonlyMap<number, number>,
	before: readonly KeptParcelRow[],
) {
	return rows.map(({ tracking, key, paise }, at): KeptParcelRow => {
		const time = key === null ? 1 : rows.slice(0, at + 1).filter((row) => row.key === key).length;
		const known = key === null ? undefined : KNOWN[key];
		const given = before.filter((row) => key !== null && row.key === key && row.reason !== null);
		const reason = known ? given.find((row) => row.time === time && row.shipmentId === known.id) : given.at(-1);
		return {
			id: `${listId}:${at + 1}`,
			expenseBillId: 'eb_1',
			listId,
			place: at + 1,
			key,
			time,
			trackingNumber: tracking,
			amountPaise: typed.get(at + 1) ?? paise,
			shipmentId: known?.id ?? null,
			orderId: known ? `ord_${known.id}` : null,
			parcelNumber: known ? `ST-${known.id}/P1` : null,
			sentOn: known?.sentOn ?? null,
			chargedPaise: known?.chargedPaise ?? null,
			reason: reason?.reason ?? null,
			note: reason?.note ?? null,
			matchedBy: known ? 'tracking' : null,
		};
	});
}

describe('a delivery partner’s list, brought in as a file', () => {
	it('stands row by row as it was written, matched and answered, however the batches are cut', async () => {
		for (let start = 1; start <= 40; start += 1) {
			const list = madeList(start, 1 + (start % 29));
			const ends = [];
			for (const most of [1, 2, 7, 1000]) {
				const kept = new Kept();
				const { database, desk, faults, brought, counted } = world(kept, null, most);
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
				for (const [row, paise] of typed) await desk.answer(file.id, row, { amountINR: paise / 100 }, 'adm_2');
				expect(await counted(file.id), place).toMatchObject({ state: 'brought_in', trouble: null });
				expect(kept.rows, place).toEqual(due(file.id, list.rows, typed, []));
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
		perhapsSeveral: false,
		cutOff: false,
		...over,
	});

	it('takes two different headings of the file, and nothing else', () => {
		const heading = ['Charge', 'AWB', 'Zone'];
		const fits = (picked: Record<string, number>) => PARCEL_LIST.columnsFit(picked, heading);
		expect(fits({ tracking: 1, amount: 0 })).toBe(true);
		for (const picked of [
			{},
			{ tracking: 1 },
			{ amount: 1 },
			{ tracking: 1, amount: 1 },
			{ tracking: 1, amount: 3 },
			{ tracking: -1, amount: 0 },
			{ tracking: 1, amount: 0, zone: 2 },
		])
			expect(fits(picked), JSON.stringify(picked)).toBe(false);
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

	it('marks what it can’t read or had to round, and stops at a row whose cells it can’t tell apart', () => {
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
			marks: [{ code: 'too_long', said: '5,DL1', made: null, stops: true }],
			sums: {},
		});
		expect(work.wrong()).toBeNull();
	});

	it('tells a bill nobody has matched yet from any version of one', () => {
		expect([parcelsBasis(null), parcelsBasis({ version: 0 })]).toEqual(['none yet', 'version 0']);
	});
});
