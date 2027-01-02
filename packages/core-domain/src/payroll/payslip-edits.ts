/**
 * Payslips edited line by line before publishing (brief 26 PE2; approved 2026-11-26). Pure. A payslip is worked out
 * from its lines: each head earned (by the rules, or typed over), the lines the run worked out beside the heads
 * (arrears, extra-day pay, the welfare fund), lines added in any section, and the deductions worked from them (PF on
 * the PF wages, ESI on the gross, professional tax by the State, TDS on the year with this pay in it, the advance as
 * the run set it) unless typed over themselves. Paise throughout.
 */

import type { CommissionEarningCounts } from '@saha-textile/contracts';

import { grossFor, wagesWithCommission } from './commission-earning';
import { onChangedPay, tdsOfYear, type IncomeTaxRules, type MonthFigures, type TaxYear } from './income-tax';
import {
	codeWages,
	esiCovers,
	pfHeadsOf,
	type PayrollRules,
	type SalaryStructure,
	type WageHead,
} from './payroll-rules';
import { epsWagesKept, pfShares, type PfMonth } from './pf-shares';

/** PE2: what a line added to a payslip is. */
export type AddedLineKind =
	'taxable' | 'exempt' | 'reimbursement' | 'arrears' | 'after_tax' | 'before_tax' | 'tax_adjustment';

export interface AddedLine {
	id: string;
	kind: AddedLineKind;
	name: string;
	paise: number;
	/** One-off lines are never carried into the salary (PE-D3). */
	oneOff: boolean;
}

/** The deductions that can be typed over. */
export type DeductionKey = 'pf' | 'esi' | 'pt' | 'tds' | 'advance';

export interface PayslipEdits {
	heads: Partial<Record<WageHead, number>>;
	added: AddedLine[];
	deductions: Partial<Record<DeductionKey, number>>;
	/** Why each line typed over was changed, by its key (a head or a deduction). */
	reasons: Partial<Record<string, string>>;
}

export const NO_EDITS: PayslipEdits = { heads: {}, added: [], deductions: {}, reasons: {} };

/**
 * Payfix: what the run worked out beside the heads, which no edit types over and every edited payslip keeps: arrears of
 * a revision dated back (in the gross, their PF wages in the PF wages), pay for extra working days (in the gross, not
 * in the PF wages), staff claims paid back (beside the wages) and the labour welfare fund (off the net). As in the run, neither arrears nor extra-day pay takes
 * anyone out of ESI.
 */
export interface KeptLines {
	arrearsPaise: number;
	arrearsPfWagesPaise: number;
	extraDayPaise: number;
	lwfEmployeePaise: number;
	/**
	 * The full month's salary the run judged ESI cover on: an edit of one payslip never takes a person in or out of it.
	 * Without it (a payslip kept before), the pay as edited is judged.
	 */
	monthSalaryPaise?: number;
	/** The run's own PF wages (rounded as it rounds them, arrears' in them), kept while no head is typed over. */
	pfWagesPaise?: number;
	/** Staff expense claims paid back with this salary: beside the wages, in the net and in nothing else. */
	claimsPaise?: number;
	/**
	 * Sales commission (Salesman and commission brief, d3), which no edit types over: the month's earning inside the
	 * gross, counted for PF, ESI and professional tax as the run counts it (the payroll rules' dated flags), and a
	 * take-back deducted from the net when no commission covered it.
	 */
	commission?: { paise: number; counts: CommissionEarningCounts; deductionPaise: number };
}

const EARNING_KINDS: readonly AddedLineKind[] = ['taxable', 'exempt', 'arrears'];

/**
 * Brief 26 SR4: what a month's salary heads paid, read off its row: the gross less the run's arrears, its extra-day pay
 * and the earnings added on its payslip, and the PF wages less the arrears in them (the run's, and arrears lines added
 * on the payslip). A later revision's arrears are owed against this, never against pay beside the heads (2 Dec 2026:
 * an extra working day in a month had cut that month's arrears by the day's pay).
 */
export function headsPaid(row: {
	grossPaise: number;
	pfWagesPaise: number;
	arrearsPaise?: number;
	arrearsPfWagesPaise?: number;
	arrearsExtraPaise?: number;
	extraDayPaise?: number;
	/** Sales commission in the gross, and what it added to the PF wages: pay beside the heads, as extra-day pay is. */
	commission?: { earnedPaise: number; pfWagesPaise?: number };
	edits?: { added: readonly { kind: AddedLineKind; paise: number }[] };
}): { paise: number; pfWagesPaise: number } {
	const added = (kinds: readonly AddedLineKind[]) =>
		(row.edits?.added ?? []).filter((l) => kinds.includes(l.kind)).reduce((sum, l) => sum + l.paise, 0);
	return {
		paise:
			row.grossPaise -
			(row.arrearsPaise ?? 0) -
			(row.arrearsExtraPaise ?? 0) -
			(row.extraDayPaise ?? 0) -
			(row.commission?.earnedPaise ?? 0) -
			added(EARNING_KINDS),
		pfWagesPaise:
			row.pfWagesPaise -
			(row.arrearsPfWagesPaise ?? 0) -
			(row.commission?.pfWagesPaise ?? 0) -
			added(['arrears']),
	};
}

/**
 * A line added to a payslip as a "Tax adjustment" is income tax taken from the person beside the TDS line, so it is
 * tax deducted in every sense: it is credited to TDS payable (never to the other salary deductions), it is in the tax
 * the year's working counts as deducted so far, in the month's salary TDS to deposit, in the TDS return and in Form 16.
 * On the payslip it stays a line of its own under the deductions, as it was added.
 */
export function taxAdjustmentPaise(row: {
	edits?: { added: readonly { kind: AddedLineKind; paise: number }[] };
}): number {
	return (row.edits?.added ?? []).filter((l) => l.kind === 'tax_adjustment').reduce((sum, l) => sum + l.paise, 0);
}

/** The income tax a payroll row took from the person: its TDS line and its tax adjustments. */
export function incomeTaxDeducted(row: {
	tdsPaise: number;
	edits?: { added: readonly { kind: AddedLineKind; paise: number }[] };
}): number {
	return row.tdsPaise + taxAdjustmentPaise(row);
}

/** The staff claims a payslip pays back beside the wages. */
export function claimsOn(row: { claims?: readonly { paise: number }[] }): number {
	return (row.claims ?? []).reduce((sum, claim) => sum + claim.paise, 0);
}

export const NO_KEPT_LINES: KeptLines = {
	arrearsPaise: 0,
	arrearsPfWagesPaise: 0,
	extraDayPaise: 0,
	lwfEmployeePaise: 0,
	claimsPaise: 0,
};

/**
 * Payfix: a payroll row's lines beside the heads, with the PF wages of its payslip by the rules when they were kept.
 * The arrears are both parts: on the heads, and extra days topped up (XA, 3 Dec 2026), the second never in PF wages.
 */
export function keptLinesOf(
	row: {
		arrearsPaise?: number;
		arrearsPfWagesPaise?: number;
		arrearsExtraPaise?: number;
		extraDayPaise?: number;
		lwfEmployeePaise?: number;
		claims?: readonly { paise: number }[];
		monthSalaryPaise?: number;
		commission?: { earnedPaise: number; deductionPaise: number; counts: CommissionEarningCounts };
	},
	pfWagesPaise: number | undefined,
): KeptLines {
	return {
		...(row.commission
			? {
					commission: {
						paise: row.commission.earnedPaise,
						counts: row.commission.counts,
						deductionPaise: row.commission.deductionPaise,
					},
				}
			: {}),
		arrearsPaise: (row.arrearsPaise ?? 0) + (row.arrearsExtraPaise ?? 0),
		arrearsPfWagesPaise: row.arrearsPfWagesPaise ?? 0,
		extraDayPaise: row.extraDayPaise ?? 0,
		lwfEmployeePaise: row.lwfEmployeePaise ?? 0,
		claimsPaise: claimsOn(row),
		...(row.monthSalaryPaise === undefined ? {} : { monthSalaryPaise: row.monthSalaryPaise }),
		...(pfWagesPaise === undefined ? {} : { pfWagesPaise }),
	};
}

const HEADS: readonly WageHead[] = ['basic', 'da', 'hra', 'conveyance', 'special', 'other'];
const rupeeUp = (paise: number) => Math.ceil(paise / 100) * 100;

export interface PayslipLines {
	heads: Record<WageHead, number>;
	grossPaise: number;
	pfWagesPaise: number;
	/** The PF wages within the ceiling, which PF is worked on by the rules; nothing with PF off. */
	pfBasePaise: number;
	pfEmployeePaise: number;
	pfEmployerPaise: number;
	epsPaise: number;
	/** The wages the pension share was worked on, in the month the scheme ends for the person. */
	epsWagesPaise?: number;
	esiEmployeePaise: number;
	esiEmployerPaise: number;
	ptPaise: number;
	tdsPaise: number;
	advancePaise: number;
	/** What the law asks for PF, ESI and TDS on the pay as edited, whatever was typed. */
	lawPfPaise: number;
	lawEsiPaise: number;
	lawTdsPaise: number;
	/** The year's tax worked with this pay in it, when it is not the pay the run worked it on. */
	taxYear?: TaxYear;
	/** Added deductions (after or before tax, tax adjustments), and reimbursements paid beside the wages. */
	otherDeductionsPaise: number;
	reimbursementsPaise: number;
	/** Staff claims the run pays back, beside the wages as well. */
	claimsPaise: number;
	/** The gross professional tax is worked on: the gross, less the Sales commission when the rules leave it out. */
	ptGrossPaise: number;
	netPaise: number;
}

/**
 * PE2: a payslip from its lines. The heads earned are the rules' unless typed over; the run's arrears and extra-day
 * pay stay in the gross and added earnings join it (reimbursements are paid beside it, outside the wages); PF, ESI and
 * professional tax are worked from them as the run works them, TDS from the year with this month's pay as edited, the
 * advance stays as the run set it, each unless typed over, and the run's welfare fund stays off the net.
 */
export function payslipFromLines(input: PayslipInput): PayslipLines {
	const lines = worked(input, input.tdsPaise);
	if (!input.tax) return lines;
	const was = taxedPay(worked({ ...input, edits: NO_EDITS }, input.tdsPaise), input.kept, NO_EDITS);
	const now = taxedPay(lines, input.kept, input.edits);
	if ((Object.keys(was) as (keyof MonthFigures)[]).every((key) => was[key] === now[key])) return lines;
	const taxYear = onChangedPay(input.tax.year, was, now);
	const tdsPaise = Math.min(tdsOfYear(taxYear, input.tax.rules), lines.grossPaise);
	return { ...worked(input, tdsPaise), taxYear };
}

/** A payslip's pay as the year's tax reads it: no exempt allowance, nor commission the payroll rules leave out. */
function taxedPay(lines: PayslipLines, kept: KeptLines | undefined, edits: PayslipEdits): MonthFigures {
	const commission = kept?.commission;
	return {
		grossPaise: grossFor('tds', {
			grossPaise: lines.grossPaise,
			edits,
			...(commission ? { commission: { earnedPaise: commission.paise, counts: commission.counts } } : {}),
		}),
		pfPaise: lines.pfEmployeePaise,
		ptPaise: lines.ptPaise,
		hraPaise: lines.heads.hra,
		basicDaPaise: lines.heads.basic + lines.heads.da,
	};
}

export interface PayslipInput {
	rulesHeads: Record<WageHead, number>;
	edits: PayslipEdits;
	pfOn: boolean;
	esiOn: boolean;
	rules: PayrollRules;
	/** The month's PF ceilings when one starts inside it, and the end of the pension scheme, as the run had them. */
	pfMonth?: PfMonth;
	ptFor: (grossPaise: number) => number;
	/** The run's own TDS, kept while the pay is the rules'. */
	tdsPaise: number;
	/** The year the run worked that TDS on, and the income tax rules: an edited pay is taxed again on them. */
	tax?: { year: TaxYear; rules: IncomeTaxRules } | null;
	advancePaise: number;
	/** Payfix: the run's lines beside the heads; none when absent. */
	kept?: KeptLines;
}

function worked(input: PayslipInput, tdsPaise: number): PayslipLines {
	const { edits, rules: r } = input;
	const kept = input.kept ?? NO_KEPT_LINES;
	const heads = { ...input.rulesHeads };
	for (const h of HEADS) if (edits.heads[h] !== undefined) heads[h] = edits.heads[h] as number;
	const added = (kinds: readonly AddedLineKind[]) =>
		edits.added.filter((l) => kinds.includes(l.kind)).reduce((sum, l) => sum + l.paise, 0);
	// The pay without the run's arrears, extra-day pay and commission.
	const headsPaise = HEADS.reduce((sum, h) => sum + heads[h], 0);
	const ownPaise = headsPaise + added(EARNING_KINDS);
	const commission = kept.commission?.paise ?? 0;
	const counts = kept.commission?.counts;
	const grossPaise = ownPaise + kept.arrearsPaise + kept.extraDayPaise + commission;
	const headTyped = HEADS.some((h) => edits.heads[h] !== undefined);
	const pfWagesPaise =
		(!headTyped && kept.pfWagesPaise !== undefined
			? kept.pfWagesPaise
			: wagesWithCommission(
					codeWages(heads as SalaryStructure, pfHeadsOf(r)),
					headsPaise,
					commission,
					!!counts?.pfWages,
					!!counts?.halfPayAddBack,
				) + kept.arrearsPfWagesPaise) + added(['arrears']);
	const pf = pfShares(input.pfOn ? pfWagesPaise : 0, r, input.pfMonth);
	// As the run works them: commission is in the ESI wages and the professional tax gross only as the rules count it.
	const esiBase = counts?.esi
		? grossPaise
		: wagesWithCommission(
				grossPaise - commission,
				grossPaise - commission,
				commission,
				false,
				!!counts?.halfPayAddBack,
			);
	const ptGrossPaise = counts && !counts.pt ? grossPaise - commission : grossPaise;
	const ruled = {
		pf: pf.employeePaise,
		esi:
			input.esiOn && grossPaise > 0 && esiCovers(kept.monthSalaryPaise ?? ownPaise, r)
				? rupeeUp((esiBase * r.esiEmployeePct) / 100)
				: 0,
		pt: ptGrossPaise > 0 ? input.ptFor(ptGrossPaise) : 0,
		tds: tdsPaise,
		advance: input.advancePaise,
	};
	const take = (k: DeductionKey) => edits.deductions[k] ?? ruled[k];
	const esiDue = ruled.esi > 0;
	const otherDeductionsPaise = added(['after_tax', 'before_tax', 'tax_adjustment']);
	const reimbursementsPaise = added(['reimbursement']);
	const claimsPaise = kept.claimsPaise ?? 0;
	const deductions =
		take('pf') +
		take('esi') +
		take('pt') +
		take('tds') +
		take('advance') +
		otherDeductionsPaise +
		kept.lwfEmployeePaise +
		(kept.commission?.deductionPaise ?? 0);
	return {
		heads,
		grossPaise,
		pfWagesPaise,
		pfBasePaise: pf.basePaise,
		pfEmployeePaise: take('pf'),
		pfEmployerPaise: pf.employerPaise,
		epsPaise: pf.epsPaise,
		...epsWagesKept(input.pfMonth?.pensionTo, pf),
		esiEmployeePaise: take('esi'),
		esiEmployerPaise: esiDue ? rupeeUp((esiBase * r.esiEmployerPct) / 100) : 0,
		lawPfPaise: ruled.pf,
		lawEsiPaise: ruled.esi,
		lawTdsPaise: ruled.tds,
		ptPaise: take('pt'),
		tdsPaise: take('tds'),
		advancePaise: take('advance'),
		otherDeductionsPaise,
		reimbursementsPaise,
		claimsPaise,
		ptGrossPaise,
		netPaise: grossPaise - deductions + reimbursementsPaise + claimsPaise,
	};
}

/** PE-D2: a check on an edited payslip: blocking ones stop publishing, the rest warn. */
export interface PayslipCheck {
	code:
		| 'net_below_zero'
		| 'deductions_over_half'
		| 'pf_below_law'
		| 'esi_below_law'
		| 'tds_lowered_without_reason'
		| 'reason_needed'
		| 'pt_off_slab'
		| 'below_minimum_wage';
	blocking: boolean;
	/** The line it is about, when there is one. */
	line?: string;
}

/**
 * PE-D2: what blocks publishing (net below nothing; deductions above half the wages, Code on Wages s.18; PF or ESI
 * typed below what the law asks; TDS typed below what the year's tax asks without a reason) and what only warns (a line changed without a reason,
 * professional tax off the slab, pay under the State's minimum wage).
 */
export function payslipChecks(input: {
	edited: PayslipLines;
	edits: PayslipEdits;
	ptFor: (grossPaise: number) => number;
	minimumWageShortfallPaise: number;
}): PayslipCheck[] {
	const { edited, edits } = input;
	const out: PayslipCheck[] = [];
	// A claim paid back is the person's own money: it never makes up for pay taken below nothing.
	const pay = edited.netPaise - edited.claimsPaise;
	if (pay < 0) out.push({ code: 'net_below_zero', blocking: true });
	const wages = edited.grossPaise;
	const deducted = edited.grossPaise + edited.reimbursementsPaise - pay;
	if (wages > 0 && deducted * 2 > wages) out.push({ code: 'deductions_over_half', blocking: true });
	// PF or ESI typed below what the law asks on the pay as edited is refused.
	if (edited.pfEmployeePaise < edited.lawPfPaise) out.push({ code: 'pf_below_law', blocking: true, line: 'pf' });
	if (edited.esiEmployeePaise < edited.lawEsiPaise) out.push({ code: 'esi_below_law', blocking: true, line: 'esi' });
	if (
		edits.deductions.tds !== undefined &&
		edits.deductions.tds < edited.lawTdsPaise &&
		!edits.reasons['tds']?.trim()
	)
		out.push({ code: 'tds_lowered_without_reason', blocking: true, line: 'tds' });
	for (const key of [...Object.keys(edits.heads), ...Object.keys(edits.deductions)])
		if (key !== 'tds' && !edits.reasons[key]?.trim())
			out.push({ code: 'reason_needed', blocking: false, line: key });
	if (edited.ptPaise !== (edited.ptGrossPaise > 0 ? input.ptFor(edited.ptGrossPaise) : 0))
		out.push({ code: 'pt_off_slab', blocking: false, line: 'pt' });
	if (input.minimumWageShortfallPaise > 0) out.push({ code: 'below_minimum_wage', blocking: false });
	return out;
}
