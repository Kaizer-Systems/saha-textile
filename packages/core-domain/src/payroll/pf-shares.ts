import { dayBefore, daysBetween, monthEnd } from '../days/days';

import type { PayrollRules } from './payroll-rules';

/**
 * Provident Fund on a month's wages: the one place the ceiling is applied, for the run, a payslip edited on the draft,
 * a pay change and the CTC preview. Pure; paise throughout.
 */

/** A stretch of days inside a month with one PF wage ceiling. */
export interface PfCeilingPart {
	from: string;
	to: string;
	pfWageCapPaise: number;
	epsCapPaise: number;
}

/**
 * What a month's PF takes beside the wages and the rules, for one person: its parts when the ceiling changes inside it,
 * the ends of their employment inside it, and whether they are in the pension scheme.
 */
export interface PfMonth {
	ceilings: readonly PfCeilingPart[];
	joinedOn: string | null;
	leftOn: string | null;
	/**
	 * The last day in the pension scheme (EPS) when it ends inside the days they were employed, null for somebody who
	 * isn't in it on any of them; absent for a member of it on all of them (`pensionToOf`).
	 */
	pensionTo?: string | null;
}

/**
 * The part of a month's pay that says so: nothing when one ceiling holds the whole month for a member of the pension
 * scheme. `employed` and `pensionTo` are as the run's row keeps them: null or absent for someone employed all month, and
 * absent for a member of the scheme on every day.
 */
export const pfMonthOf = (
	ceilings: readonly PfCeilingPart[],
	employed?: Partial<Pick<PfMonth, 'joinedOn' | 'leftOn'>> | null,
	pensionTo?: string | null,
): { pfMonth?: PfMonth } =>
	ceilings.length || pensionTo !== undefined
		? {
				pfMonth: {
					ceilings,
					joinedOn: null,
					leftOn: null,
					...employed,
					...(pensionTo === undefined ? {} : { pensionTo }),
				},
			}
		: {};

/** What PF comes to on a month's wages. */
export interface PfShares {
	/** The wages the 12% is worked on: the month's, within the ceiling. */
	basePaise: number;
	employeePaise: number;
	employerPaise: number;
	/** The wages the pension share is worked on: the same, or those of the days in the pension scheme. */
	epsWagesPaise: number;
	/** The part of the employer's share that goes to the pension scheme; nothing for somebody who isn't in it. */
	epsPaise: number;
}

type Ceiling = Pick<PayrollRules, 'pfWageCapPaise' | 'epsCapPaise'>;

const rupee = (paise: number) => Math.round(paise / 100) * 100;

/**
 * The stretches of a month with their own ceiling, by the rule versions in force in it (oldest first). None when one
 * ceiling holds the whole month, which is every month but the one a new ceiling starts inside.
 */
export function pfCeilingParts(
	month: string,
	versions: readonly (Ceiling & Pick<PayrollRules, 'from'>)[],
): PfCeilingPart[] {
	const [start, end] = [`${month}-01`, monthEnd(month)];
	const parts: PfCeilingPart[] = [];
	const started = versions.filter((v) => v.from <= end);
	for (const [i, { from, pfWageCapPaise, epsCapPaise }] of started.entries()) {
		const next = started[i + 1];
		const to = next ? dayBefore(next.from) : end;
		if (to < start) continue;
		const last = parts.at(-1);
		if (last?.pfWageCapPaise === pfWageCapPaise && last.epsCapPaise === epsCapPaise) last.to = to;
		else parts.push({ from: from < start ? start : from, to, pfWageCapPaise, epsCapPaise });
	}
	return parts.length > 1 ? parts : [];
}

/** The days of a part the person was employed. */
function employedDays(part: PfCeilingPart, { joinedOn, leftOn }: Pick<PfMonth, 'joinedOn' | 'leftOn'>): number {
	const from = joinedOn && joinedOn > part.from ? joinedOn : part.from;
	const to = leftOn && leftOn < part.to ? leftOn : part.to;
	return Math.max(0, daysBetween(from, to) + 1);
}

/** So many days of a month with one ceiling. */
interface PartDays {
	part: Ceiling;
	days: number;
}

/** The month's wages within the ceiling of each part and the most of the pension share, by its days out of `all`. */
function byDays(wagesPaise: number, parts: readonly PartDays[], all: number) {
	const sum = (of: (part: Ceiling) => number) =>
		Math.round(parts.reduce((total, { part, days }) => total + of(part) * days, 0) / all);
	return {
		basePaise: sum((part) => Math.min(wagesPaise, part.pfWageCapPaise)),
		epsCapPaise: rupee(sum((part) => part.epsCapPaise)),
	};
}

/**
 * The month's PF wages within the ceiling, and the most of the pension share. In a month with two ceilings the wages
 * fall evenly on the days the person was employed, and each part is limited to its own ceiling for its days: the EPFO's
 * reading of September 2026 (its questions and answers of 24 Sep 2026, numbers 7 to 9: 1 to 16 September within
 * ₹15,000, 17 to 30 within ₹25,000, each by its days out of 30, in one return).
 *
 * The EPFO shows full months only. Someone who joined or left inside the month is our own reading, and a question for
 * the CA: the days are counted out of the days they were employed, so a person who joined after the new ceiling
 * started has the whole of it, as a joiner has the whole ceiling in any other month.
 */
function withinCeiling(wagesPaise: number, rules: Ceiling, month: PfMonth | undefined) {
	const parts = month
		? month.ceilings.map((part) => ({ part, days: employedDays(part, month) })).filter(({ days }) => days > 0)
		: [];
	if (parts.length < 2) {
		const { pfWageCapPaise, epsCapPaise } = parts[0]?.part ?? rules;
		return { basePaise: Math.min(wagesPaise, pfWageCapPaise), epsCapPaise };
	}
	return byDays(
		wagesPaise,
		parts,
		parts.reduce((sum, { days }) => sum + days, 0),
	);
}

/**
 * The wages the pension share is worked on, and the most of it. In the month somebody's pension scheme ends the wages
 * fall evenly on the days they were employed, and only those to their last day in it count, each within its day's
 * ceiling. No official text says how that month is worked: this is our own reading, by the days as the EPFO worked
 * September 2026's two ceilings, and a question for the CA (`pension_age_month` in the labour law rule set).
 */
function inScheme(wagesPaise: number, rules: Ceiling, month: PfMonth | undefined, whole: ReturnType<typeof byDays>) {
	const to = month?.pensionTo;
	if (!month || to === undefined) return whole;
	if (to === null) return { basePaise: 0, epsCapPaise: 0 };
	const on = to.slice(0, 7);
	const parts = month.ceilings.length ? month.ceilings : [{ ...rules, from: `${on}-01`, to: monthEnd(on) }];
	return byDays(
		wagesPaise,
		parts.map((part) => ({ part, days: employedDays(part, { joinedOn: month.joinedOn, leftOn: to }) })),
		parts.reduce((sum, part) => sum + employedDays(part, month), 0),
	);
}

/** PF on a month's wages: both shares of 12%, and the pension scheme's part of the employer's, each to the rupee. */
export function pfShares(
	wagesPaise: number,
	rules: Pick<PayrollRules, 'pfRatePct' | 'pfWageCapPaise' | 'epsRatePct' | 'epsCapPaise'>,
	month?: PfMonth,
): PfShares {
	const whole = withinCeiling(wagesPaise, rules, month);
	const { basePaise } = whole;
	const pension = inScheme(wagesPaise, rules, month, whole);
	const share = rupee((basePaise * rules.pfRatePct) / 100);
	return {
		basePaise,
		employeePaise: share,
		employerPaise: share,
		epsWagesPaise: pension.basePaise,
		epsPaise: Math.min(rupee((pension.basePaise * rules.epsRatePct) / 100), pension.epsCapPaise),
	};
}

/**
 * The wages a row keeps for its pension share: only where they are not the row's PF wages or nothing, in the month the
 * scheme ends for somebody.
 */
export const epsWagesKept = (
	pensionTo: string | null | undefined,
	{ epsWagesPaise }: Pick<PfShares, 'epsWagesPaise'>,
): { epsWagesPaise?: number } => (pensionTo ? { epsWagesPaise } : {});

/**
 * The wages a row's PF was worked on: as the row keeps them, or, for a row made before rows kept them, its PF wages
 * within the ceiling of the rules its run used.
 */
export const pfBaseOf = (row: { pfBasePaise?: number; pfWagesPaise: number }, used: Ceiling): number =>
	row.pfBasePaise ?? Math.min(row.pfWagesPaise, used.pfWageCapPaise);
