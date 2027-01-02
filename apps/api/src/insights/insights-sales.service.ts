import { Inject, Injectable } from '@nestjs/common';
import {
	INSIGHT_COST_MEASURES,
	type InsightAbroadResponse,
	type InsightBreakdownQuery,
	InsightBreakdownResponse,
	type InsightBreakdownRow,
	type InsightBridgeResponse,
	type InsightCalendarResponse,
	type InsightCohortsResponse,
	type InsightCostTreeResponse,
	type InsightCountRowsResponse,
	type InsightDeliveryResponse,
	type InsightDemandResponse,
	type InsightDimension,
	type InsightEventsResponse,
	type InsightFestivalLiftResponse,
	type InsightFlowResponse,
	type InsightForecastResponse,
	type InsightGranularity,
	type InsightLabel,
	type InsightMeasure,
	type InsightOverviewResponse,
	type InsightProfitResponse,
	type InsightQuery,
	type InsightRange,
	type InsightRepeatGapResponse,
	type InsightReturnsByStateResponse,
	type InsightRfmResponse,
	type InsightSearchMissesResponse,
	type InsightSeasonWheelResponse,
	type InsightSeriesQuery,
	type InsightSeriesResponse,
	type InsightTotals,
	type InsightUnitEconomicsQuery,
	type InsightUnitEconomicsResponse,
} from '@saha-textile/contracts';
import {
	addDays,
	addSums,
	basketPairs,
	boxStats,
	bucketStart,
	bucketStarts,
	cohortTable,
	deliveryZone,
	demandScores,
	emptySums,
	eachDay,
	financialYearOfDay,
	granularityFor,
	growthRate,
	insightProfit,
	lastYear,
	lift,
	measureValue,
	mean,
	median,
	priceVolumeMix,
	repeatGapHistogram,
	rfmSegments,
	seasonalEstimate,
	seasonsWithin,
	stockDays,
	tidy,
	weekStart,
	monthPlus,
	type DeliveryZone,
	type InsightGroup,
	type InsightSlice,
	type InsightSums,
	type ShippingRuleRepository,
} from '@saha-textile/core-domain';

import type { AuthenticatedPrincipal } from '../auth/session.guard';
import { SHIPPING_RULE_REPOSITORY } from '../infra/tokens';
import { DEFAULT_SHIPPING_SETTINGS } from '../shipping/shipping-admin.service';
import { InsightsContext, type InsightsContextApi, type InsightViewer, picksPart } from './insights-context';

const TIME_DIMENSIONS: readonly InsightDimension[] = ['day', 'week', 'month', 'quarter', 'fy', 'weekday', 'hour'];
const DAY_MS = 86_400_000;
const daysFrom = (from: string, to: string) =>
	Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS);

/** Day rows summed into the buckets of a granularity, after moving each day by `shift` days. */
export function bucketSums(
	rows: readonly InsightGroup[],
	granularity: InsightGranularity,
	shift = 0,
): Map<string, InsightSums> {
	const out = new Map<string, InsightSums>();
	for (const row of rows) {
		if (row.key === null) continue;
		const start = bucketStart(addDays(row.key, shift), granularity);
		out.set(start, addSums(out.get(start) ?? emptySums(), row.sums));
	}
	return out;
}

/** The sums of a bucket that starts before the range: clamp it to the range's first day. */
function clampedBuckets(map: Map<string, InsightSums>, range: InsightRange): Map<string, InsightSums> {
	const out = new Map<string, InsightSums>();
	for (const [start, sums] of map) {
		const clamped = start < range.from ? range.from : start;
		if (clamped > range.to) continue;
		out.set(clamped, addSums(out.get(clamped) ?? emptySums(), sums));
	}
	return out;
}

/**
 * Different customers in each bucket. A customer who bought on two days of a week is one customer of that week, so this
 * count can't be added up from the days.
 */
export function customersPerBucket(
	customers: ReadonlyArray<{ orders: ReadonlyArray<{ day: string }> }>,
	granularity: InsightGranularity,
	range: InsightRange,
	shift = 0,
): Map<string, number> {
	const out = new Map<string, number>();
	for (const customer of customers) {
		const starts = new Set<string>();
		for (const { day } of customer.orders) {
			const start = bucketStart(addDays(day, shift), granularity);
			starts.add(start < range.from ? range.from : start);
		}
		for (const start of starts) out.set(start, (out.get(start) ?? 0) + 1);
	}
	return out;
}

/**
 * A breakdown's groups ranked by their own figure (all splits together) and cut to the top, each group's splits
 * beside it. Time groups keep every group, in time order; hours and weekdays are numbers, so "2" comes before "10".
 */
export function topGroups(
	groups: readonly InsightGroup[],
	value: (sums: InsightSums) => number,
	time: boolean,
	top: number,
): InsightGroup[] {
	const byKey = new Map<string, InsightSums>();
	for (const row of groups) byKey.set(String(row.key), addSums(byKey.get(String(row.key)) ?? emptySums(), row.sums));
	const ranked = [...byKey.entries()].sort(([a, x], [b, y]) =>
		time ? a.localeCompare(b, 'en', { numeric: true }) : value(y) - value(x) || a.localeCompare(b),
	);
	const order = new Map((time ? ranked : ranked.slice(0, top)).map(([key], index) => [key, index]));
	return groups
		.filter((row) => order.has(String(row.key)))
		.sort(
			(a, b) =>
				(order.get(String(a.key)) as number) - (order.get(String(b.key)) as number) ||
				String(a.split).localeCompare(String(b.split)),
		);
}

/**
 * Each split value's own top groups (a month's own best sellers): splits in order, numbers as numbers, and within
 * each the largest first. A group outside one split's top is left out of that split only.
 */
export function topOfEachSplit(
	groups: readonly InsightGroup[],
	value: (sums: InsightSums) => number,
	top: number,
): InsightGroup[] {
	const bySplit = new Map<string, InsightGroup[]>();
	for (const row of groups) bySplit.set(String(row.split), [...(bySplit.get(String(row.split)) ?? []), row]);
	return [...bySplit.entries()]
		.sort(([a], [b]) => a.localeCompare(b, 'en', { numeric: true }))
		.flatMap(([, rows]) =>
			rows
				.sort((a, b) => value(b.sums) - value(a.sums) || String(a.key).localeCompare(String(b.key)))
				.slice(0, top),
		);
}

/** Each group's largest split (the kind most of a saree's sales fall in), by group key. */
export function mainSplitOf(
	pairs: readonly InsightGroup[],
	value: (sums: InsightSums) => number,
): Map<string, string | null> {
	const best = new Map<string, { split: string | null; value: number }>();
	for (const pair of pairs) {
		const now = best.get(String(pair.key));
		const figure = value(pair.sums);
		if (!now || figure > now.value) best.set(String(pair.key), { split: pair.split, value: figure });
	}
	return new Map([...best].map(([key, item]) => [key, item.split]));
}

export function totalsOf(sums: InsightSums, returns: number, cost: boolean): InsightTotals {
	return {
		sales: tidy(sums.sales),
		orders: sums.orders,
		aov: tidy(measureValue('aov', sums)),
		pieces: sums.pieces,
		customers: sums.customers,
		newCustomers: sums.newCustomers,
		discounts: tidy(measureValue('discounts', sums)),
		returns: tidy(returns),
		margin: cost ? tidy(measureValue('margin', sums)) : null,
	};
}

/** A colour row's own colours, for its bar: the first, and the others of a value of several. */
export const swatchOf = ([swatch, ...more]: readonly string[] = []): Pick<
	InsightBreakdownRow,
	'swatch' | 'moreSwatches'
> => ({ ...(swatch ? { swatch } : {}), ...(more.length ? { moreSwatches: more } : {}) });

/** The expense heads couriers are paid from: their bills, and parcels paid for from petty cash. */
export const COURIER_HEADS = ['courier_charges', 'courier_postage'];

/** Figures for the Overview, Sales, Customers and Money tabs, and the Deep dive groups A, D, E, F and G. */
@Injectable()
export class InsightsSalesService {
	constructor(
		@Inject(InsightsContext) private readonly ctx: InsightsContextApi,
		/** The company's own country (Settings › Shipping), the States D30 lists unless the filter bar names one. */
		@Inject(SHIPPING_RULE_REPOSITORY) private readonly shipping: Pick<ShippingRuleRepository, 'getSettings'>,
	) {}

	private get repo() {
		return this.ctx.repo;
	}

	private async total(slice: InsightSlice): Promise<InsightSums> {
		const [row] = await this.repo.grouped(slice, null, null);
		return row?.sums ?? emptySums();
	}

	private checkMeasure(viewer: InsightViewer, measure: InsightMeasure): void {
		if (INSIGHT_COST_MEASURES.includes(measure)) this.ctx.need(viewer, 'stock.cost');
	}

	/* ------------------------------------------------------------ overview ---- */

	async overview(
		principal: AuthenticatedPrincipal | undefined,
		query: InsightQuery,
	): Promise<InsightOverviewResponse> {
		const viewer = await this.ctx.allow(principal, ['overview', 'sales', 'customers']);
		const refreshedAt = await this.ctx.fresh();
		const { range, compareRange } = this.ctx.resolve(query, viewer);
		const slice = this.ctx.slice(range, query);
		const cost = viewer.permissions.has('stock.cost');
		const granularity = granularityFor(range);
		// The totals are asked for whole: a customer who bought on two days is one customer, not one of each day.
		const [sums, days, returns, compareSums, compareReturns] = await Promise.all([
			this.total(slice),
			this.repo.grouped(slice, 'day', null),
			this.repo.returnsByDay(slice),
			compareRange ? this.total({ ...slice, range: compareRange }) : null,
			compareRange ? this.repo.returnsByDay({ ...slice, range: compareRange }) : [],
		]);
		const buckets = clampedBuckets(bucketSums(days, granularity), range);
		const returnBuckets = new Map<string, number>();
		for (const row of returns) {
			const start = bucketStart(row.day, granularity);
			const key = start < range.from ? range.from : start;
			returnBuckets.set(key, (returnBuckets.get(key) ?? 0) + row.amount);
		}
		return {
			range,
			compareRange,
			refreshedAt,
			totals: totalsOf(
				sums,
				returns.reduce((total, row) => total + row.amount, 0),
				cost,
			),
			compareTotals: compareSums
				? totalsOf(
						compareSums,
						compareReturns.reduce((total, row) => total + row.amount, 0),
						cost,
					)
				: null,
			granularity,
			spark: bucketStarts(range, granularity).map((start) => {
				const bucket = buckets.get(start) ?? emptySums();
				return {
					start,
					sales: tidy(bucket.sales),
					orders: bucket.orders,
					pieces: bucket.pieces,
					newCustomers: bucket.newCustomers,
					returns: tidy(returnBuckets.get(start) ?? 0),
					aov: tidy(measureValue('aov', bucket)),
				};
			}),
		};
	}

	/* -------------------------------------------------------------- series ---- */

	async series(
		principal: AuthenticatedPrincipal | undefined,
		query: InsightSeriesQuery,
	): Promise<InsightSeriesResponse> {
		const viewer = await this.ctx.allow(principal, ['overview', 'sales', 'deep', 'boards']);
		this.checkMeasure(viewer, query.measure);
		const refreshedAt = await this.ctx.fresh();
		const { range, compareRange } = this.ctx.resolve(query, viewer);
		const slice = this.ctx.slice(range, query);
		const granularity = query.granularity ?? granularityFor(range);
		const [days, compareDays, notes] = await Promise.all([
			this.repo.grouped(slice, 'day', null),
			compareRange ? this.repo.grouped({ ...slice, range: compareRange }, 'day', null) : [],
			this.repo.notes(range),
		]);
		const current = clampedBuckets(bucketSums(days, granularity), range);
		const shift = compareRange ? daysFrom(compareRange.from, range.from) : 0;
		const compare = clampedBuckets(bucketSums(compareDays, granularity, shift), range);
		const starts = bucketStarts(range, granularity);
		const people = query.measure === 'customers';
		const [buyers, compareBuyers] = await Promise.all([
			people ? this.repo.customerOrders(slice) : [],
			people && compareRange ? this.repo.customerOrders({ ...slice, range: compareRange }) : [],
		]);
		const buyersIn = customersPerBucket(buyers, granularity, range);
		const compareBuyersIn = customersPerBucket(compareBuyers, granularity, range, shift);
		const point = (start: string, sums: Map<string, InsightSums>, counted: Map<string, number>) => ({
			start,
			value: people
				? (counted.get(start) ?? 0)
				: tidy(measureValue(query.measure, sums.get(start) ?? emptySums())),
		});
		return {
			range,
			compareRange,
			refreshedAt,
			measure: query.measure,
			granularity,
			points: starts.map((start) => point(start, current, buyersIn)),
			comparePoints: compareRange ? starts.map((start) => point(start, compare, compareBuyersIn)) : [],
			seasons: seasonsWithin(range, viewer.settings.seasons),
			notes: notes.map(({ createdById, ...note }) => ({ ...note, mine: createdById === viewer.userId })),
		};
	}

	/* ----------------------------------------------------------- breakdown ---- */

	async breakdown(
		principal: AuthenticatedPrincipal | undefined,
		query: InsightBreakdownQuery,
	): Promise<InsightBreakdownResponse> {
		const viewer = await this.ctx.allow(principal, [
			'overview',
			'sales',
			'products',
			'customers',
			'money',
			'deep',
			'boards',
		]);
		this.checkMeasure(viewer, query.measure);
		if (query.conditions) this.ctx.checkConditions('sales', query.conditions);
		const refreshedAt = await this.ctx.fresh();
		const { range, compareRange } = this.ctx.resolve(query, viewer);
		const slice = this.ctx.slice(range, query);
		const split = query.split ?? null;
		const [groups, total, compareGroups, kindPairs] = await Promise.all([
			this.repo.grouped(slice, query.dim, split),
			this.total(slice),
			query.withCompare && compareRange
				? this.repo.grouped({ ...slice, range: compareRange }, query.dim, split)
				: null,
			query.withKind ? this.repo.grouped(slice, query.dim, 'kind') : null,
		]);
		const value = (sums: InsightSums) => tidy(measureValue(query.measure, sums));
		const compareOf = new Map(
			(compareGroups ?? []).map((row) => [`${row.key}\u0000${row.split}`, value(row.sums)]),
		);
		const time = TIME_DIMENSIONS.includes(query.dim);
		const rows =
			query.perSplit && split && !time
				? topOfEachSplit(groups, value, query.top)
				: topGroups(groups, value, time, query.top);
		const keys = [...new Set(rows.flatMap((row) => (row.key === null ? [] : [row.key])))];
		const splitKeys = [...new Set(rows.flatMap((row) => (row.split === null ? [] : [row.split])))];
		const kindOf = kindPairs ? mainSplitOf(kindPairs, value) : null;
		const kindKeys = [...new Set(rows.flatMap((row) => kindOf?.get(String(row.key)) ?? []))];
		const [labels, splitLabels, swatches, kindLabels] = await Promise.all([
			this.repo.labels(query.dim, keys),
			split ? this.repo.labels(split, splitKeys) : Promise.resolve<Record<string, InsightLabel>>({}),
			query.dim === 'colour' ? this.repo.swatches(keys) : Promise.resolve<Record<string, string[]>>({}),
			kindKeys.length ? this.repo.labels('kind', kindKeys) : Promise.resolve<Record<string, InsightLabel>>({}),
		]);
		const kindOfRow = (kinds: Map<string, string | null>, key: string | null) => {
			const kindKey = kinds.get(String(key)) ?? null;
			return { kindKey, kindLabel: kindKey === null ? null : (kindLabels[kindKey] ?? kindKey) };
		};
		const out: InsightBreakdownRow[] = rows.map((row) => ({
			key: String(row.key),
			label: (row.key !== null && labels[row.key]) || String(row.key),
			splitKey: row.split,
			splitLabel: row.split === null ? null : (splitLabels[row.split] ?? row.split),
			value: value(row.sums),
			compareValue: compareGroups ? (compareOf.get(`${row.key}\u0000${row.split}`) ?? 0) : null,
			...swatchOf(row.key === null ? undefined : swatches[row.key]),
			...(kindOf ? kindOfRow(kindOf, row.key) : {}),
		}));
		return InsightBreakdownResponse.parse({
			range,
			compareRange,
			refreshedAt,
			measure: query.measure,
			dim: query.dim,
			split,
			rows: out,
			total: value(total),
		});
	}

	/* --------------------------------------------------------- A sales ---- */

	async bridge(principal: AuthenticatedPrincipal | undefined, query: InsightQuery): Promise<InsightBridgeResponse> {
		const viewer = await this.ctx.allow(principal, ['deep']);
		const refreshedAt = await this.ctx.fresh();
		const { range, compareRange } = this.ctx.resolve(query, viewer);
		const before = compareRange ?? lastYear(range);
		const slice = this.ctx.slice(range, query);
		const [now, then] = await Promise.all([
			this.repo.grouped(slice, 'product', null),
			this.repo.grouped({ ...slice, range: before }, 'product', null),
		]);
		const items = (rows: InsightGroup[]) =>
			rows.map((row) => ({ key: String(row.key), pieces: row.sums.measured, sales: row.sums.sales }));
		const bridge = priceVolumeMix(items(then), items(now));
		return {
			range,
			compareRange: before,
			refreshedAt,
			previous: tidy(bridge.previous),
			volume: tidy(bridge.volume),
			price: tidy(bridge.price),
			mix: tidy(bridge.mix),
			current: tidy(bridge.current),
		};
	}

	async calendar(principal: AuthenticatedPrincipal | undefined): Promise<InsightCalendarResponse> {
		await this.ctx.allow(principal, ['deep']);
		await this.ctx.fresh();
		const to = this.ctx.today();
		const range = { from: addDays(to, -364), to };
		const rows = await this.repo.grouped({ range, filters: {} }, 'day', null);
		const byDay = new Map(rows.map((row) => [String(row.key), row.sums.sales]));
		return { ...range, days: eachDay(range).map((day) => ({ day, sales: tidy(byDay.get(day) ?? 0) })) };
	}

	async seasonWheel(principal: AuthenticatedPrincipal | undefined): Promise<InsightSeasonWheelResponse> {
		const viewer = await this.ctx.allow(principal, ['deep']);
		await this.ctx.fresh();
		const today = this.ctx.today();
		// Owner lock (12 Dec 2026): the rings are the company's books years (Settings › Company), from their first month.
		const startMonth = viewer.yearStartMonth;
		const fy = Number(financialYearOfDay(today, startMonth).from.slice(0, 4));
		const from = `${fy - 2}-${String(startMonth).padStart(2, '0')}-01`;
		const rows = await this.repo.grouped({ range: { from, to: today }, filters: {} }, 'month', null);
		const byMonth = new Map(rows.map((row) => [String(row.key), row.sums.sales]));
		return {
			startMonth,
			years: [fy - 2, fy - 1, fy].map((year) => ({
				fy: year,
				months: Array.from({ length: 12 }, (_, index) => {
					const month = monthPlus(`${year}-01`, startMonth - 1 + index);
					return month > today.slice(0, 7) ? null : tidy(byMonth.get(month) ?? 0);
				}),
			})),
		};
	}

	async festivalLift(principal: AuthenticatedPrincipal | undefined): Promise<InsightFestivalLiftResponse> {
		const viewer = await this.ctx.allow(principal, ['deep']);
		await this.ctx.fresh();
		const today = this.ctx.today();
		const seasons = viewer.settings.seasons.filter(
			(season) => season.from <= today && season.from >= addDays(today, -730),
		);
		const rows = await Promise.all(
			seasons.map(async (season) => {
				const before = { from: addDays(season.from, -28), to: addDays(season.from, -1) };
				const inside = { from: season.from, to: season.to < today ? season.to : today };
				const [a, b] = await Promise.all([
					this.repo.grouped({ range: inside, filters: {} }, 'day', 'market'),
					this.repo.grouped({ range: before, filters: {} }, 'day', 'market'),
				]);
				const daily = (rows: InsightGroup[], range: InsightRange, market: string) => {
					const byDay = new Map(
						rows.filter((row) => row.split === market).map((row) => [String(row.key), row.sums.sales]),
					);
					return eachDay(range).map((day) => byDay.get(day) ?? 0);
				};
				const of = (market: string) => {
					const value = lift(daily(a, inside, market), daily(b, before, market));
					return value === null ? null : tidy(value * 100);
				};
				return { seasonId: season.id, name: season.name, india: of('india'), abroad: of('abroad') };
			}),
		);
		return { needsSetting: viewer.settings.seasons.length === 0, rows };
	}

	async forecast(principal: AuthenticatedPrincipal | undefined): Promise<InsightForecastResponse> {
		await this.ctx.allow(principal, ['deep']);
		await this.ctx.fresh();
		const today = this.ctx.today();
		const thisWeek = weekStart(today);
		const from = addDays(thisWeek, -7 * 26);
		const history = { from: addDays(thisWeek, -7 * 60), to: today };
		const rows = await this.repo.grouped({ range: history, filters: {} }, 'day', null);
		const weekly = bucketSums(rows, 'week');
		const week = (start: string) => weekly.get(start)?.sales ?? 0;
		const firstDay = rows.reduce<string | null>(
			(min, row) => (min === null || String(row.key) < min ? String(row.key) : min),
			null,
		);
		const enough = firstDay !== null && firstDay <= addDays(today, -365);
		const actualStarts = Array.from({ length: 26 }, (_, index) => addDays(from, index * 7));
		const futureStarts = Array.from({ length: 8 }, (_, index) => addDays(thisWeek, index * 7));
		const actual = actualStarts.map((start) => ({
			start,
			actual: tidy(week(start)),
			estimate: null,
			low: null,
			high: null,
		}));
		if (!enough) return { enough, weeks: actual };
		const growth = growthRate(
			actualStarts.slice(-13).reduce((total, start) => total + week(start), 0),
			actualStarts.slice(-13).reduce((total, start) => total + week(addDays(start, -364)), 0),
		);
		const estimates = seasonalEstimate(
			futureStarts.map((start) => week(addDays(start, -364))),
			growth,
			actualStarts.slice(-8).map(week),
		);
		return {
			enough,
			weeks: [
				...actual,
				...futureStarts.map((start, index) => {
					const estimate = estimates[index] as { estimate: number; low: number; high: number };
					return {
						start,
						actual: null,
						estimate: tidy(estimate.estimate),
						low: tidy(estimate.low),
						high: tidy(estimate.high),
					};
				}),
			],
		};
	}

	async events(
		principal: AuthenticatedPrincipal | undefined,
		eventId: string | undefined,
	): Promise<InsightEventsResponse> {
		await this.ctx.allow(principal, ['deep']);
		await this.ctx.fresh();
		const events = await this.repo.events();
		const chosen = events.find((event) => event.id === eventId) ?? events[0];
		if (!chosen) return { events: [], selected: null };
		const window = { from: addDays(chosen.from, -12), to: addDays(chosen.to, 23) };
		const yearBefore = lastYear({ from: addDays(window.from, -3), to: addDays(window.to, 3) });
		const growthWindow = { from: addDays(chosen.from, -60), to: addDays(chosen.from, -1) };
		const [now, then, growthNow, growthThen] = await Promise.all([
			this.repo.grouped({ range: window, filters: {} }, 'day', null),
			this.repo.grouped({ range: yearBefore, filters: {} }, 'day', null),
			this.total({ range: growthWindow, filters: {} }),
			this.total({ range: lastYear(growthWindow), filters: {} }),
		]);
		const daily = (rows: InsightGroup[]) => new Map(rows.map((row) => [String(row.key), row.sums.sales]));
		const actual = daily(now);
		const before = daily(then);
		const growth = growthRate(growthNow.sales, growthThen.sales);
		let extra = 0;
		const days = eachDay(window).map((day) => {
			const inside = day >= chosen.from && day <= chosen.to;
			const near = eachDay({ from: addDays(day, -3), to: addDays(day, 3) }).map(
				(d) => before.get(lastYear({ from: d, to: d }).from) ?? 0,
			);
			const expected = inside ? tidy(mean(near) * (1 + growth)) : null;
			const value = actual.get(day) ?? 0;
			if (expected !== null) extra += value - expected;
			return { day, actual: tidy(value), expected };
		});
		return {
			events: events.map(({ id, name, kind, from, to }) => ({ id, name, kind, from, to })),
			selected: { id: chosen.id, days, extraSales: tidy(extra), discounts: tidy(chosen.discounts) },
		};
	}

	/* ----------------------------------------------------- D customers ---- */

	private async allCustomers(to: string) {
		return this.repo.customerOrders({ range: { from: addDays(to, -3650), to }, filters: {} });
	}

	async rfm(principal: AuthenticatedPrincipal | undefined): Promise<InsightRfmResponse> {
		await this.ctx.allow(principal, ['deep', 'customers']);
		await this.ctx.fresh();
		const asOf = this.ctx.today();
		const customers = await this.allCustomers(asOf);
		const segments = rfmSegments(
			customers.map((customer) => ({
				recencyDays: daysFrom((customer.orders[customer.orders.length - 1] as { day: string }).day, asOf),
				orders: customer.orders.length,
				sales: customer.orders.reduce((total, order) => total + order.sales, 0),
			})),
		);
		return { asOf, segments: segments.map((segment) => ({ ...segment, sales: tidy(segment.sales) })) };
	}

	async cohorts(principal: AuthenticatedPrincipal | undefined): Promise<InsightCohortsResponse> {
		await this.ctx.allow(principal, ['deep', 'customers']);
		await this.ctx.fresh();
		const today = this.ctx.today();
		const customers = await this.allCustomers(today);
		const firstMonth = monthPlus(today, -11);
		const table = cohortTable(
			customers.map((customer) => ({ months: customer.orders.map((order) => order.day.slice(0, 7)) })),
			today.slice(0, 7),
		);
		return {
			cohorts: table
				.filter((row) => row.month >= firstMonth)
				.map((row) => ({
					...row,
					retained: row.retained.map((value) => (value === null ? null : tidy(value * 100))),
				})),
		};
	}

	async repeatGap(principal: AuthenticatedPrincipal | undefined): Promise<InsightRepeatGapResponse> {
		await this.ctx.allow(principal, ['deep', 'customers']);
		await this.ctx.fresh();
		const customers = await this.allCustomers(this.ctx.today());
		const gaps = customers.flatMap((customer) => {
			const [first, second] = customer.orders;
			return first && second ? [daysFrom(first.day, second.day)] : [];
		});
		return {
			buckets: repeatGapHistogram(gaps).map((bucket) => ({ key: bucket.key, share: tidy(bucket.share * 100) })),
			medianDays: gaps.length ? tidy(median(gaps)) : null,
			repeatRate: customers.length ? tidy((gaps.length / customers.length) * 100) : 0,
		};
	}

	async abroad(principal: AuthenticatedPrincipal | undefined, query: InsightQuery): Promise<InsightAbroadResponse> {
		const viewer = await this.ctx.allow(principal, ['deep', 'customers', 'money']);
		const refreshedAt = await this.ctx.fresh();
		const { range, compareRange } = this.ctx.resolve(query, viewer);
		const rows = await this.repo.grouped(
			this.ctx.slice(range, { ...query, market: 'abroad' }),
			'country',
			'currency',
		);
		const byCountry = new Map<string, { sums: InsightSums; currency: string | null; top: number }>();
		for (const row of rows) {
			const country = String(row.key);
			const entry = byCountry.get(country) ?? { sums: emptySums(), currency: null, top: -1 };
			entry.sums = addSums(entry.sums, row.sums);
			if (row.sums.sales > entry.top) {
				entry.top = row.sums.sales;
				entry.currency = row.split;
			}
			byCountry.set(country, entry);
		}
		return {
			range,
			compareRange,
			refreshedAt,
			rows: [...byCountry.entries()]
				.map(([country, entry]) => ({
					country,
					currency: entry.currency,
					sales: tidy(entry.sums.sales),
					paypalFees: tidy(entry.sums.fees),
					markup: tidy(entry.sums.markup),
				}))
				.sort((a, b) => b.sales - a.sales),
		};
	}

	/* --------------------------------------------------------- E money ---- */

	private async books(range: InsightRange, viewer: InsightViewer) {
		const lines = viewer.permissions.has('accounts.index') ? await this.repo.expenses(range) : [];
		const sum = (keys: string[]) =>
			lines
				.filter((line) => line.systemKey !== null && keys.includes(line.systemKey))
				.reduce((total, line) => total + line.amount, 0);
		const named = ['cost_of_goods_sold', ...COURIER_HEADS, 'gateway_charges', 'bank_charges'];
		return {
			lines,
			courier: sum(COURIER_HEADS),
			fees: sum(['gateway_charges', 'bank_charges']),
			gateway: sum(['gateway_charges']),
			running: lines
				.filter((line) => line.systemKey === null || !named.includes(line.systemKey))
				.reduce((total, line) => total + line.amount, 0),
		};
	}

	async unitEconomics(
		principal: AuthenticatedPrincipal | undefined,
		query: InsightUnitEconomicsQuery,
	): Promise<InsightUnitEconomicsResponse> {
		const viewer = await this.ctx.allow(principal, ['money', 'deep']);
		this.ctx.need(viewer, 'stock.cost');
		const refreshedAt = await this.ctx.fresh();
		const { range, compareRange } = this.ctx.resolve(query, viewer);
		const slice: InsightSlice = { range, filters: { market: query.market } };
		const seesBooks = viewer.permissions.has('accounts.index');
		const [market, all, books, parcels] = await Promise.all([
			this.total(slice),
			this.total({ range, filters: {} }),
			this.books(range, viewer),
			seesBooks ? this.repo.courierBilled(slice) : { orders: 0, amount: 0 },
		]);
		const per = (value: number) => (market.orders ? value / market.orders : 0);
		// India and abroad cost very different amounts to send to, so each takes its own parcels' bills, over the orders
		// those bills name. Bills that name no parcel say only what all orders cost together.
		const average = all.orders ? books.courier / all.orders : 0;
		const courier = parcels.orders ? parcels.amount / parcels.orders : average;
		const courierFrom = !seesBooks ? 'hidden' : parcels.orders ? 'parcels' : average ? 'average' : 'none';
		const delivery = per(market.shipping - market.shippingGst);
		const bill = per(market.sales);
		const gst = per(market.gst);
		const cost = per(market.cost);
		// PayPal's fees are read from each payment. The other gateways' charges stand in the books alone, one figure for a
		// payout: what those hold beyond PayPal's is what the orders from India cost to be paid.
		const gateway = query.market === 'india' ? Math.max(0, books.gateway - all.fees) : 0;
		const fees = per(market.fees + gateway);
		const markup = per(market.markup);
		const packing = viewer.settings.packingPerOrder;
		return {
			range,
			compareRange,
			refreshedAt,
			market: query.market,
			orders: market.orders,
			bill: tidy(bill),
			gst: tidy(gst),
			cost: tidy(cost),
			delivery: tidy(delivery),
			courier: tidy(courier),
			courierFrom,
			fees: tidy(fees),
			packing: tidy(packing),
			markup: tidy(markup),
			left: tidy(bill - gst - cost + delivery - courier - fees - packing + markup),
		};
	}

	async profit(principal: AuthenticatedPrincipal | undefined, query: InsightQuery): Promise<InsightProfitResponse> {
		const viewer = await this.ctx.allow(principal, ['money', 'overview']);
		this.ctx.need(viewer, 'stock.cost');
		this.ctx.need(viewer, 'accounts.index');
		const refreshedAt = await this.ctx.fresh();
		const { range, compareRange } = this.ctx.resolve(query, viewer);
		const slice = this.ctx.slice(range, query);
		const [sums, credits, books] = await Promise.all([
			this.total(slice),
			this.repo.creditsByPart(slice),
			this.books(range, viewer),
		]);
		// Couriers and running costs are booked for the whole shop: taken off a part of it they would show a loss that is
		// not there, so a filtered answer leaves them out and says so (`filtered`).
		const filtered = picksPart(slice);
		// One rule works the steps out (`insightProfit`): every credit note once, with its GST and the cost that came back.
		const steps = insightProfit({
			sales: sums.sales,
			gst: sums.gst,
			cost: sums.cost,
			credits,
			delivery: sums.shipping - sums.shippingGst,
			couriers: filtered ? 0 : books.courier,
			fees: (filtered ? 0 : books.fees) || sums.fees,
			packing: viewer.settings.packingPerOrder * sums.orders,
			running: filtered ? 0 : books.running,
		});
		return {
			range,
			compareRange,
			refreshedAt,
			filtered,
			paid: tidy(steps.paid),
			returns: tidy(steps.returns),
			priceCuts: tidy(steps.priceCuts),
			undelivered: tidy(steps.undelivered),
			gst: tidy(steps.gst),
			cost: tidy(steps.cost),
			delivery: tidy(steps.delivery),
			couriers: tidy(steps.couriers),
			fees: tidy(steps.fees),
			packing: tidy(steps.packing),
			running: tidy(steps.running),
			profit: tidy(steps.profit),
		};
	}

	async costs(principal: AuthenticatedPrincipal | undefined, query: InsightQuery): Promise<InsightCostTreeResponse> {
		const viewer = await this.ctx.allow(principal, ['money', 'deep']);
		this.ctx.need(viewer, 'accounts.index');
		const refreshedAt = await this.ctx.fresh();
		const { range, compareRange } = this.ctx.resolve(query, viewer);
		const { lines } = await this.books(range, viewer);
		const groups = new Map<
			string,
			{ id: string; name: string; value: number; children: Array<{ id: string; name: string; value: number }> }
		>();
		for (const line of lines) {
			if (line.systemKey === 'cost_of_goods_sold' || line.amount <= 0) continue;
			const group = groups.get(line.groupId) ?? {
				id: line.groupId,
				name: line.groupName,
				value: 0,
				children: [],
			};
			group.value = tidy(group.value + line.amount);
			group.children.push({ id: line.ledgerId, name: line.ledgerName, value: tidy(line.amount) });
			groups.set(line.groupId, group);
		}
		return { range, compareRange, refreshedAt, groups: [...groups.values()].sort((a, b) => b.value - a.value) };
	}

	/* ------------------------------------------------------- F orders ---- */

	async flow(principal: AuthenticatedPrincipal | undefined, query: InsightQuery): Promise<InsightFlowResponse> {
		const viewer = await this.ctx.allow(principal, ['deep']);
		const refreshedAt = await this.ctx.fresh();
		const { range, compareRange } = this.ctx.resolve(query, viewer);
		const paths = await this.repo.orderPaths(range);
		const counts = new Map<string, number>();
		const add = (source: string, target: string) =>
			counts.set(`${source}>${target}`, (counts.get(`${source}>${target}`) ?? 0) + 1);
		const reached = (statuses: string[], list: string[]) => statuses.some((status) => list.includes(status));
		for (const path of paths) {
			if (!path.paid) {
				add('placed', 'not_paid');
				if (path.cancelled) add('not_paid', 'cancelled');
				continue;
			}
			add('placed', 'paid');
			if (path.cancelled) {
				add('paid', 'cancelled');
				continue;
			}
			if (!reached(path.statuses, ['packed', 'shipped', 'out_for_delivery', 'delivered'])) continue;
			add('paid', 'packed');
			if (!reached(path.statuses, ['shipped', 'out_for_delivery', 'delivered'])) continue;
			add('packed', 'shipped');
			if (path.undelivered) add('shipped', 'rto');
			else if (reached(path.statuses, ['delivered'])) {
				add('shipped', 'delivered');
				if (path.returned) add('delivered', 'returned');
			}
		}
		return {
			range,
			compareRange,
			refreshedAt,
			links: [...counts.entries()].map(([key, value]) => {
				const [source, target] = key.split('>') as [string, string];
				return { source, target, value };
			}),
		};
	}

	async delivery(
		principal: AuthenticatedPrincipal | undefined,
		query: InsightQuery,
	): Promise<InsightDeliveryResponse> {
		const viewer = await this.ctx.allow(principal, ['deep']);
		const refreshedAt = await this.ctx.fresh();
		const { range, compareRange } = this.ctx.resolve(query, viewer);
		const rows = await this.repo.deliveries(range);
		const zones: DeliveryZone[] = ['kolkata', 'rest_of_bengal', 'metro', 'rest_of_india', 'north_east', 'abroad'];
		const byZone = new Map<DeliveryZone, number[]>(zones.map((zone) => [zone, []]));
		for (const row of rows)
			(byZone.get(deliveryZone(row.country, row.state, row.city, row.postalCode)) as number[]).push(row.days);
		return {
			range,
			compareRange,
			refreshedAt,
			zones: zones.map((zone) => {
				const days = byZone.get(zone) as number[];
				return { zone, count: days.length, stats: boxStats(days) };
			}),
		};
	}

	async returnsByState(
		principal: AuthenticatedPrincipal | undefined,
		query: InsightQuery,
	): Promise<InsightReturnsByStateResponse> {
		const viewer = await this.ctx.allow(principal, ['deep']);
		const refreshedAt = await this.ctx.fresh();
		const { range, compareRange } = this.ctx.resolve(query, viewer);
		const asked = this.ctx.slice(range, query);
		// One country's States (brief "Dropdowns, alerts and screen polish", ins-d30): the one the filter bar names,
		// else the company's own; never a fixed country.
		const home = ((await this.shipping.getSettings()) ?? DEFAULT_SHIPPING_SETTINGS).homeCountry;
		const country = asked.filters.country ?? home;
		const slice = { ...asked, filters: { ...asked.filters, country } };
		const everywhere = { ...asked, filters: { ...asked.filters, country: undefined } };
		const [everyCountry, sold, returned, lost] = await Promise.all([
			this.repo.grouped(everywhere, 'country', null),
			this.repo.grouped(slice, 'state', null),
			this.repo.returnsGrouped(slice, 'state'),
			this.repo.undeliveredByState(slice),
		]);
		const states = sold
			.filter((row) => row.key !== null)
			.sort((a, b) => b.sums.orders - a.sums.orders)
			.slice(0, 12);
		const labels = await this.repo.labels(
			'state',
			states.map((row) => String(row.key)),
		);
		const returnedOf = new Map(returned.map((row) => [row.key, row.pieces]));
		const ordersOf = new Map(
			everyCountry.flatMap((row) => (row.key === null ? [] : [[String(row.key), row.sums.orders] as const])),
		);
		const others = [...ordersOf.keys()].filter((code) => code !== home && ordersOf.get(code));
		others.sort((a, b) => (ordersOf.get(b) as number) - (ordersOf.get(a) as number) || a.localeCompare(b));
		return {
			range,
			compareRange,
			refreshedAt,
			country,
			homeCountry: home,
			// The country asked for stays in the list with no orders too, so the card can show what it is about.
			countries: [...new Set([home, ...others, country])].map((code) => ({
				country: code,
				orders: ordersOf.get(code) ?? 0,
			})),
			rows: states.map((row) => {
				const state = String(row.key);
				return {
					state,
					label: labels[state] ?? state,
					orders: row.sums.orders,
					pieces: row.sums.pieces,
					returned: tidy(returnedOf.get(state) ?? 0),
					undelivered: lost.get(state) ?? 0,
				};
			}),
		};
	}

	async returnReasons(
		principal: AuthenticatedPrincipal | undefined,
		query: InsightQuery,
	): Promise<InsightCountRowsResponse> {
		const viewer = await this.ctx.allow(principal, ['deep', 'products']);
		const refreshedAt = await this.ctx.fresh();
		const { range, compareRange } = this.ctx.resolve(query, viewer);
		const rows = await this.repo.returnReasons(this.ctx.slice(range, query));
		const all = rows.reduce((total, row) => total + row.count, 0);
		return {
			range,
			compareRange,
			refreshedAt,
			rows: rows.map((row) => ({
				key: row.reason,
				label: row.reason,
				count: row.count,
				share: tidy((row.count / all) * 100),
			})),
		};
	}

	/* ------------------------------------------------------- G demand ---- */

	async demand(principal: AuthenticatedPrincipal | undefined, query: InsightQuery): Promise<InsightDemandResponse> {
		const viewer = await this.ctx.allow(principal, ['deep', 'products']);
		const refreshedAt = await this.ctx.fresh();
		const { range, compareRange } = this.ctx.resolve(query, viewer);
		const half = Math.max(1, Math.floor((daysFrom(range.from, range.to) + 1) / 2));
		const late = { from: addDays(range.to, 1 - half), to: range.to };
		const early = { from: addDays(late.from, -half), to: addDays(late.from, -1) };
		const [lateRows, earlyRows, hearts, alerts, clicks, stock] = await Promise.all([
			this.repo.grouped({ range: late, filters: {} }, 'product', null),
			this.repo.grouped({ range: early, filters: {} }, 'product', null),
			this.repo.hearts(range),
			this.repo.alerts(range),
			this.repo.searchClicks(range),
			this.repo.stock(),
		]);
		const earlyPieces = new Map(earlyRows.map((row) => [String(row.key), row.sums.pieces]));
		const ids = new Set<string>([
			...lateRows.map((row) => String(row.key)),
			...hearts.keys(),
			...alerts.keys(),
			...clicks.keys(),
		]);
		const latePieces = new Map(lateRows.map((row) => [String(row.key), row.sums.pieces]));
		// Days sold out: each live variant's days at zero in the range, for the products asked about.
		const variants = stock.filter((item) => item.onSale && ids.has(item.productId));
		const balances = await this.repo.balances(
			variants.map((item) => item.variantId),
			range,
		);
		const outDays = new Map<string, number>();
		for (const item of variants) {
			const { soldOut } = stockDays(balances.get(item.variantId) as Array<number | null>);
			outDays.set(item.productId, (outDays.get(item.productId) ?? 0) + soldOut);
		}
		const candidates = [...ids].map((productId) => ({
			productId,
			parts: {
				faster: Math.max(0, (latePieces.get(productId) ?? 0) - (earlyPieces.get(productId) ?? 0)),
				hearts: hearts.get(productId) ?? 0,
				searches: clicks.get(productId) ?? 0,
				alerts: alerts.get(productId) ?? 0,
				soldOut: outDays.get(productId) ?? 0,
			},
		}));
		const scored = demandScores(candidates, viewer.settings.demandWeights)
			.filter((item) => item.score > 0)
			.slice(0, 8);
		const titles = await this.repo.labels(
			'product',
			scored.map((item) => item.productId),
		);
		return {
			range,
			compareRange,
			refreshedAt,
			searchesReady: true,
			items: scored.map((item) => ({
				productId: item.productId,
				title: titleOf(titles[item.productId], item.productId),
				score: item.score,
				parts: item.points,
			})),
		};
	}

	async searchMisses(
		principal: AuthenticatedPrincipal | undefined,
		query: InsightQuery,
	): Promise<InsightSearchMissesResponse> {
		const viewer = await this.ctx.allow(principal, ['deep', 'products']);
		const refreshedAt = await this.ctx.fresh();
		const { range, compareRange } = this.ctx.resolve(query, viewer);
		const result = await this.repo.searchMisses(range, 12);
		return { range, compareRange, refreshedAt, ...result };
	}

	/* ------------------------------------------------------ D14, D13 ---- */

	async basket(principal: AuthenticatedPrincipal | undefined, query: InsightQuery) {
		const viewer = await this.ctx.allow(principal, ['deep', 'products']);
		const refreshedAt = await this.ctx.fresh();
		const { range, compareRange } = this.ctx.resolve(query, viewer);
		const orders = await this.repo.orderKinds(this.ctx.slice(range, query));
		const pairs = basketPairs(orders.map((order) => order.kinds)).slice(0, 20);
		const kinds = [...new Set(pairs.flatMap((pair) => [pair.a, pair.b]))];
		const labels = await this.repo.labels('kind', kinds);
		return {
			range,
			compareRange,
			refreshedAt,
			orders: orders.length,
			nodes: kinds.map((kindId) => ({ kindId, label: labels[kindId] ?? kindId })),
			links: pairs.map((pair) => ({ ...pair, confidence: tidy(pair.confidence * 100), lift: tidy(pair.lift) })),
		};
	}

	async orderValues(principal: AuthenticatedPrincipal | undefined, query: InsightQuery) {
		const viewer = await this.ctx.allow(principal, ['deep', 'products']);
		const refreshedAt = await this.ctx.fresh();
		const { range, compareRange } = this.ctx.resolve(query, viewer);
		const orders = await this.repo.orderKinds(this.ctx.slice(range, query));
		const byKind = new Map<string, number[]>();
		for (const order of orders)
			for (const kind of order.kinds) byKind.set(kind, [...(byKind.get(kind) ?? []), order.sales]);
		const top = [...byKind.entries()]
			.sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]))
			.slice(0, 5);
		const labels = await this.repo.labels(
			'kind',
			top.map(([kind]) => kind),
		);
		return {
			range,
			compareRange,
			refreshedAt,
			kinds: top.map(([kindId, values]) => {
				const sorted = [...values].sort((a, b) => a - b);
				const step = Math.max(1, sorted.length / 80);
				const sample = Array.from(
					{ length: Math.min(80, sorted.length) },
					(_, index) => sorted[Math.floor(index * step)] as number,
				);
				return {
					kindId,
					label: labels[kindId] ?? kindId,
					values: sample.map(tidy),
					median: tidy(median(values)),
				};
			}),
		};
	}
}

/** A product's title, or its id when the product is gone. */
export function titleOf(label: unknown, id: string): { en: string } & Record<string, string> {
	return label && typeof label === 'object' ? (label as { en: string } & Record<string, string>) : { en: id };
}
