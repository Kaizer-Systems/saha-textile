/**
 * Penalty leave (brief 26 PN1-PN4, PN-D1; approved 2026-11-27). Pure. A rule counts days that break the person's
 * shift (late in, early out, short hours, a day left incomplete, absent without leave); when enough of them come
 * together (in a row, in the month, in any N days, in the year) its first matching step fires: leave of a type taken
 * (then without pay when none is left), days without pay, or a warning. Steps are If, Else if…; Else is nothing.
 */

export type PenaltyEvent = 'late' | 'early_out' | 'short_hours' | 'incomplete' | 'absent';
export type PenaltyWindow = { kind: 'in_a_row' } | { kind: 'month' } | { kind: 'days'; n: number } | { kind: 'year' };
export type PenaltyAction =
	| { kind: 'warning' }
	| { kind: 'leave'; leaveKey: string; days: number; thenWithoutPay: boolean }
	| { kind: 'without_pay'; days: number };

export interface PenaltyStep {
	/** How many counted days in the window fire it. */
	count: number;
	window: PenaltyWindow;
	action: PenaltyAction;
}

/** And: the rule counts only for people (store, designation, department) or days (weekday, 0 Sunday) listed. */
export interface PenaltyCondition {
	field: 'locationId' | 'designation' | 'department' | 'weekday';
	values: readonly string[];
}

export interface PenaltyRule {
	key: string;
	name: string;
	active: boolean;
	/** Which days count: any of the events, by more than `minutes` for lateness, early check-outs and short hours. */
	counts: { events: readonly PenaltyEvent[]; minutes: number };
	when: readonly PenaltyCondition[];
	/** If, then Else if…, in order; the first that fires on a day wins. */
	steps: readonly PenaltyStep[];
	/** After a penalty the count starts again; otherwise each further counted day adds the penalty again. */
	restart: boolean;
}

/** PN2: a named set of rules; the State's default set applies to people with none chosen. */
export interface PenaltySet {
	key: string;
	name: string;
	isDefault: boolean;
	rules: readonly PenaltyRule[];
}

/** One working day of the person, as the rules read it. */
export interface PenaltyDay {
	day: string;
	lateMinutes: number;
	earlyMinutes: number;
	/** Minutes short of the shift's full day (0 when the day was full, or not worked). */
	shortMinutes: number;
	incomplete: boolean;
	/** Absent without leave on a day they should have worked. */
	absent: boolean;
}

export interface PenaltyFired {
	/** `<rule key>_<day>`: stable, so corrections can point at it. */
	id: string;
	ruleKey: string;
	ruleName: string;
	/** The day it fired on and the days counted towards it. */
	on: string;
	days: string[];
	action: PenaltyAction;
}

/** The set a person follows: their own choice, none (null), or the State's default. */
export function penaltySetFor(
	sets: readonly PenaltySet[] | undefined,
	chosen: string | null | undefined,
): PenaltySet | null {
	if (chosen === null) return null;
	const list = sets ?? [];
	return list.find((s) => s.key === chosen) ?? list.find((s) => s.isDefault) ?? null;
}

const counted = (rule: PenaltyRule, d: PenaltyDay) =>
	rule.counts.events.some((event) => {
		if (event === 'late') return d.lateMinutes > rule.counts.minutes;
		if (event === 'early_out') return d.earlyMinutes > rule.counts.minutes;
		if (event === 'short_hours') return d.shortMinutes > rule.counts.minutes;
		return event === 'incomplete' ? d.incomplete : d.absent;
	});

/** Whether a rule's person conditions hold (store, designation, department); weekdays are checked day by day. */
export function ruleAppliesTo(
	rule: PenaltyRule,
	person: { locationId: string; designation?: string; department?: string },
): boolean {
	return rule.when.every((c) => {
		if (c.field === 'weekday') return true;
		return c.values.includes(person[c.field] ?? '');
	});
}

const weekdayOf = (day: string) => String(new Date(`${day}T00:00:00Z`).getUTCDay());
const daysBefore = (day: string, n: number) =>
	new Date(Date.parse(`${day}T00:00:00Z`) - n * 86_400_000).toISOString().slice(0, 10);

/**
 * PN1: what a rule gives over the person's working days (oldest first; days off left out, so they never break a run),
 * from the start of the year `yearStart` so runs and yearly counts carry across months. Only what fires within
 * `month` is returned.
 */
export function penaltiesOf(
	rule: PenaltyRule,
	days: readonly PenaltyDay[],
	month: string,
	yearStart: string,
): PenaltyFired[] {
	if (!rule.active || !rule.steps.length) return [];
	const weekdays = rule.when.find((c) => c.field === 'weekday')?.values;
	const out: PenaltyFired[] = [];
	let run: string[] = [];
	let since: string[] = [];
	const warned = new Set<number>();
	const inWindow = (window: PenaltyWindow, day: string): string[] => {
		if (window.kind === 'in_a_row') return run;
		if (window.kind === 'month') return since.filter((d) => d.slice(0, 7) === day.slice(0, 7));
		if (window.kind === 'days') return since.filter((d) => d > daysBefore(day, window.n));
		return since.filter((d) => d >= yearStart);
	};
	for (const d of days) {
		if (weekdays && !weekdays.includes(weekdayOf(d.day))) continue;
		if (!counted(rule, d)) {
			// A run broken: a warning for days in a row can come again on the next run.
			run = [];
			rule.steps.forEach((step, i) => step.window.kind === 'in_a_row' && warned.delete(i));
			continue;
		}
		run = [...run, d.day];
		since = [...since, d.day];
		const fired = rule.steps.findIndex((step, i) => {
			const n = inWindow(step.window, d.day).length;
			return step.action.kind === 'warning' ? n === step.count && !warned.has(i) : n >= step.count;
		});
		if (fired < 0) continue;
		const step = rule.steps[fired] as PenaltyStep;
		const window = inWindow(step.window, d.day);
		if (d.day.startsWith(`${month}-`))
			out.push({
				id: `${rule.key}_${d.day}`,
				ruleKey: rule.key,
				ruleName: rule.name,
				on: d.day,
				days: window.length > step.count && !rule.restart ? [d.day] : window.slice(-step.count),
				action: step.action,
			});
		if (step.action.kind === 'warning') warned.add(fired);
		else if (rule.restart) {
			run = [];
			since = [];
			warned.clear();
		}
	}
	return out;
}

/** PN1: every rule of a set over the person's days, for the month. */
export function monthPenalties(
	set: PenaltySet | null,
	person: { locationId: string; designation?: string; department?: string },
	days: readonly PenaltyDay[],
	month: string,
	yearStart: string,
): PenaltyFired[] {
	return (set?.rules ?? [])
		.filter((rule) => ruleAppliesTo(rule, person))
		.flatMap((rule) => penaltiesOf(rule, days, month, yearStart))
		.sort((a, b) => a.on.localeCompare(b.on) || a.ruleKey.localeCompare(b.ruleKey));
}

/** PN3: a correction made to the month's penalties: one added, one's days changed, or one cancelled. */
export type PenaltyCorrectionChange =
	| { kind: 'add'; leaveKey: string | null; days: number }
	| { kind: 'reduce'; penaltyId: string; days: number }
	| { kind: 'cancel'; penaltyId: string };

/** What is taken for the month once corrections apply: by leave type, and without pay (leaveKey null). */
export interface PenaltyTaken {
	id: string;
	ruleName: string;
	leaveKey: string | null;
	days: number;
	thenWithoutPay: boolean;
}

/** PN3: the month's penalties with the applied corrections; warnings take nothing. */
export function penaltiesTaken(
	fired: readonly PenaltyFired[],
	corrections: readonly { id: string; change: PenaltyCorrectionChange }[],
): PenaltyTaken[] {
	const cancelled = new Set(corrections.flatMap((c) => (c.change.kind === 'cancel' ? [c.change.penaltyId] : [])));
	const reduced = new Map(
		corrections.flatMap((c) => (c.change.kind === 'reduce' ? [[c.change.penaltyId, c.change.days] as const] : [])),
	);
	const taken = fired.flatMap((f): PenaltyTaken[] => {
		if (f.action.kind === 'warning' || cancelled.has(f.id)) return [];
		const days = reduced.get(f.id) ?? f.action.days;
		if (days <= 0) return [];
		return f.action.kind === 'leave'
			? [
					{
						id: f.id,
						ruleName: f.ruleName,
						leaveKey: f.action.leaveKey,
						days,
						thenWithoutPay: f.action.thenWithoutPay,
					},
				]
			: [{ id: f.id, ruleName: f.ruleName, leaveKey: null, days, thenWithoutPay: true }];
	});
	const added = corrections.flatMap((c): PenaltyTaken[] =>
		c.change.kind === 'add' && c.change.days > 0
			? [{ id: c.id, ruleName: '', leaveKey: c.change.leaveKey, days: c.change.days, thenWithoutPay: true }]
			: [],
	);
	return [...taken, ...added];
}

/**
 * PN3: penalties settled against the leave left: each type's leave is taken while it lasts; what is short goes
 * without pay when the rule says so (an added penalty always does), else is not taken.
 */
export function settlePenalties(
	taken: readonly PenaltyTaken[],
	left: (leaveKey: string) => number | null,
): { leaveByType: Record<string, number>; withoutPay: number } {
	const leaveByType: Record<string, number> = {};
	let withoutPay = 0;
	for (const t of taken) {
		if (t.leaveKey === null) {
			withoutPay += t.days;
			continue;
		}
		const has = left(t.leaveKey);
		const free = has === null ? t.days : Math.max(0, has - (leaveByType[t.leaveKey] ?? 0));
		const from = Math.min(free, t.days);
		if (from > 0) leaveByType[t.leaveKey] = (leaveByType[t.leaveKey] ?? 0) + from;
		if (t.thenWithoutPay) withoutPay += t.days - from;
	}
	return { leaveByType, withoutPay };
}
