import type { BadRequestException } from '@nestjs/common';
import { StockMovementRefusedError } from '@saha-textile/core-domain';
import { describe, expect, it } from 'vitest';

import { OpeningStockService } from '../src/purchasing/opening-stock.service';
import { dayChecks } from './day-checks';
import { refusalsInWords } from './refusals-in-words';

refusalsInWords('pur_problem_');

/**
 * Opening stock (o01): the check, the one-time post with its cost layers, ledger rows and number,
 * the units each product counts as received (owner, 24 Nov), and the list of loads. Every store is
 * in memory; the real-database run is `purchasing-flow.test.ts`.
 */

/** The books start on 1 April 2026: a load stands on the day before, whenever it is keyed. */
const START = '2026-04-01';
const EVE = '2026-03-31';
const KEYED = '2026-11-24T06:00:00.000Z';

type Row = Record<string, unknown>;

const factOf = (o: Row = {}): Row => ({
	variantId: 'v1',
	productId: 'p1',
	sku: 'SAR-1',
	title: { en: 'Tant saree' },
	optionsLabel: '',
	productType: 'simple',
	soldBy: 'piece',
	tracked: true,
	...o,
});

const FACTS: Row[] = [
	factOf(),
	factOf({ variantId: 'v2', sku: 'SAR-2', title: { bn: 'তাঁত' } }),
	factOf({ variantId: 'v3', productId: 'p2', sku: 'FAB-1', soldBy: 'metre', title: { en: 'Mul cotton' } }),
	factOf({ variantId: 'v4', productId: 'p3', sku: 'GONE-1', title: {}, optionsLabel: 'Maroon' }),
	factOf({ variantId: 'v5', productId: 'p4', sku: 'BUN-1', productType: 'bundle' }),
	factOf({ variantId: 'v6', productId: 'p5', sku: 'MTO-1', tracked: false }),
	factOf({ variantId: 'v7', sku: 'OLD-1' }),
];

const rowOf = (o: Row = {}) =>
	({ row: 1, sku: 'SAR-1', quantity: 3, unitCostINR: 1_000, receivedOn: null, note: '', ...o }) as never;

interface Options {
	previous?: Row | null;
	/** Where the books start, as each read finds it: the last one stays. */
	starts?: string[];
	/** The SKUs the second look-up (inside the post) no longer finds. */
	goneOnPost?: string[];
	moveFails?: unknown;
	loads?: Row[];
}

function setup(o: Options = {}) {
	const layers: Row[] = [];
	const moves: Row[] = [];
	const saved: Row[] = [];
	const audit: { action: string; text: string }[] = [];
	const received: unknown[] = [];
	const numbered: unknown[] = [];
	const starts = [...(o.starts ?? [START])];
	const turns: unknown[] = [];
	let lookups = 0;
	const service = new OpeningStockService(
		{
			bySku: async (skus: readonly string[]) => {
				lookups += 1;
				const gone = lookups > 1 ? new Set(o.goneOnPost ?? []) : new Set<string>();
				return new Map(
					FACTS.filter(
						(fact) => skus.includes(fact['sku'] as string) && !gone.has(fact['sku'] as string),
					).map((fact) => [fact['sku'] as string, fact]),
				);
			},
			withMovements: async () => new Set(['v7']),
		} as never,
		{
			findByRequestKey: async () => o.previous ?? null,
			save: async (load: Row) => void saved.push(load),
			list: async () => o.loads ?? [],
		} as never,
		{
			createLayer: async (layer: Row, _context: object, on: string) => void layers.push({ ...layer, on }),
		} as never,
		{
			move: async (move: Row) => {
				if (o.moveFails) throw o.moveFails;
				moves.push(move);
			},
		} as never,
		// The number allocator's answers: the load's own number, and the one the next load would get.
		{
			issue: async (_kind: string, { date }: { date: string }) => {
				numbered.push(['issued', date]);
				return 'OS/25-26/000003';
			},
			preview: async (_kind: string, { date }: { date: string }) => {
				numbered.push(['shown', date]);
				return 'OS/25-26/000004';
			},
		} as never,
		{
			// Audit F-05: the default stock location the load is placed at.
			placeOf: async (id: string | null) => id ?? 'loc_main',
		} as never,
		{
			inTransaction: <T>(work: (context: object) => Promise<T>) => work({}),
			record: async (input: { action: string; text: string }) => void audit.push(input),
			nameOf: async (id: string | null) => (id ? 'Asha' : 'Someone'),
			names: async () => new Map([['adm_a', 'Asha']]),
		} as never,
		{
			addReceived: async (id: string, units: number, context: object) => void received.push([id, units, context]),
		} as never,
		{
			start: async () => (starts.length > 1 ? starts.shift() : starts[0]),
			hold: async (context: object) => void turns.push(context),
		} as never,
		dayChecks({ now: KEYED }),
	);
	return { service, layers, moves, saved, audit, received, numbered, turns };
}

async function codeOf(work: Promise<unknown>): Promise<{ code: string; message: string }> {
	try {
		await work;
	} catch (error) {
		const issue = ((error as BadRequestException).getResponse() as { issues: { code: string; message: string }[] })
			.issues[0];
		return { code: issue?.code ?? '', message: issue?.message ?? '' };
	}
	throw new Error('expected a refusal');
}

describe('opening stock (o01)', () => {
	it('checks every row: ready pieces and metres, unknown, bundle, untracked, repeated, moved, cost and date', async () => {
		const { service, numbered } = setup();
		const result = await service.check([
			rowOf(),
			rowOf({ row: 2, sku: ' FAB-1 ', quantity: 12.5, unitCostINR: 150 }),
			rowOf({ row: 3, sku: 'NOPE-1' }),
			rowOf({ row: 4, sku: '' }),
			rowOf({ row: 5, sku: 'BUN-1' }),
			rowOf({ row: 6, sku: 'MTO-1' }),
			rowOf({ row: 7, sku: 'OLD-1' }),
			rowOf({ row: 8, sku: 'SAR-2', unitCostINR: null }),
			// Within the books: those goods come on a purchase entry.
			rowOf({ row: 9, sku: 'GONE-1', receivedOn: START }),
			rowOf({ row: 10, sku: 'SAR-9', quantity: 1 }),
			rowOf({ row: 11, sku: 'SAR-9', quantity: 1 }),
		]);
		expect(result.rows.map((row) => row.result)).toEqual([
			'ready',
			'ready',
			'unknown_sku',
			'unknown_sku',
			'unknown_sku',
			'unknown_sku',
			'already_has_stock',
			'cost_missing',
			'date_invalid',
			'unknown_sku',
			'unknown_sku',
		]);
		expect(result.rows[0]).toMatchObject({ variantId: 'v1', title: 'Tant saree', soldBy: 'piece' });
		// A title with no English falls back to the SKU; an unknown row has neither.
		expect(result.rows[7]).toMatchObject({ title: 'SAR-2' });
		expect(result.rows[2]).toMatchObject({ variantId: null, title: null, soldBy: null });
		expect(result.counts).toEqual({
			ready: 2,
			readyPieces: 3,
			readyTenths: 125,
			costMissing: 1,
			unknownSku: 6,
			alreadyHasStock: 1,
			invalid: 1,
		});
		// The number shown is of the load's own day, like the one it gets.
		expect(result).toMatchObject({ on: EVE, nextNumber: 'OS/25-26/000004' });
		expect(numbered).toEqual([['shown', EVE]]);
	});

	it('takes goods received on any day up to the one before the books start', async () => {
		const { service } = setup();
		const judged = async (receivedOn: string) => (await service.check([rowOf({ receivedOn })])).rows[0]?.result;
		for (const day of [EVE, '2019-08-15']) expect(await judged(day), day).toBe('ready');
		// The first day of the books, the day it is keyed on, and one to come.
		for (const day of [START, '2026-11-24', '2027-03-31']) expect(await judged(day), day).toBe('date_invalid');
	});

	it('marks a SKU typed twice as repeated on both rows', async () => {
		const { service } = setup();
		const result = await service.check([rowOf(), rowOf({ row: 2, sku: 'SAR-1 ' })]);
		expect(result.rows.map((row) => row.result)).toEqual(['repeated', 'repeated']);
		expect(result.counts.invalid).toBe(2);
	});

	it('answers a repeated request key with the first load and posts nothing', async () => {
		const previous = { id: 'os_1', number: 'OS/2026-27/000003' };
		const { service, moves } = setup({ previous });
		expect(await service.post([rowOf()], 'key-1', 'adm_a')).toBe(previous);
		expect(moves).toEqual([]);
	});

	it('refuses while any row is not ready, saying how many', async () => {
		const { service } = setup();
		expect(await codeOf(service.post([rowOf({ sku: 'NOPE-1' })], 'key-2', 'adm_a'))).toEqual({
			code: 'rows_not_ready',
			message: '1 row is not ready. Fix or remove them first.',
		});
		expect(
			(await codeOf(service.post([rowOf({ sku: 'NOPE-1' }), rowOf({ row: 2, sku: 'NOPE-2' })], 'k', null)))
				.message,
		).toBe('2 rows are not ready. Fix or remove them first.');
	});

	it('counts nothing twice: an item with any stock or movement is refused, one counted since included', async () => {
		const { service, saved } = setup();
		expect((await service.check([rowOf({ sku: 'OLD-1' })])).rows[0]?.result).toBe('already_has_stock');
		expect((await codeOf(service.post([rowOf({ sku: 'OLD-1' })], 'key-3', 'adm_a'))).code).toBe('rows_not_ready');
		expect(saved).toEqual([]);
	});

	it('posts nothing when the books’ start moved between the check and the post', async () => {
		const { service, layers, moves, turns } = setup({ starts: [START, '2026-07-01'] });
		expect(await codeOf(service.post([rowOf()], 'key-3', 'adm_a'))).toEqual({
			code: 'opening_start_moved',
			message: 'The day the books start changed meanwhile. Check the rows again.',
		});
		// Read again in its own turn, before anything is written.
		expect([turns.length, layers.length, moves.length]).toEqual([1, 0, 0]);
	});

	it('posts layers, ledger rows, the record and the audit line, and counts the units as received', async () => {
		const { service, layers, moves, saved, audit, received, numbered } = setup();
		const load = await service.post(
			[
				rowOf(),
				rowOf({
					row: 2,
					sku: 'SAR-2',
					quantity: 2,
					unitCostINR: 900,
					receivedOn: '2026-03-14',
					note: 'Shelf B',
				}),
				rowOf({ row: 3, sku: 'FAB-1', quantity: 12.5, unitCostINR: 150 }),
				rowOf({ row: 4, sku: 'GONE-1', quantity: 1, unitCostINR: 500 }),
			],
			'key-4',
			'adm_a',
		);
		expect(load).toMatchObject({ postedBy: 'adm_a', on: EVE, totalUnits: 131, number: 'OS/25-26/000003' });
		expect(numbered).toContainEqual(['issued', EVE]);
		// Metres are tenths in stock, and their cost per metre becomes a cost per tenth.
		expect(load.rows.map((row) => [row.sku, row.quantity, row.unitCostINR, row.receivedOn, row.note])).toEqual([
			['SAR-1', 3, 1_000, null, ''],
			['SAR-2', 2, 900, '2026-03-14', 'Shelf B'],
			['FAB-1', 125, 15, null, ''],
			['GONE-1', 1, 500, null, ''],
		]);
		// What its paper calls each item stays with the load.
		expect(load.rows.map((row) => row.item)).toEqual([
			{ title: 'Tant saree', optionsLabel: '', soldBy: 'piece' },
			{ title: 'তাঁত', optionsLabel: '', soldBy: 'piece' },
			{ title: 'Mul cotton', optionsLabel: '', soldBy: 'metre' },
			{ title: 'GONE-1', optionsLabel: 'Maroon', soldBy: 'piece' },
		]);
		expect(load.totalValueINR).toBe(3_000 + 1_800 + 1_875 + 500);
		expect(layers.map((layer) => [layer['sourceType'], layer['quantityReceived'], layer['receivedAt']])).toEqual([
			['opening_stock', 3, `${EVE}T06:30:00.000Z`],
			['opening_stock', 2, '2026-03-14T06:30:00.000Z'],
			['opening_stock', 125, `${EVE}T06:30:00.000Z`],
			['opening_stock', 1, `${EVE}T06:30:00.000Z`],
		]);
		// The stock enters the books on the load's own day; when it was keyed stays beside it.
		expect(new Set([...layers, ...moves].map((row) => row['on']))).toEqual(new Set([EVE]));
		expect(new Set(moves.map((move) => move['at']))).toEqual(new Set([load.postedAt]));
		expect(moves.map((move) => [move['quantityDelta'], move['note'], move['source']])).toEqual([
			[3, null, 'opening_stock'],
			[2, 'Shelf B', 'opening_stock'],
			[125, null, 'opening_stock'],
			[1, null, 'opening_stock'],
		]);
		// Audit F-05: layers and moves alike are placed at the default stock location.
		expect(new Set([...layers, ...moves].map((row) => row['locationId']))).toEqual(new Set(['loc_main']));
		expect(saved).toEqual([load]);
		expect(audit[0]?.text).toBe(
			`Asha posted opening stock ${load.number}: 4 SKUs, 6 pieces and 12.5 m, ₹7,175 at cost.`,
		);
		// Two rows of one product add up, and metres count in tenths; added in the load's own step.
		expect(received).toEqual([
			['p1', 5, {}],
			['p2', 125, {}],
			['p3', 1, {}],
		]);
	});

	it('refuses a SKU that left the catalogue between the check and the post', async () => {
		const { service, received } = setup({ goneOnPost: ['SAR-1'] });
		expect(await codeOf(service.post([rowOf()], 'key-5', 'adm_a'))).toEqual({
			code: 'unknown_sku',
			message: 'SAR-1 is not in the catalogue.',
		});
		expect(received).toEqual([]);
	});

	it('turns a stock race and a second load of the same SKU into refusals, and passes anything else on', async () => {
		expect(
			(await codeOf(setup({ moveFails: new StockMovementRefusedError('v1') }).service.post([rowOf()], 'k', null)))
				.code,
		).toBe('stock_moved_meanwhile');
		expect(
			(
				await codeOf(
					setup({ moveFails: Object.assign(new Error('dup'), { code: 11000 }) }).service.post(
						[rowOf()],
						'k',
						null,
					),
				)
			).code,
		).toBe('already_has_stock');
		await expect(setup({ moveFails: new Error('disk full') }).service.post([rowOf()], 'k', null)).rejects.toThrow(
			'disk full',
		);
		await expect(setup({ moveFails: 'offline' }).service.post([rowOf()], 'k', null)).rejects.toBe('offline');
	});

	it('lists loads with who posted them, and their value only for stock cost', async () => {
		const loads = [
			{
				id: 'os_2',
				number: 'OS/2',
				postedAt: KEYED,
				postedBy: 'adm_a',
				rows: [{}, {}],
				totalUnits: 5,
				totalValueINR: 900,
			},
			{
				id: 'os_1',
				number: 'OS/1',
				postedAt: KEYED,
				postedBy: null,
				rows: [{}],
				totalUnits: 1,
				totalValueINR: 10,
			},
			{
				id: 'os_0',
				number: 'OS/0',
				postedAt: KEYED,
				postedBy: 'adm_gone',
				rows: [],
				totalUnits: 0,
				totalValueINR: 0,
			},
		];
		const { service } = setup({ loads });
		expect(await service.list(true)).toEqual([
			{
				id: 'os_2',
				number: 'OS/2',
				postedAt: KEYED,
				postedBy: 'adm_a',
				postedByName: 'Asha',
				skus: 2,
				totalUnits: 5,
				totalValueINR: 900,
			},
			{
				id: 'os_1',
				number: 'OS/1',
				postedAt: KEYED,
				postedBy: null,
				postedByName: null,
				skus: 1,
				totalUnits: 1,
				totalValueINR: 10,
			},
			{
				id: 'os_0',
				number: 'OS/0',
				postedAt: KEYED,
				postedBy: 'adm_gone',
				postedByName: null,
				skus: 0,
				totalUnits: 0,
				totalValueINR: 0,
			},
		]);
		expect((await service.list(false)).map((load) => load.totalValueINR)).toEqual([null, null, null]);
	});
});
