import type { Employee, PayrollRow, PayslipFacts } from '@saha-textile/contracts';
import { monthEnd, type SalaryStructure, structureOn } from '@saha-textile/core-domain';

/*
 * What a payslip says of a person beside its figures ("When a detail changes", approved 31 Dec 2026: an old payslip
 * printed again says what was paid). The run keeps it: the salary, the designation and the department when it is
 * approved, the account when it is paid. Until then, and for a run from before they were kept, it is read from the
 * employee, the salary always as it was in that month.
 */

type Paid = Pick<Employee, 'structure' | 'salaryHistory' | 'designation' | 'department' | 'bankAccount' | 'ifsc'>;
type PaidTo = NonNullable<PayslipFacts['paidTo']> | null;

export const salaryPaise = (s: Employee['structure']): SalaryStructure => ({
	basic: Math.round(s.basic * 100),
	da: Math.round(s.da * 100),
	hra: Math.round(s.hra * 100),
	conveyance: Math.round(s.conveyance * 100),
	special: Math.round(s.special * 100),
	other: Math.round(s.other * 100),
});

/** The salary by head in force in a month (brief 26 SR2). */
export const salaryOfMonth = (e: Pick<Paid, 'structure' | 'salaryHistory'>, month: string): SalaryStructure =>
	structureOn(
		salaryPaise(e.structure),
		e.salaryHistory?.map((v) => ({ from: v.from, structure: salaryPaise(v.structure) })),
		monthEnd(month),
	);

/** Only the last four digits are ever kept or printed. */
const masked = (digits: string) => `${'X'.repeat(Math.max(0, digits.length - 4))}${digits.slice(-4)}`;

const accountOf = ({ bankAccount, ifsc }: Pick<Paid, 'bankAccount' | 'ifsc'>): PaidTo =>
	bankAccount ? { account: masked(bankAccount.replace(/\D/g, '')), ifsc } : null;

/** What the run keeps of a person when it is approved. */
export const factsOf = (e: Paid, month: string): PayslipFacts => ({
	ratesPaise: { ...salaryOfMonth(e, month) },
	designation: e.designation,
	department: e.department,
});

/** The same when it is paid, with the account the pay went to; a run approved before they were kept gets all of them. */
export const factsWhenPaid = (row: Pick<PayrollRow, 'onPayslip'>, e: Paid, month: string): PayslipFacts => ({
	...(row.onPayslip ?? factsOf(e, month)),
	paidTo: accountOf(e),
});

/** What a payslip of the run prints: what its row kept, and the employee's own for the rest. */
export function factsOnPayslip(
	row: Pick<PayrollRow, 'onPayslip'>,
	e: Paid | null,
	month: string,
): Required<PayslipFacts> {
	const now = e ? factsOf(e, month) : { ratesPaise: {}, designation: '', department: '' };
	const kept = row.onPayslip ?? now;
	return { ...kept, paidTo: kept.paidTo === undefined ? e && accountOf(e) : kept.paidTo };
}
