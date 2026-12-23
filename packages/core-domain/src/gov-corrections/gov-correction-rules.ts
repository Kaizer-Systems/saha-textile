import type {
	ChartTemplateGroup,
	ChartTemplateLedger,
	GovCorrection,
	GovCorrectionDecisionWrite,
	GovCorrectionFigures,
	GovCorrectionForm,
	GovCorrectionOutcome,
	GovCorrectionPart,
	GovCorrectionPaymentKind,
	GovCorrectionPaymentWrite,
	GovCorrectionPeriod,
	GovCorrectionSplit,
	GovCorrectionStatus,
	GovCorrectionTax,
	GovCorrectionWriteParsed,
} from '@saha-textile/contracts';

import type { KindEffects } from '../company/company-rules';

/**
 * Accounts › Government corrections (brief "Refunds, fees and draft entries" round 3, E7/E7b/E9/E10, approved 19 Dec
 * 2026). The rules every correction obeys, pure: its figures, what may be recorded, paid or decided, and the entries each
 * step posts in the open year. Tax, interest, late fee and penalty each go to their own ledger by role, every line
 * naming the period it belongs to and the correction's number; the old year's books never change. A payment to appeal
 * is "Tax paid under protest" (an asset); the disputed rest is a contingent liability until the decision.
 */

/** The parts of a split, in the order they read. */
export const GOV_CORRECTION_PARTS: readonly GovCorrectionPart[] = [
	'taxPaise',
	'interestPaise',
	'lateFeePaise',
	'penaltyPaise',
];

/** The forms that are orders: they carry their date and reference, and only they can be appealed. */
export const GOV_CORRECTION_ORDER_FORMS: ReadonlySet<GovCorrectionForm> = new Set(['assessment_order', 'demand_order']);

/** The tax a form filed by us is for; an order can be for any tax. */
export const GOV_CORRECTION_FORM_TAX: Readonly<Partial<Record<GovCorrectionForm, GovCorrectionTax>>> = {
	gstr1_amendment: 'gst',
	drc03: 'gst',
	revised_itr: 'income_tax',
	tds_correction: 'tds',
};

/**
 * The roles the register posts to. Each is a ledger of the shared chart (CH-COMMON v13) and a first-use role, so books
 * set up before that version get the ledger the first time a correction posts there (`GOV_CORRECTION_LEDGERS`).
 */
export const GOV_CORRECTION_ROLES = {
	tax: { gst: 'gst_earlier_periods', income_tax: 'tax_earlier_years', tds: 'tds_earlier_periods' },
	interestPaise: 'interest_on_taxes',
	lateFeePaise: 'late_fees',
	penaltyPaise: 'penalties',
	protest: 'tax_paid_under_protest',
	payable: 'tax_demands_payable',
	refundDue: 'tax_refund_due',
	refundInterest: 'interest_on_tax_refunds',
	owners: 'drawings',
} as const;

/**
 * Where each role's ledger is made at first use: its name and the group (by system key) it sits in. Books set up before
 * CH-COMMON v13 have no Prior-period items group: those ledgers are then made under Indirect expenses (`fallback`), and
 * the statements still read them on the prior-period line by their roles.
 */
export const GOV_CORRECTION_LEDGERS: readonly { role: string; name: string; group: string; fallback?: string }[] = [
	{
		role: 'tax_earlier_years',
		name: 'Tax for earlier years',
		group: 'prior_period_items',
		fallback: 'indirect_expenses',
	},
	{
		role: 'gst_earlier_periods',
		name: 'GST for earlier periods',
		group: 'prior_period_items',
		fallback: 'indirect_expenses',
	},
	{
		role: 'tds_earlier_periods',
		name: 'TDS for earlier periods',
		group: 'prior_period_items',
		fallback: 'indirect_expenses',
	},
	{ role: 'interest_on_taxes', name: 'Interest on taxes', group: 'indirect_expenses' },
	{ role: 'late_fees', name: 'Late fees on returns', group: 'indirect_expenses' },
	{ role: 'penalties', name: 'Penalties and fines', group: 'indirect_expenses' },
	{ role: 'tax_paid_under_protest', name: 'Tax paid under protest', group: 'loans_and_advances' },
	{ role: 'tax_refund_due', name: 'Tax refunds due', group: 'loans_and_advances' },
	{ role: 'tax_demands_payable', name: 'Tax demands payable', group: 'duties_and_taxes' },
	{ role: 'interest_on_tax_refunds', name: 'Interest on tax refunds', group: 'indirect_incomes' },
];

/** CH-COMMON v13's group for corrections of earlier periods, under Indirect expenses (AS 5's prior-period items). */
export const PRIOR_PERIOD_GROUP: ChartTemplateGroup = {
	key: 'prior_period_items',
	name: 'Prior-period items',
	parentKey: 'indirect_expenses',
	nature: 'expense',
	tradingAccount: false,
	roles: ['prior_period_items'],
};

/** CH-COMMON v13's ledgers for the register, each playing its own role; a person may post to them by hand too. */
export const GOV_CORRECTION_CHART_LEDGERS: ChartTemplateLedger[] = GOV_CORRECTION_LEDGERS.map((l) => ({
	key: l.role,
	name: l.name,
	groupKey: l.group,
	handPosting: true,
	roles: [l.role],
	ruleSetCode: null,
	source: '',
}));

const ZERO: GovCorrectionSplit = { taxPaise: 0, interestPaise: 0, lateFeePaise: 0, penaltyPaise: 0 };
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const FORM_NOUN: Record<GovCorrectionForm, string> = {
	gstr1_amendment: 'GSTR-1 amendment',
	drc03: 'DRC-03',
	revised_itr: 'revised income-tax return',
	tds_correction: 'TDS correction statement',
	assessment_order: 'assessment order',
	demand_order: 'demand order',
};
const PART_WORD: Record<GovCorrectionPart, string> = {
	taxPaise: 'Tax',
	interestPaise: 'Interest',
	lateFeePaise: 'Late fee',
	penaltyPaise: 'Penalty',
};
const TAX_WORD: Record<GovCorrectionTax, string> = { gst: 'GST', income_tax: 'Income tax', tds: 'TDS' };
const OUTCOME_WORD: Record<GovCorrectionOutcome, string> = {
	upheld: 'demand upheld',
	won: 'appeal won',
	partly: 'partly upheld',
};

/** The whole of a split. */
export function splitTotal(split: GovCorrectionSplit): number {
	return GOV_CORRECTION_PARTS.reduce((sum, part) => sum + split[part], 0);
}

/** Two splits added part by part. */
export function addSplits(a: GovCorrectionSplit, b: GovCorrectionSplit): GovCorrectionSplit {
	return {
		taxPaise: a.taxPaise + b.taxPaise,
		interestPaise: a.interestPaise + b.interestPaise,
		lateFeePaise: a.lateFeePaise + b.lateFeePaise,
		penaltyPaise: a.penaltyPaise + b.penaltyPaise,
	};
}

/** What is left of `a` after `b`, part by part, never below nought. */
function leftOf(a: GovCorrectionSplit, b: GovCorrectionSplit): GovCorrectionSplit {
	return {
		taxPaise: Math.max(0, a.taxPaise - b.taxPaise),
		interestPaise: Math.max(0, a.interestPaise - b.interestPaise),
		lateFeePaise: Math.max(0, a.lateFeePaise - b.lateFeePaise),
		penaltyPaise: Math.max(0, a.penaltyPaise - b.penaltyPaise),
	};
}

/** Whether any part of `a` is more than the same part of `b`. */
function overAny(a: GovCorrectionSplit, b: GovCorrectionSplit): boolean {
	return GOV_CORRECTION_PARTS.some((part) => a[part] > b[part]);
}

/** A day as a statement writes it: "12 Nov 2026". */
function dayLabel(day: string): string {
	const [year, month, date] = day.split('-');
	return `${Number(date)} ${MONTHS[Number(month) - 1]} ${year}`;
}

/** The period's name: "FY 2023-24", "Q2 2026-27" or "Oct 2025". */
export function periodLabel(period: GovCorrectionPeriod): string {
	if (period.kind === 'year') return `FY ${period.year}`;
	if (period.kind === 'quarter') return `Q${period.quarter} ${period.year}`;
	const [year, month] = period.month.split('-');
	return `${MONTHS[Number(month) - 1]} ${year}`;
}

/** A day `months` months after another's first of the month, less a day: the last day of a span of months. */
function spanEnd(year: number, month: number, months: number): string {
	return new Date(Date.UTC(year, month - 1 + months, 0)).toISOString().slice(0, 10);
}

/**
 * The last day of the period a correction belongs to, the year's boundaries from the company's own year start (owner
 * lock, 12 Dec 2026): a year, a quarter of it, or a month.
 */
export function periodEnd(period: GovCorrectionPeriod, startMonth: number): string {
	if (period.kind === 'month') {
		const [year, month] = period.month.split('-').map(Number) as [number, number];
		return spanEnd(year, month, 1);
	}
	const year = Number(period.year.slice(0, 4));
	return spanEnd(year, startMonth, period.kind === 'year' ? 12 : 3 * period.quarter);
}

/** What the list's Belongs to reads: the period, and the return when there is one ("Oct 2025 · GSTR-1"). */
export function belongsToLabel(correction: Pick<GovCorrection, 'period' | 'returnType'>): string {
	const period = periodLabel(correction.period);
	return correction.returnType ? `${period} · ${correction.returnType}` : period;
}

/** The payments of a kind, made against the demand (before the decision) or against the decision. */
function paid(
	correction: Pick<GovCorrection, 'payments'>,
	kind: GovCorrectionPaymentKind,
	against: 'demand' | 'decision',
	day?: string,
): GovCorrectionSplit {
	return correction.payments
		.filter((p) => p.kind === kind && p.against === against && (!day || p.paidOn <= day))
		.reduce((sum, p) => addSplits(sum, p.split), ZERO);
}

/** What the decision keeps, part by part: the whole disputed amount when upheld, nothing when won, as given when partly. */
export function upheldSplit(
	outcome: GovCorrectionOutcome,
	disputable: GovCorrectionSplit,
	given: GovCorrectionSplit,
): GovCorrectionSplit {
	if (outcome === 'upheld') return disputable;
	if (outcome === 'won') return ZERO;
	return given;
}

/**
 * Where a correction stands in figures: the demand, what was paid towards it and under protest, what is still disputed
 * (the contingent liability while the appeal runs), what is left to pay outside an appeal, and after the decision what
 * is still to pay and still to come back.
 */
export function correctionFigures(correction: GovCorrection): GovCorrectionFigures {
	const settled = paid(correction, 'settle', 'demand');
	const protest = paid(correction, 'protest', 'demand');
	const open = leftOf(leftOf(correction.demand, settled), protest);
	const decision = correction.decision;
	const appealing = !decision && correction.status === 'under_appeal';
	const upheld = decision ? splitTotal(decision.upheld) : 0;
	const held = splitTotal(protest);
	return {
		demand: correction.demand,
		settled,
		protest,
		disputed: appealing ? open : ZERO,
		leftPaise: !decision && !appealing && correction.status !== 'closed' ? splitTotal(open) : 0,
		payablePaise: decision ? Math.max(0, upheld - held - splitTotal(paid(correction, 'settle', 'decision'))) : 0,
		refundDuePaise: decision ? Math.max(0, held - upheld - splitTotal(paid(correction, 'refund', 'decision'))) : 0,
	};
}

/**
 * E10: the contingent liability on a day: the demand still disputed and not paid, from the day the appeal was filed
 * until the day of its decision. A correction no longer under appeal without a decision (the appeal withdrawn) holds none.
 */
export function disputedAsAt(correction: GovCorrection, day: string): number {
	if (!correction.appeal || correction.appeal.filedOn > day) return 0;
	if (correction.decision ? correction.decision.decidedOn <= day : correction.status !== 'under_appeal') return 0;
	const settled = paid(correction, 'settle', 'demand', day);
	const protest = paid(correction, 'protest', 'demand', day);
	return splitTotal(leftOf(leftOf(correction.demand, settled), protest));
}

/** E10: a balance sheet's contingent liabilities note: one row per demand under appeal on its day, largest first. */
export function contingentRows(
	corrections: readonly GovCorrection[],
	day: string,
	locationIds: ReadonlySet<string> | null,
): { label: string; paise: number }[] {
	return corrections
		.filter((c) => !locationIds || locationIds.has(c.locationId))
		.map((c) => ({ c, paise: disputedAsAt(c, day) }))
		.filter(({ paise }) => paise > 0)
		.sort((a, b) => b.paise - a.paise || a.c.number.localeCompare(b.c.number))
		.map(({ c, paise }) => ({
			label: `${c.number} · ${TAX_WORD[c.tax]}, ${periodLabel(c.period)}: ${FORM_NOUN[c.form]}${
				c.order ? ` of ${dayLabel(c.order.date)}` : ''
			}, under appeal`,
			paise,
		}));
}

/**
 * E9: the prior-period items note: what the register posted to the line's ledgers in the period, one row per correction
 * ("FY 2023-24 · GC/26-27/0001"), debit positive, in number order.
 */
export function priorPeriodRows(
	corrections: readonly GovCorrection[],
	ledgerIds: ReadonlySet<string>,
	period: { from: string; to: string },
	locationIds: ReadonlySet<string> | null,
): { label: string; paise: number }[] {
	const inPeriod = (day: string) => day >= period.from && day <= period.to;
	return [...corrections]
		.sort((a, b) => a.number.localeCompare(b.number))
		.map((c) => {
			const entries = [
				...c.payments.map((p) => ({ day: p.paidOn, lines: p.lines })),
				...(c.decision ? [{ day: c.decision.decidedOn, lines: c.decision.lines }] : []),
			];
			const paise = entries
				.filter((entry) => inPeriod(entry.day))
				.flatMap((entry) => entry.lines)
				.filter((line) => ledgerIds.has(line.ledgerId) && (!locationIds || locationIds.has(line.locationId)))
				.reduce((sum, line) => sum + line.debitPaise - line.creditPaise, 0);
			return { label: `${belongsToLabel(c)} · ${c.number}`, paise };
		})
		.filter((row) => row.paise !== 0);
}

/** The role a part posts to: a proprietor's income tax and what comes with it are the owner's (drawings). */
export function partRole(
	tax: GovCorrectionTax,
	part: GovCorrectionPart,
	effects: Pick<KindEffects, 'incomeTaxIsOwners'>,
) {
	if (tax === 'income_tax' && effects.incomeTaxIsOwners) return GOV_CORRECTION_ROLES.owners;
	return part === 'taxPaise' ? GOV_CORRECTION_ROLES.tax[tax] : GOV_CORRECTION_ROLES[part];
}

/** One line a step posts: to a role, or to the bank ledger by id; the caller adds the location. */
export interface GovCorrectionPostingLine {
	ledger: { role: string } | { id: string };
	debitPaise: number;
	creditPaise: number;
	narration: string;
}

const debit = (ledger: GovCorrectionPostingLine['ledger'], paise: number, narration: string) => ({
	ledger,
	debitPaise: paise,
	creditPaise: 0,
	narration,
});
const credit = (ledger: GovCorrectionPostingLine['ledger'], paise: number, narration: string) => ({
	ledger,
	debitPaise: 0,
	creditPaise: paise,
	narration,
});

type Named = Pick<GovCorrection, 'number' | 'form' | 'period' | 'tax' | 'order'>;

/** The narration of a step's entry, naming the period it belongs to and the correction's number. */
export function correctionNarration(
	correction: Named,
	step: { kind: GovCorrectionPaymentKind; against: 'demand' | 'decision' } | { decision: GovCorrectionOutcome },
): string {
	const period = periodLabel(correction.period);
	const noun = FORM_NOUN[correction.form];
	const what = GOV_CORRECTION_ORDER_FORMS.has(correction.form)
		? `the ${period} ${noun}`
		: `the ${noun} for ${period}`;
	if ('decision' in step) return `Appeal decided, ${OUTCOME_WORD[step.decision]}: ${what} (${correction.number})`;
	if (step.kind === 'protest') return `Paid under protest against ${what} (${correction.number})`;
	if (step.kind === 'refund') return `Refund of the amount paid under protest against ${what} (${correction.number})`;
	if (step.against === 'decision') return `Paid what the appeal decided on ${what} (${correction.number})`;
	return GOV_CORRECTION_ORDER_FORMS.has(correction.form)
		? `Paid against ${what} (${correction.number})`
		: `Paid with ${what} (${correction.number})`;
}

/** A part's line narration: "Tax for FY 2023-24 · GC/26-27/0001". */
function partNarration(correction: Named, part: GovCorrectionPart): string {
	return `${PART_WORD[part]} for ${periodLabel(correction.period)} · ${correction.number}`;
}

/**
 * Add a payment's entry (E7): paying the demand puts each part on its own ledger; paying under protest puts the whole
 * on Tax paid under protest; paying what the decision left takes it off Tax demands payable; a refund takes it off Tax
 * refunds due, with any interest as income. The bank is the other side.
 */
export function paymentPosting(
	correction: Named,
	payment: Pick<GovCorrectionPaymentWrite, 'kind' | 'challan'> & {
		split: GovCorrectionSplit;
		refundInterestPaise: number;
		against: 'demand' | 'decision';
		bankLedgerId: string;
	},
	effects: Pick<KindEffects, 'incomeTaxIsOwners'>,
): GovCorrectionPostingLine[] {
	const bank = { id: payment.bankLedgerId };
	const total = splitTotal(payment.split);
	const period = periodLabel(correction.period);
	const challan = `Challan ${payment.challan} · ${correction.number}`;
	if (payment.kind === 'refund') {
		const interest = payment.refundInterestPaise;
		const interestRole =
			correction.tax === 'income_tax' && effects.incomeTaxIsOwners
				? GOV_CORRECTION_ROLES.owners
				: GOV_CORRECTION_ROLES.refundInterest;
		return [
			debit(bank, total + interest, `Refund ${payment.challan} · ${correction.number}`),
			...(total
				? [
						credit(
							{ role: GOV_CORRECTION_ROLES.refundDue },
							total,
							`Refund for ${period} · ${correction.number}`,
						),
					]
				: []),
			...(interest
				? [
						credit(
							{ role: interestRole },
							interest,
							`Interest on the refund for ${period} · ${correction.number}`,
						),
					]
				: []),
		];
	}
	if (payment.kind === 'protest')
		return [
			debit({ role: GOV_CORRECTION_ROLES.protest }, total, `Under protest for ${period} · ${correction.number}`),
			credit(bank, total, challan),
		];
	if (payment.against === 'decision')
		return [
			debit({ role: GOV_CORRECTION_ROLES.payable }, total, `Demand for ${period} · ${correction.number}`),
			credit(bank, total, challan),
		];
	return [
		...GOV_CORRECTION_PARTS.filter((part) => payment.split[part] > 0).map((part) =>
			debit(
				{ role: partRole(correction.tax, part, effects) },
				payment.split[part],
				partNarration(correction, part),
			),
		),
		credit(bank, total, challan),
	];
}

/**
 * Record the decision's entry (E10): what the decision keeps goes to each part's own ledger, the amount paid under
 * protest is used first, and the difference is either still to pay (Tax demands payable) or to come back (Tax refunds
 * due). Nothing kept and nothing paid: no entry.
 */
export function decisionPosting(
	correction: Named,
	upheld: GovCorrectionSplit,
	protest: GovCorrectionSplit,
	effects: Pick<KindEffects, 'incomeTaxIsOwners'>,
): GovCorrectionPostingLine[] {
	const kept = splitTotal(upheld);
	const held = splitTotal(protest);
	const period = periodLabel(correction.period);
	const lines: GovCorrectionPostingLine[] = GOV_CORRECTION_PARTS.filter((part) => upheld[part] > 0).map((part) =>
		debit({ role: partRole(correction.tax, part, effects) }, upheld[part], partNarration(correction, part)),
	);
	if (held)
		lines.push(
			credit(
				{ role: GOV_CORRECTION_ROLES.protest },
				held,
				`Under protest used for ${period} · ${correction.number}`,
			),
		);
	if (kept > held)
		lines.push(
			credit(
				{ role: GOV_CORRECTION_ROLES.payable },
				kept - held,
				`Still to pay for ${period} · ${correction.number}`,
			),
		);
	if (held > kept)
		lines.push(
			debit(
				{ role: GOV_CORRECTION_ROLES.refundDue },
				held - kept,
				`To come back for ${period} · ${correction.number}`,
			),
		);
	return lines;
}

/** Why a correction can't be recorded or changed as written (the first refusal leads). */
export function correctionProblems(
	write: Omit<GovCorrectionWriteParsed, 'version'>,
	today: string,
	before: GovCorrection | null = null,
): string[] {
	const problems: string[] = [];
	const formTax = GOV_CORRECTION_FORM_TAX[write.form];
	const isOrder = GOV_CORRECTION_ORDER_FORMS.has(write.form);
	if (formTax && formTax !== write.tax) problems.push('gc_form_tax');
	if (isOrder && !write.order) problems.push('gc_order_needed');
	if (write.order && write.order.date > today) problems.push('gc_order_in_future');
	if (!splitTotal(write.demand)) problems.push('gc_demand_empty');
	if (write.status === 'under_appeal') {
		if (!isOrder) problems.push('gc_appeal_needs_order');
		if (!write.appeal) problems.push('gc_appeal_needed');
	}
	if (write.appeal && write.appeal.filedOn > today) problems.push('gc_appeal_in_future');
	if (write.appeal && write.order && write.appeal.filedOn < write.order.date) problems.push('gc_appeal_before_order');
	if (!before) return problems;
	const figures = correctionFigures(before);
	if (before.decision) problems.push('gc_decided');
	if (before.payments.length && write.locationId !== before.locationId) problems.push('gc_location_posted');
	if (before.payments.length && write.tax !== before.tax) problems.push('gc_tax_posted');
	if (overAny(addSplits(figures.settled, figures.protest), write.demand)) problems.push('gc_demand_below_paid');
	const held = splitTotal(figures.protest) > 0;
	if (held && before.status === 'under_appeal' && write.status !== 'under_appeal')
		problems.push('gc_appeal_protest_held');
	return problems;
}

/** The status a correction reads once a payment or decision is in: paid when the demand is met, closed when settled. */
export function statusAfter(correction: GovCorrection): GovCorrectionStatus {
	const figures = correctionFigures(correction);
	if (correction.decision) return figures.payablePaise || figures.refundDuePaise ? 'open' : 'closed';
	if (correction.status === 'under_appeal' || correction.status === 'closed') return correction.status;
	return figures.leftPaise ? correction.status : 'paid';
}

/** Why a payment can't be added. */
export function paymentProblems(
	correction: GovCorrection,
	write: Pick<GovCorrectionPaymentWrite, 'kind' | 'paidOn'> & {
		split: GovCorrectionSplit;
		refundInterestPaise: number;
	},
	today: string,
): string[] {
	const problems: string[] = [];
	const figures = correctionFigures(correction);
	const total = splitTotal(write.split);
	if (correction.status === 'closed') problems.push('gc_closed');
	if (write.paidOn > today) problems.push('gc_paid_in_future');
	if (!total && !(write.kind === 'refund' && write.refundInterestPaise)) problems.push('gc_payment_empty');
	if (correction.decision && write.paidOn < correction.decision.decidedOn) problems.push('gc_paid_before_decision');
	const unpaid = leftOf(leftOf(correction.demand, figures.settled), figures.protest);
	if (write.kind === 'protest') {
		if (correction.decision || correction.status !== 'under_appeal') problems.push('gc_protest_needs_appeal');
		if (overAny(write.split, unpaid)) problems.push('gc_over_demand');
	}
	if (write.kind === 'settle') {
		if (correction.decision && total > figures.payablePaise) problems.push('gc_over_payable');
		if (!correction.decision && overAny(write.split, unpaid)) problems.push('gc_over_demand');
	}
	if (write.kind === 'refund') {
		if (!correction.decision || !figures.refundDuePaise) problems.push('gc_no_refund_due');
		if (total > figures.refundDuePaise) problems.push('gc_over_refund');
	}
	return problems;
}

/** What may be disputed: the demand less what was paid towards it outside the protest. */
export function disputable(correction: GovCorrection): GovCorrectionSplit {
	return leftOf(correction.demand, correctionFigures(correction).settled);
}

/** Why a decision can't be recorded. */
export function decisionProblems(
	correction: GovCorrection,
	write: Pick<GovCorrectionDecisionWrite, 'outcome' | 'decidedOn'> & { upheld: GovCorrectionSplit },
	today: string,
): string[] {
	const problems: string[] = [];
	if (correction.decision || correction.status !== 'under_appeal') problems.push('gc_not_under_appeal');
	if (write.decidedOn > today) problems.push('gc_decided_in_future');
	if (correction.appeal && write.decidedOn < correction.appeal.filedOn) problems.push('gc_decided_before_appeal');
	if (write.outcome === 'partly' && overAny(write.upheld, disputable(correction)))
		problems.push('gc_upheld_over_demand');
	return problems;
}
