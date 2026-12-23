import type { DashboardMonthlyQuery, DashboardPeriodQuery, DashboardRange } from '@saha-textile/contracts';

import { financialYearOfDay } from '../purchasing/fiscal-year';

/**
 * The shop works in India time, which has no daylight saving, so one fixed offset is exact.
 * A day or month on the admin home page always starts at midnight there, not at UTC midnight.
 */
const INDIA_OFFSET_MS = (5 * 60 + 30) * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

/** A UTC instant for midnight on a calendar day in India. Out-of-range parts roll over. */
function indiaMidnight(year: number, month: number, day: number): Date {
	return new Date(Date.UTC(year, month, day) - INDIA_OFFSET_MS);
}

/** The calendar fields of an instant, as read on a clock in India. */
function indiaCalendar(instant: Date): { year: number; month: number; day: number; weekday: number } {
	const shifted = new Date(instant.getTime() + INDIA_OFFSET_MS);
	return {
		year: shifted.getUTCFullYear(),
		month: shifted.getUTCMonth(),
		day: shifted.getUTCDate(),
		weekday: shifted.getUTCDay(),
	};
}

function range(from: Date, to: Date): DashboardRange {
	return { from: from.toISOString(), to: to.toISOString() };
}

function customRange(fromDay: string, toDay: string): DashboardRange {
	const start = new Date(`${fromDay}T00:00:00.000Z`).getTime() - INDIA_OFFSET_MS;
	const end = new Date(`${toDay}T00:00:00.000Z`).getTime() - INDIA_OFFSET_MS + DAY_MS;
	return range(new Date(start), new Date(end));
}

/**
 * Turns a period choice into the exact instants to read: `from` inclusive, `to` exclusive.
 *
 * `last_12_months` is this calendar month and the eleven before it, so the Total Revenue tile
 * and the Monthly Revenue chart add up to the same figure. Quarters are calendar quarters and
 * a week starts on Monday. Periods that are still running end at `now`.
 */
export function resolveDashboardPeriod(query: DashboardPeriodQuery, now: Date): DashboardRange {
	const { year, month, day, weekday } = indiaCalendar(now);
	const quarterStart = month - (month % 3);

	switch (query.period) {
		case 'custom':
			// The contract refuses a custom period without both days.
			return customRange(query.from as string, query.to as string);
		case 'last_30_days':
			return range(indiaMidnight(year, month, day - 29), now);
		case 'last_month':
			return range(indiaMidnight(year, month - 1, 1), indiaMidnight(year, month, 1));
		case 'last_quarter':
			return range(indiaMidnight(year, quarterStart - 3, 1), indiaMidnight(year, quarterStart, 1));
		case 'current_quarter':
			return range(indiaMidnight(year, quarterStart, 1), now);
		case 'today':
			return range(indiaMidnight(year, month, day), now);
		case 'last_week': {
			const thisMonday = day - ((weekday + 6) % 7);
			return range(indiaMidnight(year, month, thisMonday - 7), indiaMidnight(year, month, thisMonday));
		}
		case 'this_year':
			return range(indiaMidnight(year, 0, 1), now);
		case 'last_12_months':
			return range(indiaMidnight(year, month - 11, 1), now);
	}
}

/** The twelve `YYYY-MM` months of the chart, oldest first, ending with this month in India. */
export function dashboardChartMonths(now: Date): string[] {
	const { year, month } = indiaCalendar(now);
	return Array.from({ length: 12 }, (_, index) => {
		const date = new Date(Date.UTC(year, month - 11 + index, 1));
		return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}`;
	});
}

/** `YYYY-MM` for a month counted from January of a year; out-of-range months roll over. */
function monthKey(year: number, month: number): string {
	const date = new Date(Date.UTC(year, month, 1));
	return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}`;
}

/** Every `YYYY-MM` from the first month to the last, both included. */
function monthsFrom(first: string, last: string): string[] {
	const [year, month] = first.split('-').map(Number) as [number, number];
	const months: string[] = [];
	for (let index = 0; ; index += 1) {
		const key = monthKey(year, month - 1 + index);
		if (key > last) return months;
		months.push(key);
	}
}

/** The India calendar day of an instant, `YYYY-MM-DD`. */
function indiaDay(instant: Date): string {
	return new Date(instant.getTime() + INDIA_OFFSET_MS).toISOString().slice(0, 10);
}

/** Midnight in India at the start of a `YYYY-MM-DD` day. */
function dayStart(day: string): Date {
	return new Date(new Date(`${day}T00:00:00.000Z`).getTime() - INDIA_OFFSET_MS);
}

/**
 * The Monthly Revenue chart's period (da-period, 19 Dec 2026): the exact instants to read and the months to draw,
 * oldest first. The financial years start on the 1st of `yearStartMonth`, the company's own setting, so none is
 * assumed here; this one is running and ends now, the last one is whole. A custom period draws every month it touches.
 */
export function resolveDashboardMonths(
	query: DashboardMonthlyQuery,
	now: Date,
	yearStartMonth: number,
): { range: DashboardRange; months: string[] } {
	const today = indiaDay(now);
	const thisYear = financialYearOfDay(today, yearStartMonth);
	switch (query.period) {
		case 'custom': {
			// The contract refuses a custom period without both days.
			const from = query.from as string;
			const to = query.to as string;
			return { range: customRange(from, to), months: monthsFrom(from.slice(0, 7), to.slice(0, 7)) };
		}
		case 'this_fy':
			return {
				range: range(dayStart(thisYear.from), now),
				months: monthsFrom(thisYear.from.slice(0, 7), today.slice(0, 7)),
			};
		case 'last_fy': {
			const lastYear = financialYearOfDay(addDay(thisYear.from, -1), yearStartMonth);
			return {
				range: range(dayStart(lastYear.from), dayStart(thisYear.from)),
				months: monthsFrom(lastYear.from.slice(0, 7), lastYear.to.slice(0, 7)),
			};
		}
		case 'last_12_months':
			return {
				range: resolveDashboardPeriod({ period: 'last_12_months' }, now),
				months: dashboardChartMonths(now),
			};
	}
}

/** A day before or after a `YYYY-MM-DD` day. */
function addDay(day: string, days: number): string {
	return new Date(new Date(`${day}T00:00:00.000Z`).getTime() + days * DAY_MS).toISOString().slice(0, 10);
}

/** The same month a year earlier: `2026-05` → `2025-05`. */
export function monthAYearEarlier(month: string): string {
	return `${Number(month.slice(0, 4)) - 1}${month.slice(4)}`;
}

/**
 * The whole months a year before the chart's months (da-line, "the same month last year"): from the first one's
 * first day to the day after the last one, in India. A running month is compared with the whole of last year's.
 */
export function yearEarlierRange(months: readonly string[]): DashboardRange {
	const first = monthAYearEarlier(months[0] as string);
	const [year, month] = monthAYearEarlier(months[months.length - 1] as string)
		.split('-')
		.map(Number) as [number, number];
	return range(dayStart(`${first}-01`), indiaMidnight(year, month, 1));
}
