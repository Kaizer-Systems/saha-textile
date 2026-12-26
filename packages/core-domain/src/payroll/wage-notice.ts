import { dayAfter, monthEnd } from '../days/days';
import {
	arrears,
	minimumWageShortfall,
	structureOn,
	wagesInForce,
	type DatedStructure,
	type MinimumWages,
	type SkillLevel,
} from './salary-revision';

import type { SalaryStructure } from './payroll-rules';

/**
 * A State's minimum-wage notice (developer, 26 Dec 2026). Pure. It may start in a month already paid, so it stands on its
 * own beside the dated rule versions, which never start there. Saving one raises nobody: it says who is below the new
 * least pay, the raise that reaches it, and what the months already paid owe. Paise throughout.
 */

/** A State's minimum wages with its notices laid in, oldest first. A level a notice leaves out keeps its figure. */
export function wagesWithNotices(
	wages: readonly MinimumWages[] | undefined,
	notices: readonly MinimumWages[],
): MinimumWages[] {
	const byDay = (a: MinimumWages, b: MinimumWages) => a.from.localeCompare(b.from);
	let all = [...(wages ?? [])].sort(byDay);
	for (const { from, levels } of [...notices].sort(byDay)) {
		const given = Object.fromEntries(Object.entries(levels).filter(([, paise]) => paise));
		const laid = { from, levels: { ...wagesInForce(all, from)?.levels, ...given } };
		all = [...all.filter((w) => w.from !== from), laid].sort(byDay);
	}
	return all;
}

/** A person as a notice looks at them: the pay and its changes, the time on the payroll, and the months paid. */
export interface NoticedPerson {
	level: SkillLevel;
	structure: SalaryStructure;
	history: readonly DatedStructure[];
	joinedOn: string;
	leftOn: string | null;
	paid: readonly { month: string; paidDays: number; daysInMonth: number }[];
}

export interface BelowNotice {
	nowPaise: number;
	leastPaise: number;
	/** The raise that brings basic and DA to the least pay, from the first day it can start on; null when none is due. */
	raise: { from: string; structure: SalaryStructure; morePaise: number } | null;
	/** Months paid too little that no raise reaches, with the day the person left or their present pay started. */
	byHand: { why: 'left' | 'changed'; on: string; months: string[]; paise: number } | null;
}

/**
 * Where a person stands against a notice: null when it finds nothing below it. The notice counts until the State's next
 * one. A raise starts on the notice's day, or on the day after the person joined or their pay last changed, when that is
 * later; months paid before it, and those of somebody who gets no next pay, are settled by hand. Basic takes the raise.
 * `nextMonth`: the first month whose pay isn't approved yet, or null before any run.
 */
export function belowNotice(
	person: NoticedPerson,
	notice: { from: string; wages: readonly MinimumWages[]; nextMonth: string | null },
): BelowNotice | null {
	const { level, structure: now, history, joinedOn, leftOn } = person;
	const { from, wages, nextMonth } = notice;
	const leastPaise = wagesInForce(wages, from)?.levels[level];
	if (!leastPaise) return null;
	const shortOn = (structure: SalaryStructure, day: string) =>
		wagesInForce(wages, day)?.from === from ? minimumWageShortfall(structure, level, wages, day) : 0;
	const raised = (structure: SalaryStructure, by: number) => ({ ...structure, basic: structure.basic + by });

	const changedOn = history.at(-1)?.from ?? joinedOn;
	const start = changedOn >= from ? dayAfter(changedOn) : from;
	const lastPay = nextMonth && `${nextMonth}-01` > start ? `${nextMonth}-01` : start;
	const gone = leftOn && leftOn < lastPay ? leftOn : null;
	const morePaise = gone ? 0 : shortOn(now, start);
	const raise = morePaise ? { from: start, structure: raised(now, morePaise), morePaise } : null;

	const owed = person.paid
		.filter(({ month }) => month >= from.slice(0, 7) && (!raise || month < raise.from.slice(0, 7)))
		.map((paid) => {
			const day = monthEnd(paid.month);
			const then = structureOn(now, history, day);
			return { month: paid.month, paise: arrears(then, raised(then, shortOn(then, day)), [paid]).paise };
		})
		.filter(({ paise }) => paise > 0)
		.sort((a, b) => a.month.localeCompare(b.month));
	if (!raise && !owed.length) return null;
	return {
		nowPaise: now.basic + now.da,
		leastPaise,
		raise,
		byHand: owed.length
			? {
					why: gone ? 'left' : 'changed',
					on: gone ?? changedOn,
					months: owed.map(({ month }) => month),
					paise: owed.reduce((sum, { paise }) => sum + paise, 0),
				}
			: null,
	};
}
