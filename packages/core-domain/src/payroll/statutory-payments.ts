import type {
	GstCalendarRow,
	LateContribution,
	StatutoryDue,
	StatutoryReturn,
	TaxRuleEntry,
	TdsPayableRow,
} from '@saha-textile/contracts';

import { tdsDueOn } from '../ledger/tds-due-rules';
import { daysBetween } from '../purchasing/fiscal-year';

/**
 * Audit fixes F-19, V-06 and V-20 (12 Dec 2026): paying the monthly statutory returns (PF, ESI, professional tax, the
 * labour welfare fund), the employees' contributions paid late (s.36(1)(va)), the TAN the law asks for once TDS is
 * deducted, and one list of every statutory payment and return falling due.
 */

type Line = { ledger: { id: string }; debitPaise?: number; creditPaise?: number };

/**
 * F-19: a challan clears what it pays of its return's payable; interest and damages paid with it go to their own
 * ledgers (a CA keeps damages apart: they may not be deductible); the bank pays the lot. A challan of interest or
 * damages alone (paid later) touches no payable.
 */
export function statutoryPaymentPosting(input: {
	amountPaise: number;
	payable: { id: string };
	bank: { id: string };
	interest: { id: string; paise: number } | null;
	damages: { id: string; paise: number } | null;
}): Line[] {
	const extra = [input.interest, input.damages].flatMap((x) => (x ? [x] : []));
	const total = input.amountPaise + extra.reduce((sum, x) => sum + x.paise, 0);
	return [
		...(input.amountPaise ? [{ ledger: input.payable, debitPaise: input.amountPaise }] : []),
		...extra.map((x) => ({ ledger: { id: x.id }, debitPaise: x.paise })),
		{ ledger: input.bank, creditPaise: total },
	];
}

/**
 * F-19: the employees' own PF and ESI of each month, with the day it reached the fund (or, unpaid, the days late until
 * today). Months with no employees' share are left out.
 */
export function lateContributions(
	rows: readonly Omit<LateContribution, 'daysLate'>[],
	today: string,
): LateContribution[] {
	return rows
		.filter((r) => r.employeesSharePaise > 0)
		.map((r) => ({ ...r, daysLate: Math.max(0, daysBetween(r.due, r.paidOn ?? today)) }))
		.sort((a, b) => a.period.localeCompare(b.period) || a.kind.localeCompare(b.kind));
}

/**
 * V-06: when the company still has no TAN but has a TDS duty paid under a TAN (salary TDS, or a section whose rule
 * needs one: never 194M, 194-IB or 194-IA, paid by PAN), the month of the first such deduction and the last day to
 * apply by the TDS due-date rules (the TAN-APPLY entry, rule 114A today, read for that month; null when no rule covers
 * it); null when a TAN is set or no such TDS was deducted.
 */
export function tanMissing(
	tan: string | null | undefined,
	since: string | null,
	rules: readonly TaxRuleEntry[],
): { since: string; applyBy: string | null } | null {
	if (tan || !since) return null;
	return { since, applyBy: tdsDueOn(rules, 'TAN-APPLY', since) };
}

/** V-20: what the list reads from each place a due day is kept. */
export interface StatutoryDueSources {
	gst: readonly {
		gstin: string;
		rows: readonly Pick<GstCalendarRow, 'returnType' | 'period' | 'dueOn' | 'status'>[];
	}[];
	tds: readonly TdsPayableRow[];
	payroll: readonly StatutoryReturn[];
}

/**
 * V-20: every statutory payment and return not yet done, by due day: GST returns not filed; TDS deducted and not yet
 * paid by challan; PF, ESI, professional tax and the welfare fund neither paid nor (before payments were recorded)
 * marked filed; salary TDS's quarterly return not filed once its quarter is over.
 */
export function statutoryDues(sources: StatutoryDueSources, today: string, withinDays: number): StatutoryDue[] {
	const status = (due: string): StatutoryDue['status'] => {
		const left = daysBetween(today, due);
		return left < 0 ? 'overdue' : left <= withinDays ? 'soon' : 'later';
	};
	const rows: StatutoryDue[] = [];
	for (const { gstin, rows: calendar } of sources.gst)
		for (const r of calendar.filter((x) => x.status !== 'filed'))
			rows.push({
				area: 'gst',
				kind: r.returnType,
				period: r.period,
				of: gstin,
				due: r.dueOn,
				owedPaise: null,
				status: status(r.dueOn),
			});
	// One line for each month, section and due day: what its rows of TDS payable owe (a section's rows can have days of
	// their own), less what older challans of the section have left without a row, taken off the earliest day first.
	const sections = new Map<string, { row: TdsPayableRow; left: number; byDue: Map<string, number> }>();
	for (const r of sources.tds) {
		const owed = Math.round((r.deductedINR - r.paidINR) * 100);
		const key = `${r.month}|${r.code}`;
		const found = sections.get(key) ?? { row: r, left: 0, byDue: new Map<string, number>() };
		if (r.unplaced) found.left -= owed;
		else found.byDue.set(r.dueOn, (found.byDue.get(r.dueOn) ?? 0) + Math.max(0, owed));
		sections.set(key, found);
	}
	for (const { row: r, left, byDue } of sections.values()) {
		let paid = left;
		for (const [due, whole] of [...byDue].sort(([one], [other]) => one.localeCompare(other))) {
			const owed = whole - Math.min(paid, whole);
			paid -= whole - owed;
			if (owed > 0)
				rows.push({
					area: 'tds',
					kind: 'tds_payment',
					period: r.month,
					of: r.code,
					due,
					owedPaise: owed,
					status: status(due),
				});
		}
	}
	for (const r of sources.payroll) {
		// Paid in full, or (before payments were recorded) marked filed: done. Part paid: what is still owed.
		if (r.paidOn || (r.status === 'filed' && !r.paidPaise)) continue;
		if (r.kind === 'tds' && r.status === 'later') continue;
		rows.push({
			area: 'payroll',
			kind: r.kind,
			period: r.period,
			of: r.stateCode,
			...(r.form ? { form: r.form } : {}),
			due: r.due,
			owedPaise: r.kind === 'tds' ? null : r.amountPaise - (r.paidPaise ?? 0),
			status: status(r.due),
		});
	}
	const order = (r: StatutoryDue) => `${r.due}|${r.area}|${r.kind}|${r.of ?? ''}|${r.period}`;
	return rows.sort((a, b) => order(a).localeCompare(order(b)));
}
