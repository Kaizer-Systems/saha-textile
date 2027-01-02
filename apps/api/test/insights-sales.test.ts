import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { INSIGHT_PRICE_BANDS, InsightReturnsByStateResponse } from '@saha-textile/contracts';
import { INSIGHT_PRICE_BAND_LIMITS } from '@saha-textile/core-domain';
import { describe, expect, it, vi } from 'vitest';

import { bucketSums, InsightsSalesService, titleOf, totalsOf } from '../src/insights/insights-sales.service';

import { context, fakeRepo, NOW, principal, SETTINGS, sums } from './insights-fixtures';
import { refusalsInWords } from './refusals-in-words';

refusalsInWords('ins_problem_');

/** Business Insights: Overview, Sales, Customers, Money, and the Deep dive groups A, D, E, F and G. */

const OWNER = principal(['insights.index', 'stock.cost', 'accounts.index']);
const NO_COST = principal(['insights.index']);
const q = (over: Record<string, unknown> = {}) => ({ preset: 'this_month', compare: 'last_year', ...over }) as never;
/** Settings › Shipping as saved: India the company's own country unless a test says otherwise. */
const shipping = (homeCountry: string | null = 'IN') => ({
	getSettings: vi.fn(async () => (homeCountry ? ({ homeCountry } as never) : null)),
});
const service = (repo = fakeRepo(), home: string | null = 'IN') => ({
	repo,
	sales: new InsightsSalesService(context(repo), shipping(home)),
});
const day = (key: string | null, over = {}, split: string | null = null) => ({ key, split, sums: sums(over) });

describe('price bands', () => {
	it('are the contracts’ bands, repeated in core because core takes only types from contracts', () => {
		expect(INSIGHT_PRICE_BAND_LIMITS).toEqual(INSIGHT_PRICE_BANDS);
	});
});

describe('helpers', () => {
	it('sums days into weeks, moved by a number of days, skipping ungrouped rows', () => {
		const out = bucketSums(
			[day('2026-11-24', { sales: 10 }), day('2026-11-25', { sales: 5 }), day(null, { sales: 99 })],
			'week',
			7,
		);
		expect(out.get('2026-11-30')?.sales).toBe(15);
		expect(out.size).toBe(1);
	});

	it('makes tiles, leaving margin out without stock.cost', () => {
		expect(totalsOf(sums({ sales: 100, orders: 2, taxable: 90, cost: 40 }), 5, true)).toMatchObject({
			aov: 50,
			returns: 5,
			margin: 50,
		});
		expect(totalsOf(sums(), 0, false).margin).toBeNull();
	});

	it('names a product by its title or its id', () => {
		expect(titleOf({ en: 'Red Katan' }, 'p1')).toEqual({ en: 'Red Katan' });
		expect(titleOf(undefined, 'p1')).toEqual({ en: 'p1' });
	});
});

describe('overview and series', () => {
	it('adds tiles and buckets for the range and the compare range', async () => {
		const repo = fakeRepo({
			grouped: vi.fn(async (slice: { range: { from: string } }, dim: string | null) =>
				dim === 'day'
					? [
							day('2026-11-02', { sales: 1000, orders: 2, pieces: 3, newCustomers: 1, customers: 2 }),
							day('2026-11-03', { sales: 500, orders: 1, customers: 1 }),
						]
					: slice.range.from.startsWith('2026')
						? // One of the first day's two customers bought again on the second: two customers, not three.
							[day(null, { sales: 1500, orders: 3, pieces: 3, newCustomers: 1, customers: 2 })]
						: [day(null, { sales: 800, orders: 2, customers: 2 })],
			),
			returnsByDay: vi.fn(async (slice: { range: { from: string } }) =>
				slice.range.from === '2026-11-01'
					? [{ day: '2026-11-03', amount: 100, pieces: 1 }]
					: [{ day: '2025-11-03', amount: 50, pieces: 1 }],
			),
		});
		const { sales } = service(repo);
		const out = await sales.overview(OWNER, q());
		expect(out.totals).toMatchObject({ sales: 1500, orders: 3, customers: 2, newCustomers: 1, returns: 100 });
		expect(out.totals.margin).toBe(0);
		expect(out.compareTotals).toMatchObject({ sales: 800, customers: 2, returns: 50 });
		expect(out.granularity).toBe('day');
		expect(out.spark.find((point) => point.start === '2026-11-03')).toMatchObject({ sales: 500, returns: 100 });
		expect(out.spark.find((point) => point.start === '2026-11-10')).toMatchObject({ sales: 0, returns: 0 });
	});

	it('has no compare figures when compare is off, and clamps the first week to the range', async () => {
		const repo = fakeRepo({
			grouped: vi.fn(async () => [day('2026-09-01', { sales: 10, orders: 1 })]),
			returnsByDay: vi.fn(async () => [{ day: '2026-09-01', amount: 5, pieces: 1 }]),
		});
		const out = await service(repo).sales.overview(
			NO_COST,
			q({ preset: 'custom', from: '2026-09-01', to: '2026-11-28', compare: 'none' }),
		);
		expect(out.compareTotals).toBeNull();
		expect(out.granularity).toBe('week');
		expect(out.spark[0]).toMatchObject({ start: '2026-09-01', sales: 10, returns: 5 });
		expect(out.totals.margin).toBeNull();
	});

	it('draws a figure over time with the compare range on the same dates, seasons and notes', async () => {
		const repo = fakeRepo({
			grouped: vi.fn(async (slice: { range: { from: string } }) =>
				slice.range.from.startsWith('2026')
					? [day('2026-10-20', { sales: 300, orders: 3 }), day('2026-09-10', { sales: 1 })]
					: [day('2025-10-20', { sales: 200, orders: 2 }), day('2025-12-15', { sales: 5 })],
			),
			notes: vi.fn(async () => [
				{
					id: 'n1',
					day: '2026-10-20',
					text: 'Sale',
					by: 'Owner',
					createdById: 'u-owner',
					createdAt: NOW.toISOString(),
				},
			]),
		});
		const out = await service(repo).sales.series(
			OWNER,
			q({ preset: 'custom', from: '2026-10-01', to: '2026-11-29', measure: 'aov' }),
		);
		expect(out.granularity).toBe('day');
		expect(out.points.find((point) => point.start === '2026-10-20')?.value).toBe(100);
		expect(out.comparePoints.find((point) => point.start === '2026-10-20')?.value).toBe(100);
		expect(out.seasons.map((season) => season.id)).toEqual(['puja26', 'wed26']);
		expect(out.notes).toEqual([
			{ id: 'n1', day: '2026-10-20', text: 'Sale', by: 'Owner', createdAt: NOW.toISOString(), mine: true },
		]);
		const plain = await service(fakeRepo()).sales.series(
			OWNER,
			q({ preset: 'this_fy', compare: 'none', granularity: 'month' }),
		);
		expect(plain.comparePoints).toEqual([]);
		expect(plain.granularity).toBe('month');
	});

	it('counts a customer once in each week, however many days they bought on', async () => {
		const repo = fakeRepo({
			// Both days of the week of 7 September hold the same customer: the days add up to three.
			grouped: vi.fn(async () => [
				day('2026-09-08', { sales: 10, orders: 1, customers: 1 }),
				day('2026-09-10', { sales: 20, orders: 2, customers: 2 }),
			]),
			customerOrders: vi.fn(async (slice: { range: { from: string } }) =>
				slice.range.from.startsWith('2026')
					? [
							{
								customerId: 'c1',
								orders: [
									{ day: '2026-09-08', sales: 10 },
									{ day: '2026-09-10', sales: 15 },
								],
							},
							{ customerId: 'c2', orders: [{ day: '2026-09-10', sales: 5 }] },
						]
					: [{ customerId: 'c1', orders: [{ day: '2025-09-02', sales: 5 }] }],
			),
		});
		const out = await service(repo).sales.series(
			OWNER,
			q({ preset: 'custom', from: '2026-09-02', to: '2026-11-28', measure: 'customers', granularity: 'week' }),
		);
		expect(out.points.slice(0, 3)).toEqual([
			{ start: '2026-09-02', value: 0 },
			{ start: '2026-09-07', value: 2 },
			{ start: '2026-09-14', value: 0 },
		]);
		// Last year's days sit on this year's dates; one before the first full week stays in the first bucket.
		expect(out.comparePoints[0]).toEqual({ start: '2026-09-02', value: 1 });
		const alone = await service(repo).sales.series(
			OWNER,
			q({ preset: 'last_30_days', compare: 'none', measure: 'customers' }),
		);
		expect(alone.comparePoints).toEqual([]);
	});

	it('refuses a cost figure without stock.cost', async () => {
		await expect(service().sales.series(NO_COST, q({ measure: 'margin' }))).rejects.toBeInstanceOf(
			ForbiddenException,
		);
		expect((await service().sales.series(NO_COST, q({ measure: 'sales' }))).points.length).toBeGreaterThan(0);
	});
});

describe('breakdown conditions', () => {
	it('passes valid conditions to the summaries and refuses ones the sales summaries lack', async () => {
		const repo = fakeRepo({ grouped: vi.fn(async () => []) });
		const conditions = { match: 'all', filters: [{ field: 'payment', op: 'in', values: ['upi', 'card'] }] };
		await service(repo).sales.breakdown(OWNER, q({ dim: 'kind', measure: 'sales', top: 5, conditions }));
		expect(repo.grouped).toHaveBeenCalledWith(expect.objectContaining({ conditions }), 'kind', null);
		await expect(
			service(repo).sales.breakdown(
				OWNER,
				q({
					dim: 'kind',
					measure: 'sales',
					top: 5,
					conditions: { match: 'all', filters: [{ field: 'x', op: 'is', values: [] }] },
				}),
			),
		).rejects.toBeInstanceOf(BadRequestException);
	});
});

describe('breakdown', () => {
	it('keeps the top groups, labels them and adds the compare figure', async () => {
		const repo = fakeRepo({
			grouped: vi.fn(async (slice: { range: { from: string } }, dim: string | null, _split: string | null) => {
				if (dim === null) return [day(null, { sales: 1000 })];
				if (slice.range.from.startsWith('2025')) return [day('k1', { sales: 100 }, 'new')];
				return [
					day('k1', { sales: 500 }, 'new'),
					day('k1', { sales: 100 }, 'returning'),
					day('k2', { sales: 300 }, 'new'),
					day('unlabelled', { sales: 200 }, null),
					day('k3', { sales: 1 }, 'new'),
				];
			}),
		});
		const out = await service(repo).sales.breakdown(
			OWNER,
			q({ dim: 'kind', split: 'customerType', top: 3, withCompare: true, measure: 'sales' }),
		);
		expect(out.rows.map((row) => [row.key, row.splitKey, row.value, row.compareValue])).toEqual([
			['k1', 'new', 500, 100],
			['k1', 'returning', 100, 0],
			['k2', 'new', 300, 0],
			['unlabelled', null, 200, 0],
		]);
		expect(out.rows[0]?.label).toEqual({ en: 'L:k1' });
		expect(out.rows[3]?.label).toBe('unlabelled');
		expect(out.rows[0]?.splitLabel).toEqual({ en: 'L:new' });
		expect(out.total).toBe(1000);
	});

	it('orders time groups by date, without compare or split', async () => {
		const repo = fakeRepo({
			grouped: vi.fn(async (_s: unknown, dim: string | null) =>
				dim ? [day('2026-11', { sales: 5 }), day('2026-10', { sales: 9 })] : [],
			),
		});
		const out = await service(repo).sales.breakdown(
			OWNER,
			q({ dim: 'month', top: 1, withCompare: false, measure: 'sales' }),
		);
		expect(out.rows.map((row) => row.key)).toEqual(['2026-10', '2026-11']);
		expect(out.rows[0]?.compareValue).toBeNull();
		expect(out.total).toBe(0);
		const none = await service(repo).sales.breakdown(
			OWNER,
			q({ dim: 'month', top: 2, withCompare: true, compare: 'none', measure: 'sales' }),
		);
		expect(none.rows[0]?.compareValue).toBeNull();
	});

	it('orders hours as numbers', async () => {
		const repo = fakeRepo({
			grouped: vi.fn(async (_s: unknown, dim: string | null) =>
				dim ? [day('10', { sales: 5 }), day('2', { sales: 9 }), day('0', { sales: 1 })] : [],
			),
		});
		const out = await service(repo).sales.breakdown(
			OWNER,
			q({ dim: 'hour', top: 5, withCompare: false, measure: 'sales' }),
		);
		expect(out.rows.map((row) => row.key)).toEqual(['0', '2', '10']);
	});

	it('breaks ties between groups by their key', async () => {
		const repo = fakeRepo({
			grouped: vi.fn(async (_s: unknown, dim: string | null) =>
				dim ? [day('b', { sales: 5 }), day('a', { sales: 5 })] : [],
			),
		});
		const out = await service(repo).sales.breakdown(
			OWNER,
			q({ dim: 'kind', top: 5, withCompare: false, measure: 'sales' }),
		);
		expect(out.rows.map((row) => row.key)).toEqual(['a', 'b']);
	});

	it('labels a split whose label is missing by its key and an empty group as null', async () => {
		const repo = fakeRepo({
			grouped: vi.fn(async (_s: unknown, dim: string | null) =>
				dim ? [day(null, { sales: 5 }, 'unlabelled')] : [],
			),
		});
		const out = await service(repo).sales.breakdown(
			OWNER,
			q({ dim: 'occasion', split: 'colour', top: 5, withCompare: false, measure: 'sales' }),
		);
		expect(out.rows[0]).toMatchObject({ key: 'null', label: 'null', splitLabel: 'unlabelled' });
	});

	it('paints colour rows with every colour of their swatch where the colour has one', async () => {
		const repo = fakeRepo({
			grouped: vi.fn(async (_s: unknown, dim: string | null) =>
				dim
					? [
							day('red', { sales: 9 }),
							day('black-green', { sales: 7 }),
							day('blue', { sales: 5 }),
							day(null, { sales: 1 }),
						]
					: [],
			),
		});
		const out = await service(repo).sales.breakdown(
			OWNER,
			q({ dim: 'colour', top: 5, withCompare: false, measure: 'sales' }),
		);
		expect(out.rows.map((row) => [row.key, row.swatch, row.moreSwatches])).toEqual([
			['red', '#b22222', undefined],
			['black-green', '#000000', ['#2e7d32']],
			['blue', undefined, undefined],
			['null', undefined, undefined],
		]);
		expect(out.rows[0]).not.toHaveProperty('moreSwatches');
		expect(repo.swatches).toHaveBeenCalledWith(['red', 'black-green', 'blue']);
		await service(repo).sales.breakdown(OWNER, q({ dim: 'kind', top: 5, withCompare: false, measure: 'sales' }));
		expect(repo.swatches).toHaveBeenCalledTimes(1);
	});
});

describe('a ranking per split (the best-sellers race)', () => {
	const months = [
		day('p1', { sales: 900 }, '2026-10'),
		day('p2', { sales: 500 }, '2026-10'),
		day('p3', { sales: 100 }, '2026-10'),
		day('p3', { sales: 800 }, '2026-11'),
		day('p2', { sales: 800 }, '2026-11'),
		day(null, { sales: 50 }, '2026-11'),
	];
	const kinds = [
		day('p1', { sales: 900 }, 'k1'),
		day('p2', { sales: 100 }, 'k1'),
		day('p2', { sales: 1200 }, 'k2'),
		day('p3', { sales: 900 }, 'unlabelled'),
		day('p3', { sales: 10 }, 'k1'),
		day(null, { sales: 50 }, null),
	];
	const grouped = vi.fn(async (_s: unknown, dim: string | null, split: string | null) => {
		if (dim === null) return [day(null, { sales: 3000 })];
		return split === 'kind' ? kinds : months;
	});

	it("keeps each month's own top, each row naming its kind", async () => {
		const repo = fakeRepo({ grouped });
		const out = await service(repo).sales.breakdown(
			OWNER,
			q({ dim: 'product', split: 'month', top: 2, perSplit: true, withKind: true, measure: 'sales' }),
		);
		expect(out.rows.map((row) => [row.splitKey, row.key, row.value, row.kindKey])).toEqual([
			['2026-10', 'p1', 900, 'k1'],
			['2026-10', 'p2', 500, 'k2'],
			['2026-11', 'p2', 800, 'k2'],
			['2026-11', 'p3', 800, 'unlabelled'],
		]);
		expect(out.rows[0]?.kindLabel).toEqual({ en: 'L:k1' });
		expect(out.rows[3]?.kindLabel).toBe('unlabelled');
		expect(repo.labels).toHaveBeenCalledWith('kind', ['k1', 'k2', 'unlabelled']);
		const all = await service(repo).sales.breakdown(
			OWNER,
			q({ dim: 'product', split: 'month', top: 9, perSplit: true, withKind: true, measure: 'sales' }),
		);
		expect(all.rows.at(-1)).toMatchObject({ key: 'null', kindKey: null, kindLabel: null });
	});

	it('ranks all splits together without the switch, without a split, and along time', async () => {
		const repo = fakeRepo({ grouped });
		const together = await service(repo).sales.breakdown(
			OWNER,
			q({ dim: 'product', split: 'month', top: 1, measure: 'sales' }),
		);
		expect(together.rows.map((row) => row.key)).toEqual(['p2', 'p2']);
		expect(together.rows[0]).not.toHaveProperty('kindKey');
		const unsplit = await service(repo).sales.breakdown(
			OWNER,
			q({ dim: 'product', top: 1, perSplit: true, measure: 'sales' }),
		);
		expect(unsplit.rows.map((row) => row.key)).toEqual(['p2', 'p2']);
		const time = await service(repo).sales.breakdown(
			OWNER,
			q({ dim: 'month', split: 'product', top: 1, perSplit: true, measure: 'sales' }),
		);
		expect(time.rows).toHaveLength(6);
	});

	it("names a group's kind by its biggest share, and asks for no kind names when none is known", async () => {
		const repo = fakeRepo({
			grouped: vi.fn(async (_s: unknown, dim: string | null, split: string | null) =>
				dim === null ? [] : split === 'kind' ? [day('p1', { sales: 1 }, null)] : [day('p1', { sales: 1 })],
			),
		});
		const out = await service(repo).sales.breakdown(
			OWNER,
			q({ dim: 'product', top: 5, withKind: true, measure: 'sales' }),
		);
		expect(out.rows[0]).toMatchObject({ kindKey: null, kindLabel: null });
		expect(repo.labels).not.toHaveBeenCalledWith('kind', expect.anything());
	});
});

describe('A, why sales moved', () => {
	it('builds the price, volume and mix bridge against last year when compare is off', async () => {
		const repo = fakeRepo({
			grouped: vi.fn(async (slice: { range: { from: string } }) =>
				slice.range.from.startsWith('2026')
					? [day('p1', { measured: 12, sales: 1320 })]
					: [day('p1', { measured: 10, sales: 1000 })],
			),
		});
		const out = await service(repo).sales.bridge(OWNER, q({ compare: 'none' }));
		expect(out).toMatchObject({
			previous: 1000,
			volume: 200,
			price: 120,
			mix: 0,
			current: 1320,
			compareRange: { from: '2025-11-01' },
		});
		const withCompare = await service(repo).sales.bridge(OWNER, q({ compare: 'previous' }));
		expect(withCompare.compareRange?.from).toBe('2026-10-03');
	});

	it('lays out a year of days, three financial years of months and festival lift', async () => {
		const repo = fakeRepo({
			grouped: vi.fn(
				async (slice: { range: { from: string; to: string } }, dim: string | null, split: string | null) => {
					if (dim === 'day' && split === 'market') {
						return slice.range.from === '2026-09-23' || slice.range.from === '2026-11-15'
							? [day('2026-09-23', { sales: 300 }, 'india'), day('2026-11-15', { sales: 300 }, 'india')]
							: [
									day('2026-08-26', { sales: 2800 }, 'india'),
									day('2026-10-18', { sales: 2800 }, 'india'),
								];
					}
					if (dim === 'month') return [day('2024-04', { sales: 7 }), day('2026-11', { sales: 9 })];
					return [day('2026-11-29', { sales: 42 })];
				},
			),
		});
		const { sales } = service(repo);
		const calendar = await sales.calendar(OWNER);
		expect(calendar.days).toHaveLength(365);
		expect(calendar.days.at(-1)).toEqual({ day: '2026-11-29', sales: 42 });
		expect(calendar.days[0]?.sales).toBe(0);
		const wheel = await sales.seasonWheel(OWNER);
		expect(wheel.years.map((year) => year.fy)).toEqual([2024, 2025, 2026]);
		expect(wheel.years[0]?.months[0]).toBe(7);
		expect(wheel.years[2]?.months[7]).toBe(9);
		expect(wheel.years[2]?.months[8]).toBeNull();
		const festivals = await sales.festivalLift(OWNER);
		expect(festivals.needsSetting).toBe(false);
		expect(festivals.rows.map((row) => row.seasonId)).toEqual(['puja26', 'puja25', 'wed26']);
		expect(festivals.rows[0]?.abroad).toBeNull();
	});

	it('rings the season wheel from the company’s own year start (owner lock, 12 Dec 2026)', async () => {
		const grouped = vi.fn(async () => [day('2024-07', { sales: 7 }), day('2026-11', { sales: 9 })]);
		const repo = fakeRepo({ grouped });
		const ctx = context(repo);
		Object.assign(ctx, { company: { getProfile: async () => ({ financialYearStartMonth: 7 }) } });
		const wheel = await new InsightsSalesService(ctx, shipping()).seasonWheel(OWNER);
		expect(grouped).toHaveBeenCalledWith(
			{ range: { from: '2024-07-01', to: '2026-11-29' }, filters: {} },
			'month',
			null,
		);
		expect(wheel.startMonth).toBe(7);
		expect(wheel.years.map((year) => year.fy)).toEqual([2024, 2025, 2026]);
		expect([wheel.years[0]?.months[0], wheel.years[2]?.months[4], wheel.years[2]?.months[5]]).toEqual([7, 9, null]);
		// The default year (the setting's own, April) when the profile is not saved.
		expect((await service(repo).sales.seasonWheel(OWNER)).startMonth).toBe(4);
	});

	it('says festival lift needs seasons when none are set', async () => {
		const repo = fakeRepo({ settings: vi.fn(async () => ({ ...SETTINGS, seasons: [] })) });
		expect(await service(repo).sales.festivalLift(OWNER)).toEqual({ needsSetting: true, rows: [] });
	});

	it('estimates the coming weeks only once there is a year of sales', async () => {
		const short = await service(
			fakeRepo({ grouped: vi.fn(async () => [day('2026-10-01', { sales: 10 })]) }),
		).sales.forecast(OWNER);
		expect(short.enough).toBe(false);
		expect(short.weeks).toHaveLength(26);
		const empty = await service(fakeRepo()).sales.forecast(OWNER);
		expect(empty.enough).toBe(false);
		const long = await service(
			fakeRepo({
				grouped: vi.fn(async () => [
					day('2025-09-29', { sales: 100 }),
					day('2025-11-30', { sales: 100 }),
					day('2026-11-23', { sales: 130 }),
				]),
			}),
		).sales.forecast(OWNER);
		expect(long.enough).toBe(true);
		expect(long.weeks).toHaveLength(34);
		expect(long.weeks.at(-1)).toMatchObject({ actual: null });
		expect(long.weeks.at(-1)?.estimate).not.toBeNull();
	});

	it('compares a sale event with what was expected', async () => {
		const events = [
			{
				id: 'ev1',
				name: { en: 'Puja sale' },
				kind: 'sale',
				from: '2026-09-20',
				to: '2026-09-22',
				discounts: 500,
			},
			{ id: 'ev2', name: { en: 'Launch' }, kind: 'launch', from: '2026-11-01', to: '2026-11-02', discounts: 0 },
		];
		const repo = fakeRepo({
			events: vi.fn(async () => events),
			grouped: vi.fn(async (slice: { range: { from: string } }, dim: string | null) => {
				if (dim === null) return [day(null, { sales: slice.range.from.startsWith('2026') ? 1100 : 1000 })];
				return slice.range.from.startsWith('2026')
					? [day('2026-09-21', { sales: 500 })]
					: [day('2025-09-21', { sales: 70 })];
			}),
		});
		const out = await service(repo).sales.events(OWNER, undefined);
		expect(out.events.map((event) => event.id)).toEqual(['ev1', 'ev2']);
		expect(out.selected?.id).toBe('ev1');
		expect(out.selected?.days.find((row) => row.day === '2026-09-21')).toMatchObject({ actual: 500, expected: 11 });
		expect(out.selected?.days[0]?.expected).toBeNull();
		expect(out.selected?.discounts).toBe(500);
		expect((await service(repo).sales.events(OWNER, 'ev2')).selected?.id).toBe('ev2');
		expect(await service(fakeRepo()).sales.events(OWNER, undefined)).toEqual({ events: [], selected: null });
	});
});

describe('D, customers', () => {
	const customers = [
		{
			customerId: 'c1',
			orders: [
				{ day: '2026-10-01', sales: 5000 },
				{ day: '2026-11-20', sales: 3000 },
			],
		},
		{ customerId: 'c2', orders: [{ day: '2026-11-10', sales: 2000 }] },
	];

	it('groups customers, builds cohorts and the gap to the second order', async () => {
		const repo = fakeRepo({ customerOrders: vi.fn(async () => customers) });
		const { sales } = service(repo);
		const rfm = await sales.rfm(OWNER);
		expect(rfm.asOf).toBe('2026-11-29');
		expect(rfm.segments.reduce((total, segment) => total + segment.customers, 0)).toBe(2);
		const cohorts = await sales.cohorts(OWNER);
		expect(cohorts.cohorts.find((row) => row.month === '2026-10')?.retained[0]).toBe(100);
		const gap = await sales.repeatGap(OWNER);
		expect(gap).toMatchObject({ medianDays: 50, repeatRate: 50 });
		expect(gap.buckets[1]).toEqual({ key: '31_60', share: 100 });
	});

	it('copes with no customers', async () => {
		const gap = await service().sales.repeatGap(OWNER);
		expect(gap).toMatchObject({ medianDays: null, repeatRate: 0 });
		const old = await service(
			fakeRepo({
				customerOrders: vi.fn(async () => [{ customerId: 'c', orders: [{ day: '2024-01-01', sales: 1 }] }]),
			}),
		).sales.cohorts(OWNER);
		expect(old.cohorts).toEqual([]);
	});

	it('lists sales abroad by country with the most used currency', async () => {
		const repo = fakeRepo({
			grouped: vi.fn(async () => [
				day('US', { sales: 100, fees: 4, markup: 6 }, 'USD'),
				day('US', { sales: 10 }, 'INR'),
				day('GB', { sales: 300 }, 'GBP'),
			]),
		});
		const out = await service(repo).sales.abroad(OWNER, q());
		expect(out.rows).toEqual([
			{ country: 'GB', currency: 'GBP', sales: 300, paypalFees: 0, markup: 0 },
			{ country: 'US', currency: 'USD', sales: 110, paypalFees: 4, markup: 6 },
		]);
		expect(repo.grouped.mock.calls[0]?.[0]).toMatchObject({ filters: { market: 'abroad' } });
	});
});

describe('E, money', () => {
	const books = [
		{
			groupId: 'g1',
			groupName: 'Direct',
			ledgerId: 'l1',
			ledgerName: 'Courier',
			systemKey: 'courier_charges',
			amount: 200,
		},
		{
			groupId: 'g2',
			groupName: 'Indirect',
			ledgerId: 'l2',
			ledgerName: 'Gateway',
			systemKey: 'gateway_charges',
			amount: 50,
		},
		{ groupId: 'g2', groupName: 'Indirect', ledgerId: 'l3', ledgerName: 'Rent', systemKey: 'rent', amount: 1000 },
		{ groupId: 'g2', groupName: 'Indirect', ledgerId: 'l4', ledgerName: 'Tea', systemKey: null, amount: 30 },
		{
			groupId: 'g1',
			groupName: 'Direct',
			ledgerId: 'l5',
			ledgerName: 'COGS',
			systemKey: 'cost_of_goods_sold',
			amount: 9999,
		},
		{ groupId: 'g3', groupName: 'Other', ledgerId: 'l6', ledgerName: 'Refund', systemKey: null, amount: -5 },
	];

	it('works out what one average order leaves', async () => {
		const repo = fakeRepo({
			grouped: vi.fn(async (slice: { filters: { market?: string } }) => [
				day(
					null,
					slice.filters.market
						? {
								sales: 2000,
								gst: 100,
								cost: 800,
								shipping: 2100,
								shippingGst: 100,
								fees: 20,
								markup: 60,
								orders: 2,
							}
						: { orders: 4 },
				),
			]),
			expenses: vi.fn(async () => books),
		});
		const out = await service(repo).sales.unitEconomics(OWNER, {
			preset: 'this_month',
			compare: 'none',
			market: 'abroad',
		} as never);
		// No bill names a parcel: ₹200 of courier bills over all four orders, and the answer says it is that average.
		// 1,000 − 50 − 400 + (2,100 − 100) ÷ 2 of delivery − 50 − 10 − 20 + 30
		expect(out).toMatchObject({
			orders: 2,
			bill: 1000,
			gst: 50,
			cost: 400,
			delivery: 1000,
			courier: 50,
			courierFrom: 'average',
			fees: 10,
			packing: 20,
			markup: 30,
			left: 1500,
		});
		// The bills name the parcels of one of the two orders abroad, ₹3,000: that is what sending one abroad costs.
		const billed = vi.fn(async () => ({ orders: 1, amount: 3000 }));
		const own = await service(fakeRepo({ ...repo, courierBilled: billed })).sales.unitEconomics(OWNER, {
			preset: 'this_month',
			compare: 'none',
			market: 'abroad',
		} as never);
		expect(own).toMatchObject({ courier: 3000, courierFrom: 'parcels', left: -1450 });
		expect(billed).toHaveBeenCalledWith({ range: out.range, filters: { market: 'abroad' } });
		// The books hold ₹500 of gateway charges, ₹30 of it PayPal's: the rest is what India's two orders cost to be paid.
		const india = await service(
			fakeRepo({
				grouped: vi.fn(async (slice: { filters: { market?: string } }) => [
					day(null, slice.filters.market ? { sales: 2000, orders: 2 } : { orders: 4, fees: 30 }),
				]),
				expenses: vi.fn(async () => [
					{
						groupId: 'g2',
						groupName: 'Indirect',
						ledgerId: 'l9',
						ledgerName: 'Gateway charges',
						systemKey: 'gateway_charges',
						amount: 500,
					},
				]),
			}),
		).sales.unitEconomics(OWNER, { preset: 'this_month', compare: 'none', market: 'india' } as never);
		// 1,000 − (500 − 30) ÷ 2 − 20 of packing
		expect(india).toMatchObject({ bill: 1000, fees: 235, left: 745 });
		const empty = await service(fakeRepo()).sales.unitEconomics(principal(['insights.index', 'stock.cost']), {
			preset: 'this_month',
			compare: 'none',
			market: 'india',
		} as never);
		// Without Accounts the courier's cost is not worked out, and the answer says so.
		expect(empty).toMatchObject({ orders: 0, bill: 0, courier: 0, courierFrom: 'hidden' });
		expect(
			await service(fakeRepo()).sales.unitEconomics(OWNER, {
				preset: 'this_month',
				compare: 'none',
				market: 'india',
			} as never),
		).toMatchObject({ courier: 0, courierFrom: 'none' });
		await expect(
			service().sales.unitEconomics(NO_COST, { preset: 'this_month', compare: 'none', market: 'india' } as never),
		).rejects.toBeInstanceOf(ForbiddenException);
	});

	it('walks from what was paid down to profit, using the books', async () => {
		const repo = fakeRepo({
			grouped: vi.fn(async () => [
				day(null, {
					sales: 10000,
					gst: 500,
					cost: 4000,
					shipping: 315,
					shippingGst: 15,
					fees: 77,
					orders: 10,
				}),
			]),
			// Credit notes of the dates: a saree back on the shelf, a price cut, and a lost parcel the courier paid 100 for.
			creditsByPart: vi.fn(async () => [
				{ part: 'returned', credited: 420, gst: 20, cost: 150, claims: 0, delivery: 0 },
				{ part: 'price_cut', credited: 105, gst: 5, cost: 0, claims: 0, delivery: 0 },
				{ part: 'undelivered', credited: 315, gst: 15, cost: 0, claims: 100, delivery: 50 },
			]),
			expenses: vi.fn(async () => books),
		});
		const out = await service(repo).sales.profit(OWNER, q());
		expect(out).toMatchObject({
			paid: 10000,
			returns: 420,
			priceCuts: 105,
			undelivered: 215,
			// 500 less the 40 of GST given back; 4,000 less the 150 of cost back on the shelf.
			gst: 460,
			cost: 3850,
			// ₹300 of delivery before GST, less the 50 given back with the lost parcel.
			delivery: 250,
			couriers: 200,
			fees: 50,
			packing: 200,
			running: 1025,
			// 10,000 − 420 − 105 − 215 − 460 − 3,850 + 250 − 200 − 50 − 200 − 1,025
			profit: 3725,
			filtered: false,
		});
		// One filter: the shop's couriers (200) and running costs (1,025) stay out, and the charges are the payments' own 77.
		// 10,000 − 420 − 105 − 215 − 460 − 3,850 + 250 − 77 − 200
		expect(await service(repo).sales.profit(OWNER, q({ market: 'abroad' }))).toMatchObject({
			filtered: true,
			couriers: 0,
			running: 0,
			fees: 77,
			packing: 200,
			profit: 4923,
		});
		const noBooks = await service(
			fakeRepo({ grouped: vi.fn(async () => [day(null, { sales: 100, fees: 7 })]) }),
		).sales.profit(OWNER, q());
		expect(noBooks.fees).toBe(7);
		await expect(service().sales.profit(principal(['insights.index', 'stock.cost']), q())).rejects.toBeInstanceOf(
			ForbiddenException,
		);
	});

	it('lists running costs by head, leaving out the cost of goods and credits', async () => {
		const out = await service(fakeRepo({ expenses: vi.fn(async () => books) })).sales.costs(OWNER, q());
		expect(out.groups.map((group) => [group.id, group.value, group.children.length])).toEqual([
			['g2', 1080, 3],
			['g1', 200, 1],
		]);
		await expect(service().sales.costs(NO_COST, q())).rejects.toBeInstanceOf(ForbiddenException);
	});
});

describe('F, orders and delivery', () => {
	it('counts orders flowing from placing to doorstep', async () => {
		const path = (statuses: string[], over = {}) => ({
			statuses,
			paid: true,
			cancelled: false,
			returned: false,
			undelivered: false,
			...over,
		});
		const repo = fakeRepo({
			orderPaths: vi.fn(async () => [
				path(['awaiting_payment'], { paid: false }),
				path(['cancelled'], { paid: false, cancelled: true }),
				path(['placed', 'cancelled'], { cancelled: true }),
				path(['placed']),
				path(['placed', 'packed']),
				path(['placed', 'packed', 'shipped'], { undelivered: true }),
				path(['placed', 'packed', 'shipped']),
				path(['placed', 'shipped', 'delivered'], { returned: true }),
				path(['placed', 'delivered']),
			]),
		});
		const out = await service(repo).sales.flow(OWNER, q());
		const link = (source: string, target: string) =>
			out.links.find((item) => item.source === source && item.target === target)?.value;
		expect(link('placed', 'not_paid')).toBe(2);
		expect(link('not_paid', 'cancelled')).toBe(1);
		expect(link('placed', 'paid')).toBe(7);
		expect(link('paid', 'cancelled')).toBe(1);
		expect(link('paid', 'packed')).toBe(5);
		expect(link('packed', 'shipped')).toBe(4);
		expect(link('shipped', 'rto')).toBe(1);
		expect(link('shipped', 'delivered')).toBe(2);
		expect(link('delivered', 'returned')).toBe(1);
	});

	it('measures delivery days by zone', async () => {
		const repo = fakeRepo({
			deliveries: vi.fn(async () => [
				{ days: 2, country: 'IN', state: 'WB', city: 'Kolkata', postalCode: '700001' },
				{ days: 4, country: 'IN', state: 'WB', city: 'Kolkata', postalCode: '700001' },
				{ days: 9, country: 'US', state: null, city: null, postalCode: null },
			]),
		});
		const out = await service(repo).sales.delivery(OWNER, q());
		expect(out.zones.find((zone) => zone.zone === 'kolkata')).toEqual({
			zone: 'kolkata',
			count: 2,
			stats: [2, 2.5, 3, 3.5, 4],
		});
		expect(out.zones.find((zone) => zone.zone === 'metro')).toEqual({ zone: 'metro', count: 0, stats: null });
	});

	it('lists returns and undelivered parcels for the busiest States', async () => {
		const repo = fakeRepo({
			grouped: vi.fn(async () => [
				day('WB', { orders: 10, pieces: 14 }),
				day('unlabelled', { orders: 3, pieces: 3 }),
				day(null, { orders: 1 }),
			]),
			returnsGrouped: vi.fn(async () => [{ key: 'WB', amount: 100, pieces: 2 }]),
			undeliveredByState: vi.fn(async () => new Map([['WB', 1]])),
		});
		const out = await service(repo).sales.returnsByState(OWNER, q());
		expect(InsightReturnsByStateResponse.parse(out).rows).toEqual([
			{ state: 'WB', label: { en: 'L:WB' }, orders: 10, pieces: 14, returned: 2, undelivered: 1 },
			{ state: 'unlabelled', label: 'unlabelled', orders: 3, pieces: 3, returned: 0, undelivered: 0 },
		]);
		// The company's own country's States unless the filter bar names a country (ins-d30), never a fixed one.
		expect(repo.grouped).toHaveBeenCalledWith(
			expect.objectContaining({ filters: expect.objectContaining({ country: 'IN' }) }),
			'state',
			null,
		);
	});

	it('lists the States of the country the filter bar names, else of the company’s country', async () => {
		const asked = fakeRepo({ grouped: vi.fn(async () => []) });
		await service(asked, 'NP').sales.returnsByState(OWNER, q({ country: 'US' }));
		expect(asked.grouped).toHaveBeenCalledWith(
			expect.objectContaining({ filters: expect.objectContaining({ country: 'US' }) }),
			'state',
			null,
		);
		expect(asked.returnsGrouped).toHaveBeenCalledWith(
			expect.objectContaining({ filters: expect.objectContaining({ country: 'US' }) }),
			'state',
		);
		const own = fakeRepo({ grouped: vi.fn(async () => []) });
		await service(own, 'NP').sales.returnsByState(OWNER, q());
		expect(own.grouped).toHaveBeenCalledWith(
			expect.objectContaining({ filters: expect.objectContaining({ country: 'NP' }) }),
			'state',
			null,
		);
		// Nothing saved in Settings › Shipping yet: the settings' own default country.
		const unset = fakeRepo({ grouped: vi.fn(async () => []) });
		await service(unset, null).sales.returnsByState(OWNER, q());
		expect(unset.grouped).toHaveBeenCalledWith(
			expect.objectContaining({ filters: expect.objectContaining({ country: 'IN' }) }),
			'state',
			null,
		);
	});

	it('names the country on show and lists the company’s own first, then those with orders, most first', async () => {
		const sold = () =>
			fakeRepo({
				grouped: vi.fn(async (_slice: unknown, dim: string) =>
					dim === 'country'
						? [
								day('BD', { orders: 1 }),
								day('US', { orders: 2 }),
								day('IN', { orders: 40 }),
								day('GB', { orders: 3 }),
								day('CA', { orders: 2 }),
								day('FR', { orders: 0 }),
							]
						: [],
				),
			});
		const repo = sold();
		expect(await service(repo).sales.returnsByState(OWNER, q())).toMatchObject({
			country: 'IN',
			homeCountry: 'IN',
			countries: [
				{ country: 'IN', orders: 40 },
				{ country: 'GB', orders: 3 },
				{ country: 'CA', orders: 2 },
				{ country: 'US', orders: 2 },
				{ country: 'BD', orders: 1 },
			],
		});
		// The list stays whole whichever country is on show; the other filters narrow it.
		const asked = sold();
		const out = await service(asked, 'NP').sales.returnsByState(OWNER, q({ country: 'FR', channel: 'web' }));
		expect(out).toMatchObject({ country: 'FR', homeCountry: 'NP' });
		expect(out.countries.at(0)).toEqual({ country: 'NP', orders: 0 });
		expect(out.countries.at(-1)).toEqual({ country: 'FR', orders: 0 });
		expect(asked.grouped).toHaveBeenCalledWith(
			expect.objectContaining({ filters: expect.objectContaining({ country: undefined, channel: 'web' }) }),
			'country',
			null,
		);
	});

	it('shares out return reasons', async () => {
		const out = await service(
			fakeRepo({
				returnReasons: vi.fn(async () => [
					{ reason: 'damaged_on_arrival', count: 3 },
					{ reason: 'other', count: 1 },
				]),
			}),
		).sales.returnReasons(OWNER, q());
		expect(out.rows.map((row) => [row.key, row.share])).toEqual([
			['damaged_on_arrival', 75],
			['other', 25],
		]);
	});
});

describe('G, demand', () => {
	it('scores sarees on selling faster, hearts, searches, alerts and days sold out', async () => {
		const repo = fakeRepo({
			grouped: vi.fn(async (slice: { range: { from: string } }) =>
				slice.range.from === '2026-11-15'
					? [day('p1', { pieces: 10 }), day('p3', { pieces: 1 })]
					: [day('p1', { pieces: 4 }), day('p3', { pieces: 5 })],
			),
			hearts: vi.fn(async () => new Map([['p2', 3]])),
			alerts: vi.fn(async () => new Map([['p1', 2]])),
			searchClicks: vi.fn(async () => new Map([['p2', 9]])),
			stock: vi.fn(async () => [
				{ productId: 'p1', variantId: 'v1', onSale: true },
				{ productId: 'p1', variantId: 'v2', onSale: false },
				{ productId: 'p9', variantId: 'v9', onSale: true },
			]),
			balances: vi.fn(async () => new Map([['v1', [0, 0, 3]]])),
		});
		const out = await service(repo).sales.demand(OWNER, q({ preset: 'last_30_days' }));
		expect(out.items.map((item) => item.productId)).toEqual(['p1', 'p2']);
		expect(out.items[0]?.parts).toEqual({ faster: 25, hearts: 0, searches: 0, alerts: 25, soldOut: 25 });
		expect(out.items[0]?.title).toEqual({ en: 'L:p1' });
	});

	it('lists searches that found nothing', async () => {
		const out = await service(
			fakeRepo({ searchMisses: vi.fn(async () => ({ daily: false, rows: [{ query: 'garad', count: 4 }] })) }),
		).sales.searchMisses(OWNER, q());
		expect(out).toMatchObject({ daily: false, rows: [{ query: 'garad', count: 4 }] });
	});

	it('handles a one-day range', async () => {
		const out = await service().sales.demand(OWNER, q({ preset: 'today' }));
		expect(out.items).toEqual([]);
	});
});

describe('D13, D14 orders by kind', () => {
	const orders = [
		...Array.from({ length: 12 }, (_, index) => ({
			orderId: `o${index}`,
			kinds: ['banarasi', 'blouse'],
			sales: 1000 + index,
		})),
		...Array.from({ length: 10 }, (_, index) => ({ orderId: `t${index}`, kinds: ['tant'], sales: 500 })),
	];

	it('finds kinds bought together', async () => {
		const out = await service(fakeRepo({ orderKinds: vi.fn(async () => orders) })).sales.basket(OWNER, q());
		expect(out.orders).toBe(22);
		expect(out.nodes.map((node) => node.kindId)).toEqual(['banarasi', 'blouse']);
		expect(out.links[0]).toMatchObject({ a: 'banarasi', b: 'blouse', orders: 12, confidence: 100 });
	});

	it('names a kind without a label by its id', async () => {
		const pairs = [
			...Array.from({ length: 12 }, (_, index) => ({
				orderId: `u${index}`,
				kinds: ['unlabelled', 'zari'],
				sales: 1,
			})),
			...Array.from({ length: 10 }, (_, index) => ({ orderId: `v${index}`, kinds: ['tant'], sales: 1 })),
		];
		const out = await service(fakeRepo({ orderKinds: vi.fn(async () => pairs) })).sales.basket(OWNER, q());
		expect(out.nodes[0]).toEqual({ kindId: 'unlabelled', label: 'unlabelled' });
	});

	it('samples order bills by kind with the middle bill', async () => {
		const many = Array.from({ length: 200 }, (_, index) => ({
			orderId: `m${index}`,
			kinds: ['tant'],
			sales: index,
		}));
		const out = await service(
			fakeRepo({
				orderKinds: vi.fn(async () => [...orders, ...many, { orderId: 'u', kinds: ['unlabelled'], sales: 1 }]),
			}),
		).sales.orderValues(OWNER, q());
		expect(out.kinds.map((kind) => kind.kindId)).toEqual(['tant', 'banarasi', 'blouse', 'unlabelled']);
		expect(out.kinds[0]?.values).toHaveLength(80);
		expect(out.kinds[3]?.label).toBe('unlabelled');
		expect(out.kinds[1]?.median).toBe(1005.5);
	});
});
