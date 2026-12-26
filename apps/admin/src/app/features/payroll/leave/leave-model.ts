import { checkLeave, leaveMost, pickable, type LeaveCheck } from '@saha-textile/core-domain/payroll-rules';

import { weekdayShort } from '../attendance-words';
import {
	dayOf,
	leaveLook,
	monthOf,
	shortDay,
	type PersonFrame,
	type Pill,
	type Translate,
} from '../calendars/calendar-model';

import type {
	AttendanceDay,
	LeaveFormType,
	LeaveFormView,
	LeavePart,
	LeavePick,
	PersonCalendar,
} from '@saha-textile/contracts';

/**
 * The leave forms (Portal Animation Brief section 15, L A; P11-P14b): what the form shows, worked out from the
 * person's leave types, their calendar and the days picked: each type's card, its rules in a line, the month to pick
 * days on with its colour codes, the line before Save, and the requests waiting. The checks are core's `checkLeave`,
 * the same the server makes.
 */

/** Casual leave first, then the organisation's own order (P11's grid). */
export function typeOrder<T extends { key: string }>(types: readonly T[]): T[] {
	return [...types].sort((a, b) => Number(b.key === 'CL') - Number(a.key === 'CL'));
}

/** The balance table's order: the grid's, with leave given on request last (P11). */
export function tableOrder(types: readonly LeaveFormType[]): LeaveFormType[] {
	return [...typeOrder(types)].sort((a, b) => Number(a.given === 'on_request') - Number(b.given === 'on_request'));
}

/** What may still be asked of a type: left less what already waits; none for a type without a balance. */
export function available(type: LeaveFormType): number | null {
	return type.given === 'kept' || type.given === 'earned' ? (type.left ?? 0) - type.waiting : null;
}

/**
 * A name short enough for the balance table's narrow column (P11): "Casual" from "Casual leave", "No pay" from
 * "Leave without pay", "Comp. off" from "Compensatory off" (a word over ten letters cut to four and a full stop).
 */
export function shortName(name: string): string {
	const bare = (name.replace(/\s*\bleave\b\s*/i, ' ').trim() || name).replace(/^without\s+/i, 'No ');
	return bare
		.split(' ')
		.map((w) => (w.length > 10 ? `${w.slice(0, 4)}.` : w))
		.join(' ');
}

/** "4 left", "none left", "on request", "no balance": a type card's figure. */
export function leftWords(type: LeaveFormType, t: Translate): string {
	if (type.given === 'on_request') return t('lv_on_request');
	if (type.given === 'unpaid') return t('lv_no_balance');
	const left = available(type) as number;
	return left > 0 ? t('lv_left', { n: left }) : t('lv_left_none');
}

/** A type with nothing left to ask (and no going below nothing) can't be picked. */
export const typeOff = (type: LeaveFormType) =>
	(type.given === 'kept' || type.given === 'earned') && !type.canGoNegative && (available(type) as number) <= 0;

/** "half days · no notice", "whole days · 7 days’ notice", "26 weeks · whole days", "unpaid": a card's rule. */
export function ruleWords(type: LeaveFormType, t: Translate): string {
	if (type.given === 'unpaid') return t('lv_card_unpaid');
	if (type.given === 'earned') return t('lv_card_earned');
	const halves = t(type.halfDays ? 'lv_card_half' : 'lv_card_whole');
	if (type.given === 'on_request') {
		const days = type.onRequestDays as number;
		return `${days % 7 ? t('lv_card_days', { n: days }) : t('lv_card_weeks', { n: days / 7 })} · ${halves}`;
	}
	const second = type.noticeDays
		? t('lv_card_notice', { n: type.noticeDays })
		: t(type.paid === 'half' ? 'lv_card_half_pay' : 'lv_card_no_notice');
	return `${halves} · ${second}`;
}

/** "Sundays", or "Weekly offs" when the person's are on other days. */
export const offsWord = (offDays: readonly string[], t: Translate) =>
	t(offDays.every((d) => new Date(`${d}T00:00:00Z`).getUTCDay() === 0) ? 'lv_sundays' : 'lv_weekly_offs');

/** "Casual leave: half days allowed · no notice needed · Sundays and holidays … skipped, not counted." */
export function rulesLine(type: LeaveFormType, offDays: readonly string[], t: Translate): string {
	const halves = t(type.halfDays ? 'lv_rule_halves' : 'lv_rule_whole');
	const notice = type.noticeDays ? t('lv_rule_notice', { n: type.noticeDays }) : t('lv_rule_no_notice');
	const offs = t(type.countOffsBetween ? 'lv_rule_offs_counted' : 'lv_rule_offs_skipped', {
		offs: offsWord(offDays, t),
	});
	return `${type.name}: ${halves} · ${notice} · ${offs}`;
}

/** "½ day", "1 day", "2.5 days". */
export function dayCount(n: number, t: Translate): string {
	if (n === 0.5) return t('lv_n_half');
	return n === 1 ? t('lv_n_one') : t('lv_n_days', { n });
}

/** "14–16 Dec", "30 Nov – 2 Dec": a run of days without the year. */
export function shortRange(from: string, to: string): string {
	if (from === to) return shortDay(from);
	if (monthOf(from) === monthOf(to)) return `${Number(from.slice(8))}–${shortDay(to)}`;
	return `${shortDay(from)} – ${shortDay(to)}`;
}

/** Whether days follow one another, each the day after the last. */
export function together(days: readonly string[]): boolean {
	return days.every(
		(d, i) =>
			i === 0 || Date.parse(`${d}T00:00:00Z`) - Date.parse(`${days[i - 1] as string}T00:00:00Z`) === 86_400_000,
	);
}

/** "25 and 27 Dec", "18–19 Dec", "31 Dec and 1 Jan": days named the short way. */
export function dayList(days: readonly string[], t: Translate): string {
	if (days.length > 1 && together(days)) return shortRange(days[0] as string, days.at(-1) as string);
	const sameMonth = days.every((d) => monthOf(d) === monthOf(days[0] as string));
	const names = days.map((d, i) => (sameMonth && i < days.length - 1 ? String(Number(d.slice(8))) : shortDay(d)));
	return names.length > 1 ? `${names.slice(0, -1).join(', ')} ${t('lv_and')} ${names.at(-1)}` : (names[0] ?? '');
}

/** "Wed 9 Dec", "Fri 18 – Sat 19 Dec", "Mon 14 Dec, Wed 16 Dec": a request's days. */
export function requestWhen(days: readonly string[]): string {
	const first = days[0] as string;
	const last = days.at(-1) as string;
	if (days.length === 1) return weekdayShort(first);
	if (!together(days)) return days.map(weekdayShort).join(', ');
	const start = weekdayShort(first);
	return monthOf(first) === monthOf(last)
		? `${start.replace(/ \S+$/, '')} – ${weekdayShort(last)}`
		: `${start} – ${weekdayShort(last)}`;
}

/** A pick's word on the calendar: "Full", "1st half", "2nd half". */
export const pickWord = (part: LeavePart, t: Translate) => t(`lv_pick_${part}`);

/* ------------------------------------------------------------------------------------------------ the check */

/** The person's days nobody works (weekly offs, holidays, closures), those with something waiting, and how far leave reaches. */
export function factsOf(cal: PersonCalendar, open: LeaveFormView['open']) {
	return {
		today: cal.today,
		open: { first: open.first, last: open.last },
		roll: { joinedOn: cal.employee.joinedOn, leftOn: cal.employee.leftOn },
		offDays: [
			...cal.offDays.filter((d) => !cal.extraDays.some((x) => x.day === d)),
			...cal.holidays.map((h) => h.day),
			...cal.closures.map((c) => c.day),
		],
		asked: cal.days.filter((d) => !!d.pending).map((d) => d.day),
		lockedMonths: cal.lockedMonths,
	};
}

/** A type's terms for the check, as the server works them out. */
export function termsOf(type: LeaveFormType) {
	return {
		halfDays: type.halfDays,
		noticeDays: type.noticeDays,
		countOffsBetween: type.countOffsBetween,
		most: leaveMost({
			onRequestDays: type.onRequestDays,
			left: type.given === 'kept' || type.given === 'earned' ? type.left : null,
			waiting: type.waiting,
			canGoNegative: type.canGoNegative,
		}),
	};
}

export const checkOf = (
	type: LeaveFormType,
	picks: readonly LeavePick[],
	cal: PersonCalendar,
	open: LeaveFormView['open'],
): LeaveCheck => checkLeave(termsOf(type), picks, factsOf(cal, open));

/** The line before Save: its look, its icon, and its words (with `**bold**` parts). */
export interface TotalLine {
	cls: string;
	icon: string;
	text: string;
}

const LOOK = {
	ok: { cls: 'alert-success', icon: 'ri-checkbox-circle-line' },
	limit: { cls: 'alert-warning', icon: 'ri-error-warning-line' },
	over: { cls: 'alert-danger', icon: 'ri-close-circle-line' },
	info: { cls: 'alert-light border', icon: 'ri-checkbox-circle-line' },
} as const;

/**
 * The line before Save (P11-P13b): nothing picked yet; what stops it first (outside the person's days, too far back or
 * ahead, a locked month, days already asked, the notice, only days off, too many days); else what counts (days skipped, days off
 * counted), within the balance, all that is left, or a type without a balance.
 */
export function totalLine(type: LeaveFormType | null, check: LeaveCheck | null, t: Translate): TotalLine {
	if (!type || !check || check.state === 'none') return { ...LOOK.info, text: t('lv_total_none') };
	const days = dayCount(check.days, t);
	const left = available(type);
	switch (check.problems[0]) {
		case 'leave_not_employed':
			return { ...LOOK.over, text: t('lv_why_not_employed') };
		case 'leave_too_far_back':
			return { ...LOOK.over, text: t('lv_why_too_far_back', { day: weekdayShort(check.open.first as string) }) };
		case 'leave_too_far_ahead':
			return { ...LOOK.over, text: t('lv_why_too_far_ahead', { day: weekdayShort(check.open.last as string) }) };
		case 'attendance_locked':
			return { ...LOOK.over, text: t('lv_why_locked') };
		case 'leave_overlap':
			return {
				...LOOK.over,
				text: t(check.overlap.length > 1 ? 'lv_why_overlap' : 'lv_why_overlap_one', {
					days: dayList(check.overlap, t),
				}),
			};
		case 'leave_notice':
			return {
				...LOOK.over,
				text: t('lv_why_notice', {
					name: type.name,
					n: type.noticeDays,
					day: weekdayShort(check.earliest as string),
				}),
			};
		case 'leave_no_half_days':
			return { ...LOOK.info, text: t('lv_why_whole', { name: type.name }) };
		case 'leave_no_working_days':
			return { ...LOOK.over, text: t('lv_why_only_offs') };
		case 'leave_not_enough':
			return {
				...LOOK.over,
				text: t('lv_total_over', {
					days,
					key: type.key,
					left,
					over: dayCount(-(check.leftAfter as number), t),
				}),
			};
	}
	if (check.skipped.length)
		return {
			...(check.state === 'limit' ? LOOK.limit : LOOK.ok),
			text: t(check.skipped.length > 1 ? 'lv_total_skipped' : 'lv_total_skipped_one', {
				days,
				list: dayList(check.skipped, t),
			}),
		};
	if (check.offsCounted.length)
		return {
			...LOOK.info,
			text: t('lv_total_counted', { days, name: type.name.charAt(0).toLowerCase() + type.name.slice(1) }),
		};
	if (check.leftAfter === null) return { ...LOOK.ok, text: t('lv_total_free', { days }) };
	if (check.state === 'limit') return { ...LOOK.limit, text: t('lv_total_limit', { days, key: type.key, left }) };
	return { ...LOOK.ok, text: t('lv_total_ok', { days, key: type.key, left, after: check.leftAfter }) };
}

/** Words with `**bold**` parts as plain and bold pieces, for the template (never HTML). */
export function pieces(text: string): { text: string; bold: boolean }[] {
	return text
		.split('**')
		.map((part, i) => ({ text: part, bold: i % 2 === 1 }))
		.filter((p) => p.text);
}

/* ---------------------------------------------------------------------------------------- the month to pick */

export interface PickCell {
	day: string;
	num: number;
	cls: string;
	/** A day nobody may pick: outside the person's days, a locked month, something waiting, before the notice. */
	closed: boolean;
	head: { icon: string; text: string; cls: string } | null;
	pill: Pill | null;
	/** The picked day's part, in words. */
	picked: string | null;
	skipped: boolean;
}

/** What the month to pick on needs besides the day: the person's days, the check's facts, the notice's first day. */
export interface PickFrame {
	frame: PersonFrame;
	facts: ReturnType<typeof factsOf>;
	earliest: string | null;
}

/**
 * A day of the month to pick on (P11-P13): the person's own day in its colour (a weekly off grey, a holiday blue
 * with its name, an extra working day, leave taken, leave asked hatched, a past day not marked, today late), the days
 * picked ringed in amber with their part, a day off the type skips struck through, and the days nobody may pick
 * (outside the person's days, a locked month, before the notice) faded like the days of the months either side.
 * Days worked show nothing: the month is for leave.
 */
export function pickCell(
	day: string,
	month: string,
	record: AttendanceDay | null,
	p: PickFrame,
	pick: LeavePick | null,
	skipped: boolean,
	t: Translate,
): PickCell {
	const f = p.frame;
	const k = dayOf(day, record, f);
	const cls: string[] = [];
	let head: PickCell['head'] = null;
	let pill: Pill | null = null;
	const extra = f.extraDays.some((x) => x.day === day);
	if (k.kind === 'off' && extra) {
		cls.push('table-light');
		head = { icon: 'ri-add-circle-line', text: t('cal_extra_day'), cls: 'text-success' };
	} else if (k.kind === 'off') cls.push('table-secondary');
	else if (k.kind === 'holiday') {
		cls.push('table-info');
		const holiday = f.holidays.find((h) => h.day === day) as PersonFrame['holidays'][number];
		head = { icon: 'ri-flag-line', text: holiday.name, cls: '' };
	} else if (k.kind === 'closed') {
		cls.push('table-primary');
		head = { icon: 'ri-door-closed-line', text: t('cal_kind_closed'), cls: '' };
	} else if (k.kind === 'not_employed') cls.push('cal-not-employed');
	else if (k.kind === 'leave') {
		const key = k.leaveKey as string;
		pill = { cls: leaveLook(key).cls, text: k.half ? `½ ${key}` : key };
	} else if (k.asked?.leave) {
		const key = k.asked.leaveKey as string;
		const colour = leaveLook(key).colour;
		pill = { cls: 'cal-asked', text: k.asked.half ? `½ ${key}` : key, colour, icon: 'ri-time-line' };
	} else if (k.kind === 'unmarked') pill = { cls: 'cal-unmarked', text: '!' };
	else if (k.kind === 'absent') pill = { cls: 'bg-danger', text: t('lv_absent_letter') };
	else if (day === f.today && k.lateMinutes > 0)
		pill = { cls: 'bg-success cal-late', text: t('lv_late_n', { n: k.lateMinutes }) };
	if (day === f.today) cls.push('cal-today');
	else if (day > f.today) cls.push('cal-upcoming');
	const closed = !pickable(day, p.facts) || (!!p.earliest && day < p.earliest);
	const asked = p.facts.asked.includes(day);
	if (monthOf(day) !== month || (closed && !asked)) cls.push('cal-other');
	if (pick) cls.push('cal-pick');
	return {
		day,
		num: Number(day.slice(8)),
		cls: cls.join(' '),
		closed,
		head,
		pill,
		picked: pick ? pickWord(pick.part, t) : null,
		skipped,
	};
}
