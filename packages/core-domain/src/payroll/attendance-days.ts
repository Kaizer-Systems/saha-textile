import { daysInMonth } from '../days/days';

/**
 * Attendance day by day (brief 26 AT1-AT3; approved 2026-11-26). Pure. Each person marks their own day in and out
 * (the server's time); the store's shift says when a day is present, a half day or absent; leave days carry their
 * type. The month's paid days and leave by type are counted from the days when the month is locked, which is what the
 * payroll run reads.
 */

import { dayAfter, istDay } from '../days/days';

export type DayStatus = 'present' | 'half' | 'absent' | 'leave' | 'weekly_off' | 'holiday' | 'incomplete';

export interface Shift {
	/** "10:00" and "19:00", India's time. */
	start: string;
	end: string;
	/** Hours worked that make a full day; at least half of them make a half day. */
	fullDayHours: number;
	/** Minutes after the start still on time. */
	graceMinutes: number;
	/** Days of the week off, 0 Sunday to 6 Saturday; Sunday when not set. */
	weeklyOff?: readonly number[];
}

/** AT1: a store's own shift, kept in the dated payroll rules. */
export interface StoreShift extends Shift {
	locationId: string;
}

/** AT2: a holiday of a State's list, for one store or (null) every store in the State; never uses up leave. */
export interface Holiday {
	day: string;
	name: string;
	locationId: string | null;
}

export const DEFAULT_SHIFT: Shift = {
	start: '10:00',
	end: '19:00',
	fullDayHours: 8,
	graceMinutes: 0,
	weeklyOff: [0],
};

/** AT1: the store's shift, or the default one until it is set. */
export function shiftOf(shifts: readonly StoreShift[] | undefined, locationId: string): Shift {
	return shifts?.find((s) => s.locationId === locationId) ?? DEFAULT_SHIFT;
}

/** Every day of a month (`2026-11`), as `YYYY-MM-DD`. */
export function daysOfMonth(month: string): string[] {
	const count = daysInMonth(month);
	return Array.from({ length: count }, (_, i) => `${month}-${String(i + 1).padStart(2, '0')}`);
}

/** F-20 (audit, 12 Dec 2026): whether a day falls inside a person's employment (joining to leaving, both counted). */
export function employedOn(day: string, roll: { joinedOn: string; leftOn: string | null }): boolean {
	return day >= roll.joinedOn && (!roll.leftOn || day <= roll.leftOn);
}

/** Whether a person has left by a day: their last day is behind it. Someone working their notice has not. */
export function hasLeft(person: { leftOn?: string | null }, today: string): boolean {
	return !!person.leftOn && person.leftOn < today;
}

/**
 * F-20: the days of a month a person was employed, joining to leaving. No more days can be paid in that month (Code on
 * Wages: wages are for the days employed).
 */
export function daysOnRoll(month: string, roll: { joinedOn: string; leftOn: string | null }): number {
	return daysOfMonth(month).filter((day) => employedOn(day, roll)).length;
}

/** The ends of a person's employment that fall inside a month, or null when they were employed all of it. */
export function partOfMonth(
	month: string,
	roll: { joinedOn: string; leftOn: string | null },
): { joinedOn: string | null; leftOn: string | null } | null {
	const days = daysOfMonth(month);
	const joinedOn = days.slice(1).includes(roll.joinedOn) ? roll.joinedOn : null;
	const leftOn = roll.leftOn && days.slice(0, -1).includes(roll.leftOn) ? roll.leftOn : null;
	return joinedOn || leftOn ? { joinedOn, leftOn } : null;
}

export interface StoreCalendar {
	/** The store's weekly offs in the month. */
	offDays: string[];
	holidays: { day: string; name: string }[];
	/** Brief 26 N7: days the company closed the location: a holiday when paid, a day without pay when not. */
	closures?: { day: string; reason: string; paid: boolean }[];
	/** Brief 26 N6: extra working days: worked by some, a day off for the rest. */
	extraDays?: { day: string; reason: string }[];
}

/** N6, N7: a day marked on a location's calendar. */
export interface MarkedDay {
	locationId: string;
	day: string;
	kind: 'extra' | 'closed';
	reason: string;
	paid: boolean;
}

/** AT2: a store's month: its weekly offs by its shift, and the holidays of its State that apply to it. */
export function storeCalendar(
	month: string,
	locationId: string,
	shift: Shift,
	holidays: readonly Holiday[],
	marked: readonly MarkedDay[] = [],
): Required<StoreCalendar> {
	const off = shift.weeklyOff ?? [0];
	const here = marked.filter((m) => m.locationId === locationId && m.day.startsWith(`${month}-`));
	return {
		offDays: daysOfMonth(month).filter((d) => off.includes(new Date(`${d}T00:00:00Z`).getUTCDay())),
		holidays: holidays
			.filter((h) => h.day.startsWith(`${month}-`) && (h.locationId === null || h.locationId === locationId))
			.map((h) => ({ day: h.day, name: h.name })),
		closures: here.filter((m) => m.kind === 'closed').map((m) => ({ day: m.day, reason: m.reason, paid: m.paid })),
		extraDays: here.filter((m) => m.kind === 'extra').map((m) => ({ day: m.day, reason: m.reason })),
	};
}

/** Brief 26 N4: a location's hours and named shifts, as far as a shift needs them. */
export interface LocationTimes {
	hours?: readonly { day: number; open: boolean }[];
	shifts?: readonly { key: string; start: string; end: string; fullDayHours: number; graceMinutes: number }[];
}

/**
 * N4: the shift a person works at a location: the named shift they picked, else the location's first, else the
 * store's shift from the payroll rules; the location's closed days are its weekly offs once its hours are set.
 */
export function locationShift(
	location: LocationTimes | undefined,
	shiftKey: string | null | undefined,
	fallback: Shift,
): Shift {
	const named = location?.shifts?.find((s) => s.key === shiftKey) ?? location?.shifts?.[0];
	const closed = location?.hours?.length ? location.hours.filter((h) => !h.open).map((h) => h.day) : null;
	const base: Shift = named
		? {
				start: named.start,
				end: named.end,
				fullDayHours: named.fullDayHours,
				graceMinutes: named.graceMinutes,
				weeklyOff: fallback.weeklyOff ?? [0],
			}
		: fallback;
	return closed ? { ...base, weeklyOff: closed } : base;
}

/**
 * PN2, N4: the shift a person works: their own times when they have them, else the named shift they work at their
 * location (its first when none is picked), else the store's shift from the payroll rules. One answer for marking a
 * day, counting the month and the penalty rules, so a person is late, out early and short of hours by the same clock.
 */
export function personShift(
	person: { locationId: string; shift?: Shift | null; shiftKey?: string | null },
	location: LocationTimes | undefined,
	storeShifts: readonly StoreShift[] | undefined,
): Shift {
	return person.shift ?? locationShift(location, person.shiftKey, shiftOf(storeShifts, person.locationId));
}

const minutesOf = (hhmm: string) => {
	const [h, m] = hhmm.split(':').map(Number) as [number, number];
	return h * 60 + m;
};

/** India's time of day of an instant, as "HH:MM". */
export function istTime(instant: string): string {
	return new Date(Date.parse(instant) + 5.5 * 3_600_000).toISOString().slice(11, 16);
}

/**
 * AT1: a marked day's status: no mark out leaves it incomplete for the manager to settle; otherwise the hours between
 * in and out decide: the full day's hours present, half of them a half day, less absent.
 */
export function markedStatus(
	inAt: string | null,
	outAt: string | null,
	shift: Shift,
): 'present' | 'half' | 'absent' | 'incomplete' {
	if (!inAt) return 'absent';
	if (!outAt) return 'incomplete';
	const hours = (Date.parse(outAt) - Date.parse(inAt)) / 3_600_000;
	if (hours >= shift.fullDayHours) return 'present';
	return hours >= shift.fullDayHours / 2 ? 'half' : 'absent';
}

/**
 * The in and out times typed for a day, as they are kept, or why they can't be: neither lies on another day or ahead of
 * now. An out no later than the in is the next morning's, as a machine's report is read.
 */
export function timesTyped(
	day: string,
	typed: { inAt: string | null; outAt: string | null },
	now: string,
): { inAt: string | null; outAt: string | null } | 'attendance_times_other_day' | 'attendance_time_to_come' {
	const { inAt } = typed;
	const morning = (at: string) => new Date(Date.parse(at) + 86_400_000).toISOString();
	const outAt =
		inAt && typed.outAt && Date.parse(typed.outAt) <= Date.parse(inAt) ? morning(typed.outAt) : typed.outAt;
	const times = [inAt, outAt].filter((at) => at !== null);
	const days = [day, dayAfter(day)];
	if (times.some((at) => !days.includes(istDay(at)))) return 'attendance_times_other_day';
	if (times.some((at) => Date.parse(at) > Date.parse(now))) return 'attendance_time_to_come';
	return { inAt, outAt };
}

/** A shift that crosses midnight (22:00 to 06:00). */
export const crossesMidnight = (shift: Shift) => minutesOf(shift.end) < minutesOf(shift.start);

/**
 * AT1: minutes late against the shift's start and grace (0 when on time). For a shift crossing midnight, a mark in
 * after midnight and before the shift's end is late by the minutes since the start the evening before.
 */
export function lateMinutes(inAt: string, shift: Shift): number {
	const at = minutesOf(istTime(inAt));
	const since = crossesMidnight(shift) && at < minutesOf(shift.end) ? at + 24 * 60 : at;
	return Math.max(0, since - minutesOf(shift.start) - shift.graceMinutes);
}

/**
 * PN1: minutes a mark out came before the shift's end (0 when at or after it). For a shift crossing midnight, a mark
 * out in the evening is before the end the next morning.
 */
export function earlyMinutes(outAt: string, shift: Shift): number {
	const at = minutesOf(istTime(outAt));
	const end = minutesOf(shift.end);
	const start = minutesOf(shift.start);
	// A day shift left after midnight was left late, never early.
	if (!crossesMidnight(shift) && at < start) return 0;
	const evening = crossesMidnight(shift) && at >= start;
	return Math.max(0, (evening ? end + 24 * 60 : end) - at);
}

const hhmmOf = (minutes: number) => {
	const at = ((minutes % 1440) + 1440) % 1440;
	return `${String(Math.floor(at / 60)).padStart(2, '0')}:${String(at % 60).padStart(2, '0')}`;
};

/** The half of a shift left to work when the other half is taken as leave: it ends, or starts, at the middle. */
export function halfShift(shift: Shift, off: 'first' | 'second'): Shift {
	const start = minutesOf(shift.start);
	const end = minutesOf(shift.end) + (crossesMidnight(shift) ? 1440 : 0);
	const middle = hhmmOf(Math.round((start + end) / 2));
	const half = { ...shift, fullDayHours: shift.fullDayHours / 2 };
	return off === 'first' ? { ...half, start: middle } : { ...half, end: middle };
}

/** A day as far as its hours and its leave go. */
export interface LeaveDay {
	status: DayStatus;
	leaveKey?: string | null;
	/** The half of the day taken as leave. */
	halfOf?: 'first' | 'second' | null;
	inAt?: string | null;
}

/**
 * Which half of a day is taken as leave, null when none is: the half it was asked for; when nobody said which, the one
 * the mark in leaves over (in nearer the shift's start than its middle: the second half is the leave).
 */
export function halfOnLeave(day: LeaveDay, shift: Shift): 'first' | 'second' | null {
	if (!day.leaveKey) return null;
	if (day.halfOf && day.status !== 'leave') return day.halfOf;
	if (day.status !== 'half' || !day.inAt) return null;
	const length = minutesOf(shift.end) + (crossesMidnight(shift) ? 1440 : 0) - minutesOf(shift.start);
	return lateMinutes(day.inAt, { ...shift, graceMinutes: 0 }) > length / 4 ? 'first' : 'second';
}

/** The hours a person was to work on a day: their shift, or on half a day of leave its other half. */
export function shiftToWork(day: LeaveDay, shift: Shift): Shift {
	const off = halfOnLeave(day, shift);
	return off ? halfShift(shift, off) : shift;
}

/**
 * AT1: a marked day's status beside its leave. Without leave the hours decide (`markedStatus`). On half a day of leave
 * the other half is worked by half the full day's hours; under them that half is absent and the leave stands. On a
 * whole day of leave worked after all, half the hours make half a day worked beside half a day of leave, and under
 * them the leave stands. A full day's hours are a day present, and its leave is not used.
 */
export function markedDay(
	marks: { inAt: string | null; outAt: string | null },
	leave: { key: string | null; half: boolean },
	shift: Shift,
): { status: DayStatus; halfAbsent: boolean } {
	const status = markedStatus(marks.inAt, marks.outAt, shift);
	if (!leave.key || status === 'present' || status === 'incomplete' || (status === 'half' && !leave.half))
		return { status, halfAbsent: false };
	return leave.half ? { status: 'half', halfAbsent: status === 'absent' } : { status: 'leave', halfAbsent: false };
}

/** The part of a day a person worked: a day present is one, a half day half (none when that half was not worked). */
export function workedShare(day: { status: DayStatus; halfAbsent?: boolean }): number {
	return day.status === 'present' ? 1 : day.status === 'half' && !day.halfAbsent ? 0.5 : 0;
}

/** PN1: minutes a marked day fell short of the shift's full day (0 for a full day or a day not marked out). */
export function shortMinutes(inAt: string | null, outAt: string | null, shift: Shift): number {
	if (!inAt || !outAt) return 0;
	return Math.max(0, Math.round(shift.fullDayHours * 60 - (Date.parse(outAt) - Date.parse(inAt)) / 60_000));
}

export interface DayRecord {
	day: string;
	status: DayStatus;
	/** The leave type of a leave day (or of a half day taken as half leave). */
	leaveKey?: string | null;
	/** Half a day of leave whose other half was not worked. */
	halfAbsent?: boolean;
}

/**
 * AT2: a person's month counted from their days. Present, weekly offs and holidays are paid; a half day is half paid;
 * leave is paid as its type says (full, half or not at all), a half day of it for its half, beside the half worked;
 * absent and incomplete days are not paid. Days with no record are not paid either, so a month is locked only once
 * every day is settled.
 */
export function monthFromDays(
	days: readonly DayRecord[],
	paidAs: (leaveKey: string) => 'full' | 'half' | 'unpaid',
): { paidDays: number; leaveByType: Record<string, number>; withoutPay: number; incomplete: number } {
	let paid = 0;
	let withoutPay = 0;
	let incomplete = 0;
	const leaveByType: Record<string, number> = {};
	for (const d of days) {
		if (d.status === 'present' || d.status === 'weekly_off' || d.status === 'holiday') paid += 1;
		else if (d.status === 'incomplete') incomplete += 1;
		else {
			const worked = workedShare(d);
			const taken = !d.leaveKey ? 0 : d.status === 'leave' ? 1 : d.status === 'half' ? 0.5 : 0;
			let forLeave = 0;
			if (d.leaveKey && taken) {
				leaveByType[d.leaveKey] = (leaveByType[d.leaveKey] ?? 0) + taken;
				const as = paidAs(d.leaveKey);
				forLeave = as === 'full' ? taken : as === 'half' ? taken / 2 : 0;
			}
			paid += worked + forLeave;
			withoutPay += 1 - worked - forLeave;
		}
	}
	return { paidDays: paid, leaveByType, withoutPay, incomplete };
}

/** The status letters the month grid shows (AT2). */
export function dayLetter(d: DayRecord): string {
	if (d.status === 'leave') return d.leaveKey ?? 'L';
	return { present: 'P', half: '½', absent: 'A', weekly_off: 'WO', holiday: 'H', incomplete: '?' }[d.status];
}

/**
 * AT2: a person's month with every day on the roll settled: their own record; else a holiday; else a weekly off; else
 * not marked, which counts as absent (and is counted, so the lock can say how many).
 *
 * Payfix (T A, bug 2): with `asOf` (today, in a month still running) the month is counted so far: days after it are
 * upcoming and left out, and today, while nobody has marked it, is still open, never unmarked.
 */
export function settledMonth(
	month: string,
	roll: { joinedOn: string; leftOn: string | null },
	records: readonly DayRecord[],
	calendar: StoreCalendar,
	asOf: string | null = null,
): { days: DayRecord[]; unmarked: number; unmarkedDays: string[] } {
	const own = new Map(records.map((r) => [r.day, r]));
	const counted = (day: string) => !asOf || day < asOf || (day === asOf && own.has(day));
	const holidays = new Set(calendar.holidays.map((h) => h.day));
	const closed = new Map((calendar.closures ?? []).map((c) => [c.day, c.paid]));
	// N6: an extra working day not worked is the person's day off, never an absence.
	const off = new Set([...calendar.offDays, ...(calendar.extraDays ?? []).map((x) => x.day)]);
	const unmarkedDays: string[] = [];
	const days = daysOfMonth(month)
		.filter((day) => day >= roll.joinedOn && (!roll.leftOn || day <= roll.leftOn) && counted(day))
		.map((day): DayRecord => {
			const record = own.get(day);
			if (record) return record;
			if (holidays.has(day)) return { day, status: 'holiday' };
			// N7: closed by the company: a holiday when paid; when not, a day without pay that nobody had to mark.
			if (closed.has(day)) return { day, status: closed.get(day) ? 'holiday' : 'absent' };
			if (off.has(day)) return { day, status: 'weekly_off' };
			unmarkedDays.push(day);
			return { day, status: 'absent' };
		});
	return { days, unmarked: unmarkedDays.length, unmarkedDays };
}

/** Brief 26 N6: one pay rule of an extra working day, as the rules read it. */
export interface ExtraRule {
	pay:
		| { kind: 'multiple'; times: number }
		| { kind: 'fixed'; amountINR: number }
		| { kind: 'percent'; percent: number }
		| { kind: 'comp_off'; leaveKey: string; days: number };
	who: 'all' | 'only' | 'except';
	employeeIds: readonly string[];
}

/** N6: whether a rule is for a person. */
export const ruleIsFor = (rule: ExtraRule, employeeId: string) =>
	rule.who === 'all' || (rule.who === 'only') === rule.employeeIds.includes(employeeId);

/**
 * N6: what a person earns for an extra working day by its rules: only a day worked earns (a half day half): its pay
 * lines, and compensatory days off by leave type.
 */
export function extraDayEarned(
	rules: readonly ExtraRule[],
	employeeId: string,
	status: DayStatus | null,
): { pay: Exclude<ExtraRule['pay'], { kind: 'comp_off' }>[]; share: number; compOff: Record<string, number> } {
	const share = status === 'present' ? 1 : status === 'half' ? 0.5 : 0;
	const mine = share ? rules.filter((r) => ruleIsFor(r, employeeId)) : [];
	const compOff: Record<string, number> = {};
	const pay: Exclude<ExtraRule['pay'], { kind: 'comp_off' }>[] = [];
	for (const r of mine)
		if (r.pay.kind === 'comp_off') compOff[r.pay.leaveKey] = (compOff[r.pay.leaveKey] ?? 0) + r.pay.days * share;
		else pay.push(r.pay);
	return { pay, share, compOff };
}

/** N6: an extra day's pay in paise, from a day's pay (the month's gross over its days). */
export function extraDayPaise(
	pay: Exclude<ExtraRule['pay'], { kind: 'comp_off' }>,
	dayPayPaise: number,
	share: number,
): number {
	const whole =
		pay.kind === 'multiple'
			? dayPayPaise * pay.times
			: pay.kind === 'fixed'
				? pay.amountINR * 100
				: (dayPayPaise * pay.percent) / 100;
	return Math.round(whole * share);
}
