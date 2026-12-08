import { Component, computed, input, output } from '@angular/core';

import { TranslocoModule } from '@jsverse/transloco';
import { daysOfMonth } from '@saha-textile/core-domain/payroll-rules';

import type { AttendanceMonthGrid } from '@saha-textile/contracts';

/**
 * What a day of the month is at the location, by the colour the calendar gives it (brief 26 N5). Payfix (T A, bug 2):
 * a day still to come (and today, until everyone has an answer) is `upcoming`, never unmarked; `outside` is a day of
 * the month before or after, drawn faded to fill the first and last weeks.
 */
export type CalendarKind =
	'open_all' | 'open_some' | 'open_none' | 'upcoming' | 'off' | 'holiday' | 'closed' | 'extra' | 'outside';

export interface CalendarCell {
	day: string;
	number: number;
	kind: CalendarKind;
	/** "11/12", a holiday's name, a closure's reason, or the extra day's reason. */
	label: string;
	/** Payfix: today, ringed. */
	today?: boolean;
}

/** The theme's table colours for each kind (no CSS of its own); an upcoming day stays plain. */
export const CALENDAR_CLASS: Record<CalendarKind, string> = {
	open_all: 'table-success',
	open_some: 'table-warning',
	open_none: 'table-danger',
	upcoming: '',
	off: 'table-secondary',
	holiday: 'table-info',
	closed: 'table-primary',
	extra: 'table-light',
	outside: '',
};

/** The kinds the legend explains, in the order they read (a day of another month needs no key). */
export const CALENDAR_LEGEND: readonly CalendarKind[] = [
	'open_all',
	'open_some',
	'open_none',
	'upcoming',
	'off',
	'holiday',
	'closed',
	'extra',
];

type Person = AttendanceMonthGrid['people'][number];
/** On the roll that day: joined by it and not gone before it. */
const onRoll = (p: Person, day: string) => (!p.joinedOn || p.joinedOn <= day) && (!p.leftOn || p.leftOn >= day);
/** A day someone marked or set (a record kept only for a request is not). */
const marked = (p: Person, day: string) => p.days.some((d) => d.day === day && !!(d.inAt || d.markedBy || d.changedBy));

/**
 * N5: each day of the month at the location: closures, extra days and holidays first, then weekly offs, then answers;
 * days after today (and today, while someone has no answer yet) are upcoming, with today's count so far.
 */
export function calendarCells(grid: AttendanceMonthGrid | undefined, month: string): CalendarCell[] {
	if (!grid || !/^\d{4}-\d{2}$/.test(month)) return [];
	const today = grid.today ?? '';
	return daysOfMonth(month).map((day): CalendarCell => {
		const number = Number(day.slice(8));
		const mark = day === today ? { today: true } : {};
		const closed = grid.closures.find((c) => c.day === day);
		if (closed) return { day, number, kind: 'closed', label: closed.reason, ...mark };
		const extra = grid.extraDays.find((x) => x.day === day);
		if (extra) return { day, number, kind: 'extra', label: extra.reason, ...mark };
		const holiday = grid.holidays.find((h) => h.day === day);
		if (holiday) return { day, number, kind: 'holiday', label: holiday.name, ...mark };
		if (grid.offDays.includes(day)) return { day, number, kind: 'off', label: '', ...mark };
		const people = grid.people.filter((p) => onRoll(p, day));
		if (today && day >= today) {
			const done = people.filter((p) => marked(p, day)).length;
			const all = day === today && people.length > 0 && done === people.length;
			return {
				day,
				number,
				kind: all ? 'open_all' : 'upcoming',
				label: day === today ? `${done}/${people.length}` : '',
				...mark,
			};
		}
		const unmarked = people.filter((p) => p.unmarkedDays.includes(day)).length;
		const kind = !unmarked ? 'open_all' : unmarked === people.length ? 'open_none' : 'open_some';
		return { day, number, kind, label: `${people.length - unmarked}/${people.length}` };
	});
}

const shifted = (day: string, n: number) =>
	new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

/**
 * N5: the month in weeks, Monday first; payfix: the places before the 1st and after the last day hold the days of the
 * months either side, faded, so no week is half empty.
 */
export function calendarWeeks(cells: readonly CalendarCell[]): CalendarCell[][] {
	const first = cells[0];
	const last = cells.at(-1);
	if (!first || !last) return [];
	const lead = (new Date(`${first.day}T00:00:00Z`).getUTCDay() + 6) % 7;
	const outside = (day: string): CalendarCell => ({ day, number: Number(day.slice(8)), kind: 'outside', label: '' });
	const all: CalendarCell[] = [
		...Array.from({ length: lead }, (_, i) => outside(shifted(first.day, i - lead))),
		...cells,
	];
	for (let n = 1; all.length % 7; n += 1) all.push(outside(shifted(last.day, n)));
	return Array.from({ length: all.length / 7 }, (_, w) => all.slice(w * 7, w * 7 + 7));
}

/**
 * Payroll › Attendance › Calendar (brief 26 N5; approved 2026-11-27): the month at one location, colour-coded: open
 * days by how many have an answer, weekly offs, holidays, closures by the company and extra working days. Clicking a
 * day asks the page what to do with it.
 */
@Component({
	selector: 'app-attendance-calendar',
	templateUrl: './attendance-calendar.html',
	imports: [TranslocoModule],
})
export class AttendanceCalendar {
	readonly grid = input<AttendanceMonthGrid | undefined>(undefined);
	readonly month = input.required<string>();
	readonly pick = output<CalendarCell>();

	readonly weeks = computed(() => calendarWeeks(calendarCells(this.grid(), this.month())));
	readonly weekdays = [1, 2, 3, 4, 5, 6, 0] as const;
	readonly kinds = CALENDAR_LEGEND;
	readonly classOf = (kind: CalendarKind) => CALENDAR_CLASS[kind];
}
