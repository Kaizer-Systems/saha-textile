/**
 * The stock a financial year closes on (audit 2 A-27 and FY 2025-26 audit V-17, owner-approved 12 Dec 2026). Pure.
 *
 * A warehouse's stock at the year's end is settled in one of four ways (AS 2 needs the year-end quantity; ICAI SA 501
 * accepts a count on another date when the movements in between are accounted for):
 * - a full count on the year's last day;
 * - a full count on another day no further from it than the company's distance, worked back (a count after the year
 *   end) or forward (before it) to the year's last day item by item from the movements posted in between;
 * - cycle counts during the year that together counted every item the warehouse held at the year's end, when the
 *   company keeps its stock that way;
 * - the owner's or a super admin's note that it was not physically counted, with the reason and their name, which the
 *   statements' notes carry.
 * A full count is a posted count of everything at the warehouse (or of every location) with every line counted: the
 * lines with stock in the books (below nought too) by the counters, the empty ones confirmed in one logged step.
 */

import { daysBetween } from '../purchasing/fiscal-year';

/** How a warehouse's year-end stock was settled. */
export type YearEndStockHow = 'counted_on_year_end' | 'worked_back' | 'worked_forward' | 'cycle_counts' | 'not_counted';

/** The end of an IST day as an instant ("2027-03-31" → "2027-03-31T18:29:59.999Z"). */
export function endOfIstDay(day: string): string {
	return new Date(Date.parse(`${day}T00:00:00+05:30`) + 86_400_000 - 1).toISOString();
}

/** A count as the year end reads it. */
export interface YearEndCountFacts {
	scope: { kind: string };
	status: string;
	/** The IST day it was counted (its start). */
	countedOn: string;
	totals: { skus: number; counted: number };
	/** Set once the count was reversed: it settles nothing any more. */
	reversal?: object | null;
}

/**
 * V-17: a count that settles a warehouse: of everything, with every line counted (stocked lines by the counters, the
 * empty ones by the one confirming step). A stocked line left blank was taken as "no difference", so the location was
 * not counted in full.
 */
export function fullCount(count: Pick<YearEndCountFacts, 'scope' | 'totals'>): boolean {
	return count.scope.kind === 'all' && count.totals.skus > 0 && count.totals.counted >= count.totals.skus;
}

/**
 * How a posted full count settles the year ending `yearEnd`: counted on that day, or worked back (counted after it) or
 * forward (before it); null when it is not a posted full count, or was reversed. How far from the year end it may lie without a reason
 * is the company's distance, read by the caller (the distance is no hard limit: beyond it a count needs a reason).
 */
export function fullCountBasis(
	count: YearEndCountFacts,
	yearEnd: string,
): 'counted_on_year_end' | 'worked_back' | 'worked_forward' | null {
	if (count.status !== 'posted' || count.reversal || !fullCount(count)) return null;
	const distance = daysBetween(yearEnd, count.countedOn);
	if (distance === 0) return 'counted_on_year_end';
	return distance > 0 ? 'worked_back' : 'worked_forward';
}

/**
 * A counted figure worked to the year's last day (SA 501): less what happened between the year end and the count when
 * worked back, plus what happened between the count and the year end when worked forward.
 */
export function physicalAtYearEnd(
	counted: number,
	movedBetween: number,
	direction: 'back' | 'forward' | 'none',
): number {
	return direction === 'back' ? counted - movedBetween : direction === 'forward' ? counted + movedBetween : counted;
}

/**
 * Cycle counts: whether the counts of the year together counted every item a warehouse held at the year's end (in the
 * books, below nought too), and how many it did not.
 */
export function cycleCoverage(
	heldAtYearEnd: ReadonlyMap<string, number>,
	countedInYear: ReadonlySet<string>,
): { covered: boolean; missing: number } {
	const missing = [...heldAtYearEnd].filter(([variantId, units]) => units !== 0 && !countedInYear.has(variantId));
	return { covered: missing.length === 0, missing: missing.length };
}

/** One warehouse's year-end stock as settled, or not yet (`how` null). */
export interface YearEndStockRow {
	locationId: string;
	how: YearEndStockHow | null;
	countId: string | null;
	countedOn: string | null;
}

/**
 * Each active warehouse's year-end stock: a full count of it (the nearest to the year's last day, the earlier on a tie),
 * else a full count of every location, else its cycle counts when they cover it, else the owner's not-counted note;
 * a warehouse with none of these is not settled yet.
 */
export function yearEndStockRows(input: {
	warehouses: readonly string[];
	yearEnd: string;
	/** Full counts that settle the year (`fullCountBasis` not null), with their location (null: every location). */
	fullCounts: readonly {
		id: string;
		locationId: string | null;
		countedOn: string;
		how: Exclude<YearEndStockHow, 'cycle_counts' | 'not_counted'>;
	}[];
	/** Warehouses whose cycle counts cover them (only when the company keeps its stock that way). */
	cycleCovered: ReadonlySet<string>;
	/** Warehouses with the owner's not-counted note; "*" for all of them. */
	notCounted: ReadonlySet<string>;
}): YearEndStockRow[] {
	const nearest = (locationId: string | null) =>
		[...input.fullCounts.filter((c) => c.locationId === locationId)].sort(
			(a, b) =>
				Math.abs(daysBetween(input.yearEnd, a.countedOn)) - Math.abs(daysBetween(input.yearEnd, b.countedOn)) ||
				a.countedOn.localeCompare(b.countedOn),
		)[0];
	return input.warehouses.map((locationId) => {
		const count = nearest(locationId) ?? nearest(null);
		if (count) return { locationId, how: count.how, countId: count.id, countedOn: count.countedOn };
		if (input.cycleCovered.has(locationId))
			return { locationId, how: 'cycle_counts', countId: null, countedOn: null };
		if (input.notCounted.has(locationId) || input.notCounted.has('*'))
			return { locationId, how: 'not_counted', countId: null, countedOn: null };
		return { locationId, how: null, countId: null, countedOn: null };
	});
}

/**
 * The financial year whose end a count's day may still settle: the year before the day's when the day lies within
 * `rollDays` after that year's end; else none (the day's own year is settled by counts around its own end).
 */
export function closingYearOfCount(
	countedOn: string,
	rollDays: number,
	yearOf: (day: string) => { label: string; from: string },
): { label: string; yearEnd: string } | null {
	const own = yearOf(countedOn);
	const yearEnd = new Date(Date.parse(`${own.from}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
	const distance = daysBetween(yearEnd, countedOn);
	if (distance <= 0 || distance > rollDays) return null;
	return { label: yearOf(yearEnd).label, yearEnd };
}

/**
 * The first GST month from `fromMonth` to `toMonth` (YYYY-MM) whose return is not filed for the registration: where an
 * input tax reversal found after a filed month goes, never into the filed one (A-27 second-pass review). Null when
 * every month is filed.
 */
export function firstOpenGstMonth(fromMonth: string, toMonth: string, filed: ReadonlySet<string>): string | null {
	for (let month = fromMonth; month <= toMonth; month = nextMonth(month)) if (!filed.has(month)) return month;
	return null;
}

const nextMonth = (month: string): string => {
	const [y, m] = month.split('-').map(Number) as [number, number];
	return m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, '0')}`;
};

/** The last day of a month ("2027-02" → "2027-02-28"). */
export function lastDayOfMonth(month: string): string {
	const [y, m] = month.split('-').map(Number) as [number, number];
	return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
}
