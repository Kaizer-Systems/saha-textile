/**
 * Payslips edited line by line before publishing (brief 26 PE2; approved 2026-11-26). Pure. A payslip is worked out
 * from its lines: each head earned (by the rules, or typed over), the lines the run worked out beside the heads
 * (arrears, extra-day pay, the welfare fund), lines added in any section, and the deductions worked from them (PF on
 * the PF wages, ESI on the gross, professional tax by the State, TDS and the advance as the run set them) unless typed
 * over themselves. Paise throughout.
 */

import {
	codeWages,
	CODE_WAGE_HEADS,
	BASIC_DA_HEADS,
	type PayrollRules,
	type SalaryStructure,
	type WageHead,
} from './payroll-rules';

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
 * in the PF wages) and the labour welfare fund (off the net). As in the run, neither arrears nor extra-day pay takes
 * anyone out of ESI.
 */
export interface KeptLines {
	arrearsPaise: number;
	arrearsPfWagesPaise: number;
	extraDayPaise: number;
	lwfEmployeePaise: number;
	/** The run's own PF wages (rounded as it rounds them, arrears' in them), kept while no head is typed over. */
	pfWagesPaise?: number;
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
			added(EARNING_KINDS),
		pfWagesPaise: row.pfWagesPaise - (row.arrearsPfWagesPaise ?? 0) - added(['arrears']),
	};
}

export const NO_KEPT_LINES: KeptLines = {
	arrearsPaise: 0,
	arrearsPfWagesPaise: 0,
	extraDayPaise: 0,
	lwfEmployeePaise: 0,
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
	},
	pfWagesPaise: number | undefined,
): KeptLines {
	return {
		arrearsPaise: (row.arrearsPaise ?? 0) + (row.arrearsExtraPaise ?? 0),
		arrearsPfWagesPaise: row.arrearsPfWagesPaise ?? 0,
		extraDayPaise: row.extraDayPaise ?? 0,
		lwfEmployeePaise: row.lwfEmployeePaise ?? 0,
		...(pfWagesPaise === undefined ? {} : { pfWagesPaise }),
	};
}

const HEADS: readonly WageHead[] = ['basic', 'da', 'hra', 'conveyance', 'special', 'other'];
const rupee = (paise: number) => Math.round(paise / 100) * 100;
const rupeeUp = (paise: number) => Math.ceil(paise / 100) * 100;

export interface PayslipLines {
	heads: Record<WageHead, number>;
	grossPaise: number;
	pfWagesPaise: number;
	pfEmployeePaise: number;
	pfEmployerPaise: number;
	epsPaise: number;
	esiEmployeePaise: number;
	esiEmployerPaise: number;
	ptPaise: number;
	tdsPaise: number;
	advancePaise: number;
	/** What the law asks for PF and ESI on the pay as edited, whatever was typed. */
	lawPfPaise: number;
	lawEsiPaise: number;
	/** Added deductions (after or before tax, tax adjustments), and reimbursements paid beside the wages. */
	otherDeductionsPaise: number;
	reimbursementsPaise: number;
	netPaise: number;
}

/**
 * PE2: a payslip from its lines. The heads earned are the rules' unless typed over; the run's arrears and extra-day
 * pay stay in the gross and added earnings join it (reimbursements are paid beside it, outside the wages); PF, ESI and
 * professional tax are worked from them as the run works them, TDS and the advance stay as the run set them, each
 * unless typed over, and the run's welfare fund stays off the net.
 */
export function payslipFromLines(input: {
	rulesHeads: Record<WageHead, number>;
	edits: PayslipEdits;
	pfOn: boolean;
	esiOn: boolean;
	rules: PayrollRules;
	ptFor: (grossPaise: number) => number;
	tdsPaise: number;
	advancePaise: number;
	/** Payfix: the run's lines beside the heads; none when absent. */
	kept?: KeptLines;
}): PayslipLines {
	const { edits, rules: r } = input;
	const kept = input.kept ?? NO_KEPT_LINES;
	const heads = { ...input.rulesHeads };
	for (const h of HEADS) if (edits.heads[h] !== undefined) heads[h] = edits.heads[h] as number;
	const added = (kinds: readonly AddedLineKind[]) =>
		edits.added.filter((l) => kinds.includes(l.kind)).reduce((sum, l) => sum + l.paise, 0);
	// The pay without the run's arrears and extra-day pay: what ESI coverage is judged on, as in the run.
	const ownPaise = HEADS.reduce((sum, h) => sum + heads[h], 0) + added(EARNING_KINDS);
	const grossPaise = ownPaise + kept.arrearsPaise + kept.extraDayPaise;
	const pfHeads = r.pfUsesCodeWages ? (r.wageHeads ?? CODE_WAGE_HEADS) : BASIC_DA_HEADS;
	const headTyped = HEADS.some((h) => edits.heads[h] !== undefined);
	const pfWagesPaise =
		(!headTyped && kept.pfWagesPaise !== undefined
			? kept.pfWagesPaise
			: codeWages(heads as SalaryStructure, pfHeads) + kept.arrearsPfWagesPaise) + added(['arrears']);
	const pfBase = Math.min(pfWagesPaise, r.pfWageCapPaise);
	const ruled = {
		pf: input.pfOn ? rupee((pfBase * r.pfRatePct) / 100) : 0,
		esi:
			input.esiOn && grossPaise > 0 && ownPaise <= r.esiGrossLimitPaise
				? rupeeUp((grossPaise * r.esiEmployeePct) / 100)
				: 0,
		pt: grossPaise > 0 ? input.ptFor(grossPaise) : 0,
		tds: input.tdsPaise,
		advance: input.advancePaise,
	};
	const take = (k: DeductionKey) => edits.deductions[k] ?? ruled[k];
	const esiDue = ruled.esi > 0;
	const otherDeductionsPaise = added(['after_tax', 'before_tax', 'tax_adjustment']);
	const reimbursementsPaise = added(['reimbursement']);
	const deductions =
		take('pf') +
		take('esi') +
		take('pt') +
		take('tds') +
		take('advance') +
		otherDeductionsPaise +
		kept.lwfEmployeePaise;
	return {
		heads,
		grossPaise,
		pfWagesPaise,
		pfEmployeePaise: take('pf'),
		pfEmployerPaise: input.pfOn ? rupee((pfBase * r.pfRatePct) / 100) : 0,
		epsPaise: input.pfOn ? Math.min(rupee((pfBase * r.epsRatePct) / 100), r.epsCapPaise) : 0,
		esiEmployeePaise: take('esi'),
		esiEmployerPaise: esiDue ? rupeeUp((grossPaise * r.esiEmployerPct) / 100) : 0,
		lawPfPaise: ruled.pf,
		lawEsiPaise: ruled.esi,
		ptPaise: take('pt'),
		tdsPaise: take('tds'),
		advancePaise: take('advance'),
		otherDeductionsPaise,
		reimbursementsPaise,
		netPaise: grossPaise - deductions + reimbursementsPaise,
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
 * typed below what the law asks; TDS lowered without a reason) and what only warns (a line changed without a reason,
 * professional tax off the slab, pay under the State's minimum wage).
 */
export function payslipChecks(input: {
	edited: PayslipLines;
	byRules: PayslipLines;
	edits: PayslipEdits;
	ptFor: (grossPaise: number) => number;
	minimumWageShortfallPaise: number;
}): PayslipCheck[] {
	const { edited, byRules, edits } = input;
	const out: PayslipCheck[] = [];
	if (edited.netPaise < 0) out.push({ code: 'net_below_zero', blocking: true });
	const wages = edited.grossPaise;
	const deducted = edited.grossPaise + edited.reimbursementsPaise - edited.netPaise;
	if (wages > 0 && deducted * 2 > wages) out.push({ code: 'deductions_over_half', blocking: true });
	// PF or ESI typed below what the law asks on the pay as edited is refused.
	if (edited.pfEmployeePaise < edited.lawPfPaise) out.push({ code: 'pf_below_law', blocking: true, line: 'pf' });
	if (edited.esiEmployeePaise < edited.lawEsiPaise) out.push({ code: 'esi_below_law', blocking: true, line: 'esi' });
	if (edits.deductions.tds !== undefined && edits.deductions.tds < byRules.tdsPaise && !edits.reasons['tds']?.trim())
		out.push({ code: 'tds_lowered_without_reason', blocking: true, line: 'tds' });
	for (const key of [...Object.keys(edits.heads), ...Object.keys(edits.deductions)])
		if (key !== 'tds' && !edits.reasons[key]?.trim())
			out.push({ code: 'reason_needed', blocking: false, line: key });
	if (edited.ptPaise !== (edited.grossPaise > 0 ? input.ptFor(edited.grossPaise) : 0))
		out.push({ code: 'pt_off_slab', blocking: false, line: 'pt' });
	if (input.minimumWageShortfallPaise > 0) out.push({ code: 'below_minimum_wage', blocking: false });
	return out;
}
