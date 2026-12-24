/**
 * Payroll beyond a month's pay (accounts brief S1, S2, S4, S6, S7, S9). Pure: which schemes apply, the employer's PF
 * charges, the West Bengal labour welfare fund, the gratuity provision, salary structure templates, payslip lines,
 * statutory due dates, the files each portal takes, and an advance's recovery schedule. Money is paise.
 */
import { codeWages, structureTotal, type SalaryStructure } from './payroll-rules';

export const SALARY_HEADS = ['basic', 'da', 'hra', 'conveyance', 'special', 'other'] as const;
export type SalaryHead = (typeof SALARY_HEADS)[number];

/** The scheme rules in force from a day (S1, S2); each value is a preset the CA confirms. */
export interface PayrollSchemes {
	from: string;
	/** EPF administration charges: % of EPF wages, with a monthly minimum per establishment. */
	pfAdminPct: number;
	pfAdminMinPaise: number;
	/** EDLI insurance: % of EPF wages (capped like PF). */
	edliPct: number;
	pfHeadcount: number;
	esiHeadcount: number;
	bonusHeadcount: number;
	/** Bonus applies from this many; a warning shows from `bonusWarnAt`. */
	bonusWarnAt: number;
	gratuityHeadcount: number;
	/** Gratuity: 15 days' wages for each year, a month taken as 26 days. */
	gratuityDaysPerYear: number;
	gratuityMonthDays: number;
	/** Labour welfare fund, in the months it is due (West Bengal: June and December). */
	lwfEmployeePaise: number;
	lwfEmployerPaise: number;
	lwfMonths: readonly number[];
	/** Day of the following month each payment falls due. */
	pfDueDay: number;
	esiDueDay: number;
	ptDueDay: number;
	lwfDueDay: number;
}

export const PAYROLL_SCHEMES_2026: PayrollSchemes = {
	from: '2026-04-01',
	pfAdminPct: 0.5,
	pfAdminMinPaise: 500_00,
	edliPct: 0.5,
	pfHeadcount: 20,
	esiHeadcount: 10,
	bonusHeadcount: 20,
	bonusWarnAt: 18,
	gratuityHeadcount: 10,
	gratuityDaysPerYear: 15,
	gratuityMonthDays: 26,
	lwfEmployeePaise: 3_00,
	lwfEmployerPaise: 15_00,
	lwfMonths: [6, 12],
	pfDueDay: 15,
	esiDueDay: 15,
	ptDueDay: 21,
	lwfDueDay: 15,
};

const rupee = (paise: number) => Math.round(paise / 100) * 100;

export type SchemeKey = 'pf' | 'esi' | 'bonus' | 'gratuity' | 'pt' | 'lwf';
export type SchemeStatus = 'applies' | 'voluntary' | 'soon' | 'not_yet' | 'switched_off';
/** The schemes with a switch in Settings › Features; professional tax has none. */
export type SwitchedScheme = Exclude<SchemeKey, 'pt'>;
export const SWITCHED_SCHEMES: readonly SwitchedScheme[] = ['pf', 'esi', 'bonus', 'gratuity', 'lwf'];
export interface SchemeLine {
	scheme: SchemeKey;
	/** The headcount it starts at; null when any salaried staff bring it in. */
	startsAt: number | null;
	headcount: number;
	/** ESI: how many earn within its limit. */
	eligible: number | null;
	status: SchemeStatus;
}

/** S2: which schemes apply this month, from the headcount and pay. */
export function schemeLines(
	/** `esiOnAny`: someone within the ESI wage limit has ESI on (brief 26 B13: the run then deducts it). */
	input: { headcount: number; esiEligible: number; pfOnAny: boolean; esiOnAny?: boolean },
	s: PayrollSchemes,
	/** The owner's decision of 2 Dec 2026: a scheme whose Feature switch is off reads "Switched off". */
	off: ReadonlySet<SwitchedScheme> = new Set(),
): SchemeLine[] {
	const lines = schemeLinesByLaw(input, s);
	return lines.map((l) => (l.scheme !== 'pt' && off.has(l.scheme) ? { ...l, status: 'switched_off' } : l));
}

/**
 * The schemes the law applies this month whose Feature switch is off (owner, 2 Dec 2026: payroll follows the
 * switches, and the run warns when the law says a switched-off scheme applies). The welfare fund applies in a month
 * it is due for someone on the run.
 */
export function schemesOffThatApply(
	input: { headcount: number; lwfDue: boolean },
	s: PayrollSchemes,
	off: ReadonlySet<SwitchedScheme>,
): SwitchedScheme[] {
	const applies: Record<SwitchedScheme, boolean> = {
		pf: input.headcount >= s.pfHeadcount,
		esi: input.headcount >= s.esiHeadcount,
		bonus: input.headcount >= s.bonusHeadcount,
		gratuity: input.headcount >= s.gratuityHeadcount,
		lwf: input.lwfDue,
	};
	return SWITCHED_SCHEMES.filter((key) => off.has(key) && applies[key]);
}

function schemeLinesByLaw(
	input: { headcount: number; esiEligible: number; pfOnAny: boolean; esiOnAny?: boolean },
	s: PayrollSchemes,
): SchemeLine[] {
	const { headcount } = input;
	const at = (n: number): SchemeStatus => (headcount >= n ? 'applies' : 'not_yet');
	const anyone: SchemeStatus = headcount > 0 ? 'applies' : 'not_yet';
	return [
		{
			scheme: 'pf',
			startsAt: s.pfHeadcount,
			headcount,
			eligible: null,
			status: headcount >= s.pfHeadcount ? 'applies' : input.pfOnAny ? 'voluntary' : 'not_yet',
		},
		{
			scheme: 'esi',
			startsAt: s.esiHeadcount,
			headcount,
			eligible: input.esiEligible,
			// Below the headcount the run still deducts ESI from those who have it on: say so, as for PF.
			status: headcount >= s.esiHeadcount ? 'applies' : input.esiOnAny ? 'voluntary' : 'not_yet',
		},
		{
			scheme: 'bonus',
			startsAt: s.bonusHeadcount,
			headcount,
			eligible: null,
			status: headcount >= s.bonusHeadcount ? 'applies' : headcount >= s.bonusWarnAt ? 'soon' : 'not_yet',
		},
		{
			scheme: 'gratuity',
			startsAt: s.gratuityHeadcount,
			headcount,
			eligible: null,
			status: at(s.gratuityHeadcount),
		},
		{ scheme: 'pt', startsAt: null, headcount, eligible: null, status: anyone },
		{ scheme: 'lwf', startsAt: null, headcount, eligible: null, status: anyone },
	];
}

/** The employer's EPF administration charges and EDLI for a month, from each member's capped EPF wages. */
export function pfEstablishmentCharges(
	cappedWagesPaise: readonly number[],
	s: PayrollSchemes,
): { adminPaise: number; edliPaise: number } {
	const wages = cappedWagesPaise.reduce((sum, w) => sum + w, 0);
	if (wages <= 0) return { adminPaise: 0, edliPaise: 0 };
	return {
		adminPaise: Math.max(s.pfAdminMinPaise, rupee((wages * s.pfAdminPct) / 100)),
		edliPaise: rupee((wages * s.edliPct) / 100),
	};
}

/** The labour welfare fund for a month: due only in its months, and only for someone paid that month. */
export function labourWelfare(
	month: string,
	grossPaise: number,
	s: PayrollSchemes,
): { employeePaise: number; employerPaise: number } {
	const m = Number(month.slice(5, 7));
	if (grossPaise <= 0 || !s.lwfMonths.includes(m)) return { employeePaise: 0, employerPaise: 0 };
	return { employeePaise: s.lwfEmployeePaise, employerPaise: s.lwfEmployerPaise };
}

/** A month's gratuity provision: 15/26 of a month's wages a year, a twelfth each month (0 when it doesn't apply). */
export function gratuityProvision(structure: SalaryStructure, applies: boolean, s: PayrollSchemes): number {
	if (!applies) return 0;
	return rupee((codeWages(structure) * s.gratuityDaysPerYear) / s.gratuityMonthDays / 12);
}

/** S4: how a template sets one head: a % of pay, a % of Basic (brief 26 SR1), a fixed amount (paise), or what is left. */
export interface StructureComponent {
	head: SalaryHead;
	how: 'percent' | 'percent_basic' | 'fixed' | 'rest';
	value: number;
}

/**
 * S4: a person's structure from a template and their monthly pay. Heads on Basic follow Basic; "the rest" takes
 * whatever the others leave.
 */
export function structureFromTemplate(components: readonly StructureComponent[], payPaise: number): SalaryStructure {
	const out: SalaryStructure = { basic: 0, da: 0, hra: 0, special: 0, conveyance: 0, other: 0 };
	let rest: SalaryHead | null = null;
	for (const c of components) {
		if (c.how === 'rest') rest = c.head;
		else if (c.how !== 'percent_basic')
			out[c.head] += c.how === 'percent' ? rupee((payPaise * c.value) / 100) : c.value;
	}
	for (const c of components) if (c.how === 'percent_basic') out[c.head] += rupee((out.basic * c.value) / 100);
	if (rest) out[rest] += Math.max(0, payPaise - structureTotal(out));
	return out;
}

/** S4 "Counts as wages": basic and DA always; HRA never; the rest only above the 50% line. */
export function wageTreatment(head: SalaryHead): 'yes' | 'excluded' | 'over_half' {
	if (head === 'basic' || head === 'da') return 'yes';
	return head === 'hra' ? 'excluded' : 'over_half';
}

/** S4's warning: how much of the allowances counts as wages because basic and DA are under half. */
export function wageShortfall(structure: SalaryStructure): number {
	return codeWages(structure) - structure.basic - structure.da;
}

/** S6: each head paid for the days worked, to the paisa, adding up exactly to the month's gross. */
export function payslipHeads(
	structure: SalaryStructure,
	daysInMonth: number,
	paidDays: number,
	grossPaise: number,
): Record<SalaryHead, number> {
	const share = daysInMonth > 0 ? Math.min(paidDays, daysInMonth) / daysInMonth : 0;
	const out = {} as Record<SalaryHead, number>;
	let last: SalaryHead | null = null;
	let sum = 0;
	for (const head of SALARY_HEADS) {
		out[head] = Math.round(structure[head] * share);
		sum += out[head];
		if (structure[head] > 0) last = head;
	}
	if (last) out[last] += grossPaise - sum;
	return out;
}

const pad = (n: number) => String(n).padStart(2, '0');
const nextMonthDay = (month: string, day: number) => {
	const [y, m] = month.split('-').map(Number) as [number, number];
	const ny = m === 12 ? y + 1 : y;
	const nm = m === 12 ? 1 : m + 1;
	const last = new Date(Date.UTC(ny, nm, 0)).getUTCDate();
	return `${ny}-${pad(nm)}-${pad(Math.min(day, last))}`;
};

export type StatutoryKind = 'pf' | 'esi' | 'pt' | 'lwf' | 'tds';

/** S7: when a month's PF, ESI, professional tax or welfare fund return and payment fall due, by the payroll rules. */
export function statutoryDue(kind: Exclude<StatutoryKind, 'tds'>, month: string, s: PayrollSchemes): string {
	const day = { pf: s.pfDueDay, esi: s.esiDueDay, pt: s.ptDueDay, lwf: s.lwfDueDay }[kind];
	return nextMonthDay(month, day);
}

/** One member's line in the EPFO electronic challan-cum-return (ECR 2.0), amounts in whole rupees. */
export interface EcrMember {
	uan: string;
	name: string;
	grossPaise: number;
	epfWagesPaise: number;
	epsWagesPaise: number;
	edliWagesPaise: number;
	employeePaise: number;
	epsPaise: number;
	employerDiffPaise: number;
	ncpDays: number;
	refundPaise: number;
}

const whole = (paise: number) => String(Math.round(paise / 100));

/** S7: the ECR text file: one line per member, fields joined by #~#. */
export function ecrFile(members: readonly EcrMember[]): string {
	return members
		.map((m) =>
			[
				m.uan,
				m.name.toUpperCase(),
				whole(m.grossPaise),
				whole(m.epfWagesPaise),
				whole(m.epsWagesPaise),
				whole(m.edliWagesPaise),
				whole(m.employeePaise),
				whole(m.epsPaise),
				whole(m.employerDiffPaise),
				String(m.ncpDays),
				whole(m.refundPaise),
			].join('#~#'),
		)
		.join('\n');
}

const cell = (value: string | number) => {
	const text = String(value);
	return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
};

/** A CSV with a header row, every cell quoted where it needs to be. */
export function csvText(header: readonly string[], rows: readonly (readonly (string | number)[])[]): string {
	return [header, ...rows].map((r) => r.map(cell).join(',')).join('\n');
}

/** S7: the ESIC monthly contribution upload's columns. A person who left in the month gets reason 2 and the day. */
export function esicFile(
	rows: readonly { ipNumber: string; name: string; paidDays: number; grossPaise: number; leftOn: string | null }[],
): string {
	return csvText(
		[
			'IP Number',
			'IP Name',
			'No of Days for which wages paid/payable during the month',
			'Total Monthly Wages',
			'Reason Code for Zero workings days',
			'Last Working Day',
		],
		rows.map((r) => [
			r.ipNumber,
			r.name,
			r.paidDays,
			whole(r.grossPaise),
			r.leftOn ? 2 : 0,
			r.leftOn ? `${r.leftOn.slice(8, 10)}/${r.leftOn.slice(5, 7)}/${r.leftOn.slice(0, 4)}` : '',
		]),
	);
}

/** S9: one month of an advance: what was recovered, what is left, and how (by payroll, or planned). */
export interface AdvanceMonth {
	month: string;
	givenPaise: number;
	recoveredPaise: number;
	leftPaise: number;
	how: 'none' | 'payroll' | 'planned';
}

const addMonth = (month: string) => nextMonthDay(month, 1).slice(0, 7);

/**
 * What a month's pay is asked to recover of an advance, a loan or money paid over: the monthly amount, or everything
 * still due in the month the person leaves, since no later pay recovers it. The payroll takes no more of it than the
 * limit on deductions leaves; what is left stays due from them.
 */
export function advanceAskedOf(
	month: string,
	person: { leftOn: string | null; perMonthPaise: number; duePaise: number },
): number {
	const last = person.leftOn?.slice(0, 7) === month;
	return last ? person.duePaise : Math.min(person.perMonthPaise, person.duePaise);
}

/** What a payroll may take of what a person owes, in paise: all that is due less the part to be repaid in cash. */
export function advanceFromPay(person: { advanceDueINR: number; repayInCashINR?: number }): number {
	return Math.max(0, Math.round((person.advanceDueINR - (person.repayInCashINR ?? 0)) * 100));
}

/**
 * What other months' runs already ask of a person's advance and have not yet taken off it (posting takes it off): an
 * approved run's recovery, whichever its month, and a draft's of an earlier month, which is approved first. A month's
 * run is asked for what is due less this, so one amount is recovered by one run.
 */
export function advanceAskedElsewhere(
	employeeId: string,
	month: string,
	runs: readonly {
		month: string;
		status: 'draft' | 'approved' | 'posted' | 'paid';
		rows: readonly { employeeId: string; advancePaise: number }[];
	}[],
): number {
	return runs
		.filter((run) => run.month !== month)
		.filter((run) => run.status === 'approved' || (run.status === 'draft' && run.month < month))
		.flatMap((run) => run.rows)
		.filter((row) => row.employeeId === employeeId)
		.reduce((sum, row) => sum + row.advancePaise, 0);
}

/**
 * S9: an advance's schedule from the month it was first given: actual recoveries for months with a posted payroll,
 * then the monthly amount planned until nothing is left (at most five years ahead), or until the month the person
 * leaves, which is asked for the whole of it. What was received back or written off comes off before the plan, and
 * the part to be repaid in cash stays in what is left: no payroll takes it.
 */
export function advanceSchedule(input: {
	given: readonly { month: string; paise: number }[];
	recovered: Readonly<Record<string, number>>;
	/** The last month whose payroll is posted; later months are planned. */
	postedThrough: string | null;
	perMonthPaise: number;
	leftOn?: string | null;
	/** Received back or written off so far, outside any payroll. */
	settledPaise?: number;
	/** The part of what is left to be repaid in cash. */
	inCashPaise?: number;
}): AdvanceMonth[] {
	if (!input.given.length) return [];
	const leftOn = input.leftOn ?? null;
	/** Nothing is planned after the month they leave: they are not paid again. */
	const planned = (month: string, duePaise: number) =>
		leftOn && month > leftOn.slice(0, 7)
			? 0
			: Math.max(0, advanceAskedOf(month, { leftOn, perMonthPaise: input.perMonthPaise, duePaise }));
	const out: AdvanceMonth[] = [];
	let left = 0;
	let settledPaise = input.settledPaise ?? 0;
	let month = input.given.map((g) => g.month).sort()[0] as string;
	for (let i = 0; i < 60; i++) {
		const givenPaise = input.given.filter((g) => g.month === month).reduce((sum, g) => sum + g.paise, 0);
		left += givenPaise;
		const posted = input.postedThrough !== null && month <= input.postedThrough;
		if (!posted) {
			left -= settledPaise;
			settledPaise = 0;
		}
		const recoveredPaise = posted ? (input.recovered[month] ?? 0) : planned(month, left - (input.inCashPaise ?? 0));
		left -= recoveredPaise;
		const how = !recoveredPaise ? 'none' : posted ? 'payroll' : 'planned';
		out.push({ month, givenPaise, recoveredPaise, leftPaise: left, how });
		const givenLater = input.given.some((g) => g.month > month);
		// Done once nothing is left; and a plan with nothing to recover a month would never end.
		if (!givenLater && (left <= 0 || (!posted && !recoveredPaise))) break;
		month = addMonth(month);
	}
	return out;
}
