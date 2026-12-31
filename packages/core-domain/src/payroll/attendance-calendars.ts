/**
 * The attendance calendars (Portal Animation Brief section 14, K A; owner, 5 Dec 2026). Pure. What one person's day is
 * on the calendars, from their record, their location's calendar and their shift, so every calendar (the organisation's
 * month, a store's week and day, a person's month and year) draws a day the same way; and a day's count across people.
 */
import { earlyMinutes, shiftToWork, type DayStatus, type Shift, type StoreCalendar } from './attendance-days';

/**
 * Each kind of day the calendars draw in its own colour or pattern: worked (on time, late, left early, half day, in
 * without a mark out), not worked (absent, no answer yet), leave by type, and the days nobody works (weekly off,
 * holiday, closed by the company), the days still to come and the days before joining or after leaving.
 */
export type CalendarKind =
	| 'present'
	| 'late'
	| 'early'
	| 'half'
	| 'incomplete'
	| 'absent'
	| 'unmarked'
	| 'leave'
	| 'off'
	| 'holiday'
	| 'closed'
	| 'upcoming'
	| 'not_employed';

/** A day's record as the calendars read it: set by someone, and a change or leave asked for that waits. */
export interface CalendarRecord {
	day: string;
	status: DayStatus;
	leaveKey?: string | null;
	inAt?: string | null;
	outAt?: string | null;
	lateMinutes?: number;
	/** The half of the day taken as leave. */
	halfOf?: 'first' | 'second' | null;
	markedBy?: string | null;
	changedBy?: string | null;
	pending?: { status: DayStatus; leaveKey?: string | null } | null;
}

export interface CalendarDayOf {
	kind: CalendarKind;
	/** A leave day's type (a half day taken as leave included). */
	leaveKey: string | null;
	/** Half a day: a half day worked, or half a day of leave. */
	half: boolean;
	lateMinutes: number;
	earlyMinutes: number;
	/** What waits on the day: leave asked for (its type, half a day or whole) or a change asked. */
	asked: { leave: boolean; leaveKey: string | null; half: boolean } | null;
	/** An extra working day at the person's location: worked, or their day off. */
	extra: boolean;
	/** A day still to come, or today before the shift has started. */
	upcoming: boolean;
}

/** A day someone marked or set; a record kept only for a request (or one turned down) is not. */
const isSet = (r: CalendarRecord) => !!(r.inAt || r.markedBy || r.changedBy);
const minutesOf = (hhmm: string) => {
	const [h, m] = hhmm.split(':').map(Number) as [number, number];
	return h * 60 + m;
};

/**
 * One person's day: not employed outside their days on the roll; else their own record (late by its minutes, left
 * early when they marked out more than the grace before the shift's end, in without a mark out still running today);
 * else a closure, a holiday, a weekly off (an extra working day not worked is their day off); else still to come
 * (today, until the shift and its grace have begun, when `minutesNow` is given), or no answer yet.
 */
export function calendarDayOf(input: {
	day: string;
	today: string;
	/** Minutes since midnight in India now, for today; none counts today as begun. */
	minutesNow?: number | null;
	roll: { joinedOn: string; leftOn: string | null };
	record: CalendarRecord | null;
	calendar: StoreCalendar;
	shift: Shift;
}): CalendarDayOf {
	const { day, today, roll, record, calendar, shift } = input;
	const pending = record?.pending ?? null;
	const now = input.minutesNow ?? null;
	const started =
		day < today || (day === today && (now === null || now >= minutesOf(shift.start) + shift.graceMinutes));
	const base: CalendarDayOf = {
		kind: 'unmarked',
		leaveKey: null,
		half: false,
		lateMinutes: 0,
		earlyMinutes: 0,
		asked: pending
			? {
					leave: !!pending.leaveKey && (pending.status === 'leave' || pending.status === 'half'),
					leaveKey: pending.leaveKey ?? null,
					half: pending.status === 'half',
				}
			: null,
		extra: (calendar.extraDays ?? []).some((x) => x.day === day),
		upcoming: !started,
	};
	if (day < roll.joinedOn || (roll.leftOn && day > roll.leftOn))
		return { ...base, kind: 'not_employed', asked: null, upcoming: day > today };
	const set = record && isSet(record) ? record : null;
	if (set) return { ...base, ...ofRecord(set, day === today, shift) };
	if ((calendar.closures ?? []).some((c) => c.day === day)) return { ...base, kind: 'closed' };
	if (calendar.holidays.some((h) => h.day === day)) return { ...base, kind: 'holiday' };
	if (base.extra || calendar.offDays.includes(day)) return { ...base, kind: 'off' };
	return { ...base, kind: started ? 'unmarked' : 'upcoming' };
}

/** A set day's kind, its leave type, and its late and early minutes. */
function ofRecord(
	r: CalendarRecord,
	isToday: boolean,
	shift: Shift,
): Pick<CalendarDayOf, 'kind' | 'leaveKey' | 'half' | 'lateMinutes' | 'earlyMinutes'> {
	const late = r.lateMinutes ?? 0;
	// On half a day of leave, early is against the half worked.
	const early = r.outAt ? earlyMinutes(r.outAt, shiftToWork(r, shift)) : 0;
	const worked = { leaveKey: null, half: false, lateMinutes: late, earlyMinutes: early };
	switch (r.status) {
		case 'present':
			return { ...worked, kind: late > 0 ? 'late' : early > shift.graceMinutes ? 'early' : 'present' };
		case 'incomplete':
			// Marked in and still at work today; a past day left without a mark out waits for the manager.
			return { ...worked, kind: isToday ? (late > 0 ? 'late' : 'present') : 'incomplete' };
		case 'half':
			return r.leaveKey
				? { ...worked, kind: 'leave', leaveKey: r.leaveKey, half: true }
				: { ...worked, kind: 'half', half: true };
		case 'leave':
			return { ...worked, kind: 'leave', leaveKey: r.leaveKey ?? null };
		case 'weekly_off':
			return { ...worked, kind: 'off' };
		case 'holiday':
			return { ...worked, kind: 'holiday' };
		default:
			return { ...worked, kind: 'absent' };
	}
}

/** A day's count across people (the organisation calendar's cell). */
export interface DayTally {
	/** People expected: on the roll at a location open that day (still to come included). */
	expected: number;
	/** Came in: on time, late, left early, half days, in without a mark out. */
	in: number;
	late: number;
	half: number;
	absent: number;
	/** No answer yet; `asked` of them have a change or leave asked for. */
	unmarked: number;
	asked: number;
	leave: Record<string, number>;
}

const CAME_IN: readonly CalendarKind[] = ['present', 'late', 'early', 'half', 'incomplete'];
const NOT_EXPECTED: readonly CalendarKind[] = ['not_employed', 'off', 'holiday', 'closed'];

/**
 * Whether a day is a closed one for a person: a weekly off, a holiday, a day the company closed, or one outside their
 * employment. An extra working day at their location is a day of work, also for whoever has it off.
 */
export const closedDay = ({ kind, extra }: Pick<CalendarDayOf, 'kind' | 'extra'>): boolean =>
	kind === 'not_employed' || (!extra && NOT_EXPECTED.includes(kind));

/** K A: one day counted across the people at the locations picked. */
export function tallyDay(days: readonly CalendarDayOf[]): DayTally {
	const tally: DayTally = { expected: 0, in: 0, late: 0, half: 0, absent: 0, unmarked: 0, asked: 0, leave: {} };
	for (const d of days) {
		if (NOT_EXPECTED.includes(d.kind)) continue;
		tally.expected += 1;
		if (CAME_IN.includes(d.kind)) tally.in += 1;
		if (d.kind === 'late') tally.late += 1;
		if (d.kind === 'half') tally.half += 1;
		if (d.kind === 'absent') tally.absent += 1;
		if (d.kind === 'leave' && d.leaveKey) tally.leave[d.leaveKey] = (tally.leave[d.leaveKey] ?? 0) + 1;
		if (d.kind === 'unmarked') {
			tally.unmarked += 1;
			if (d.asked) tally.asked += 1;
		}
	}
	return tally;
}
