import type { Employee, Location, PayrollRow, PayslipFacts } from '@saha-textile/contracts';
import { monthEnd, type SalaryStructure, structureOn, withDetailsOn } from '@saha-textile/core-domain';

/*
 * What a payslip says of a person beside its figures ("When a detail changes", approved 31 Dec 2026: an old payslip
 * printed again says what was paid). The run keeps it: the salary, the designation, the department, the workplace's name
 * and the leaving date when it is approved, the account when it is paid. Until then, and for a run from before they were
 * kept, it is read from the employee and the location, the salary always as it was in that month.
 */

type Paid = Pick<
	Employee,
	'structure' | 'salaryHistory' | 'designation' | 'department' | 'leftOn' | 'bankAccount' | 'ifsc'
>;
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

/** What a place was called on a month's last day, as it is known `now`: a name it takes later is not that month's. */
export const workplaceOf = (place: Pick<Location, 'name' | 'places'>, month: string, now: Date): string =>
	withDetailsOn(place, place.places, { day: monthEnd(month), known: now.toISOString() }).name;

/** What the run keeps of a person when it is approved; a day they leave after the month is not that month's either. */
export const factsOf = (e: Paid, month: string, workplace: string): PayslipFacts => ({
	ratesPaise: { ...salaryOfMonth(e, month) },
	designation: e.designation,
	department: e.department,
	workplace,
	leftOn: e.leftOn && e.leftOn <= monthEnd(month) ? e.leftOn : null,
});

/** The same when it is paid, with the account the pay went to; a run approved before one of them was kept gets it now. */
export const factsWhenPaid = (
	row: Pick<PayrollRow, 'onPayslip'>,
	e: Paid,
	month: string,
	workplace: string,
): PayslipFacts => ({
	...factsOf(e, month, workplace),
	...row.onPayslip,
	paidTo: accountOf(e),
});

/** What a payslip of the run prints: what its row kept, and for the rest what the employee and the place say today. */
export function factsOnPayslip(
	row: Pick<PayrollRow, 'onPayslip'>,
	e: Paid | null,
	month: string,
	workplaceToday: string,
): Required<PayslipFacts> {
	const today: Required<PayslipFacts> = {
		...(e ? factsOf(e, month, workplaceToday) : { ratesPaise: {}, designation: '', department: '' }),
		workplace: workplaceToday,
		leftOn: e?.leftOn ?? null,
		paidTo: e && accountOf(e),
	};
	return { ...today, ...row.onPayslip };
}
