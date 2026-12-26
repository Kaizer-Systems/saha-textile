import { describe, expect, it } from 'vitest';

import {
	AttendanceOverview,
	AttendanceOverviewQuery,
	CALENDAR_MAX_DAYS,
	PersonCalendarQuery,
} from '../src/attendance-calendars';
import { AttendanceMonthGrid } from '../src/payroll';

/** Section 14 (K A): what the attendance calendars ask for and read. */
describe('the attendance calendars’ shapes (K A)', () => {
	it('takes a range of at most a year and its weeks, in order; the locations as a list; a team', () => {
		expect(
			AttendanceOverviewQuery.parse({
				from: '2026-04-01',
				to: '2027-03-31',
				locationIds: 'a,,b',
				department: ' Sales ',
			}),
		).toEqual({
			from: '2026-04-01',
			to: '2027-03-31',
			locationIds: ['a', 'b'],
			department: 'Sales',
		});
		expect(AttendanceOverviewQuery.parse({ from: '2026-10-01', to: '2026-10-01' }).locationIds).toEqual([]);
		const issues = (r: { success: boolean; error?: { issues: { message: string }[] } }) =>
			r.error?.issues.map((i) => i.message);
		expect(issues(AttendanceOverviewQuery.safeParse({ from: '2026-10-02', to: '2026-10-01' }))).toContain(
			'calendar_dates_backwards',
		);
		expect(issues(PersonCalendarQuery.safeParse({ from: '2026-01-01', to: '2027-02-05' }))).toContain(
			'calendar_range_too_long',
		);
		expect(issues(PersonCalendarQuery.safeParse({ from: '2026-10-02', to: '2026-10-01' }))).toContain(
			'calendar_dates_backwards',
		);
		expect(PersonCalendarQuery.parse({ from: '2026-11-30', to: '2027-01-03' })).toEqual({
			from: '2026-11-30',
			to: '2027-01-03',
		});
		expect(CALENDAR_MAX_DAYS).toBe(400);
	});

	it('reads the organisation’s days with their months, and a store’s people with their shift and team', () => {
		const view = AttendanceOverview.parse({
			from: '2026-10-01',
			to: '2026-10-01',
			today: '2026-12-02',
			locations: [{ id: 'g', name: 'Gariahat store' }],
			departments: ['Sales'],
			people: [{ id: 'rina', name: 'Rina Das', code: 'ST-002', locationId: 'g' }],
			leaveTypes: [{ key: 'CL', name: 'Casual leave', onRequest: false }],
			seasons: [{ id: 's', name: { en: 'Puja shopping 2026' }, from: '2026-09-23', to: '2026-10-21' }],
			days: [
				{
					day: '2026-10-01',
					holiday: null,
					closures: [],
					extraDays: [
						{
							locationId: 'g',
							reason: 'Rush',
							rules: [{ pay: { kind: 'multiple', times: 2 }, who: 'all', employeeIds: [] }],
						},
					],
					off: false,
					expected: 6,
					in: 5,
					late: 1,
					half: 0,
					absent: 0,
					unmarked: 1,
					asked: 0,
					leave: { CL: 0.5 },
				},
			],
			months: [{ month: '2026-10', locked: true, run: 'paid', paidOn: '2026-11-07' }],
		});
		expect(view.days[0]?.extraDays[0]?.rules[0]?.pay).toEqual({ kind: 'multiple', times: 2 });
		const grid = AttendanceMonthGrid.parse({
			month: '2026-12',
			locationId: 'g',
			lockedAt: null,
			changeFrom: null,
			people: [
				{
					employeeId: 'rina',
					name: 'Rina Das',
					days: [],
					paidDays: 0,
					leaveByType: {},
					withoutPay: 0,
					lateMarks: 0,
					shift: { key: 'DAY', name: 'Day shift', start: '10:30', end: '19:30', graceMinutes: 10 },
					department: 'Sales',
				},
			],
		});
		expect(grid.people[0]).toMatchObject({ shift: { name: 'Day shift' }, department: 'Sales' });
	});
});
