import { describe, expect, it, vi } from 'vitest';

import { YearEndStockService } from '../src/ledger/year-end-stock';

/**
 * The stock a year closes on (audit 2 A-27, FY 2025-26 V-17; owner-approved 12 Dec 2026, second-pass review): full
 * counts near the year's end settle a warehouse, further ones only with a reason; cycle counts and the owner's note
 * settle it too; a count's lines are worked to 31 March by the day movements happened.
 */

const SPAN = { from: '2026-04-01', to: '2027-03-31' };
const WAREHOUSES = [
	{ id: 'loc_bar', name: 'Bar' },
	{ id: 'loc_shop', name: 'Shop' },
];

const line = (variantId: string, counted: number | null, countedAt: string | null = null) => ({
	variantId,
	productId: `p_${variantId}`,
	sku: `SKU-${variantId}`,
	title: `Item ${variantId}`,
	soldBy: 'piece',
	counted,
	countedAt,
});
const count = (id: string, over: Record<string, unknown> = {}) => ({
	id,
	number: `SC/${id}`,
	locationId: 'loc_bar',
	status: 'posted',
	scope: { kind: 'all' },
	startedAt: '2027-03-31T04:00:00.000Z',
	totals: { skus: 2, counted: 2 },
	lines: [line('v1', 5), line('v2', 0)],
	...over,
});

interface Parts {
	counts?: Record<string, unknown>[];
	setting?: unknown;
	entries?: unknown[];
	events?: (input: { after: string; until: unknown; locationId: string | null }) => Map<string, number>;
	locationStock?: { variantId: string; locationId: string; onHand: number }[];
	items?: Map<string, { onHand: number }>;
	pageSize?: number;
	profile?: unknown;
	years?: Record<string, unknown>;
}

function build(parts: Parts = {}) {
	const all = parts.counts ?? [];
	const counts = {
		// The list leaves the lines out, a page at a time.
		list: vi.fn(async ({ page, pageSize }: { page: number; pageSize: number }) => {
			const size = parts.pageSize ?? pageSize;
			const items = all.slice((page - 1) * size, page * size).map(({ lines: _l, ...rest }) => rest);
			return { items, total: all.length };
		}),
		findById: vi.fn(async (id: string) => all.find((c) => c.id === id) ?? null),
	};
	const events = {
		movedBetween: vi.fn(async (input: { after: string; until: unknown; locationId: string | null }) =>
			parts.events ? parts.events(input) : new Map<string, number>(),
		),
	};
	const service = new YearEndStockService(
		counts as never,
		{
			variantIdsInScope: vi.fn(async () => ['v1', 'v2', 'v3']),
			items: vi.fn(async () => parts.items ?? new Map()),
		} as never,
		{ locationStock: vi.fn(async () => parts.locationStock ?? []) } as never,
		events as never,
		{ get: vi.fn(async () => ({ yearEndCount: parts.setting })) } as never,
		{
			ruleSetEntries: vi.fn(
				async () =>
					parts.entries ?? [{ key: 'count_roll_days', from: '2000-04-01', to: null, days: 30, kinds: null }],
			),
		} as never,
		{
			getProfile: vi.fn(async () =>
				parts.profile === undefined ? { booksStartOn: '2025-04-01' } : parts.profile,
			),
		} as never,
		{ get: vi.fn(async (year: string) => parts.years?.[year] ?? null) } as never,
	);
	return { service, counts, events };
}

describe('the rules a year’s stock is settled by (A-27)', () => {
	it('takes the company’s own distance, else RS-STOCK’s in force on the year end, else none', async () => {
		expect(await build({ setting: { rollDays: 10, cycleCounts: true } }).service.rules('2027-03-31')).toEqual({
			rollDays: 10,
			rollDaysFrom: 'company',
			cycleCounts: true,
		});
		expect(await build({ setting: { cycleCounts: false } }).service.rules('2027-03-31')).toEqual({
			rollDays: 30,
			rollDaysFrom: 'rule_data',
			cycleCounts: false,
		});
		expect(await build({ entries: [] }).service.rules('2027-03-31')).toEqual({
			rollDays: null,
			rollDaysFrom: 'none',
			cycleCounts: false,
		});
	});

	it('reads every page of counts, not only the first', async () => {
		const many = Array.from({ length: 5 }, (_, i) => count(`sc_${i}`));
		const { service, counts } = build({ counts: many, pageSize: 2 });
		expect((await service.allCounts()).map((c) => c.id)).toEqual(['sc_0', 'sc_1', 'sc_2', 'sc_3', 'sc_4']);
		expect(counts.list).toHaveBeenCalledTimes(3);
		expect((await build({ counts: [] }).service.allCounts()).length).toBe(0);
	});
});

describe('each warehouse’s year-end stock (A-27, V-17, SC2)', () => {
	it('settles a warehouse by a full count on the year end or within the distance, never a partial or open one', async () => {
		const { service } = build({
			counts: [
				count('sc_bar', { startedAt: '2027-04-20T04:00:00.000Z' }),
				// A list of items at the shop is no year-end count, and an open count holds the year.
				count('sc_shop_part', { locationId: 'loc_shop', scope: { kind: 'skus' } }),
				count('sc_shop_open', { locationId: 'loc_shop', status: 'counting' }),
				// A count of everything with a stocked line left blank never settles.
				count('sc_shop_blank', { locationId: 'loc_shop', totals: { skus: 2, counted: 1 } }),
				// Counts of other years.
				count('sc_old', { startedAt: '2026-01-10T04:00:00.000Z' }),
			],
		});
		const result = await service.evaluate(SPAN, WAREHOUSES, {});
		expect(result).toMatchObject({ posted: 1, open: 1, unsettled: 1 });
		expect(result.stock.locations).toEqual([
			{
				locationId: 'loc_bar',
				name: 'Bar',
				how: 'worked_back',
				countId: 'sc_bar',
				countNumber: 'SC/sc_bar',
				countedOn: '2027-04-20',
				daysFromYearEnd: 20,
				mark: null,
				notCountedItems: null,
			},
			expect.objectContaining({ locationId: 'loc_shop', how: null, countId: null, daysFromYearEnd: null }),
		]);
		expect(result.stock).toMatchObject({ yearEnd: '2027-03-31', rollDays: 30, farCounts: [] });
	});

	it('lists a count further than the distance, settling only once accepted with a reason; a count of every location covers all', async () => {
		const late = count('sc_late', { startedAt: '2027-06-15T04:00:00.000Z' });
		const mark = { reason: 'Counted after the rush', by: 'adm_ca', byName: 'Rina', at: '2027-06-20T00:00:00.000Z' };
		const plain = await build({ counts: [late] }).service.evaluate(SPAN, WAREHOUSES, {});
		expect(plain.stock.farCounts).toEqual([
			{
				countId: 'sc_late',
				number: 'SC/sc_late',
				locationId: 'loc_bar',
				countedOn: '2027-06-15',
				daysFromYearEnd: 76,
				accepted: null,
			},
		]);
		expect(plain.unsettled).toBe(2);
		const accepted = await build({ counts: [late] }).service.evaluate(SPAN, WAREHOUSES, {
			stockCountsAccepted: { sc_late: mark },
		});
		expect(accepted.stock.locations[0]).toMatchObject({ how: 'worked_back', daysFromYearEnd: 76, mark });
		expect(accepted.stock.farCounts[0]?.accepted).toEqual(mark);
		// With no distance anywhere, only a count on the year end needs no reason.
		const none = await build({
			counts: [late, count('sc_all', { locationId: null })],
			entries: [],
		}).service.evaluate(SPAN, WAREHOUSES, {});
		expect(none.stock.locations.map((l) => [l.how, l.countId])).toEqual([
			['counted_on_year_end', 'sc_all'],
			['counted_on_year_end', 'sc_all'],
		]);
	});

	it('settles a warehouse by cycle counts that counted every item held at the year end, by the day things happened', async () => {
		const parts: Parts = {
			setting: { cycleCounts: true },
			counts: [
				count('sc_q1', {
					startedAt: '2026-06-10T04:00:00.000Z',
					scope: { kind: 'skus' },
					lines: [line('v1', 4)],
				}),
				count('sc_q3', {
					startedAt: '2026-12-10T04:00:00.000Z',
					locationId: null,
					scope: { kind: 'skus' },
					lines: [line('v2', 3), line('v3', null)],
				}),
			],
			// Now the bar holds v1 5, v2 2, v3 0 and the shop v3 1; v3 came into the bar after the year end.
			locationStock: [
				{ variantId: 'v1', locationId: 'loc_bar', onHand: 5 },
				{ variantId: 'v2', locationId: 'loc_bar', onHand: 2 },
				{ variantId: 'v3', locationId: 'loc_shop', onHand: 1 },
			],
			events: ({ locationId }) => new Map(locationId === 'loc_bar' ? [['v3', -2]] : []),
		};
		const result = await build(parts).service.evaluate(SPAN, WAREHOUSES, {});
		// The bar held v3 at 2 on 31 March and no count of the year counted it; the shop's v3 neither.
		expect(result.stock.locations.map((l) => [l.how, l.notCountedItems])).toEqual([
			[null, 1],
			[null, 1],
		]);
		const covered = await build({
			...parts,
			events: () => new Map(),
			locationStock: parts.locationStock?.filter((r) => r.variantId !== 'v3'),
		}).service.evaluate(SPAN, WAREHOUSES, {});
		expect(covered.stock.locations.map((l) => [l.how, l.notCountedItems])).toEqual([
			['cycle_counts', 0],
			['cycle_counts', 0],
		]);
		expect(covered).toMatchObject({ posted: 0, unsettled: 0 });
	});

	it('settles a warehouse with the owner’s not-counted note, one for a warehouse or every one', async () => {
		const note = {
			reason: 'Godown flooded in March',
			by: 'adm_owner',
			byName: 'Owner',
			at: '2027-04-02T00:00:00.000Z',
		};
		const one = await build().service.evaluate(SPAN, WAREHOUSES, { stockNotCounted: { loc_shop: note } });
		expect(one.stock.locations.map((l) => [l.how, l.mark])).toEqual([
			[null, null],
			['not_counted', note],
		]);
		const every = await build().service.evaluate(SPAN, WAREHOUSES, { stockNotCounted: { '*': note } });
		expect(every.stock.locations.map((l) => l.how)).toEqual(['not_counted', 'not_counted']);
	});
});

describe('a count’s lines worked to the year end (A-27, SA 501)', () => {
	const late = count('sc_late', {
		startedAt: '2027-04-20T04:00:00.000Z',
		lines: [line('v1', 40, '2027-04-20T05:00:00.000Z'), line('v2', null)],
	});

	it('works a count after the year end back by what happened between, the books from what is on hand now', async () => {
		const { service, events } = build({
			counts: [late],
			// 12 in and 7 out between 31 March and the count; 5 more in since the count.
			events: ({ until }) => new Map([['v1', until === null ? 10 : 5]]),
			locationStock: [{ variantId: 'v1', locationId: 'loc_bar', onHand: 46 }],
		});
		const lines = await service.workedBack(SPAN, 'sc_late');
		expect(lines).toMatchObject({
			countId: 'sc_late',
			countedOn: '2027-04-20',
			yearEnd: '2027-03-31',
			direction: 'back',
		});
		expect(lines.lines).toEqual([
			{
				variantId: 'v1',
				sku: 'SKU-v1',
				title: 'Item v1',
				soldBy: 'piece',
				counted: 40,
				movedBetween: 5,
				booksAtYearEnd: 36,
				physicalAtYearEnd: 35,
				differenceAtYearEnd: -1,
			},
			expect.objectContaining({
				variantId: 'v2',
				counted: null,
				physicalAtYearEnd: null,
				differenceAtYearEnd: null,
			}),
		]);
		// Up to when each line was counted (the count's start for one never counted), its own corrections left out.
		expect(events.movedBetween.mock.calls[0]?.[0]).toMatchObject({
			after: '2027-03-31T18:29:59.999Z',
			until: new Map([
				['v1', '2027-04-20T05:00:00.000Z'],
				['v2', '2027-04-20T04:00:00.000Z'],
			]),
			excludeReferenceId: 'sc_late',
		});
	});

	it('works a count before the year end forward, and a count of every location from every location’s stock', async () => {
		const early = count('sc_early', {
			locationId: null,
			startedAt: '2027-03-21T04:00:00.000Z',
			lines: [line('v1', 40)],
		});
		const { service } = build({
			counts: [early],
			events: ({ until }) => new Map([['v1', until === null ? 0 : -3]]),
			items: new Map([['v1', { onHand: 38 }]]),
		});
		const lines = await service.workedBack(SPAN, 'sc_early');
		expect(lines.direction).toBe('forward');
		expect(lines.lines[0]).toMatchObject({ movedBetween: -3, booksAtYearEnd: 38, physicalAtYearEnd: 37 });
		const onTheDay = await build({ counts: [count('sc_day', { locationId: null })] }).service.workedBack(
			SPAN,
			'sc_day',
		);
		expect(onTheDay.direction).toBe('none');
		expect(onTheDay.lines[0]).toMatchObject({ movedBetween: 0, booksAtYearEnd: 0, physicalAtYearEnd: 5 });
	});

	it('says a count it can’t find is missing', async () => {
		await expect(build().service.workedBack(SPAN, 'sc_gone')).rejects.toMatchObject({
			response: { message: 'stock_count_not_found' },
		});
	});
});

describe('the year end nearest a count (A-27, V-17)', () => {
	it('is the nearer of the count’s own year end and the one before, with its distance and whether it is closed', async () => {
		const { service } = build({ years: { '2026-27': { closedAt: '2027-05-01T00:00:00.000Z' } } });
		expect(await service.nearestYearEnd('2027-04-20')).toEqual({
			year: '2026-27',
			yearEnd: '2027-03-31',
			newYear: '2027-28',
			days: 20,
			within: true,
			closed: true,
		});
		expect(await service.nearestYearEnd('2027-03-05')).toMatchObject({ days: -26, within: true, closed: true });
		expect(await service.nearestYearEnd('2027-06-30')).toMatchObject({ year: '2026-27', days: 91, within: false });
		expect(await service.nearestYearEnd('2027-12-01')).toMatchObject({ year: '2027-28', closed: false });
	});

	it('reads the company’s first month, a year before the books start as none, and no distance as the day only', async () => {
		const july = build({ profile: { financialYearStartMonth: 7, booksStartOn: null }, entries: [] });
		expect(await july.service.nearestYearEnd('2027-07-02')).toMatchObject({
			yearEnd: '2027-06-30',
			days: 2,
			within: false,
		});
		expect(await july.service.nearestYearEnd('2027-06-30')).toMatchObject({ days: 0, within: true });
		expect(await build({ profile: null }).service.nearestYearEnd('2027-04-02')).toMatchObject({ within: true });
		expect(await build().service.nearestYearEnd('2025-03-20')).toBeNull();
	});
});
