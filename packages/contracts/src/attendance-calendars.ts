import { z } from 'zod';

import { Id } from './common';
import { InsightSeason } from './insights';
import { YearMonth } from './ledger';
import { AttendanceDay, CalendarShift, ExtraDayRule, PayrollRunStatus } from './payroll';
import { IsoDate } from './purchasing';

/**
 * The attendance calendars (Portal Animation Brief section 14, K A; owner, 5 Dec 2026): the organisation calendar
 * (all locations → one store → one day) and each person's calendar (My calendar, and a Calendar tab on the employee).
 * The organisation calendar reads its days across the locations picked; a person's calendar reads their days with
 * their leave, each month's summary and payslip.
 */

/** The longest range a calendar reads at once: a financial year, with the weeks either side of it. */
export const CALENDAR_MAX_DAYS = 400;

const dayCount = (from: string, to: string) =>
	(Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000;

const Range = z.object({ from: IsoDate, to: IsoDate });
const inOrder = (r: { from: string; to: string }) => r.from <= r.to;
const notTooLong = (r: { from: string; to: string }) => dayCount(r.from, r.to) < CALENDAR_MAX_DAYS;

/** A leave type as the calendars' legends list it; one given on request (maternity) shows only once someone takes it. */
export const CalendarLeaveType = z.object({ key: z.string(), name: z.string(), onRequest: z.boolean() });
export type CalendarLeaveType = z.infer<typeof CalendarLeaveType>;

/** The organisation calendar's ask: the days, the locations picked (all in the user's charge when none) and a team. */
export const AttendanceOverviewQuery = Range.extend({
	locationIds: z
		.string()
		.max(2000)
		.optional()
		.transform((v) => (v ? v.split(',').filter(Boolean) : [])),
	department: z.string().trim().max(80).optional(),
})
	.refine(inOrder, { message: 'calendar_dates_backwards' })
	.refine(notTooLong, { message: 'calendar_range_too_long' });
export type AttendanceOverviewQuery = z.infer<typeof AttendanceOverviewQuery>;

/**
 * One day across the locations picked: what kind of day it is at each, and of the people expected that day (on the
 * roll, at a location open that day) how many came in (late and half days among them), took leave by type, were
 * absent or still have no answer (a change or leave asked for among them). A day still to come counts only the
 * people expected.
 */
export const AttendanceOverviewDay = z.object({
	day: IsoDate,
	holiday: z.string().nullable(),
	closures: z.array(z.object({ locationId: Id, reason: z.string(), paid: z.boolean() })),
	/** Extra working days, with what working one pays (N6). */
	extraDays: z.array(z.object({ locationId: Id, reason: z.string(), rules: z.array(ExtraDayRule) })),
	/** Every location picked has its weekly off. */
	off: z.boolean(),
	expected: z.number().int().nonnegative(),
	in: z.number().int().nonnegative(),
	late: z.number().int().nonnegative(),
	half: z.number().int().nonnegative(),
	absent: z.number().int().nonnegative(),
	unmarked: z.number().int().nonnegative(),
	asked: z.number().int().nonnegative(),
	leave: z.record(z.string(), z.number().nonnegative()),
});
export type AttendanceOverviewDay = z.infer<typeof AttendanceOverviewDay>;

export const AttendanceOverview = z.object({
	from: IsoDate,
	to: IsoDate,
	today: IsoDate,
	locations: z.array(z.object({ id: Id, name: z.string() })),
	/** The teams the people at those locations are in, for the Team choice. */
	departments: z.array(z.string()),
	/** The people counted (of the team asked), for Find a person: name, staff code, location. */
	people: z.array(z.object({ id: Id, name: z.string(), code: z.string(), locationId: Id })),
	leaveTypes: z.array(CalendarLeaveType),
	/** The festival seasons set in Settings › Insights › Seasons, for the season choice and its band. */
	seasons: z.array(InsightSeason),
	days: z.array(AttendanceOverviewDay),
	/** Each month in the range: locked for payroll, and its payroll run's state (none before the run). */
	months: z.array(
		z.object({
			month: YearMonth,
			locked: z.boolean(),
			run: PayrollRunStatus.nullable(),
			paidOn: IsoDate.nullable(),
		}),
	),
});
export type AttendanceOverview = z.infer<typeof AttendanceOverview>;

export const PersonCalendarQuery = Range.refine(inOrder, { message: 'calendar_dates_backwards' }).refine(notTooLong, {
	message: 'calendar_range_too_long',
});
export type PersonCalendarQuery = z.infer<typeof PersonCalendarQuery>;

/**
 * One person's calendar for a range: who they are, their days (set, and asked for), their location's calendar, the
 * past days nobody answered, the months locked, their leave this leave year, each month's summary and payslip, their
 * pay revisions, who answers their requests and the holidays ahead. Payslips and pay show only to the person and to
 * those who may see the accounts.
 */
export const PersonCalendar = z.object({
	employee: z.object({
		id: Id,
		name: z.string(),
		code: z.string(),
		designation: z.string(),
		department: z.string(),
		locationId: Id,
		locationName: z.string(),
		shift: CalendarShift,
		joinedOn: IsoDate,
		leftOn: IsoDate.nullable(),
	}),
	today: IsoDate,
	/** The oldest day the person may ask to have put right (Settings › Date rules). */
	askFrom: IsoDate.nullable(),
	from: IsoDate,
	to: IsoDate,
	days: z.array(AttendanceDay),
	offDays: z.array(IsoDate),
	holidays: z.array(z.object({ day: IsoDate, name: z.string() })),
	closures: z.array(z.object({ day: IsoDate, reason: z.string(), paid: z.boolean() })),
	extraDays: z.array(z.object({ day: IsoDate, reason: z.string(), rules: z.array(ExtraDayRule) })),
	unmarkedDays: z.array(IsoDate),
	lockedMonths: z.array(YearMonth),
	leaveTypes: z.array(CalendarLeaveType),
	leave: z.array(
		z.object({
			key: z.string(),
			name: z.string(),
			/** This leave year: taken, asked for and waiting, and left (none kept for a type without a balance). */
			taken: z.number(),
			waiting: z.number(),
			left: z.number().nullable(),
		}),
	),
	months: z.array(
		z.object({
			month: YearMonth,
			present: z.number(),
			late: z.number().int(),
			early: z.number().int(),
			half: z.number().int(),
			unpaid: z.number(),
			payslip: z.object({ status: PayrollRunStatus, netPaise: z.number().int() }).nullable(),
		}),
	),
	revisions: z.array(z.object({ from: IsoDate, beforeINR: z.number(), afterINR: z.number() })),
	approvers: z.array(z.string()),
	holidaysAhead: z.array(z.object({ day: IsoDate, name: z.string() })),
});
export type PersonCalendar = z.infer<typeof PersonCalendar>;
