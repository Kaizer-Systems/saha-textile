import type {
	InsightCompare,
	InsightGranularity,
	InsightPreset,
	InsightRange,
	InsightSeason,
} from '@saha-textile/contracts';

import { addDays, financialYearOfDay } from '../purchasing/fiscal-year';

/** India has no daylight saving, so one fixed offset is exact. */
const INDIA_OFFSET_MS = (5 * 60 + 30) * 60 * 1000;
const DAY_MS = 86_400_000;

/** `YYYY-MM-DD` of a UTC-midnight timestamp. */
function dayOf(ms: number): string {
	return new Date(ms).toISOString().slice(0, 10);
}

function msOf(day: string): number {
	return Date.parse(`${day}T00:00:00Z`);
}

/** The hour (0–23) on a clock in India at an instant. */
export function indiaHour(instant: Date): number {
	return new Date(instant.getTime() + INDIA_OFFSET_MS).getUTCHours();
}

/** The UTC instant at which a day in India starts. */
export function indiaDayStart(day: string): Date {
	return new Date(msOf(day) - INDIA_OFFSET_MS);
}

/** Days from `from` to `to`, both counted. */
export function daysInRange(range: InsightRange): number {
	return Math.round((msOf(range.to) - msOf(range.from)) / DAY_MS) + 1;
}

export function eachDay(range: InsightRange): string[] {
	const out: string[] = [];
	for (let day = range.from; day <= range.to; day = addDays(day, 1)) out.push(day);
	return out;
}

/** Monday 0 … Sunday 6: weeks start on Monday. */
export function weekdayOf(day: string): number {
	return (new Date(msOf(day)).getUTCDay() + 6) % 7;
}

/** The Monday on or before a day. */
export function weekStart(day: string): string {
	return addDays(day, -weekdayOf(day));
}

export function monthKey(day: string): string {
	return day.slice(0, 7);
}

/**
 * The financial year a day falls in, named by the year it starts (April), as written into each stored summary row's
 * `dims.fy`. Owner lock (12 Dec 2026): nothing groups or picks days by it any more (grouping works the books year out
 * from the month and Settings › Company's year start); it stays only until the stored field goes (end-of-project
 * clean-up).
 */
export function fyOf(day: string): number {
	const year = Number(day.slice(0, 4));
	return Number(day.slice(5, 7)) >= 4 ? year : year - 1;
}

/** The stored summary row's `dims.quarter` (Q1 April to June); unused like `fyOf`, kept until the field goes. */
export function fyQuarterOf(day: string): string {
	const month = Number(day.slice(5, 7));
	return `${fyOf(day)}-Q${Math.floor(((month + 8) % 12) / 3) + 1}`;
}

function monthStart(day: string): string {
	return `${day.slice(0, 7)}-01`;
}

function shiftMonths(day: string, months: number): string {
	const date = new Date(msOf(day));
	const target = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + months, 1));
	const lastDay = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
	target.setUTCDate(Math.min(date.getUTCDate(), lastDay));
	return dayOf(target.getTime());
}

/** The same days one year earlier (29 Feb reads as 28 Feb). */
export function lastYear(range: InsightRange): InsightRange {
	return { from: shiftMonths(range.from, -12), to: shiftMonths(range.to, -12) };
}

/** The period of the same length just before. */
export function previousPeriod(range: InsightRange): InsightRange {
	const length = daysInRange(range);
	return { from: addDays(range.from, -length), to: addDays(range.from, -1) };
}

export interface InsightRangeChoice {
	preset: InsightPreset;
	from?: string;
	to?: string;
	season?: string;
	compare: InsightCompare;
}

export class InsightRangeError extends Error {}

/**
 * Turns the filter bar's date choice into days. Ranges still running end today.
 * A season comes from Settings › Insights; an unknown one is refused. This quarter and the financial years follow
 * the company's year, which starts on the first of `yearStartMonth` (Settings › Company, owner lock 12 Dec 2026).
 */
export function resolveInsightRange(
	choice: InsightRangeChoice,
	today: string,
	yearStartMonth: number,
	seasons: readonly InsightSeason[] = [],
): { range: InsightRange; compareRange: InsightRange | null } {
	const range = presetRange(choice, today, yearStartMonth, seasons);
	const compareRange =
		choice.compare === 'none' ? null : choice.compare === 'last_year' ? lastYear(range) : previousPeriod(range);
	return { range, compareRange };
}

function presetRange(
	choice: InsightRangeChoice,
	today: string,
	yearStartMonth: number,
	seasons: readonly InsightSeason[],
): InsightRange {
	const year = financialYearOfDay(today, yearStartMonth);
	// The year's quarters: three months each from its first month.
	const quarterStart = shiftMonths(
		monthStart(today),
		-(((Number(today.slice(5, 7)) - yearStartMonth + 12) % 12) % 3),
	);
	switch (choice.preset) {
		case 'today':
			return { from: today, to: today };
		case 'yesterday':
			return { from: addDays(today, -1), to: addDays(today, -1) };
		case 'last_7_days':
			return { from: addDays(today, -6), to: today };
		case 'last_30_days':
			return { from: addDays(today, -29), to: today };
		case 'last_90_days':
			return { from: addDays(today, -89), to: today };
		case 'this_month':
			return { from: monthStart(today), to: today };
		case 'last_month': {
			const from = shiftMonths(monthStart(today), -1);
			return { from, to: addDays(monthStart(today), -1) };
		}
		case 'this_quarter':
			return { from: quarterStart, to: today };
		case 'this_fy':
			return { from: year.from, to: today };
		case 'last_fy': {
			const last = financialYearOfDay(addDays(year.from, -1), yearStartMonth);
			return { from: last.from, to: last.to };
		}
		case 'last_12_months':
			return { from: shiftMonths(monthStart(today), -11), to: today };
		case 'season': {
			const season = seasons.find((item) => item.id === choice.season);
			if (!season) throw new InsightRangeError('unknown season');
			return { from: season.from, to: season.to < today ? season.to : today };
		}
		case 'custom':
			// The contract refuses a custom range without both days.
			return { from: choice.from as string, to: (choice.to as string) < today ? (choice.to as string) : today };
	}
}

/** Days for up to two months, weeks up to about a year, months beyond. */
export function granularityFor(range: InsightRange): InsightGranularity {
	const days = daysInRange(range);
	return days <= 62 ? 'day' : days <= 400 ? 'week' : 'month';
}

/** The first day of the bucket a day falls in. */
export function bucketStart(day: string, granularity: InsightGranularity): string {
	if (granularity === 'day') return day;
	if (granularity === 'week') return weekStart(day);
	return monthStart(day);
}

/** Every bucket start a range touches, in order. A bucket before the range starts at the range's first day. */
export function bucketStarts(range: InsightRange, granularity: InsightGranularity): string[] {
	const out: string[] = [];
	for (const day of eachDay(range)) {
		const start = bucketStart(day, granularity);
		const clamped = start < range.from ? range.from : start;
		if (out[out.length - 1] !== clamped) out.push(clamped);
	}
	return out;
}

/** Seasons overlapping a range, clipped to it. */
export function seasonsWithin(range: InsightRange, seasons: readonly InsightSeason[]): InsightSeason[] {
	return seasons
		.filter((season) => season.to >= range.from && season.from <= range.to)
		.map((season) => ({
			...season,
			from: season.from < range.from ? range.from : season.from,
			to: season.to > range.to ? range.to : season.to,
		}));
}
