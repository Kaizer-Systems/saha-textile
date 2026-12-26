import type { Employee, OpeningPay, PayrollRow, PayrollRun } from '@saha-textile/contracts';

import { daysOnRoll } from './attendance-days';
import { financialYearMonths, financialYearOf } from './income-tax';

/**
 * GL-1: pay from before the books start. A company that starts its books in the middle of a financial year has already
 * paid its people for the months before, in another system. Those months are this employer's own pay, so they are
 * brought in on the employee and read beside the payrolls run here: the year's tax and what is still to deduct, Form
 * 16, professional tax worked on a period's pay, the year's bonus and the payslip's year to date.
 */

const paise = (inr: number) => Math.round(inr * 100);

type Roll = { joinedOn: string; leftOn: string | null };

/** The financial year the books start in and its months before that; no months when they start with the year. */
export function monthsBeforeBooks(booksStartOn: string | null): { year: string | null; months: string[] } {
	if (!booksStartOn) return { year: null, months: [] };
	const first = booksStartOn.slice(0, 7);
	const year = financialYearOf(first);
	return { year, months: financialYearMonths(year).filter((month) => month < first) };
}

/**
 * GL-1: whether pay from before the books start is still to be brought in for a person: they were employed in a month
 * of that year before the books start, and nothing is brought in for the year.
 */
export function openingPayMissing(booksStartOn: string | null, employee: Roll & Pick<Employee, 'openingPay'>): boolean {
	const { year, months } = monthsBeforeBooks(booksStartOn);
	if (!months.some((month) => daysOnRoll(month, employee) > 0)) return false;
	return !employee.openingPay?.some((opening) => opening.year === year);
}

export type OpeningPayRefusal =
	/** The books' start is not set, or the year or a month is not one before it. */
	| 'opening_pay_before_books_only'
	/** A month the person was not employed in, or more paid days than they were employed. */
	| 'opening_pay_not_employed'
	/** A month a payroll run here already pays them for: it would count twice. */
	| 'opening_pay_month_run';

/** Why pay from before the books start can't be kept as given, or null when it can. */
export function openingPayProblem(
	opening: OpeningPay,
	facts: { booksStartOn: string | null; roll: Roll; runMonths: ReadonlySet<string> },
): OpeningPayRefusal | null {
	const before = monthsBeforeBooks(facts.booksStartOn);
	if (opening.year !== before.year || opening.months.some((m) => !before.months.includes(m.month)))
		return 'opening_pay_before_books_only';
	if (opening.months.some((m) => facts.runMonths.has(m.month))) return 'opening_pay_month_run';
	const outside = opening.months.some((m) => {
		const days = daysOnRoll(m.month, facts.roll);
		return days === 0 || m.paidDays > days;
	});
	return outside ? 'opening_pay_not_employed' : null;
}

/** A month's pay from before the books start, as a payroll row: read wherever the year's earlier rows are. */
export interface BroughtInMonth {
	month: string;
	row: PayrollRow;
}

/** The months whose runs pay a person. */
export function monthsRunFor(runs: readonly Pick<PayrollRun, 'month' | 'rows'>[], employeeId: string): Set<string> {
	return new Set(runs.filter((r) => r.rows.some((row) => row.employeeId === employeeId)).map((r) => r.month));
}

/**
 * A person's months from before the books start, oldest first, as payroll rows. A month one of the `runs` pays them for
 * is left out, so no month is ever counted twice. What the old payroll's record does not hold stays at nothing: the
 * employer's contributions and the PF wages were returned and paid from that system.
 */
export function broughtInMonths(
	employee: Pick<Employee, 'id' | 'name' | 'locationId' | 'openingPay'>,
	runs: readonly Pick<PayrollRun, 'month' | 'rows'>[],
): BroughtInMonth[] {
	if (!employee.openingPay?.length) return [];
	const runMonths = monthsRunFor(runs, employee.id);
	return employee.openingPay
		.flatMap((opening) => opening.months)
		.filter((m) => !runMonths.has(m.month))
		.sort((a, b) => a.month.localeCompare(b.month))
		.map((m) => {
			const headsPaise = Object.fromEntries(Object.entries(m.heads).map(([head, inr]) => [head, paise(inr)]));
			const grossPaise = Object.values(headsPaise).reduce((sum, head) => sum + head, 0);
			const [pf, esi, pt, tds] = [paise(m.pfINR), paise(m.esiINR), paise(m.ptINR), paise(m.tdsINR)];
			return {
				month: m.month,
				row: {
					employeeId: employee.id,
					name: employee.name,
					locationId: employee.locationId,
					paidDays: m.paidDays,
					grossPaise,
					pfWagesPaise: 0,
					pfEmployeePaise: pf,
					pfEmployerPaise: 0,
					epsPaise: 0,
					esiEmployeePaise: esi,
					esiEmployerPaise: 0,
					ptPaise: pt,
					tdsPaise: tds,
					advancePaise: 0,
					netPaise: grossPaise - pf - esi - pt - tds,
					headsPaise,
					bonusWagesPaise: paise(m.bonusWagesINR),
					bonusPaise: paise(m.bonusProvidedINR),
				},
			};
		});
}
