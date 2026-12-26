import type { CashOverLimit, CashPaidOverLimitReport, TaxRuleEntry } from '@saha-textile/contracts';

import { payeeKey, withinCashLimit } from './cash-rules';

/**
 * Cash paid to one person in a day above the income-tax limit (audit A-70; owner, 24 Dec 2026). The payment is allowed;
 * what the law takes away is the expense. So a payment that carries the day over the limit is recorded only with one of
 * the exceptions the law allows, or as paid anyway and not deductible, and each is listed for the CA. Pure rules: the
 * limit and the exceptions are rule data of the payment's own day, and the store takes the payee's turn for that day
 * inside the transaction, so two payments at once are added up one after the other.
 */

/** Who was paid, as a supplier's record, an employee's record or a petty expense knows them. */
export interface CashPayee {
	supplierId: string | null;
	/** The employee paid (salary, bonus, advance, a claim paid back). */
	employeeId?: string | null;
	/** Their PAN, typed or read from the GSTIN. */
	pan: string | null;
	name: string;
}

type ReportRow = CashPaidOverLimitReport['rows'][number];

/** One payment in cash, as its own record keeps it. */
export interface CashPaid {
	kind: ReportRow['payments'][number]['kind'];
	/** The record a person opens to see it: the purchase entry, the voucher, the petty expense, the claim, the pay's month. */
	id: string;
	/** The number of the payment's paper. */
	number: string;
	day: string;
	paise: number;
	payee: CashPayee;
	what: string;
	/** The expense bill it paid, when it paid one. */
	expenseBillId: string | null;
	answer: CashOverLimit | null;
}

/** What a payee is known by; a payment takes the turn of each for its day. */
export function payeeKeys(payee: CashPayee): string[] {
	const name = payeeKey(payee.name);
	return [
		...(payee.pan ? [`pan:${payee.pan}`] : []),
		...(payee.supplierId ? [`supplier:${payee.supplierId}`] : []),
		...(payee.employeeId ? [`employee:${payee.employeeId}`] : []),
		...(name ? [`name:${name}`] : []),
	].sort();
}

/**
 * Whether two payments went to one person: by PAN when both have one (two shops of one name are two people), two
 * employees by their records, else by the supplier's record or the name, ignoring case and spaces.
 */
export function samePayee(a: CashPayee, b: CashPayee): boolean {
	if (a.pan && b.pan) return a.pan === b.pan;
	if (a.employeeId && b.employeeId) return a.employeeId === b.employeeId;
	const known = new Set(payeeKeys(a));
	return payeeKeys(b).some((key) => known.has(key));
}

/** What a person was paid by these payments. */
export function cashPaidTo(payee: CashPayee, paid: readonly Pick<CashPaid, 'payee' | 'paise'>[]): number {
	return paid.filter((row) => samePayee(row.payee, payee)).reduce((sum, row) => sum + row.paise, 0);
}

/** The person's cash of the day with this payment, when it passes the limit; null within it or with no limit that day. */
export function cashPaidOver(input: {
	limitPaise: number | null;
	payee: CashPayee;
	paise: number;
	/** Every cash payment of that day. */
	sameDay: readonly Pick<CashPaid, 'payee' | 'paise'>[];
}): { beforePaise: number; totalPaise: number } | null {
	const beforePaise = cashPaidTo(input.payee, input.sameDay);
	return withinCashLimit(beforePaise, input.paise, input.limitPaise)
		? null
		: { beforePaise, totalPaise: beforePaise + input.paise };
}

/** Whether an exception can cover the person's cash of the day: one with a limit of its own (a transporter) only within it. */
export function cashExceptionCovers(entry: Pick<TaxRuleEntry, 'limitINR'>, totalPaise: number): boolean {
	return withinCashLimit(0, totalPaise, entry.limitINR === null ? null : Math.round(entry.limitINR * 100));
}

/** The day's payments to each person: a payment that knows two others (one by PAN, one by name) joins them. */
function byPersonAndDay(paid: readonly CashPaid[]): CashPaid[][] {
	const days = new Map<string, CashPaid[][]>();
	for (const row of paid) {
		const groups = days.get(row.day) ?? [];
		const known = groups.filter((group) => group.some((other) => samePayee(other.payee, row.payee)));
		days.set(row.day, [...groups.filter((group) => !known.includes(group)), [...known.flat(), row]]);
	}
	return [...days.values()].flat();
}

/** One person's cash of one day, over that day's limit. */
export interface CashDayOver {
	day: string;
	limitINR: number;
	paise: number;
	payments: CashPaid[];
}

/** Each person and day paid more cash than the limit of that day (`limitOn`). */
export function cashDaysOver(paid: readonly CashPaid[], limitOn: (day: string) => number | null): CashDayOver[] {
	return byPersonAndDay(paid).flatMap((payments) => {
		const [first] = payments as [CashPaid];
		const limitINR = limitOn(first.day);
		const paise = payments.reduce((sum, row) => sum + row.paise, 0);
		return limitINR === null || withinCashLimit(0, paise, Math.round(limitINR * 100))
			? []
			: [{ day: first.day, limitINR, paise, payments }];
	});
}

/** The CA's list: every payment of those days with its answer. `named` gives a person's name, `isAsset` whether a bill bought a fixed asset. */
export function cashOverLimitRows(
	over: readonly CashDayOver[],
	of: { named: (id: string | null) => string | null; isAsset: (expenseBillId: string) => boolean },
): Pick<CashPaidOverLimitReport, 'rows' | 'totals'> {
	const answerOf = (row: CashPaid) =>
		!row.answer ? 'not_answered' : row.answer.exception ? 'exception' : 'not_deductible';
	const sum = (answer: string) =>
		over
			.flatMap((row) => row.payments)
			.filter((payment) => answerOf(payment) === answer)
			.reduce((total, payment) => total + payment.paise, 0) / 100;
	const rows = over.map(({ day, limitINR, paise, payments }): ReportRow => ({
		day,
		payee: (payments.find((row) => row.payee.supplierId) ?? (payments[0] as CashPaid)).payee.name,
		pan: payments.find((row) => row.payee.pan)?.payee.pan ?? null,
		limitINR,
		paidINR: paise / 100,
		payments: payments.map((row) => ({
			kind: row.kind,
			id: row.id,
			number: row.number,
			what: row.what,
			amountINR: row.paise / 100,
			asset: row.expenseBillId !== null && of.isAsset(row.expenseBillId),
			answer: answerOf(row),
			exception: row.answer?.exception?.name ?? null,
			answeredBy: of.named(row.answer?.by ?? null),
			answeredAt: row.answer?.at ?? null,
		})),
	}));
	return {
		rows: rows.sort((a, b) => a.day.localeCompare(b.day) || a.payee.localeCompare(b.payee)),
		totals: {
			exceptionINR: sum('exception'),
			notDeductibleINR: sum('not_deductible'),
			notAnsweredINR: sum('not_answered'),
		},
	};
}
