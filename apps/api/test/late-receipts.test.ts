import type { EntryAgainstCount, PurchaseEntry, StockCount, StockCountLine } from '@saha-textile/contracts';
import { type StockLayerRow, StockMovementRefusedError } from '@saha-textile/core-domain';
import { describe, expect, it, vi } from 'vitest';

import {
	CountAgainController,
	LateReceipts,
	type ReceivedGoods,
	type TakenFromCount,
} from '../src/purchasing/late-receipts';

/**
 * A bill entered after a stock count: what the real-books test (`late-receipts-replica-set.test.ts`) doesn't meet.
 * Counts of every location, counts posted before they kept their layers, several bill lines of one item, and what a
 * reader without cost is told.
 */
const CONTEXT = { session: 'tx' } as never;
const ACTING = { actor: 'adm_1', at: '2026-05-08T06:00:00.000Z' };
const BILL = { id: 'pi_2', number: 'PE/2' };

const line = (over: Partial<StockCountLine> = {}): StockCountLine => ({
	variantId: 'v1',
	productId: 'p1',
	sku: 'SAR-1',
	title: 'Tant saree',
	optionsLabel: '',
	imageUrl: null,
	soldBy: 'piece',
	atStart: 5,
	soldDuring: 0,
	expected: 5,
	counted: 10,
	difference: 5,
	valueINR: 5_000,
	note: null,
	countedBy: 'adm_1',
	countedAt: '2026-05-01T06:00:00.000Z',
	recount: false,
	beingChecked: 0,
	soldToShip: 0,
	...over,
});
const count = (over: Partial<StockCount> = {}) =>
	({
		id: 'sc_1',
		number: 'SC/1',
		locationId: 'loc_shop',
		startedAt: '2026-05-01T04:00:00.000Z',
		postedAt: '2026-05-02T06:00:00.000Z',
		posting: {
			adjustmentNumber: 'SA/1',
			journalNumbers: [],
			itcReversedINR: 0,
			locationId: 'loc_shop',
			layers: [{ variantId: 'v1', layerId: 'made', quantity: 5 }],
		},
		yearEnd: null,
		lines: [line()],
		...over,
	}) as StockCount & { postedAt: string };
const layer = (over: Partial<StockLayerRow> = {}): StockLayerRow => ({
	id: 'made',
	variantId: 'v1',
	receivedAt: '2026-05-02T06:00:00.000Z',
	sourceType: 'manual_adjustment',
	sourceNumber: 'SA/1',
	purchaseInvoiceId: null,
	sourceLineId: null,
	entryLineId: null,
	quantityReceived: 5,
	quantityRemaining: 5,
	unitCostINR: 1_000,
	inputTaxRatePct: null,
	locationId: 'loc_shop',
	...over,
});
const ITEM = { variantId: 'v1', productId: 'p1', sku: 'SAR-1', soldBy: 'piece', units: 5 } as const;
const goods = (over: Partial<ReceivedGoods> = {}): ReceivedGoods => ({
	items: [{ ...ITEM, layers: [{ layerId: 'bill', units: 5, unitCostINR: 1_100 }] }],
	receivedOn: '2026-04-30',
	locationId: 'loc_shop',
	...over,
});

function build(
	parts: {
		counts?: StockCount[];
		layers?: StockLayerRow[];
		there?: { locationId: string; onHand: number; held: number; reserved: number }[];
		near?: { year: string; closed: boolean } | null;
		home?: string | null;
		waiting?: unknown[];
	} = {},
) {
	const all = parts.counts ?? [count()];
	const counts = {
		countedFrom: vi.fn(async () => all.flatMap((one) => one.lines.map((of) => ({ count: one, line: of })))),
		keepCameWith: vi.fn(async () => undefined),
		findById: vi.fn(async (id: string) => all.find((one) => one.id === id) ?? null),
	};
	const movement = {
		move: vi.fn(async () => undefined),
		consumeLayer: vi.fn(async () => undefined),
		locationStock: vi.fn(async () => parts.there ?? []),
	};
	const layers = { releaseFifo: vi.fn(async () => undefined) };
	const books = {
		countGainTurnedBack: vi.fn(async (..._args: unknown[]) => undefined),
		countGainRestored: vi.fn(async () => undefined),
	};
	const turns = { takeTurns: vi.fn(async () => undefined) };
	const entries = { toCountAgain: vi.fn(async () => parts.waiting ?? []) };
	const home = parts.home === undefined ? 'loc_home' : parts.home;
	const service = new LateReceipts(
		counts as never,
		{ layersOf: async () => parts.layers ?? [layer()] },
		movement as never,
		layers as never,
		{ placeOf: async (id) => id ?? home },
		books,
		{ nearestYearEnd: async () => (parts.near ?? null) as never },
		entries as never,
		{
			byVariants: async (ids: readonly string[]) =>
				ids
					.filter((id) => id !== 'gone')
					.map((variantId) => ({ variantId, sku: 'SAR-1', soldBy: 'piece', lastCostINR: 1_000 })) as never,
		},
		turns,
	);
	return { service, counts, movement, layers, books, turns, entries };
}

describe('what the posting window says of a count', () => {
	const met = (parts: Parameters<typeof build>[0], over: Partial<ReceivedGoods> = {}, seeCost = true) =>
		build(parts).service.met(goods(over), null, seeCost);

	it('leaves the gain out for a reader who does not see cost', async () => {
		expect(await met({}, {}, false)).toEqual([expect.objectContaining({ takes: 5, gainINR: null })]);
	});

	it('sets each item of a bill against its own line of the count', async () => {
		const posting = {
			...count().posting,
			layers: [
				{ variantId: 'v1', layerId: 'made', quantity: 5 },
				{ variantId: 'v2', layerId: 'made_2', quantity: 2 },
			],
		} as StockCount['posting'];
		// 5 sarees found over at 1,000 and 2 blouses at 900; the bill has the 5 sarees and 3 blouses.
		const lines = [line(), line({ variantId: 'v2', sku: 'BLO-2', counted: 7, difference: 2, valueINR: 1_800 })];
		const made = layer({
			id: 'made_2',
			variantId: 'v2',
			quantityReceived: 2,
			quantityRemaining: 2,
			unitCostINR: 900,
		});
		const items = [
			...goods().items,
			{
				...ITEM,
				variantId: 'v2',
				sku: 'BLO-2',
				units: 3,
				layers: [{ layerId: 'bill_2', units: 3, unitCostINR: 950 }],
			},
		];
		expect(await met({ counts: [count({ lines, posting })], layers: [layer(), made] }, { items })).toEqual([
			expect.objectContaining({ variantId: 'v1', units: 5, takes: 5, unseen: 0, gainINR: 5_000 }),
			expect.objectContaining({ variantId: 'v2', units: 3, takes: 2, unseen: 1, gainINR: 1_800 }),
		]);
	});

	it('says nothing of a count that neither had the goods nor missed them', async () => {
		// The first count had them all: the second, of a later day, has nothing to say.
		const later = line({ countedAt: '2026-05-05T06:00:00.000Z', difference: 0, valueINR: 0 });
		const second = count({ id: 'sc_2', number: 'SC/2', lines: [later] });
		expect((await met({ counts: [count(), second] })).map((row) => row.number)).toEqual(['SC/1']);
	});

	it('goes by the day the count was started for a line that kept no moment of its own', async () => {
		expect(await met({ counts: [count({ lines: [line({ countedAt: null })] })] })).toEqual([
			expect.objectContaining({ day: '2026-05-01', takes: 5 }),
		]);
	});

	it('finds the pieces of a count posted before it kept its layers by its number', async () => {
		const older = (posting: StockCount['posting']) => count({ posting });
		const kept = { adjustmentNumber: 'SA/1', journalNumbers: [], itcReversedINR: 0 };
		const others = [layer({ id: 'other', sourceNumber: 'SA/9' }), layer({ id: 'bought', sourceType: 'purchase' })];
		expect(await met({ counts: [older(kept)], layers: [...others, layer()] })).toEqual([
			expect.objectContaining({ takes: 5 }),
		]);
		expect(await met({ counts: [older(null)], layers: [layer({ sourceNumber: 'SC/1' })] })).toEqual([
			expect.objectContaining({ takes: 5 }),
		]);
		// Its pieces can't be told from others: nothing is taken, and the item is counted again.
		expect(await met({ counts: [older(kept)], layers: others })).toEqual([
			expect.objectContaining({ takes: 0, unseen: 5 }),
		]);
	});

	it('takes from a count of every location only what is still free at the place it corrected', async () => {
		const every = count({ locationId: null, posting: { ...count().posting, locationId: null } as never });
		const free = (onHand: number, held = 0, reserved = 0) => [
			{ locationId: 'loc_shop', onHand: 50, held: 0, reserved: 0 },
			{ locationId: 'loc_home', onHand, held, reserved },
		];
		const takes = async (parts: Parameters<typeof build>[0]) =>
			(await met({ counts: [every], ...parts })).map((row) => [row.takes, row.unseen]);
		expect(await takes({ there: free(9) })).toEqual([[5, 0]]);
		expect(await takes({ there: free(6, 2, 1) })).toEqual([[3, 2]]);
		expect(await takes({ there: free(9), layers: [layer({ quantityRemaining: 1 })] })).toEqual([[1, 4]]);
		expect(await takes({ there: free(1, 2) })).toEqual([[0, 5]]);
		expect(await takes({})).toEqual([[0, 5]]);
	});
});

describe('posting the bill', () => {
	it('takes its turn with the counts before it reads any', async () => {
		const { service, turns, counts } = build({ counts: [] });
		expect(await service.take(goods(), BILL, null, ACTING, CONTEXT)).toEqual({ taken: [], again: [], said: '' });
		expect(turns.takeTurns).toHaveBeenCalledWith(['stockCount'], null, CONTEXT);
		expect(turns.takeTurns.mock.invocationCallOrder[0]).toBeLessThan(
			counts.countedFrom.mock.invocationCallOrder[0] as number,
		);
	});

	it('stands in for the pieces already sold line by line, the first line first', async () => {
		const { service, movement, layers } = build({ layers: [layer({ quantityRemaining: 1 })] });
		const threeLines = [
			{ layerId: 'line_1', units: 3, unitCostINR: 1_100 },
			{ layerId: 'line_2', units: 1, unitCostINR: 900 },
			{ layerId: 'line_3', units: 1, unitCostINR: 5_000 },
		];
		const { taken, said } = await service.take(
			goods({ items: [{ ...ITEM, layers: threeLines }] }),
			BILL,
			null,
			ACTING,
			CONTEXT,
		);
		// 4 of the 5 are gone: 3 at 100 more, 1 at 100 less, so 200 more in all.
		expect(taken).toEqual([
			{
				row: {
					countId: 'sc_1',
					number: 'SC/1',
					day: '2026-05-01',
					variantId: 'v1',
					units: 5,
					gainINR: 5_000,
					countLayerId: 'made',
					swapped: [
						{ layerId: 'line_1', units: 3 },
						{ layerId: 'line_2', units: 1 },
					],
				},
				costINR: 200,
				on: '2026-05-02',
				yearEnd: false,
				place: 'loc_shop',
			},
		]);
		expect(said).toMatch(/^ Stock count SC\/1 of 2026-05-01 had .*\(SAR-1\) already, found over: counted once/);
		// The count's layer gives its 5 up on the count's day in the books; the 4 gone from it come back first.
		expect(layers.releaseFifo.mock.calls).toEqual([
			[{ variantId: 'v1', allocations: [{ layerId: 'made', quantity: 4 }], on: '2026-05-08' }, CONTEXT],
		]);
		expect(movement.consumeLayer.mock.calls).toEqual([
			['made', 5, CONTEXT, '2026-05-02'],
			['line_1', 3, CONTEXT, '2026-05-08'],
			['line_2', 1, CONTEXT, '2026-05-08'],
		]);
		expect(movement.move).toHaveBeenCalledWith(
			expect.objectContaining({ quantityDelta: -5, on: '2026-05-02', locationId: 'loc_shop' }),
			CONTEXT,
		);
		expect(movement.move).toHaveBeenCalledWith(expect.not.objectContaining({ guardLocation: true }), CONTEXT);
	});

	it('guards the place a count of every location corrected, when the bill is of another', async () => {
		const { service, movement } = build({
			counts: [count({ locationId: null, posting: null })],
			layers: [layer({ sourceNumber: 'SC/1' })],
			there: [{ locationId: 'loc_home', onHand: 5, held: 0, reserved: 0 }],
		});
		await service.take(goods(), BILL, null, ACTING, CONTEXT);
		expect(movement.move).toHaveBeenCalledWith(
			expect.objectContaining({ locationId: 'loc_home', guardLocation: true, referenceNumber: 'SC/1' }),
			CONTEXT,
		);
	});

	it('names no place in a shop that keeps no locations', async () => {
		const posting = { ...count().posting, locationId: null } as never;
		const { service, movement } = build({ counts: [count({ locationId: null, posting })], home: null });
		await service.take(goods({ locationId: null }), BILL, null, ACTING, CONTEXT);
		expect(movement.move).toHaveBeenCalledWith(
			expect.not.objectContaining({ locationId: expect.anything() }),
			CONTEXT,
		);
	});

	it('dates a year-end count on the last day of its year, and knows whether that year is still open', async () => {
		const closing = count({
			yearEnd: { year: '2025-26', yearEnd: '2026-03-31', differencesTo: 'closing_year' } as never,
		});
		const booked = async (near: { year: string; closed: boolean } | null) =>
			(await build({ counts: [closing], near }).service.take(goods(), BILL, null, ACTING, CONTEXT)).taken[0];
		expect(await booked({ year: '2025-26', closed: false })).toMatchObject({ on: '2026-03-31', yearEnd: true });
		expect(await booked({ year: '2025-26', closed: true })).toMatchObject({ yearEnd: false });
		expect(await booked({ year: '2026-27', closed: false })).toMatchObject({ yearEnd: false });
		expect(await booked(null)).toMatchObject({ yearEnd: false });
	});

	it('books each count once for all its items, as the poster may', async () => {
		const { service, books } = build();
		const taken = (countId: string, variantId: string, gainINR: number, costINR = 0): TakenFromCount => ({
			row: {
				countId,
				number: countId.toUpperCase(),
				day: '2026-05-01',
				variantId,
				units: 1,
				gainINR,
				countLayerId: 'made',
				swapped: [],
			},
			costINR,
			on: '2026-05-02',
			yearEnd: false,
			place: 'loc_shop',
		});
		const booked = (id: string, items: unknown[]) => [
			BILL,
			{ id, number: id.toUpperCase(), on: '2026-05-02', yearEnd: false, locationId: 'loc_shop' },
			items,
			'2026-05-08',
			CONTEXT,
			'adm_1',
			true,
		];
		await service.post(
			[taken('sc_1', 'v1', 100), taken('sc_1', 'v2', 50, 7), taken('sc_2', 'v1', 30)],
			BILL,
			{ ...ACTING, mayPostWhenClosed: true },
			CONTEXT,
		);
		expect(books.countGainTurnedBack.mock.calls).toEqual([
			booked('sc_1', [
				{ variantId: 'v1', gainINR: 100, costINR: 0 },
				{ variantId: 'v2', gainINR: 50, costINR: 7 },
			]),
			booked('sc_2', [{ variantId: 'v1', gainINR: 30, costINR: 0 }]),
		]);
		await service.post([taken('sc_1', 'v1', 100)], BILL, ACTING, CONTEXT);
		expect(books.countGainTurnedBack.mock.lastCall?.at(-1)).toBe(false);
	});
});

describe('voiding the bill', () => {
	const row = (over: Partial<EntryAgainstCount> = {}): EntryAgainstCount => ({
		countId: 'sc_1',
		number: 'SC/1',
		day: '2026-05-01',
		variantId: 'v1',
		units: 5,
		gainINR: 5_000,
		countLayerId: 'made',
		swapped: [],
		...over,
	});
	const reversed = count({ id: 'sc_2', reversal: { adjustmentNumber: 'SA/3' } as never });

	it('gives back only to counts that still stand', async () => {
		const { service } = build({ counts: [count(), reversed] });
		const mine = row();
		expect(
			await service.standing({ againstCounts: [mine, row({ countId: 'sc_2' }), row({ countId: 'gone' })] }),
		).toEqual([mine]);
		expect(await service.standing({})).toEqual([]);
	});

	it('leaves the count what other bills took, and stops when it was reversed meanwhile', async () => {
		const other = {
			entryId: 'pi_9',
			number: 'PE/9',
			units: 1,
			goodsOn: '2026-04-30',
			enteredOn: '2026-05-06',
			gainINR: 0,
		};
		const own = { ...other, entryId: BILL.id, number: BILL.number };
		const { service, counts, layers, movement, books } = build({
			counts: [count({ lines: [line({ cameWith: [other, own] }), line({ variantId: 'v2' })] }), reversed],
		});
		await service.giveBack([row({ units: 1 })], BILL, ACTING, CONTEXT);
		expect(counts.keepCameWith.mock.calls).toEqual([['sc_1', 'v1', [other], CONTEXT]]);
		expect(layers.releaseFifo).toHaveBeenCalledTimes(1);
		expect(movement.consumeLayer).not.toHaveBeenCalled();
		expect(books.countGainRestored).toHaveBeenCalledWith(
			{ ...BILL, voidedOn: '2026-05-08' },
			'sc_1',
			CONTEXT,
			'adm_1',
		);
		for (const countId of ['sc_2', 'gone'])
			await expect(service.giveBack([row({ countId })], BILL, ACTING, CONTEXT)).rejects.toBeInstanceOf(
				StockMovementRefusedError,
			);
	});

	it('reads a line that lost its list as one no bill took from', async () => {
		const { service, counts } = build();
		await service.giveBack([row()], BILL, ACTING, CONTEXT);
		expect(counts.keepCameWith.mock.calls).toEqual([['sc_1', 'v1', [], CONTEXT]]);
	});
});

describe('the items to count again', () => {
	const again = (variantId: string, countedIn: string | null = null) => ({
		variantId,
		units: 2,
		countId: 'sc_1',
		countNumber: 'SC/1',
		countDay: '2026-05-01',
		countedIn,
	});
	const waiting = [
		{
			id: 'pi_3',
			number: 'PE/3',
			locationId: 'loc_shop',
			goodsReceivedOn: '2026-04-29',
			countAgain: [again('v1'), again('v2', 'sc_4'), again('gone')],
		},
		{ id: 'pi_4', number: 'PE/4', locationId: 'loc_shop', goodsReceivedOn: '2026-04-30' },
	] as Partial<PurchaseEntry>[];
	const reader = (...permissions: string[]) => ({ userId: 'adm_1', permissions }) as never;

	it('lists each once with its bill and the count that did not see it, the cost only for those who see it', async () => {
		const { service, entries } = build({ waiting });
		const listed = await service.toCountAgain(reader('stock.cost'), ['loc_shop']);
		expect(entries.toCountAgain).toHaveBeenCalledWith(['loc_shop']);
		expect(listed).toEqual([
			{
				item: { variantId: 'v1', sku: 'SAR-1', soldBy: 'piece', lastCostINR: 1_000 },
				locationId: 'loc_shop',
				units: 2,
				entryId: 'pi_3',
				entryNumber: 'PE/3',
				goodsOn: '2026-04-29',
				countNumber: 'SC/1',
				countDay: '2026-05-01',
			},
		]);
		expect((await service.toCountAgain(reader('stock_count.count'), null))[0]?.item.lastCostINR).toBeNull();
	});

	it('is read for the places the reader works for', async () => {
		const toCountAgain = vi.fn(async () => []);
		const controller = new CountAgainController({ toCountAgain } as never, { listReach: async () => ['loc_shop'] });
		const who = reader('stock_count.count');
		expect(await controller.again(who)).toEqual([]);
		expect(toCountAgain).toHaveBeenCalledWith(who, ['loc_shop']);
	});
});
