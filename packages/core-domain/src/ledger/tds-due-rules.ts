import type { TaxRuleEntry } from '@saha-textile/contracts';

import { dueDayOf } from '../templates/due-day';

/**
 * Owner lock (12 Dec 2026): no law value in code. When a month's TDS is paid by challan, when a quarter's TDS return
 * falls due, and by when a TAN is applied for after the first deduction are read from the TDS due-date rule set
 * (RS-TDS-DUE), each rule with the dates it is law for and its source, by the period it is for: a change in the rules
 * is a new entry, never a code change.
 */

export const TDS_DUE_RULE_SET = 'RS-TDS-DUE';
export type TdsDueKind = 'TDS-PAYMENT' | 'TDS-RETURN' | 'TAN-APPLY';

type DueRule = TaxRuleEntry & { due: NonNullable<TaxRuleEntry['due']> };

const addMonths = (month: string, n: number) => {
	const [y, m] = month.split('-').map(Number) as [number, number];
	return new Date(Date.UTC(y, m - 1 + n, 1)).toISOString().slice(0, 7);
};
const lastDay = (month: string) => {
	const [y, m] = month.split('-').map(Number) as [number, number];
	return new Date(Date.UTC(y, m, 0)).getUTCDate();
};

/** The rule for a period among some rules: a one-off extension for it first, else the standing one in force. */
function ruleFor(rules: readonly DueRule[], period: string): DueRule | undefined {
	const start = `${period}-01`;
	const specific = (e: DueRule) => Number(!!e.due.months?.length);
	const extension = rules.filter((e) => e.due.period === period).sort((a, b) => b.from.localeCompare(a.from))[0];
	return (
		extension ??
		rules
			.filter((e) => e.due.period === null && e.from <= start && (e.to === null || e.to >= start))
			// Entries of one rule never overlap (publishing refuses it): a rule for the period's month beats the general one.
			.sort((a, b) => specific(b) - specific(a))[0]
	);
}

/**
 * The day a period's TDS payment, TDS return or TAN application falls due (`period` is a month; a quarter's last month
 * for a return), or null when no rule covers it. A one-off extension for the period wins; otherwise the standing rule in
 * force on the period's first day, a rule for that calendar month before the general one, the latest first. A payment of
 * `sections` (keys of RS-TDS) follows a rule that names every one of them, when one is in force: such a section has a
 * day of its own, March's too, and the general rules and their extensions are not for it.
 */
export function tdsDueOn(
	entries: readonly TaxRuleEntry[],
	kind: TdsDueKind,
	period: string,
	sections: readonly string[] = [],
): string | null {
	const calendarMonth = Number(period.slice(5, 7));
	const rules = entries.filter(
		(e): e is DueRule =>
			!!e.due && e.due.returnType === kind && (!e.due.months?.length || e.due.months.includes(calendarMonth)),
	);
	const own = sections.length
		? rules.filter((e) => sections.every((section) => e.due.sections?.includes(section)))
		: [];
	const rule =
		ruleFor(own, period) ??
		ruleFor(
			rules.filter((e) => !e.due.sections?.length),
			period,
		);
	return rule ? dueDayOf(rule.due, period) : null;
}

/** Every calendar month, for a return rule that names no months (a return for each month). */
const EVERY_MONTH = Array.from({ length: 12 }, (_, i) => i + 1);

/**
 * The calendar months (1–12) a TDS return period closes on, by the TDS-RETURN rules in force on a month's first day: a
 * rule's own months, or every month when it names none. Empty when no rule covers the month.
 */
function closingMonths(entries: readonly TaxRuleEntry[], month: string): number[] {
	const start = `${month}-01`;
	const closing = entries
		.filter(
			(e): e is DueRule =>
				e.due?.returnType === 'TDS-RETURN' &&
				e.due.period === null &&
				e.from <= start &&
				(e.to === null || e.to >= start),
		)
		.flatMap((e) => (e.due.months?.length ? e.due.months : EVERY_MONTH));
	return [...new Set(closing)].sort((a, b) => a - b);
}

/**
 * Owner lock (12 Dec 2026): the TDS return period (a quarter under today's rules) a month belongs to, its first and last
 * month, read from the TDS-RETURN rules (each names the months its returns close on), never quarters written in code.
 * Null when no rule covers the month.
 */
export function tdsReturnPeriod(entries: readonly TaxRuleEntry[], month: string): { from: string; to: string } | null {
	const ends = closingMonths(entries, month);
	const calendarMonth = Number(month.slice(5, 7));
	const end = ends.find((c) => c >= calendarMonth) ?? ends[0];
	if (end === undefined) return null;
	const before = ends[(ends.indexOf(end) - 1 + ends.length) % ends.length] as number;
	const to = addMonths(month, end - calendarMonth + (end < calendarMonth ? 12 : 0));
	return { from: addMonths(to, 1 - ((end - before + 12) % 12 || 12)), to };
}

/**
 * The first and last days of the TDS return period a day falls in (a quarter under today's rules), by the TDS-RETURN
 * rules in force for its month; null when no rule covers the month.
 */
export function tdsReturnPeriodDays(entries: readonly TaxRuleEntry[], day: string): [string, string] | null {
	const period = tdsReturnPeriod(entries, day.slice(0, 7));
	if (!period) return null;
	return [`${period.from}-01`, `${period.to}-${String(lastDay(period.to)).padStart(2, '0')}`];
}

/**
 * The return periods of a run of months (a financial year's), in order, each with its months: how Form 16 splits the
 * year's TDS and which months a 26Q quarter holds. Null when a month has no rule.
 */
export function tdsReturnPeriods(
	entries: readonly TaxRuleEntry[],
	months: readonly string[],
): { from: string; to: string; months: string[] }[] | null {
	const periods: { from: string; to: string; months: string[] }[] = [];
	for (const month of months) {
		const period = tdsReturnPeriod(entries, month);
		if (!period) return null;
		const last = periods.at(-1);
		if (last?.to === period.to) last.months.push(month);
		else periods.push({ ...period, months: [month] });
	}
	return periods;
}
