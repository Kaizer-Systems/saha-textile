import type {
	PayrollRun,
	RemittanceRecord,
	TaxRuleEntry,
	TdsChallan,
	TdsChoice,
	TdsDeduction,
	TdsPayableRow,
	TdsQuote,
} from '@saha-textile/contracts';

import { incomeTaxDeducted } from '../payroll/payslip-edits';
import { roundMoney } from '../pricing/money';
import { incomeTaxYearOf } from '../templates/law-values';
import { entriesInForce } from '../templates/rule-lookup';

/**
 * Brief 26 B2, B3: TDS on payments to suppliers. The sections come from the TDS sections rule set (RS-TDS) in force;
 * two limits of one section (194C's ₹30,000 a payment and ₹1,00,000 a year) are two entries, offered as one choice.
 * TDS is worked on the bill before GST and rounded to the rupee; without the payee's PAN the rate is at least 20%
 * (206AA; 5% for purchases of goods under 194Q).
 */

type Entry = Pick<TaxRuleEntry, 'key' | 'name' | 'code' | 'ratePercent' | 'limitINR' | 'limitPer'> &
	Partial<Pick<TaxRuleEntry, 'tds'>>;

/** What a section's choice reads besides its own entries (owner lock: every figure from the rule data). */
export interface ChoiceFacts {
	/** The no-PAN rate in force (RS-TDS's higher-rate entry, 206AA); null when no rule gives one. */
	noPanRatePercent: number | null;
	/** MC-01: the company's duty under an entry this year, by its key (the deductor test). */
	dutyOf?: (key: string) => { liable: boolean; basis: string } | undefined;
}

/**
 * The sections a payment can deduct under, two entries of one section (194C's payment and year limits) as one choice.
 * Whether only the excess over the year's limit is taxed (194Q), the no-PAN rate and when it is deducted come from each
 * entry's TDS terms, never from its key.
 */
export function tdsChoices(entries: readonly Entry[], facts: ChoiceFacts = { noPanRatePercent: null }): TdsChoice[] {
	const byName = new Map<string, TdsChoice>();
	for (const entry of entries) {
		const id = `${entry.name}|${entry.code}`;
		const duty = facts.dutyOf?.(entry.key);
		const choice = byName.get(id) ?? {
			key: entry.key,
			name: entry.name,
			code: entry.code,
			ratePercent: entry.ratePercent,
			limits: [],
			onExcess: entry.tds?.onExcess ?? false,
			noPanRatePercent: entry.tds?.noPanRatePercent ?? facts.noPanRatePercent,
			deductAt: entry.tds?.deductAt ?? 'payment_or_credit',
			...(duty ? { duty } : {}),
		};
		if (entry.limitINR !== null && entry.limitPer)
			choice.limits.push({ per: entry.limitPer, limitINR: entry.limitINR });
		byName.set(id, choice);
	}
	return [...byName.values()];
}

/** The choice an entry key belongs to. */
export function tdsChoiceFor(
	entries: readonly Entry[],
	key: string,
	facts: ChoiceFacts = { noPanRatePercent: null },
): TdsChoice | null {
	const choices = tdsChoices(entries, facts);
	const byKey = new Map(
		entries.flatMap((e) =>
			choices.filter((c) => c.name === e.name && c.code === e.code).map((c) => [e.key, c] as const),
		),
	);
	return byKey.get(key) ?? null;
}

/**
 * V-06 / MC-01 (audit, 12 Dec 2026): whether TDS under a rule entry is deposited under the deductor's TAN. 194M, 194-IB
 * and 194-IA are paid by PAN on a challan-cum-statement (Forms 26QD, 26QC, 26QB) and need none; an entry without TDS
 * terms (an older rule set) needs one.
 */
export function tdsNeedsTan(entry: Pick<TaxRuleEntry, 'tds'> | null | undefined): boolean {
	return entry?.tds?.tanNeeded ?? true;
}

/** The payee's PAN: their own, else the one inside their GSTIN; empty when neither is known. */
export function panOf(party: { pan?: string | null; gstin?: string | null }): string {
	return party.pan || (party.gstin ? party.gstin.slice(2, 12) : '');
}

/**
 * Whether TDS applies to this payment, at what rate and on what. Without the payee's PAN the rate is at least the
 * choice's no-PAN rate (206AA, or the section's own). A section deducted once a year (194-IB, `year_or_tenancy_end`)
 * takes nothing until the income-tax year's last month or the tenancy's last payment (`finalPayment`), then the year's
 * rent at its rate, never more than that payment (MC-01).
 */
export function tdsQuote(
	choice: TdsChoice,
	input: {
		baseINR: number;
		noPan: boolean;
		paidThisYearINR: number;
		paidThisMonthINR: number;
		finalPayment?: boolean;
	},
): Omit<TdsQuote, 'paidThisYearINR' | 'paidThisMonthINR'> {
	const counted = {
		payment: input.baseINR,
		month: input.paidThisMonthINR + input.baseINR,
		year: input.paidThisYearINR + input.baseINR,
	};
	const crossed = choice.limits.find((l) => counted[l.per] > l.limitINR)?.per ?? null;
	const floor = choice.noPanRatePercent ?? null;
	const ratePercent = input.noPan && floor !== null ? Math.max(choice.ratePercent, floor) : choice.ratePercent;
	const once = choice.deductAt === 'year_or_tenancy_end';
	if (once && !input.finalPayment)
		return { applies: false, crossed, ratePercent, taxedINR: 0, amountINR: 0, noPan: input.noPan, deferred: true };
	const applies = !choice.limits.length || crossed !== null;
	const year = choice.limits.find((l) => l.per === 'year');
	let taxedINR = applies ? input.baseINR : 0;
	if (applies && choice.onExcess && year) taxedINR = Math.min(input.baseINR, counted.year - year.limitINR);
	if (applies && once) taxedINR = counted.year;
	const amountINR = Math.round((taxedINR * ratePercent) / 100);
	return {
		applies,
		crossed,
		ratePercent,
		taxedINR,
		amountINR: once ? Math.min(amountINR, input.baseINR) : amountINR,
		noPan: input.noPan,
	};
}

/**
 * What a payment counts for against a section's limits: its share of its paper before GST, to the paisa, since TDS is
 * worked on the value before GST. Money with no paper behind it yet (an advance) counts whole.
 */
export function beforeGst(paidINR: number, paper: { taxableINR: number; totalINR: number } | null): number {
	if (!paper || paper.totalINR <= 0) return paidINR;
	return roundMoney((paidINR * Math.min(paper.taxableINR, paper.totalINR)) / paper.totalINR);
}

/**
 * Audit A-69: what a person paying is told when a payment crosses the year's limit: the year's earlier payments that
 * carried no TDS under the section, and the TDS on them and this payment together. Null when there are none, when the
 * payment crosses no yearly limit, or where only the part above the limit is taxed.
 */
export function earlierUntaxed(
	choice: Pick<TdsChoice, 'limits' | 'onExcess' | 'deductAt'>,
	quote: { applies: boolean; ratePercent: number },
	input: { baseINR: number; paidThisYearINR: number; taxedThisYearINR: number },
): { amountINR: number; wholeINR: number; wholeTdsINR: number } | null {
	const year = choice.limits.find((limit) => limit.per === 'year');
	if (!year || !quote.applies || choice.onExcess || choice.deductAt === 'year_or_tenancy_end') return null;
	if (input.paidThisYearINR + input.baseINR <= year.limitINR) return null;
	const amountINR = roundMoney(Math.max(0, input.paidThisYearINR - input.taxedThisYearINR));
	if (!amountINR) return null;
	const wholeINR = roundMoney(amountINR + input.baseINR);
	return { amountINR, wholeINR, wholeTdsINR: Math.round((wholeINR * quote.ratePercent) / 100) };
}

/**
 * The first day of income tax's year a day falls in, from which a section's yearly limit is counted: the year is the
 * law years rule set's (RS-YEARS `income_tax_year_start`, read by the day itself), never a month written here. Null
 * when no entry is in force on the day.
 */
export function financialYearStart(day: string, years: readonly TaxRuleEntry[]): string | null {
	return incomeTaxYearOf(years, day)?.from ?? null;
}

/** The twelve months of a law year, in order, from its first day (`incomeTaxYearOf`'s answer). */
export function monthsOfYear(year: { from: string }): string[] {
	const [y, m] = year.from.split('-').map(Number) as [number, number];
	return Array.from({ length: 12 }, (_, i) => new Date(Date.UTC(y, m - 1 + i, 1)).toISOString().slice(0, 7));
}

/**
 * The section salary TDS of a month goes under: the code of the TDS sections rule set's `salary` entry (RS-TDS) in
 * force on the month's first day, the day a run's salary TDS is dated. Null when no such entry is installed: the caller
 * refuses rather than name a section itself.
 */
export function salaryTdsCode(entries: readonly TaxRuleEntry[], month: string): string | null {
	const entry = entriesInForce(entries, `${month}-01`).find((each) => each.tds?.effect === 'salary');
	return entry ? entry.code : null;
}

/**
 * REQUEST-37: each posted payroll run's TDS as one deduction of its month, so TDS payable lists salary TDS beside the
 * payments' and its challan is recorded the same way (a draft or merely approved run has posted nothing yet). The
 * section each month goes under is the caller's (`salaryTdsCode` on the rule set it has installed).
 */
export function salaryTdsDeductions(
	runs: readonly Pick<PayrollRun, 'month' | 'status' | 'rows'>[],
	codeOf: (month: string) => string,
): Pick<TdsDeduction, 'date' | 'code' | 'amountINR' | 'reversed'>[] {
	return runs
		.filter((run) => run.status === 'posted' || run.status === 'paid')
		.map((run) => ({
			date: `${run.month}-01`,
			// The tax the run took: each TDS line and each tax adjustment added to a payslip (both are on TDS payable).
			amountINR: run.rows.reduce((sum, row) => sum + incomeTaxDeducted(row), 0) / 100,
			reversed: false,
		}))
		.filter((deduction) => deduction.amountINR > 0)
		.map((deduction) => ({ ...deduction, code: codeOf(deduction.date.slice(0, 7)) }));
}

/**
 * A challan identification number as it is compared: its letters and digits in capitals, so the same challan typed
 * with spaces, dashes or small letters is the same challan. A challan stands once for its month, section and this key.
 */
export function challanCinKey(cin: string): string {
	return cin.toUpperCase().replace(/[^A-Z0-9]/g, '');
}

/**
 * What a month and section still owe, in paise: the TDS deducted (reversed deductions left out) less the challans that
 * stand (undone ones left out). A challan is never recorded for more than this.
 */
export function tdsOwedPaise(
	deductions: readonly Pick<TdsDeduction, 'date' | 'code' | 'amountINR' | 'reversed'>[],
	challans: readonly Pick<TdsChallan, 'month' | 'code' | 'amountINR' | 'undone'>[],
	month: string,
	code: string,
): number {
	const paise = (inr: number) => Math.round(inr * 100);
	const deducted = deductions
		.filter((d) => !d.reversed && d.code === code && d.date.slice(0, 7) === month)
		.reduce((sum, d) => sum + paise(d.amountINR), 0);
	const paid = challans
		.filter((c) => !c.undone && c.code === code && c.month === month)
		.reduce((sum, c) => sum + paise(c.amountINR), 0);
	return deducted - paid;
}

/**
 * B3: each month and section's TDS, what is due, and the challans that paid it, newest first. The due day is the TDS
 * due-date rules' for the month (`tdsDueOn` of RS-TDS-DUE), never a date written here.
 */
export function tdsPayableRows(
	deductions: readonly Pick<TdsDeduction, 'date' | 'code' | 'amountINR' | 'reversed'>[],
	challans: readonly (Pick<TdsChallan, 'month' | 'code' | 'cin' | 'paidOn' | 'amountINR'> & { id?: string })[],
	dueOn: (month: string) => string,
): TdsPayableRow[] {
	const rows = new Map<string, TdsPayableRow>();
	const row = (month: string, code: string) => {
		const key = `${month}|${code}`;
		const found = rows.get(key) ?? {
			month,
			code,
			deductedINR: 0,
			dueOn: dueOn(month),
			paidINR: 0,
			challans: [],
		};
		rows.set(key, found);
		return found;
	};
	for (const d of deductions.filter((x) => !x.reversed)) row(d.date.slice(0, 7), d.code).deductedINR += d.amountINR;
	for (const c of challans) {
		const r = row(c.month, c.code);
		r.paidINR += c.amountINR;
		r.challans.push({ id: c.id ?? null, cin: c.cin, paidOn: c.paidOn, amountINR: c.amountINR });
	}
	return [...rows.values()].sort((a, b) => b.month.localeCompare(a.month) || a.code.localeCompare(b.code));
}

/**
 * B3: a challan pays TDS payable from the bank. Interest paid on it for paying late (F-19 / V-06, audit 12 Dec 2026) is
 * an expense on its own ledger, paid from the same bank.
 */
export function tdsChallanPosting(
	amountINR: number,
	paidFrom: { id: string },
	interest: { id: string; paise: number } | null = null,
): { ledger: { role: string } | { id: string }; debitPaise?: number; creditPaise?: number }[] {
	const paise = Math.round(amountINR * 100);
	return [
		{ ledger: { role: 'tds_payable' }, debitPaise: paise },
		...(interest ? [{ ledger: { id: interest.id }, debitPaise: interest.paise }] : []),
		{ ledger: paidFrom, creditPaise: paise + (interest?.paise ?? 0) },
	];
}

/**
 * Audit 2, C-12: which challan pays each deduction of a month and section, for the 26Q's challan column. The standing
 * challans pay the deductions oldest first, the first paid challan first; a deduction already tied keeps its challan, a
 * reversed one frees what it held, and one the money left over cannot cover in full waits, with those after it, for the
 * next challan. A deduction paid from the last of one challan and the first of the next is named by the one that
 * completed it. Worked out again whenever a challan or a deduction of the month and section changes.
 */
export function challanTies(
	deductions: readonly Pick<TdsDeduction, 'id' | 'date' | 'code' | 'amountINR' | 'reversed' | 'challanId'>[],
	challans: readonly Pick<TdsChallan, 'id' | 'month' | 'code' | 'amountINR' | 'paidOn' | 'undone'>[],
	month: string,
	code: string,
): { deductionId: string; challanId: string }[] {
	const ofMonth = deductions.filter((d) => d.date.slice(0, 7) === month && d.code === code && !d.reversed);
	const paise = (inr: number) => Math.round(inr * 100);
	const paying = challans
		.filter((c) => c.month === month && c.code === code && !c.undone)
		.sort((a, b) => a.paidOn.localeCompare(b.paidOn));
	const left = paying.map(
		(c) =>
			paise(c.amountINR) -
			ofMonth.filter((d) => d.challanId === c.id).reduce((sum, d) => sum + paise(d.amountINR), 0),
	);
	// A challan named by more than it paid completed a deduction the ones before it began: those are spent, and what
	// they had left went into it.
	left.forEach((amount, i) => {
		if (amount >= 0) return;
		left[i] = left.slice(0, i + 1).reduce((sum, one) => sum + one, 0);
		left.fill(0, 0, i);
	});
	const ties: { deductionId: string; challanId: string }[] = [];
	let free = left.reduce((sum, amount) => sum + amount, 0);
	let at = 0;
	for (const d of [...ofMonth].filter((x) => !x.challanId).sort((a, b) => a.date.localeCompare(b.date))) {
		let need = paise(d.amountINR);
		if (need > free) break;
		free -= need;
		while (need > (left[at] as number)) {
			need -= left[at] as number;
			left[at] = 0;
			at += 1;
		}
		left[at] = (left[at] as number) - need;
		ties.push({ deductionId: d.id, challanId: (paying[at] as { id: string }).id });
	}
	return ties;
}

/**
 * Audit fix F-12 (12 Dec 2026): money paid to a supplier abroad keeps its answer to the remittance rules (s.195 with
 * rule 37BB): Form 15CA's acknowledgement, the CA's 15CB certificate, or that neither was needed (an exempt purpose, a
 * card payment). Which one applies is the CA's answer to D12.8; that one is recorded is not a choice.
 */
export function remittanceAnswered(record: RemittanceRecord | null | undefined): boolean {
	return !!record && (record.notNeeded || !!record.form15caAck?.trim() || !!record.form15cbMediaId);
}
