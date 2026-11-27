import { TestBed } from '@angular/core/testing';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { describe, expect, it } from 'vitest';

import {
	AttendanceCalendar,
	CALENDAR_CLASS,
	calendarCells,
	calendarWeeks,
	type CalendarCell,
} from './attendance-calendar';

import type { AttendanceMonthGrid } from '@saha-textile/contracts';

/**
 * Payroll › Attendance › Calendar (brief 26 N5): the month at one location, each day coloured by what it is:
 * closures, extra days and holidays first, then weekly offs, then open days by how many have an answer.
 */

type Person = AttendanceMonthGrid['people'][number];
const person = (employeeId: string, unmarkedDays: string[]) =>
	({ employeeId, name: employeeId, days: [], unmarkedDays }) as unknown as Person;
/** November 2026 at Barasat: 1 November is a Sunday. */
const grid = (over: Partial<AttendanceMonthGrid> = {}): AttendanceMonthGrid =>
	({
		month: '2026-11',
		locationId: 'loc_b',
		people: [person('e1', ['2026-11-03', '2026-11-04']), person('e2', ['2026-11-04'])],
		offDays: ['2026-11-01', '2026-11-08', '2026-11-14'],
		holidays: [
			{ day: '2026-11-14', name: 'Children’s Day' },
			{ day: '2026-11-15', name: 'Bhai Phonta' },
		],
		closures: [{ day: '2026-11-15', reason: 'Flooded', paid: true }],
		extraDays: [
			{ day: '2026-11-08', reason: 'Wedding season' },
			{ day: '2026-11-15', reason: 'Never shown' },
		],
		leaveTypes: [],
		lockedAt: null,
		...over,
	}) as AttendanceMonthGrid;

describe('the calendar’s days (N5)', () => {
	it('colours each day: a closure, then an extra day, a holiday, a weekly off, then open days by their answers', () => {
		const cells = calendarCells(grid(), '2026-11');
		expect(cells).toHaveLength(30);
		const at = (n: number) => cells[n - 1] as CalendarCell;
		expect(at(15)).toEqual({ day: '2026-11-15', number: 15, kind: 'closed', label: 'Flooded' });
		expect(at(8)).toEqual({ day: '2026-11-08', number: 8, kind: 'extra', label: 'Wedding season' });
		expect(at(14)).toEqual({ day: '2026-11-14', number: 14, kind: 'holiday', label: 'Children’s Day' });
		expect(at(1)).toEqual({ day: '2026-11-01', number: 1, kind: 'off', label: '' });
		expect([at(2).kind, at(2).label]).toEqual(['open_all', '2/2']);
		expect([at(3).kind, at(3).label]).toEqual(['open_some', '1/2']);
		expect([at(4).kind, at(4).label]).toEqual(['open_none', '0/2']);
	});

	it('has no days before the month is read or for a month not yet whole', () => {
		expect([calendarCells(undefined, '2026-11'), calendarCells(grid(), '2026-1')]).toEqual([[], []]);
	});

	it('lays the month out in weeks from Monday, blank before the 1st and after the last day', () => {
		const weeks = calendarWeeks(calendarCells(grid(), '2026-11'));
		// 1 November 2026 is a Sunday: six blanks before it, and the 30th (a Monday) ends the last week.
		expect(weeks).toHaveLength(6);
		expect(weeks[0]?.map((c) => c?.number ?? null)).toEqual([null, null, null, null, null, null, 1]);
		expect(weeks[5]?.map((c) => c?.number ?? null)).toEqual([30, null, null, null, null, null, null]);
		expect(calendarWeeks([])).toEqual([]);
		// A month starting on a Monday needs no blanks before it.
		expect(calendarWeeks(calendarCells(grid(), '2027-02'))[0]?.[0]?.number).toBe(1);
	});
});

describe('the calendar (N5)', () => {
	const mount = (value: AttendanceMonthGrid | undefined) => {
		TestBed.resetTestingModule();
		TestBed.configureTestingModule({
			imports: [
				AttendanceCalendar,
				TranslocoTestingModule.forRoot({
					langs: { en: {} },
					translocoConfig: { availableLangs: ['en'], defaultLang: 'en' },
					preloadLangs: true,
				}),
			],
		});
		const fixture = TestBed.createComponent(AttendanceCalendar);
		fixture.componentRef.setInput('grid', value);
		fixture.componentRef.setInput('month', '2026-11');
		fixture.detectChanges();
		return { fixture, calendar: fixture.componentInstance, el: fixture.nativeElement as HTMLElement };
	};

	it('draws each day in its kind’s colour with its label, blank places as plain cells, and the legend', () => {
		const { el } = mount(grid());
		const day = (d: string) => el.querySelector(`#att_cal_2026-11-${d}`) as HTMLButtonElement;
		expect(day('15').closest('td')?.className).toBe(CALENDAR_CLASS.closed);
		expect([day('15').title, day('15').textContent?.replace(/\s+/g, ' ').trim()]).toEqual([
			'att_cal_kind_closed',
			'15 Flooded',
		]);
		// A weekly off has no label of its own: its kind names it.
		expect(day('01').textContent?.replace(/\s+/g, ' ').trim()).toBe('1 att_cal_kind_off');
		expect(el.querySelectorAll('tbody td:not([class])')).toHaveLength(12);
		expect([...el.querySelectorAll('thead th')].map((th) => th.textContent?.trim())).toEqual(
			[1, 2, 3, 4, 5, 6, 0].map((d) => `payroll_weekday_${d}`),
		);
		const legend = [...el.querySelectorAll('.badge')] as HTMLElement[];
		expect(legend.map((b) => b.textContent?.trim())).toEqual(
			Object.keys(CALENDAR_CLASS).map((k) => `att_cal_kind_${k}`),
		);
		expect(legend[0]?.classList.contains('table-success')).toBe(true);
	});

	it('asks the page what to do with a day clicked', () => {
		const { el, calendar } = mount(grid());
		const picked: CalendarCell[] = [];
		calendar.pick.subscribe((cell) => picked.push(cell));
		(el.querySelector('#att_cal_2026-11-03') as HTMLButtonElement).click();
		expect(picked).toEqual([{ day: '2026-11-03', number: 3, kind: 'open_some', label: '1/2' }]);
	});

	it('draws no days before the month is read', () => {
		const { el, calendar } = mount(undefined);
		expect([calendar.weeks(), el.querySelectorAll('tbody tr').length]).toEqual([[], 0]);
	});
});
