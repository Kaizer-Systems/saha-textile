import type { InsightDemandWeights, InsightRfmSegment, InsightStockStatus } from '@saha-textile/contracts';

/**
 * The business-school sums behind the Deep dive (widgets D1–D33).
 * Every function is pure: numbers in, numbers out, so each can be checked by hand.
 */

/** The item at a position; a missing one is a programming error, not data. */
export function itemAt<T>(list: readonly T[], index: number): T {
	const item = list[index];
	if (item === undefined) throw new RangeError(`no item at ${index}`);
	return item;
}

export function sum(values: readonly number[]): number {
	return values.reduce((total, value) => total + value, 0);
}

export function mean(values: readonly number[]): number {
	return values.length ? sum(values) / values.length : 0;
}

export function standardDeviation(values: readonly number[]): number {
	if (values.length < 2) return 0;
	const average = mean(values);
	return Math.sqrt(sum(values.map((value) => (value - average) ** 2)) / (values.length - 1));
}

/** Linear interpolation between closest ranks; `values` need not be sorted. */
export function quantile(values: readonly number[], q: number): number {
	if (!values.length) return 0;
	const sorted = [...values].sort((a, b) => a - b);
	const position = (sorted.length - 1) * q;
	const low = Math.floor(position);
	const high = Math.ceil(position);
	const lowValue = itemAt(sorted, low);
	return lowValue + (itemAt(sorted, high) - lowValue) * (position - low);
}

export function median(values: readonly number[]): number {
	return quantile(values, 0.5);
}

/** Minimum, lower quartile, median, upper quartile, maximum: a box plot. */
export function boxStats(values: readonly number[]): [number, number, number, number, number] | null {
	if (!values.length) return null;
	return [
		quantile(values, 0),
		quantile(values, 0.25),
		quantile(values, 0.5),
		quantile(values, 0.75),
		quantile(values, 1),
	];
}

/** `a / b`, or null when `b` is zero. */
export function ratio(a: number, b: number): number | null {
	return b ? a / b : null;
}

/* ------------------------------------------------------------- D1 bridge ---- */

export interface BridgeItem {
	key: string;
	/** Pieces, or metres of fabric: the unit its price is for. */
	pieces: number;
	sales: number;
}

/**
 * Price–volume–mix: how sales moved from one period to the next. Fabric is counted in metres, as it is priced.
 *   volume = (pieces now − pieces before) × the average price per piece before
 *   price  = Σ (price now − price before) × pieces now, over items sold in both periods
 *   mix    = the rest of the change
 */
export function priceVolumeMix(
	previous: readonly BridgeItem[],
	current: readonly BridgeItem[],
): { previous: number; volume: number; price: number; mix: number; current: number } {
	const before = sum(previous.map((item) => item.sales));
	const now = sum(current.map((item) => item.sales));
	const piecesBefore = sum(previous.map((item) => item.pieces));
	const piecesNow = sum(current.map((item) => item.pieces));
	const averageBefore = piecesBefore ? before / piecesBefore : 0;
	const volume = (piecesNow - piecesBefore) * averageBefore;
	const priceBefore = new Map(
		previous.filter((item) => item.pieces > 0).map((item) => [item.key, item.sales / item.pieces]),
	);
	let price = 0;
	for (const item of current) {
		const was = priceBefore.get(item.key);
		if (was === undefined || item.pieces <= 0) continue;
		price += (item.sales / item.pieces - was) * item.pieces;
	}
	return { previous: before, volume, price, mix: now - before - volume - price, current: now };
}

/* ------------------------------------------------------- D7, D8 ABC / XYZ ---- */

export type AbcClass = 'A' | 'B' | 'C';
export type XyzClass = 'X' | 'Y' | 'Z';

/** Sorted best first; A makes the first 80% of sales, B the next 15%, C the rest. */
export function abcClasses<T extends { sales: number }>(
	items: readonly T[],
): Array<T & { share: number; cumulative: number; abc: AbcClass }> {
	const total = sum(items.map((item) => item.sales));
	let running = 0;
	return [...items]
		.sort((a, b) => b.sales - a.sales)
		.map((item) => {
			const share = total ? item.sales / total : 0;
			const startedAt = running;
			running += share;
			const abc: AbcClass = startedAt < 0.8 ? 'A' : startedAt < 0.95 ? 'B' : 'C';
			return { ...item, share, cumulative: running, abc };
		});
}

/** How steady weekly demand is: coefficient of variation under 0.5 is X, up to 1 is Y, above is Z. */
export function xyzClass(weekly: readonly number[]): XyzClass {
	const average = mean(weekly);
	if (!average) return 'Z';
	const cv = standardDeviation(weekly) / average;
	return cv < 0.5 ? 'X' : cv <= 1 ? 'Y' : 'Z';
}

/* -------------------------------------------------------- C restocking ----
 *
 * Every quantity here is in one unit throughout: pieces, or metres of fabric, for what sold and for what is in stock.
 */

/** Safety stock for a 95% service level: 1.65 × day-to-day swing × √(delivery days). */
export function safetyStock(dailyPieces: readonly number[], leadDays: number): number {
	return 1.65 * standardDeviation(dailyPieces) * Math.sqrt(Math.max(leadDays, 0));
}

export interface RestockInput {
	/** What is free to sell: a piece kept for an order is in `dailyPieces` already, as sold. */
	inStock: number;
	onOrder: number;
	dailyPieces: readonly number[];
	leadDays: number;
	/** Weeks of selling to order on top of the reorder point. */
	coverWeeks?: number;
}

export interface RestockAnswer {
	perDay: number;
	perWeek: number;
	daysLeft: number | null;
	safetyStock: number;
	reorderPoint: number;
	suggestQty: number;
	status: InsightStockStatus;
}

/**
 * When and how much to order (D16, E6).
 *   reorder point = average daily pieces × delivery days + safety stock
 *   order         = coverWeeks of selling + reorder point − free to sell − already on order
 * Red: sells out before an order could arrive. Amber: within two weeks of that.
 */
export function restockAdvice(input: RestockInput): RestockAnswer {
	const perDay = mean(input.dailyPieces);
	const safety = safetyStock(input.dailyPieces, input.leadDays);
	const reorderPoint = Math.ceil(perDay * input.leadDays + safety);
	const coverDays = (input.coverWeeks ?? 6) * 7;
	const suggestQty = Math.max(0, Math.ceil(perDay * coverDays + reorderPoint - input.inStock - input.onOrder));
	const daysLeft = perDay > 0 ? input.inStock / perDay : null;
	const status: InsightStockStatus =
		daysLeft === null
			? 'ok'
			: daysLeft < input.leadDays
				? 'critical'
				: daysLeft < input.leadDays + 14
					? 'warn'
					: 'ok';
	return { perDay, perWeek: perDay * 7, daysLeft, safetyStock: safety, reorderPoint, suggestQty, status };
}

/** Weeks the stock lasts at the average weekly selling speed; null when nothing sells. */
export function weeksOfCover(inStock: number, averageWeekly: number): number | null {
	return averageWeekly > 0 ? inStock / averageWeekly : null;
}

/** Share of the stock that sold: sold ÷ (in stock at the start + received). */
export function sellThrough(sold: number, opening: number, received: number): number | null {
	return ratio(sold, opening + received);
}

/** Margin earned for each rupee of stock held at cost. */
export function gmroi(margin: number, averageStockAtCost: number): number | null {
	return ratio(margin, averageStockAtCost);
}

/** Days with stock and days sold out in a day-by-day balance; a day before the first stock came (null) is neither. */
export function stockDays(balances: ReadonlyArray<number | null>): { inStock: number; soldOut: number } {
	const known = balances.filter((balance) => balance !== null);
	const inStock = known.filter((balance) => balance > 0).length;
	return { inStock, soldOut: known.length - inStock };
}

/** Stretches of sold-out days, from a day-by-day balance. */
export function stockOutRuns(
	days: readonly string[],
	balances: ReadonlyArray<number | null>,
): Array<{ from: string; to: string }> {
	const runs: Array<{ from: string; to: string }> = [];
	let start: string | null = null;
	let previous = '';
	days.forEach((day, index) => {
		const balance = itemAt(balances, index);
		const out = balance !== null && balance <= 0;
		if (out && start === null) start = day;
		if (!out && start !== null) {
			runs.push({ from: start, to: previous });
			start = null;
		}
		previous = day;
	});
	if (start !== null) runs.push({ from: start, to: previous });
	return runs;
}

/* ------------------------------------------------------------ D20 RFM ---- */

export interface RfmCustomer {
	recencyDays: number;
	orders: number;
	sales: number;
}

/** Score 1–5 by fifths: rank among everyone, 5 is best. */
function fifths(values: readonly number[], higherIsBetter: boolean): number[] {
	const order = values
		.map((value, index) => ({ value, index }))
		.sort((a, b) => a.value - b.value || a.index - b.index);
	const scores = new Array<number>(values.length);
	order.forEach((entry, rank) => {
		const fifth = Math.min(4, Math.floor((rank * 5) / values.length));
		scores[entry.index] = higherIsBetter ? fifth + 1 : 5 - fifth;
	});
	return scores;
}

/** The six customer groups, from recency, frequency and money scores. */
export function rfmSegment(r: number, f: number, m: number, orders: number, recencyDays: number): InsightRfmSegment {
	if (orders <= 1 && recencyDays <= 90) return 'new';
	if (r >= 4 && f >= 4 && m >= 4) return 'best';
	if (r >= 3 && f >= 3) return 'loyal';
	if (r <= 2 && m >= 4) return 'at_risk';
	if (r <= 2 && f <= 2) return 'quiet';
	return 'nudge';
}

export function rfmSegments(
	customers: readonly RfmCustomer[],
): Array<{ key: InsightRfmSegment; customers: number; sales: number }> {
	const r = fifths(
		customers.map((c) => c.recencyDays),
		false,
	);
	const f = fifths(
		customers.map((c) => c.orders),
		true,
	);
	const m = fifths(
		customers.map((c) => c.sales),
		true,
	);
	const keys: InsightRfmSegment[] = ['best', 'loyal', 'new', 'nudge', 'at_risk', 'quiet'];
	const totals = new Map(keys.map((key) => [key, { customers: 0, sales: 0 }]));
	customers.forEach((customer, index) => {
		const key = rfmSegment(
			itemAt(r, index),
			itemAt(f, index),
			itemAt(m, index),
			customer.orders,
			customer.recencyDays,
		);
		const entry = totals.get(key) as { customers: number; sales: number };
		entry.customers += 1;
		entry.sales += customer.sales;
	});
	return keys.map((key) => ({ key, ...(totals.get(key) as { customers: number; sales: number }) }));
}

/* ------------------------------------------------------- D21 cohorts ---- */

function monthIndex(month: string): number {
	return Number(month.slice(0, 4)) * 12 + Number(month.slice(5, 7)) - 1;
}

/**
 * For each first-order month, the share of those customers who ordered again `k` months later
 * (k = 1 … horizon). Months still in the future read null.
 */
export function cohortTable(
	customers: ReadonlyArray<{ months: readonly string[] }>,
	lastMonth: string,
	horizon = 11,
): Array<{ month: string; customers: number; retained: Array<number | null> }> {
	const groups = new Map<string, Array<Set<number>>>();
	for (const customer of customers) {
		if (!customer.months.length) continue;
		const sorted = [...customer.months].sort();
		const first = itemAt(sorted, 0);
		const offsets = new Set(sorted.map((month) => monthIndex(month) - monthIndex(first)));
		const list = groups.get(first) ?? [];
		list.push(offsets);
		groups.set(first, list);
	}
	const end = monthIndex(lastMonth);
	return [...groups.entries()]
		.sort(([a], [b]) => a.localeCompare(b))
		.map(([month, members]) => ({
			month,
			customers: members.length,
			retained: Array.from({ length: horizon }, (_, index) => {
				const k = index + 1;
				if (monthIndex(month) + k > end) return null;
				return members.filter((offsets) => offsets.has(k)).length / members.length;
			}),
		}));
}

/* -------------------------------------------------- D22 repeat gap ---- */

export const REPEAT_GAP_BUCKETS = [
	{ key: '0_30', upTo: 30 },
	{ key: '31_60', upTo: 60 },
	{ key: '61_90', upTo: 90 },
	{ key: '91_120', upTo: 120 },
	{ key: '121_180', upTo: 180 },
	{ key: '181_270', upTo: 270 },
	{ key: '271_365', upTo: 365 },
	{ key: 'over_365', upTo: Number.POSITIVE_INFINITY },
] as const;

export function repeatGapHistogram(gaps: readonly number[]): Array<{ key: string; share: number }> {
	let low = -1;
	return REPEAT_GAP_BUCKETS.map((bucket) => {
		const above = low;
		low = bucket.upTo;
		const count = gaps.filter((gap) => gap > above && gap <= bucket.upTo).length;
		return { key: bucket.key, share: gaps.length ? count / gaps.length : 0 };
	});
}

/* ---------------------------------------------------- D14 basket ---- */

/**
 * Pairs of kinds bought in the same order.
 *   support    = orders with both ÷ all orders
 *   confidence = orders with both ÷ orders with the first
 *   lift       = confidence ÷ share of orders with the second
 * Pairs show when lift is above `minLift` and at least `minOrders` orders had both.
 */
export function basketPairs(
	orders: ReadonlyArray<readonly string[]>,
	minLift = 1.2,
	minOrders = 10,
): Array<{ a: string; b: string; orders: number; confidence: number; lift: number }> {
	const total = orders.length;
	const single = new Map<string, number>();
	const pairs = new Map<string, { a: string; b: string; count: number }>();
	for (const order of orders) {
		const kinds = [...new Set(order)].sort();
		for (const kind of kinds) single.set(kind, (single.get(kind) ?? 0) + 1);
		kinds.forEach((a, i) => {
			for (const b of kinds.slice(i + 1)) {
				const key = `${a}\u0000${b}`;
				const entry = pairs.get(key) ?? { a, b, count: 0 };
				entry.count += 1;
				pairs.set(key, entry);
			}
		});
	}
	const out: Array<{ a: string; b: string; orders: number; confidence: number; lift: number }> = [];
	for (const { a, b, count: both } of pairs.values()) {
		const countA = single.get(a) as number;
		const countB = single.get(b) as number;
		const confidence = both / countA;
		const lift = (both * total) / (countA * countB);
		if (both >= minOrders && lift >= minLift) out.push({ a, b, orders: both, confidence, lift });
	}
	return out.sort((x, y) => y.orders - x.orders || x.a.localeCompare(y.a));
}

/* ------------------------------------------- D4, D5, D6 time sums ---- */

/** How much busier a window is than the days just before it: avg inside ÷ avg before − 1. */
export function lift(inside: readonly number[], before: readonly number[]): number | null {
	const base = mean(before);
	return base ? mean(inside) / base - 1 : null;
}

/** This period's growth on last year's same period; 0 when there is no last year. */
export function growthRate(now: number, before: number): number {
	return before > 0 ? now / before - 1 : 0;
}

/**
 * The coming weeks from the same weeks last year times this year's growth (D5). The range widens
 * by the usual week-to-week swing, a little more each week ahead.
 */
export function seasonalEstimate(
	lastYearWeeks: readonly number[],
	growth: number,
	recentWeeks: readonly number[],
): Array<{ estimate: number; low: number; high: number }> {
	const swing = mean(recentWeeks) ? standardDeviation(recentWeeks) / mean(recentWeeks) : 0.15;
	return lastYearWeeks.map((week, index) => {
		const estimate = week * (1 + growth);
		const spread = estimate * Math.min(0.9, swing * (1 + index * 0.25));
		return { estimate, low: Math.max(0, estimate - spread), high: estimate + spread };
	});
}

/* -------------------------------------------------- D31 demand ---- */

export interface DemandParts {
	faster: number;
	hearts: number;
	searches: number;
	alerts: number;
	soldOut: number;
}

/**
 * Each signal scaled against the product with the most of it, times its weight (Settings › Insights,
 * 25 each by default): with the default weights each signal gives 0–25 points and the score 0–125.
 */
export function demandScores<T extends { parts: DemandParts }>(
	items: readonly T[],
	weights: InsightDemandWeights,
): Array<T & { score: number; points: DemandParts }> {
	const keys: Array<keyof DemandParts> = ['faster', 'hearts', 'searches', 'alerts', 'soldOut'];
	const max = Object.fromEntries(
		keys.map((key) => [key, Math.max(0, ...items.map((item) => item.parts[key]))]),
	) as unknown as DemandParts;
	return items
		.map((item) => {
			const points = Object.fromEntries(
				keys.map((key) => [
					key,
					max[key] > 0 ? Math.round((Math.max(0, item.parts[key]) / max[key]) * weights[key]) : 0,
				]),
			) as unknown as DemandParts;
			return { ...item, points, score: sum(keys.map((key) => points[key])) };
		})
		.sort((a, b) => b.score - a.score);
}

/* ------------------------------------------------ D29 delivery zone ---- */

const NORTH_EAST = new Set(['AS', 'AR', 'MN', 'ML', 'MZ', 'NL', 'TR', 'SK']);
const METRO_CITIES = [
	'mumbai',
	'delhi',
	'new delhi',
	'bengaluru',
	'bangalore',
	'chennai',
	'hyderabad',
	'pune',
	'ahmedabad',
];
const KOLKATA = ['kolkata', 'calcutta', 'howrah', 'salt lake', 'bidhannagar'];

export type DeliveryZone = 'kolkata' | 'rest_of_bengal' | 'metro' | 'rest_of_india' | 'north_east' | 'abroad';

/** Delivery zone from the delivery address (state is the 2-letter code without "IN-"). */
export function deliveryZone(
	country: string | null,
	state: string | null,
	city: string | null,
	postalCode: string | null,
): DeliveryZone {
	if (country && country.toUpperCase() !== 'IN') return 'abroad';
	const place = (city ?? '').trim().toLowerCase();
	const st = (state ?? '').toUpperCase().replace(/^IN-/, '');
	if (KOLKATA.includes(place) || (postalCode ?? '').startsWith('700')) return 'kolkata';
	if (st === 'WB') return 'rest_of_bengal';
	if (NORTH_EAST.has(st)) return 'north_east';
	if (METRO_CITIES.includes(place)) return 'metro';
	return 'rest_of_india';
}
