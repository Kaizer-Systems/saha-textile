import { Component, computed, input, output } from '@angular/core';

import { TranslocoModule } from '@jsverse/transloco';
import { daysOfMonth } from '@saha-textile/core-domain/payroll-rules';

import type { AttendanceMonthGrid } from '@saha-textile/contracts';

/** What a day of the month is at the location, by the colour the calendar gives it (brief 26 N5). */
export type CalendarKind = 'open_all' | 'open_some' | 'open_none' | 'off' | 'holiday' | 'closed' | 'extra';

export interface CalendarCell {
	day: string;
	number: number;
	kind: CalendarKind;
	/** "11/12", a holiday's name, a closure's reason, or the extra day's reason. */
	label: string;
}

/** The theme's table colours for each kind (no CSS of its own). */
export const CALENDAR_CLASS: Record<CalendarKind, string> = {
	open_all: 'table-success',
	open_some: 'table-warning',
	open_none: 'table-danger',
	off: 'table-secondary',
	holiday: 'table-info',
	closed: 'table-primary',
	extra: 'table-light',
};

/** N5: each day of the month at the location: closures, extra days and holidays first, then weekly offs, then answers. */
export function calendarCells(grid: AttendanceMonthGrid | undefined, month: string): CalendarCell[] {
	if (!grid || !/^\d{4}-\d{2}$/.test(month)) return [];
	const people = grid.people.length;
	return daysOfMonth(month).map((day): CalendarCell => {
		const number = Number(day.slice(8));
		const closed = grid.closures.find((c) => c.day === day);
		if (closed) return { day, number, kind: 'closed', label: closed.reason };
		const extra = grid.extraDays.find((x) => x.day === day);
		if (extra) return { day, number, kind: 'extra', label: extra.reason };
		const holiday = grid.holidays.find((h) => h.day === day);
		if (holiday) return { day, number, kind: 'holiday', label: holiday.name };
		if (grid.offDays.includes(day)) return { day, number, kind: 'off', label: '' };
		const unmarked = grid.people.filter((p) => p.unmarkedDays.includes(day)).length;
		const kind = !unmarked ? 'open_all' : unmarked === people ? 'open_none' : 'open_some';
		return { day, number, kind, label: `${people - unmarked}/${people}` };
	});
}

/** N5: the month in weeks, Monday first, with empty places before the 1st and after the last day. */
export function calendarWeeks(cells: readonly CalendarCell[]): (CalendarCell | null)[][] {
	const first = cells[0];
	if (!first) return [];
	const lead = (new Date(`${first.day}T00:00:00Z`).getUTCDay() + 6) % 7;
	const all: (CalendarCell | null)[] = [...Array.from({ length: lead }, () => null), ...cells];
	while (all.length % 7) all.push(null);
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
	readonly kinds = Object.keys(CALENDAR_CLASS) as CalendarKind[];
	readonly classOf = (kind: CalendarKind) => CALENDAR_CLASS[kind];
}
