import type {
	Attendance,
	AttendanceDay,
	CalendarDay,
	Employee,
	IncrementPlan,
	PayrollAdvance,
	PayrollRulesVersion,
	PayrollRun,
	SalaryTemplate,
	StatutoryKind,
	PenaltyMonth,
	WageNotice,
} from '@saha-textile/contracts';

import type { TransactionContext } from './transaction-manager.port';

/**
 * Employees (accounts brief S3). Aadhaar and the bank account are sealed at rest (decision D29); a store without its
 * key refuses to save either with `payroll_pii_key_missing`, and reads them back as empty.
 */
export interface EmployeeRepository {
	list(): Promise<Employee[]>;
	get(id: string, context?: TransactionContext): Promise<Employee | null>;
	/** Refused with `employee_login_taken` when the login is already linked to another employee. */
	insert(employee: Employee, context?: TransactionContext): Promise<void>;
	/**
	 * Refused with `employee_changed` when someone saved since `expectedVersion`, and with `employee_login_taken`
	 * when the login is already linked to another employee; stored one higher.
	 */
	save(employee: Employee, expectedVersion: number, context?: TransactionContext): Promise<Employee>;
}

/** A month's attendance (S8). */
export interface AttendanceRepository {
	get(month: string, context?: TransactionContext): Promise<Attendance | null>;
	/** Every month whose attendance is locked, oldest first. */
	lockedMonths(): Promise<string[]>;
	/** A first save (null) or over the version read; refused with `attendance_changed`. */
	save(attendance: Attendance, expectedVersion: number | null, context?: TransactionContext): Promise<Attendance>;
}

/**
 * Brief 26 AT: attendance day by day; a day is saved over the version read, refused with `attendance_day_changed`. Read
 * in a step, the days are as they stand in it: a locked month is counted again with the day the step has just changed.
 */
export interface AttendanceDayRepository {
	get(employeeId: string, day: string): Promise<AttendanceDay | null>;
	/** The days of a month (`2026-11`), for some people or a store. */
	month(month: string, filter: { employeeIds?: readonly string[]; locationId?: string }): Promise<AttendanceDay[]>;
	/** Days waiting on an approval, for some stores (all when none named). */
	pending(locationIds: readonly string[] | null): Promise<AttendanceDay[]>;
	/** One person's days between two days, both counted, in order (AT1: leave taken across a leave year). */
	range(employeeId: string, from: string, to: string): Promise<AttendanceDay[]>;
	save(day: AttendanceDay, expectedVersion: number | null, context?: TransactionContext): Promise<AttendanceDay>;
}

/**
 * Brief 26 PN3: one person's month of penalty corrections and what the lock took, `<employeeId>_<month>`. Read in a step,
 * the months are as they stand in it.
 */
export interface PenaltyMonthRepository {
	get(employeeId: string, month: string): Promise<PenaltyMonth | null>;
	/** A month's records, for some people (all when none named). */
	month(month: string, employeeIds?: readonly string[]): Promise<PenaltyMonth[]>;
	/** Records with a correction waiting on approval, for some stores (all when none named). */
	waiting(locationIds: readonly string[] | null): Promise<PenaltyMonth[]>;
	/** One person's months from one to another, both counted (leave taken by penalties across a leave year). */
	range(employeeId: string, fromMonth: string, toMonth: string): Promise<PenaltyMonth[]>;
	/** A first save (null) or over the version read; refused with `penalty_month_changed`. */
	save(record: PenaltyMonth, expectedVersion: number | null, context?: TransactionContext): Promise<PenaltyMonth>;
}

/**
 * Brief 26 N6, N7: days marked on a location's calendar (extra working days, closures), `<locationId>_<day>`. Read in a
 * step, they are as they stand in it.
 */
export interface CalendarDayRepository {
	/** A month's marked days, at some locations (all when none named). */
	month(month: string, locationIds?: readonly string[] | null): Promise<CalendarDay[]>;
	get(locationId: string, day: string): Promise<CalendarDay | null>;
	/** A first save (null) or over the version read; refused with `calendar_day_changed`. */
	save(day: CalendarDay, expectedVersion: number | null, context?: TransactionContext): Promise<CalendarDay>;
	remove(locationId: string, day: string, context?: TransactionContext): Promise<void>;
}

/** Payroll runs (S5), one per month. */
export interface PayrollRunRepository {
	list(context?: TransactionContext): Promise<PayrollRun[]>;
	/** The months that have a run, at any status. */
	months(): Promise<string[]>;
	get(month: string, context?: TransactionContext): Promise<PayrollRun | null>;
	/** A first save (null) or over the version read; refused with `payroll_run_changed`. */
	save(run: PayrollRun, expectedVersion: number | null, context?: TransactionContext): Promise<PayrollRun>;
}

/** Dated payroll rule versions (S1); never changed once added. */
export interface PayrollRulesRepository {
	list(): Promise<PayrollRulesVersion[]>;
	/** Refused with `payroll_rules_from_taken` when a version already starts that day. */
	insert(version: PayrollRulesVersion, context?: TransactionContext): Promise<void>;
}

/** The States' minimum-wage notices: one a State and starting day, saved again over itself. */
export interface WageNoticeRepository {
	/** Every notice, by the day it starts. */
	list(): Promise<WageNotice[]>;
	get(id: string): Promise<WageNotice | null>;
	save(notice: WageNotice, context?: TransactionContext): Promise<void>;
}

/** Brief 26 SR3: increment plans, saved by name and reused (one per id). */
export interface IncrementPlanRepository {
	list(): Promise<IncrementPlan[]>;
	get(id: string, context?: TransactionContext): Promise<IncrementPlan | null>;
	save(plan: IncrementPlan, context?: TransactionContext): Promise<IncrementPlan>;
	delete(id: string): Promise<void>;
}

/** Salary structure templates (S4). */
export interface SalaryTemplateRepository {
	list(): Promise<SalaryTemplate[]>;
	get(id: string, context?: TransactionContext): Promise<SalaryTemplate | null>;
	insert(template: SalaryTemplate, context?: TransactionContext): Promise<void>;
	/** Refused with `salary_template_changed` when someone saved since `expectedVersion`. */
	save(template: SalaryTemplate, expectedVersion: number, context?: TransactionContext): Promise<SalaryTemplate>;
}

/** S7: a statutory return marked filed, one per kind and period. */
export interface StatutoryFilingRecord {
	kind: StatutoryKind;
	period: string;
	/** Professional tax and the welfare fund: the State filed for (brief 25 ST2); absent on older filings. */
	stateCode?: string | null;
	filedOn: string;
	reference: string;
	filedBy: string | null;
	filedAt: string;
}

/**
 * F-19 (audit, 12 Dec 2026): a monthly return's money paid to its fund or State, one per return (professional tax and
 * the welfare fund once per State), with the voucher that cleared its payable.
 */
export interface StatutoryPaymentRecord {
	kind: Exclude<StatutoryKind, 'tds'>;
	period: string;
	stateCode: string | null;
	paidOn: string;
	reference: string;
	amountPaise: number;
	interestPaise: number;
	damagesPaise: number;
	paidFromLedgerId: string;
	voucherId: string;
	paidBy: string | null;
	paidAt: string;
	/** NB-01: the mark of a payment recorded wrongly and undone; such a payment pays nothing. */
	undone?: import('@saha-textile/contracts').DocumentUndone;
}

export interface StatutoryFilingRepository {
	list(): Promise<StatutoryFilingRecord[]>;
	/** Refused with `statutory_already_filed` when that kind and period is already marked. */
	insert(filing: StatutoryFilingRecord, context?: TransactionContext): Promise<void>;
	/** F-19: every payment recorded. */
	payments(): Promise<StatutoryPaymentRecord[]>;
	/** Refused with `statutory_already_paid` when that return (and State) is already paid. */
	insertPayment(payment: StatutoryPaymentRecord, context?: TransactionContext): Promise<void>;
	/**
	 * NB-01: a payment undone. It leaves the payments that count (so its challan reference can be recorded again) and
	 * is kept beside them with its mark; the filing that payment itself made (same reference, same moment) is taken
	 * back with it. Only while the payment stands: false when there is none or someone undid it first.
	 */
	undoPayment(
		payment: Pick<StatutoryPaymentRecord, 'kind' | 'period' | 'stateCode' | 'reference' | 'paidAt'>,
		undone: NonNullable<StatutoryPaymentRecord['undone']>,
		context?: TransactionContext,
	): Promise<boolean>;
}

/** S9: advances given to employees. */
export interface PayrollAdvanceRepository {
	list(employeeId?: string): Promise<PayrollAdvance[]>;
	/** The advance that rests on an entry in the books; null when none does. */
	onVoucher(voucherId: string): Promise<PayrollAdvance | null>;
	insert(advance: PayrollAdvance, context?: TransactionContext): Promise<void>;
	/** Marks an advance undone, only while nobody has undone it: false when it is missing or was undone first. */
	markUndone(
		id: string,
		undone: NonNullable<PayrollAdvance['undone']>,
		context?: TransactionContext,
	): Promise<boolean>;
}
