import { addDays } from '../days/days';
/**
 * The leave forms (Portal Animation Brief section 15, L A; owner, 5 Dec 2026). Pure. A request picks days on a
 * calendar, together or apart, each whole or its first or second half (half a day is the smallest part); this works
 * out what it counts, what it skips and what stops it, the same on the form before Save and on the server that keeps
 * it: the type's half days, its notice, weekly offs, holidays and closures skipped unless the type counts them, days
 * already asked for, locked months, the person's days on the roll, and the balance.
 */

/** A day of leave: the whole day, or its first or second half. */
export type LeavePart = 'full' | 'first' | 'second';

export interface LeavePick {
	day: string;
	part: LeavePart;
}

/** What a type allows, as the person's rule says. */
export interface LeaveTerms {
	halfDays: boolean;
	noticeDays: number | null;
	/** Weekly offs, holidays and closures between the days picked count as leave (maternity). */
	countOffsBetween: boolean;
	/** The most that may still be asked of the type; null when nothing limits it. */
	most: number | null;
}

/** What else the person's days hold. */
export interface LeaveFacts {
	today: string;
	roll: { joinedOn: string; leftOn: string | null };
	/** The first and the last day leave may be asked for (the date rules), for whoever asks; null: no limit there. */
	open: { first: string | null; last: string | null };
	/** The person's days nobody works: weekly offs, holidays and closures. */
	offDays: readonly string[];
	/** Days on which a request already waits for approval. */
	asked: readonly string[];
	lockedMonths: readonly string[];
}

/** What stops a request, first to last (each is also the refusal's code on the server). */
export type LeaveProblem =
	| 'leave_not_employed'
	| 'leave_too_far_back'
	| 'leave_too_far_ahead'
	| 'attendance_locked'
	| 'leave_overlap'
	| 'leave_notice'
	| 'leave_no_half_days'
	| 'leave_no_working_days'
	| 'leave_not_enough';

export interface LeaveCheck {
	/** The days that count, in order, each with its part. */
	counted: LeavePick[];
	/** Days picked that are weekly offs, holidays or closures the type does not count. */
	skipped: string[];
	/** Of the days counted, those nobody works (a type that counts them). */
	offsCounted: string[];
	/** Days asked: a whole day is 1, a half 0.5. */
	days: number;
	/** The first day the type's notice allows; null without notice. */
	earliest: string | null;
	/** The first and the last day leave may be asked for. */
	open: LeaveFacts['open'];
	/** Days picked on which a request already waits. */
	overlap: string[];
	/** What is left after this request; null when nothing limits the type. */
	leftAfter: number | null;
	/** Within the balance, exactly all that is left, or over it; none while nothing is picked. */
	state: 'none' | 'ok' | 'limit' | 'over';
	problems: LeaveProblem[];
}

/** A part's days: a whole day is 1, a half 0.5. */
export const partDays = (part: LeavePart) => (part === 'full' ? 1 : 0.5);

/**
 * The most of a type that may still be asked: given on request, its days less what already waits; a type without a
 * balance (without pay), or one that may go below nothing, has no limit; else what is left less what already waits.
 */
export function leaveMost(input: {
	onRequestDays: number | null;
	left: number | null;
	waiting: number;
	canGoNegative: boolean;
}): number | null {
	if (input.onRequestDays !== null) return input.onRequestDays - input.waiting;
	if (input.left === null || input.canGoNegative) return null;
	return input.left - input.waiting;
}

/** The first day a type's notice allows: today and the notice days. */
export const leaveEarliest = (today: string, noticeDays: number | null) =>
	noticeDays ? addDays(today, noticeDays) : null;

const tooFarBack = (day: string, { open }: Pick<LeaveFacts, 'open'>) => open.first !== null && day < open.first;
const tooFarAhead = (day: string, { open }: Pick<LeaveFacts, 'open'>) => open.last !== null && day > open.last;

/** Whether a day may be picked at all: on the roll, not too far back or ahead, in a month not locked, nothing waiting. */
export function pickable(day: string, facts: Pick<LeaveFacts, 'roll' | 'open' | 'asked' | 'lockedMonths'>): boolean {
	if (day < facts.roll.joinedOn || (facts.roll.leftOn && day > facts.roll.leftOn)) return false;
	if (tooFarBack(day, facts) || tooFarAhead(day, facts)) return false;
	return !facts.lockedMonths.includes(day.slice(0, 7)) && !facts.asked.includes(day);
}

/** A request's days checked against the type's terms and the person's days. */
export function checkLeave(terms: LeaveTerms, picks: readonly LeavePick[], facts: LeaveFacts): LeaveCheck {
	const sorted = [...picks].sort((a, b) => a.day.localeCompare(b.day));
	const off = new Set(facts.offDays);
	const counted = sorted.filter((p) => terms.countOffsBetween || !off.has(p.day));
	const skipped = sorted.filter((p) => !terms.countOffsBetween && off.has(p.day)).map((p) => p.day);
	const days = counted.reduce((sum, p) => sum + partDays(p.part), 0);
	const earliest = leaveEarliest(facts.today, terms.noticeDays);
	const overlap = sorted.filter((p) => facts.asked.includes(p.day)).map((p) => p.day);
	const leftAfter = terms.most === null ? null : terms.most - days;
	const state: LeaveCheck['state'] = !sorted.length
		? 'none'
		: leftAfter === null || leftAfter > 0
			? 'ok'
			: leftAfter === 0
				? 'limit'
				: 'over';
	const problems: LeaveProblem[] = [];
	const { joinedOn, leftOn } = facts.roll;
	if (sorted.some((p) => p.day < joinedOn || (leftOn && p.day > leftOn))) problems.push('leave_not_employed');
	if (sorted.some((p) => tooFarBack(p.day, facts))) problems.push('leave_too_far_back');
	if (sorted.some((p) => tooFarAhead(p.day, facts))) problems.push('leave_too_far_ahead');
	if (sorted.some((p) => facts.lockedMonths.includes(p.day.slice(0, 7)))) problems.push('attendance_locked');
	if (overlap.length) problems.push('leave_overlap');
	if (earliest && sorted.length && (sorted[0] as LeavePick).day < earliest) problems.push('leave_notice');
	if (!terms.halfDays && sorted.some((p) => p.part !== 'full')) problems.push('leave_no_half_days');
	if (sorted.length && !counted.length) problems.push('leave_no_working_days');
	if (state === 'over') problems.push('leave_not_enough');
	return {
		counted,
		skipped,
		offsCounted: terms.countOffsBetween ? counted.filter((p) => off.has(p.day)).map((p) => p.day) : [],
		days,
		earliest,
		open: facts.open,
		overlap,
		leftAfter,
		state,
		problems,
	};
}
