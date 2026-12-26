/**
 * Salary structures from the CTC and pay revisions (brief 26 SR1-SR4; approved 2026-11-26). Pure. A structure says
 * how each head follows from the total: a % of the CTC, a % of Basic, a fixed amount, or "the rest", which absorbs
 * whatever is left so the total always matches. A revision changes one number (the CTC by a %, by an amount, or to a
 * new figure) and the heads re-split by themselves; or the heads are typed and the CTC follows them. Paise
 * throughout; heads in whole rupees, the rest taking the rounding.
 */

import { dayAfter, daysBetween, daysInMonth, monthEnd } from '../days/days';
import { extraDayPaise, type ExtraRule } from './attendance-days';
import type { SalaryStructure, WageHead } from './payroll-rules';

/** SR1: how a head of a CTC structure is set. `percent` is a % of the month's CTC. */
export interface CtcComponent {
	head: WageHead;
	how: 'percent' | 'percent_basic' | 'fixed' | 'rest';
	/** A percentage, or paise for `fixed`. */
	value: number;
}

const HEADS: readonly WageHead[] = ['basic', 'da', 'hra', 'conveyance', 'special', 'other'];
const empty = (): SalaryStructure => ({ basic: 0, da: 0, hra: 0, special: 0, conveyance: 0, other: 0 });
/** Whole rupees, in paise. */
const wholeRupees = (paise: number) => Math.round(paise / 100) * 100;
const gross = (s: SalaryStructure) => HEADS.reduce((sum, h) => sum + s[h], 0);

/** What the employer pays on top of the gross inside the CTC (PF, gratuity, ESI, bonus), from the structure. */
export type EmployerCost = (structure: SalaryStructure) => number;

export interface CtcSplit {
	structure: SalaryStructure;
	grossPaise: number;
	employerPaise: number;
	/** False when the other heads and the employer's share take more than the CTC: the rest would go below zero. */
	fits: boolean;
}

/**
 * SR1: a month's structure from a month's CTC. Basic first (a % of the CTC or fixed), then the heads on Basic, then
 * the fixed ones; the rest takes what the CTC leaves after the employer's share, which itself may depend on the rest
 * (PF on code wages), so it is settled by repeating until it stops moving.
 */
export function structureFromCtc(components: readonly CtcComponent[], ctcPaise: number, cost: EmployerCost): CtcSplit {
	const out = empty();
	const ordered = [...components].sort((a, b) => order(a) - order(b));
	let rest: WageHead | null = null;
	for (const c of ordered) {
		if (c.how === 'rest') rest = c.head;
		else if (c.how === 'fixed') out[c.head] = c.value;
		else out[c.head] = wholeRupees(((c.how === 'percent' ? ctcPaise : out.basic) * c.value) / 100);
	}
	let employer = cost(out);
	if (rest) {
		for (let i = 0; i < 50; i++) {
			const left = ctcPaise - (gross(out) - out[rest]) - employer;
			out[rest] = left;
			const next = cost(out);
			if (next === employer) break;
			employer = next;
		}
	}
	const fits = !rest || out[rest] >= 0;
	if (rest && out[rest] < 0) out[rest] = 0;
	return { structure: out, grossPaise: gross(out), employerPaise: cost(out), fits };
}

/** Basic before the heads worked on it; the rest last. */
function order(c: CtcComponent): number {
	if (c.how === 'rest') return 3;
	if (c.how === 'percent_basic') return 2;
	return c.head === 'basic' ? 0 : 1;
}

/** SR2: the four ways in. A % or an amount (a month) changes the CTC; a new CTC is typed (a year); or the heads are. */
export type RevisionWay =
	| { kind: 'percent'; pct: number }
	| { kind: 'amount'; monthPaise: number }
	| { kind: 'ctc'; yearPaise: number }
	| { kind: 'heads'; structure: SalaryStructure };

/** SR2: the new month's CTC a revision gives (heads typed: the gross plus the employer's share on them). */
export function revisedCtc(nowCtcPaise: number, way: RevisionWay, cost: EmployerCost): number {
	if (way.kind === 'percent') return wholeRupees(nowCtcPaise * (1 + way.pct / 100));
	if (way.kind === 'amount') return nowCtcPaise + way.monthPaise;
	if (way.kind === 'ctc') return wholeRupees(way.yearPaise / 12);
	return gross(way.structure) + cost(way.structure);
}

/**
 * SR2: a head typed over after the figures appear. With the CTC locked, the rest moves to keep the total; otherwise
 * the CTC follows the heads.
 */
export function typedOver(
	structure: SalaryStructure,
	head: WageHead,
	paise: number,
	lock: { ctcPaise: number; rest: WageHead } | null,
	cost: EmployerCost,
): CtcSplit {
	const next = { ...structure, [head]: paise };
	if (!lock || head === lock.rest)
		return { structure: next, grossPaise: gross(next), employerPaise: cost(next), fits: true };
	return structureFromCtc(
		HEADS.map((h): CtcComponent =>
			h === lock.rest ? { head: h, how: 'rest', value: 0 } : { head: h, how: 'fixed', value: next[h] },
		),
		lock.ctcPaise,
		cost,
	);
}

/** SR2's breakup: each head now and new, and the change. */
export function breakup(
	now: SalaryStructure,
	next: SalaryStructure,
): { head: WageHead; now: number; next: number; change: number }[] {
	return HEADS.filter((h) => now[h] || next[h]).map((h) => ({
		head: h,
		now: now[h],
		next: next[h],
		change: next[h] - now[h],
	}));
}

/**
 * A month's heads for its days, in whole rupees, exactly as the run pays them (`monthPay`). Arrears are what the new
 * salary would have paid less what was paid, both rounded this way, so the preview and the run agree to the paisa
 * (2 Dec 2026: a part month left 34 paise between them).
 */
const paidFor = (paise: number, share: number) => Math.round((paise * share) / 100) * 100;

/**
 * SR4: arrears for a revision dated back: for each month already paid on the old structure, the difference in gross
 * for the days paid. One line on the next payslip, with the months in its note.
 */
export function arrears(
	old: SalaryStructure,
	next: SalaryStructure,
	paid: readonly { month: string; paidDays: number; daysInMonth: number }[],
): { paise: number; months: string[] } {
	// Oldest month first, whatever order the runs were read in (owner, 5 Dec 2026: "Arrears for 2026-11, 2026-10").
	const months = paid
		.filter((m) => m.paidDays > 0 && m.daysInMonth > 0)
		.sort((a, b) => a.month.localeCompare(b.month));
	return {
		paise: months.reduce((sum, m) => {
			const share = Math.min(m.paidDays, m.daysInMonth) / m.daysInMonth;
			return sum + paidFor(gross(next), share) - paidFor(gross(old), share);
		}, 0),
		months: months.map((m) => m.month),
	};
}

/** SR4: a State's minimum wages a month by skill level (paise), dated by its notification. */
export type SkillLevel = 'unskilled' | 'semi_skilled' | 'skilled' | 'highly_skilled';
export interface MinimumWages {
	from: string;
	levels: Partial<Record<SkillLevel, number>>;
}

/** The minimum wages in force on a day: the last ones that start on or before it. */
export function wagesInForce(wages: readonly MinimumWages[] | undefined, on: string): MinimumWages | undefined {
	return [...(wages ?? [])]
		.filter((w) => w.from <= on)
		.sort((a, b) => a.from.localeCompare(b.from))
		.at(-1);
}

/**
 * SR4, SR-D5: a structure under the State's minimum wage for the person's skill level: basic and DA (the minimum
 * rates of wages) against the figure in force; the shortfall, or 0. A State or level without a figure checks nothing.
 */
export function minimumWageShortfall(
	structure: SalaryStructure,
	level: SkillLevel | null | undefined,
	wages: readonly MinimumWages[] | undefined,
	on: string,
): number {
	if (!level) return 0;
	const least = wagesInForce(wages, on)?.levels[level];
	if (!least) return 0;
	return Math.max(0, least - structure.basic - structure.da);
}

/** SR2: a dated salary: the structure from a day. */
export interface DatedStructure {
	from: string;
	structure: SalaryStructure;
}

/**
 * SR2: the structure in force on a day. Without any revision, the person's structure; otherwise the last version from
 * on or before the day (the first for a day before them all), the latest being the person's structure as it stands.
 */
export function structureOn(
	current: SalaryStructure,
	history: readonly DatedStructure[] | undefined,
	day: string,
): SalaryStructure {
	if (!history?.length) return current;
	let at = 0;
	history.forEach((v, i) => {
		if (v.from <= day) at = i;
	});
	return at === history.length - 1 ? current : (history[at] as DatedStructure).structure;
}

/** A pay change from inside a month, against the month's days. */
export interface PayInsideMonth {
	/** The new pay is lower: it can't start here, as it would lower the days before it too. */
	cut: boolean;
	/** The month's days on the payroll before the change. */
	daysBefore: number;
	/** What the month is paid: every day of it on the new pay. */
	fullPaise: number;
	/** What the days would give: the old pay up to the day before, the new one from the day on. */
	byDaysPaise: number;
	/** The first days of a month the change may start on instead: this month's, then the next one's. */
	starts: string[];
}

/**
 * A pay change that starts inside a month (developer, 26 Dec 2026: a cut starts only on the 1st; a rise any day, and the
 * screen says that the whole month is paid on it). A month is paid whole on the salary of its last day, so the days
 * before the change are paid on the new pay as well. Null when there is nothing to say: a change from the 1st, or from
 * the person's first day, and one that leaves the month's pay as it is. `after`: the last pay change's day, or the
 * joining day; a change starts later than that.
 */
export function payInsideMonth(change: {
	from: string;
	now: SalaryStructure;
	next: SalaryStructure;
	joinedOn: string;
	leftOn: string | null | undefined;
	after: string;
}): PayInsideMonth | null {
	const { from, joinedOn, after } = change;
	const [now, next] = [gross(change.now), gross(change.next)];
	const [first, end] = [`${from.slice(0, 7)}-01`, monthEnd(from)];
	const last = change.leftOn && change.leftOn < end ? change.leftOn : end;
	const daysBefore = daysBetween(joinedOn > first ? joinedOn : first, from);
	const daysFrom = daysBetween(from, last) + 1;
	if (now === next || daysBefore <= 0 || daysFrom <= 0) return null;
	const share = (paise: number) => Math.round(paise / daysInMonth(from));
	return {
		cut: next < now,
		daysBefore,
		fullPaise: share(next * (daysBefore + daysFrom)),
		byDaysPaise: share(now * daysBefore + next * daysFrom),
		starts: [first, dayAfter(end)].filter((day) => day > after && (!change.leftOn || day <= change.leftOn)),
	};
}

/**
 * The first month a pay change has reached: approved or later, the person in it, from the month the change starts. From
 * then on only another revision changes the pay: typed over in the employee's form it would count from the change's own
 * day, and the next payslip would pay the difference as arrears nobody asked for. Null while the pay may still be put
 * right there: a first salary, or a change no approved month has reached.
 */
export function payChangeUsedIn(
	employee: { id: string; salaryHistory?: readonly { from: string }[] | undefined },
	runs: readonly { month: string; status: string; rows: readonly { employeeId: string }[] }[],
): string | null {
	const [, ...changes] = employee.salaryHistory ?? [];
	const last = changes.at(-1);
	if (!last) return null;
	const months = runs
		.filter((run) => run.status !== 'draft' && run.month >= last.from.slice(0, 7))
		.filter((run) => run.rows.some((row) => row.employeeId === employee.id))
		.map((run) => run.month);
	return months.sort()[0] ?? null;
}

/**
 * SR4: arrears due in a month: for each earlier month paid since the first revision, what the structure in force then
 * gives for the days paid, less what that month paid and any arrears already paid for it. Never below nothing (a
 * decrease dated back is not recovered here). PF wages follow the same way.
 */
export function arrearsDue(input: {
	since: string;
	months: readonly {
		month: string;
		paidDays: number;
		daysInMonth: number;
		paidPaise: number;
		paidPfWagesPaise: number;
	}[];
	dueOn: (month: string) => SalaryStructure;
	pfHeads: readonly WageHead[];
	arrearsPaid: (month: string) => number;
}): { paise: number; pfWagesPaise: number; byMonth: { month: string; paise: number }[] } {
	const byMonth: { month: string; paise: number }[] = [];
	let pfWagesPaise = 0;
	// Oldest month first, so the payslip names the months in order (5 Dec 2026).
	for (const m of [...input.months].sort((a, b) => a.month.localeCompare(b.month))) {
		if (m.month < input.since.slice(0, 7) || m.daysInMonth <= 0) continue;
		const share = Math.min(m.paidDays, m.daysInMonth) / m.daysInMonth;
		const due = input.dueOn(m.month);
		const owed = paidFor(gross(due), share) - m.paidPaise - input.arrearsPaid(m.month);
		if (owed <= 0) continue;
		byMonth.push({ month: m.month, paise: owed });
		const pfDue = paidFor(
			input.pfHeads.reduce((sum, h) => sum + due[h], 0),
			share,
		);
		pfWagesPaise += Math.max(0, Math.min(owed, pfDue - m.paidPfWagesPaise));
	}
	return { paise: byMonth.reduce((sum, m) => sum + m.paise, 0), pfWagesPaise, byMonth };
}

/** An extra day's pay rule: a multiple of a day's pay, a % of it, or a fixed amount (comp-off pays leave, never money). */
export type ExtraDayPayRule = Exclude<ExtraRule['pay'], { kind: 'comp_off' }>;

/** XA: one extra working day's top-up: its rules, what it paid, a day of the salary now in force on them, and the rest. */
export interface ExtraDayTopUp {
	month: string;
	day: string;
	reason: string;
	pays: ExtraDayPayRule[];
	paidPaise: number;
	nextPaise: number;
	/** What is still owed: the new figure less what was paid and what was topped up since; never below nothing. */
	paise: number;
}

/**
 * Extra-day arrears brief (approved 3 Dec 2026): each extra working day of a month already paid, topped up to a day of
 * the salary now in force for it (the month's gross over its days, on the day's own rule and share, rounded as the run
 * rounds extra-day pay), less what it paid and what was topped up since. A day is matched to what the run paid by its
 * place in the month's locked attendance, the order the run paid them in; one that doesn't match is left as paid. A
 * fixed amount never follows the salary, so it is listed and tops up nothing. Two rules on one day are one day.
 */
export function extraDayTopUps(input: {
	months: readonly {
		month: string;
		daysInMonth: number;
		worked: readonly { day: string; reason: string; pay: ExtraDayPayRule; share: number }[];
		paid: readonly { day: string; paise: number }[];
	}[];
	dueOn: (month: string) => SalaryStructure;
	toppedUp: (month: string, day: string) => number;
}): ExtraDayTopUp[] {
	const out: ExtraDayTopUp[] = [];
	// Oldest month first, whatever order the runs were read in (browser check, 5 Dec 2026).
	for (const m of [...input.months].sort((a, b) => a.month.localeCompare(b.month))) {
		const dayPay = gross(input.dueOn(m.month)) / m.daysInMonth;
		const days = new Map<string, Omit<ExtraDayTopUp, 'paise' | 'reason'> & { reasons: Set<string> }>();
		m.worked.forEach((x, i) => {
			const paid = m.paid[i];
			if (paid?.day !== x.day) return;
			const next = x.pay.kind === 'fixed' ? paid.paise : extraDayPaise(x.pay, dayPay, x.share);
			const day = days.get(x.day) ?? {
				month: m.month,
				day: x.day,
				reasons: new Set<string>(),
				pays: [],
				paidPaise: 0,
				nextPaise: 0,
			};
			day.reasons.add(x.reason);
			day.pays.push(x.pay);
			day.paidPaise += paid.paise;
			day.nextPaise += next;
			days.set(x.day, day);
		});
		for (const { reasons, ...d } of [...days.values()].sort((a, b) => a.day.localeCompare(b.day)))
			out.push({
				...d,
				reason: [...reasons].join(', '),
				paise: Math.max(0, d.nextPaise - d.paidPaise - input.toppedUp(d.month, d.day)),
			});
	}
	return out;
}

/** XA: what earlier runs topped up for an extra day, from their rows' extra-day arrears, so a day is topped up once. */
export const toppedUpBy =
	(rows: readonly { arrearsExtraDays?: readonly { month: string; day: string; paise: number }[] }[]) =>
	(month: string, day: string): number =>
		rows
			.flatMap((r) => r.arrearsExtraDays ?? [])
			.filter((x) => x.month === month && x.day === day)
			.reduce((sum, x) => sum + x.paise, 0);
