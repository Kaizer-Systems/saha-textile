import type {
	PayrollRun,
	TaxRuleEntry,
	TdsChallan,
	TdsChoice,
	TdsDeduction,
	TdsPayableRow,
	TdsQuote,
} from '@saha-textile/contracts';

/**
 * Brief 26 B2, B3: TDS on payments to suppliers. The sections come from the TDS sections rule set (RS-TDS) in force;
 * two limits of one section (194C's ₹30,000 a payment and ₹1,00,000 a year) are two entries, offered as one choice.
 * TDS is worked on the bill before GST and rounded to the rupee; without the payee's PAN the rate is at least 20%
 * (206AA; 5% for purchases of goods under 194Q).
 */

type Entry = Pick<TaxRuleEntry, 'key' | 'name' | 'code' | 'ratePercent' | 'limitINR' | 'limitPer'>;

/** Purchases of goods (194Q) are taxed only on the year's purchases above the limit. */
const ON_EXCESS = 'purchase_of_goods';

export function tdsChoices(entries: readonly Entry[]): TdsChoice[] {
	const byName = new Map<string, TdsChoice>();
	for (const entry of entries) {
		const id = `${entry.name}|${entry.code}`;
		const choice = byName.get(id) ?? {
			key: entry.key,
			name: entry.name,
			code: entry.code,
			ratePercent: entry.ratePercent,
			limits: [],
			onExcess: entry.key.startsWith(ON_EXCESS),
		};
		if (entry.limitINR !== null && entry.limitPer)
			choice.limits.push({ per: entry.limitPer, limitINR: entry.limitINR });
		byName.set(id, choice);
	}
	return [...byName.values()];
}

/** The choice an entry key belongs to. */
export function tdsChoiceFor(entries: readonly Entry[], key: string): TdsChoice | null {
	const choices = tdsChoices(entries);
	const byKey = new Map(
		entries.flatMap((e) =>
			choices.filter((c) => c.name === e.name && c.code === e.code).map((c) => [e.key, c] as const),
		),
	);
	return byKey.get(key) ?? null;
}

/** The payee's PAN: their own, else the one inside their GSTIN; empty when neither is known. */
export function panOf(party: { pan?: string | null; gstin?: string | null }): string {
	return party.pan || (party.gstin ? party.gstin.slice(2, 12) : '');
}

/** Whether TDS applies to this payment, at what rate and on what. */
export function tdsQuote(
	choice: TdsChoice,
	input: { baseINR: number; noPan: boolean; paidThisYearINR: number; paidThisMonthINR: number },
): Omit<TdsQuote, 'paidThisYearINR' | 'paidThisMonthINR'> {
	const counted = {
		payment: input.baseINR,
		month: input.paidThisMonthINR + input.baseINR,
		year: input.paidThisYearINR + input.baseINR,
	};
	const crossed = choice.limits.find((l) => counted[l.per] > l.limitINR)?.per ?? null;
	const applies = !choice.limits.length || crossed !== null;
	const floor = choice.onExcess ? 5 : 20;
	const ratePercent = input.noPan ? Math.max(choice.ratePercent, floor) : choice.ratePercent;
	const year = choice.limits.find((l) => l.per === 'year');
	let taxedINR = applies ? input.baseINR : 0;
	if (applies && choice.onExcess && year) taxedINR = Math.min(input.baseINR, counted.year - year.limitINR);
	return {
		applies,
		crossed,
		ratePercent,
		taxedINR,
		amountINR: Math.round((taxedINR * ratePercent) / 100),
		noPan: input.noPan,
	};
}

/** A month's TDS is due on the 7th of the next month; March's by 30 April. */
export function tdsDueOn(month: string): string {
	const [year, mon] = month.split('-').map(Number) as [number, number];
	if (mon === 3) return `${year}-04-30`;
	const next = mon === 12 ? `${year + 1}-01` : `${year}-${String(mon + 1).padStart(2, '0')}`;
	return `${next}-07`;
}

/** The months of a financial year's quarter: `2026-Q3` is October to December 2026, `2026-Q4` January to March 2027. */
export function quarterMonths(quarter: string): string[] {
	const [fy, q] = quarter.split('-Q').map(Number) as [number, number];
	const first = 4 + (q - 1) * 3;
	return [0, 1, 2].map((i) => {
		const m = first + i;
		return m > 12 ? `${fy + 1}-${String(m - 12).padStart(2, '0')}` : `${fy}-${String(m).padStart(2, '0')}`;
	});
}

/** The first day of the financial year a day falls in. */
export function financialYearStart(day: string): string {
	const year = Number(day.slice(0, 4));
	return `${Number(day.slice(5, 7)) >= 4 ? year : year - 1}-04-01`;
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

/** B3: each month and section's TDS, what is due, and the challans that paid it, newest first. */
export function tdsPayableRows(
	deductions: readonly Pick<TdsDeduction, 'date' | 'code' | 'amountINR' | 'reversed'>[],
	challans: readonly Pick<TdsChallan, 'month' | 'code' | 'cin' | 'paidOn' | 'amountINR'>[],
): TdsPayableRow[] {
	const rows = new Map<string, TdsPayableRow>();
	const row = (month: string, code: string) => {
		const key = `${month}|${code}`;
		const found = rows.get(key) ?? {
			month,
			code,
			deductedINR: 0,
			dueOn: tdsDueOn(month),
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
		r.challans.push({ cin: c.cin, paidOn: c.paidOn, amountINR: c.amountINR });
	}
	return [...rows.values()].sort((a, b) => b.month.localeCompare(a.month) || a.code.localeCompare(b.code));
}

/** B3: a challan pays TDS payable from the bank. */
export function tdsChallanPosting(
	amountINR: number,
	paidFrom: { id: string },
): { ledger: { role: string } | { id: string }; debitPaise?: number; creditPaise?: number }[] {
	const paise = Math.round(amountINR * 100);
	return [
		{ ledger: { role: 'tds_payable' }, debitPaise: paise },
		{ ledger: paidFrom, creditPaise: paise },
	];
}
