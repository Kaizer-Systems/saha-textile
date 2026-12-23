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

import { financialYearMonths, financialYearOf } from '../payroll/income-tax';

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
 * The first day of the financial year a day falls in (its first month as `financialYearMonths` reads the year): from it
 * a section's yearly limit is counted.
 */
export function financialYearStart(day: string): string {
	return `${financialYearMonths(financialYearOf(day.slice(0, 7)))[0] as string}-01`;
}

/** Salary TDS's section: 392 of the Income-tax Act 2025 from April 2026, 192 of the 1961 Act before it. */
export function salaryTdsCode(month: string): string {
	return month >= '2026-04' ? '392' : '192';
}

/**
 * REQUEST-37: each posted payroll run's TDS as one deduction of its month, so TDS payable lists salary TDS beside the
 * payments' and its challan is recorded the same way (a draft or merely approved run has posted nothing yet).
 */
export function salaryTdsDeductions(
	runs: readonly Pick<PayrollRun, 'month' | 'status' | 'rows'>[],
): Pick<TdsDeduction, 'date' | 'code' | 'amountINR' | 'reversed'>[] {
	return runs
		.filter((run) => run.status === 'posted' || run.status === 'paid')
		.map((run) => ({
			date: `${run.month}-01`,
			code: salaryTdsCode(run.month),
			amountINR: run.rows.reduce((sum, row) => sum + row.tdsPaise, 0) / 100,
			reversed: false,
		}))
		.filter((deduction) => deduction.amountINR > 0);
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
 * Audit 2, C-12 (12 Dec 2026): the deductions a challan pays, for the 26Q's challan column. The month's challans of
 * the section (this one too) pay its deductions oldest first; a deduction already tied keeps its challan, a reversed
 * one frees what it held, and a deduction the money left over cannot cover in full waits for the next challan.
 */
export function deductionsToTie(
	deductions: readonly Pick<TdsDeduction, 'id' | 'date' | 'code' | 'amountINR' | 'reversed' | 'challanId'>[],
	challans: readonly Pick<TdsChallan, 'month' | 'code' | 'amountINR'>[],
	month: string,
	code: string,
): string[] {
	const ofMonth = deductions.filter((d) => d.date.slice(0, 7) === month && d.code === code && !d.reversed);
	const paise = (inr: number) => Math.round(inr * 100);
	const paid = challans
		.filter((c) => c.month === month && c.code === code)
		.reduce((sum, c) => sum + paise(c.amountINR), 0);
	let free = paid - ofMonth.filter((d) => d.challanId).reduce((sum, d) => sum + paise(d.amountINR), 0);
	const tie: string[] = [];
	for (const d of ofMonth.filter((x) => !x.challanId)) {
		if (paise(d.amountINR) > free) break;
		free -= paise(d.amountINR);
		tie.push(d.id);
	}
	return tie;
}

/**
 * Audit fix F-12 (12 Dec 2026): money paid to a supplier abroad keeps its answer to the remittance rules (s.195 with
 * rule 37BB): Form 15CA's acknowledgement, the CA's 15CB certificate, or that neither was needed (an exempt purpose, a
 * card payment). Which one applies is the CA's answer to D12.8; that one is recorded is not a choice.
 */
export function remittanceAnswered(record: RemittanceRecord | null | undefined): boolean {
	return !!record && (record.notNeeded || !!record.form15caAck?.trim() || !!record.form15cbMediaId);
}
