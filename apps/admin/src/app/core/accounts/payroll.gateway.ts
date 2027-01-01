import { HttpClient, HttpContext } from '@angular/common/http';
import { inject, Injectable } from '@angular/core';

import { runtimeConfig } from '@core/config/runtime-config';
import { onceFor } from '@core/interceptors/once-saves';
import { QUIET_ERRORS } from '@core/interceptors/request-flags';
import { QUIET } from '@core/purchasing/purchasing.gateway';

import type {
	AdvanceGive,
	AdvanceSchedule,
	Attendance,
	AttendanceWrite,
	BonusPay,
	BonusUndo,
	DocumentUndo,
	BonusYear,
	DetailChange,
	EmployeeLoginChoice,
	LateContribution,
	OverpaymentRecord,
	OverpaymentSettle,
	PayrollOverpayment,
	StatutoryPaymentWriteInput,
	EmployeeView,
	Form16Year,
	EmployeeWriteInput,
	IncomeTaxView,
	IncrementPlan,
	IncrementPlanWriteInput,
	IncrementRowPreview,
	IncrementRowResult,
	IncrementRowsInputValue,
	OpeningPaySetup,
	PayrollRulesVersion,
	PtYearCapView,
	PayrollRulesWriteInput,
	PayrollRun,
	PayrollRunView,
	PayrollStep,
	PayrollStepResult,
	PayslipEditsInputValue,
	Payslip,
	SalaryRevisionInputValue,
	SalaryRevisionPreview,
	SalaryTemplate,
	SalaryTemplateWriteInput,
	SchemeLine,
	StatutoryFile,
	StatutoryFiling,
	StatutoryKind,
	StatutoryReturn,
	StructurePreview,
	StructurePreviewInputValue,
	WageNoticeView,
	WageNoticeWrite,
} from '@saha-textile/contracts';
import type { Observable } from 'rxjs';

export const PAYROLL_KEYS = {
	all: ['payroll'] as const,
	employees: ['payroll', 'employees'] as const,
	logins: ['payroll', 'employees', 'logins'] as const,
	overpayments: ['payroll', 'overpayments'] as const,
	openingPay: ['payroll', 'opening-pay'] as const,
	employeeDayRules: ['payroll', 'employee-day-rules'] as const,
	attendance: (month: string) => ['payroll', 'attendance', month] as const,
	runs: ['payroll', 'runs'] as const,
	run: (month: string) => ['payroll', 'run', month] as const,
	rules: ['payroll', 'rules'] as const,
	ptYearCap: (on: string) => ['payroll', 'pt-year-cap', on] as const,
	schemes: (month: string) => ['payroll', 'schemes', month] as const,
	structures: ['payroll', 'structures'] as const,
	payslip: (month: string, employeeId: string) => ['payroll', 'payslip', month, employeeId] as const,
	statutory: ['payroll', 'statutory'] as const,
	advances: ['payroll', 'advances'] as const,
	advance: (employeeId: string) => ['payroll', 'advance', employeeId] as const,
	bonus: (year: string) => ['payroll', 'bonus', year] as const,
	incrementPlans: ['payroll', 'increment-plans'] as const,
};

/**
 * Payroll (accounts brief S). A save goes out `QUIET`: its page says why it failed, whatever failed (`payrollRefusal`), and
 * the admin's general message, which has no words for payroll's codes, stays away.
 */
@Injectable({ providedIn: 'root' })
export class PayrollGateway {
	private readonly http = inject(HttpClient);
	private readonly api = (path: string) => `${runtimeConfig.apiUrl}/admin/payroll/${path}`;

	employees(): Observable<EmployeeView[]> {
		return this.http.get<EmployeeView[]>(this.api('employees'));
	}

	/** The logins an employee can be linked to, each with the employee it is linked to already (the form's Login list). */
	employeeLogins(): Observable<EmployeeLoginChoice[]> {
		return this.http.get<EmployeeLoginChoice[]>(this.api('employees/logins'), QUIET);
	}

	/** GL-1: the months before the books start to bring pay in for, and what is brought in beside the opening balances. */
	openingPay(): Observable<OpeningPaySetup> {
		return this.http.get<OpeningPaySetup>(this.api('opening-pay'), QUIET);
	}

	createEmployee(write: EmployeeWriteInput): Observable<EmployeeView> {
		return this.http.post<EmployeeView>(this.api('employees'), write, QUIET);
	}

	/** `change`: what kind of change a new name is, once payslips carry the old one. */
	updateEmployee(
		id: string,
		write: EmployeeWriteInput & { version: number; change?: DetailChange },
	): Observable<EmployeeView> {
		return this.http.put<EmployeeView>(this.api(`employees/${encodeURIComponent(id)}`), write, QUIET);
	}

	/** Brief 26 PE2: a draft payslip's edits saved; the run comes back worked out again. */
	editPayslip(month: string, employeeId: string, edits: PayslipEditsInputValue): Observable<PayrollRun> {
		// Payfix (T A, bug 5): the run and payslip pages explain a refusal in their own words; no second message.
		return this.http.put<PayrollRun>(
			this.api(`runs/${month}/rows/${encodeURIComponent(employeeId)}/edits`),
			edits,
			QUIET,
		);
	}

	/** Brief 26 PE4: a published run's edited figures kept as the salary from next month. */
	keepFigures(
		month: string,
		employeeIds: string[],
	): Observable<{ employeeId: string; ok: boolean; problem: string | null }[]> {
		return this.http.post<{ employeeId: string; ok: boolean; problem: string | null }[]>(
			this.api(`runs/${month}/keep-figures`),
			{ employeeIds },
			QUIET,
		);
	}

	/** Brief 26 SR3: increment plans saved by name, and a cycle's rows worked out and accepted. */
	incrementPlans(): Observable<IncrementPlan[]> {
		return this.http.get<IncrementPlan[]>(this.api('increment-plans'));
	}

	saveIncrementPlan(write: IncrementPlanWriteInput): Observable<IncrementPlan> {
		return this.http.put<IncrementPlan>(this.api('increment-plans'), write, QUIET);
	}

	deleteIncrementPlan(id: string): Observable<void> {
		return this.http.delete<void>(this.api(`increment-plans/${encodeURIComponent(id)}`));
	}

	incrementsPreview(input: IncrementRowsInputValue): Observable<IncrementRowPreview[]> {
		return this.http.post<IncrementRowPreview[]>(this.api('increments/preview'), input);
	}

	acceptIncrements(input: IncrementRowsInputValue): Observable<IncrementRowResult[]> {
		return this.http.post<IncrementRowResult[]>(this.api('increments/accept'), input, QUIET);
	}

	/** A State's minimum-wage notice: who is below it before it is saved, saved, and as it stands now. */
	wageNoticePreview(write: WageNoticeWrite): Observable<WageNoticeView> {
		return this.http.post<WageNoticeView>(this.api('wage-notices/preview'), write);
	}

	saveWageNotice(write: WageNoticeWrite): Observable<WageNoticeView> {
		return this.http.post<WageNoticeView>(this.api('wage-notices'), write, QUIET);
	}

	wageNotice(id: string): Observable<WageNoticeView> {
		return this.http.get<WageNoticeView>(this.api(`wage-notices/${encodeURIComponent(id)}`));
	}

	/** Brief 26 SR2: a revision worked out, and accepted. */
	revisionPreview(employeeId: string, input: SalaryRevisionInputValue): Observable<SalaryRevisionPreview> {
		return this.http.post<SalaryRevisionPreview>(
			this.api(`employees/${encodeURIComponent(employeeId)}/revision/preview`),
			input,
		);
	}

	reviseSalary(employeeId: string, input: SalaryRevisionInputValue): Observable<EmployeeView> {
		return this.http.post<EmployeeView>(
			this.api(`employees/${encodeURIComponent(employeeId)}/revision`),
			input,
			QUIET,
		);
	}

	/** Brief 26 N12: the revision letters issued to a person (kept as issued). */
	revisionLetters(
		employeeId: string,
	): Observable<{ ref: string; issuedAt: string; issuedBy: string | null; formatName: string }[]> {
		return this.http.get<{ ref: string; issuedAt: string; issuedBy: string | null; formatName: string }[]>(
			this.api(`employees/${encodeURIComponent(employeeId)}/revision/letters`),
		);
	}

	/** SR2: the revision letter for the revision saved from a day, on the active format. */
	revisionLetterPdf(employeeId: string, from: string): Observable<Blob> {
		return this.http.get(this.api(`employees/${encodeURIComponent(employeeId)}/revision/letter/${from}`), {
			responseType: 'blob',
		});
	}

	/** Revision 6, C6: the years a person's Form 16 Part B can be made for, newest first. */
	form16Years(employeeId: string): Observable<Form16Year[]> {
		return this.http.get<Form16Year[]>(this.api(`employees/${encodeURIComponent(employeeId)}/form16`));
	}

	/** C6: a person's Form 16 Part B for a year, on the active format. */
	form16Pdf(employeeId: string, year: string): Observable<Blob> {
		return this.http.get(this.api(`employees/${encodeURIComponent(employeeId)}/form16/${year}`), {
			responseType: 'blob',
		});
	}

	attendance(month: string): Observable<Attendance> {
		return this.http.get<Attendance>(this.api(`attendance/${month}`));
	}

	saveAttendance(month: string, write: AttendanceWrite): Observable<Attendance> {
		return this.http.put<Attendance>(this.api(`attendance/${month}`), write);
	}

	runs(): Observable<PayrollRun[]> {
		return this.http.get<PayrollRun[]>(this.api('runs'));
	}

	run(month: string): Observable<PayrollRunView | null> {
		return this.http.get<PayrollRunView | null>(this.api(`runs/${month}`));
	}

	prepare(month: string): Observable<PayrollRun> {
		return this.http.post<PayrollRun>(this.api(`runs/${month}`), {}, QUIET);
	}

	step(
		month: string,
		write: Partial<PayrollStep> & { to: PayrollStep['to']; version: number },
	): Observable<PayrollStepResult> {
		return this.http.post<PayrollStepResult>(this.api(`runs/${month}/step`), write, QUIET);
	}

	rules(): Observable<PayrollRulesVersion[]> {
		return this.http.get<PayrollRulesVersion[]>(this.api('rules'));
	}

	/** PT1: the yearly most of professional tax on a rule version's first day, from the limits rule set. */
	ptYearCap(on: string): Observable<PtYearCapView> {
		return this.http.get<PtYearCapView>(this.api('rules/pt-year-cap'), { params: { on } });
	}

	addRules(write: PayrollRulesWriteInput): Observable<PayrollRulesVersion> {
		return this.http.post<PayrollRulesVersion>(this.api('rules'), write, QUIET);
	}

	/** PS4: a run's payslips (or one person's) on the active payslip format. */
	payslipsPdf(month: string, employeeId: string | null = null): Observable<Blob> {
		return this.http.get(this.api(`runs/${month}/payslips.pdf`), {
			responseType: 'blob',
			params: employeeId ? { employeeId } : {},
		});
	}

	/** BN1: the year's statutory bonus per person (Payroll › Payroll runs). */
	bonusYear(year: string): Observable<BonusYear> {
		return this.http.get<BonusYear>(this.api(`bonus/${year}`));
	}

	payBonus(year: string, write: BonusPay): Observable<BonusYear> {
		return this.http.post<BonusYear>(this.api(`bonus/${year}/pay`), write, QUIET);
	}

	undoBonus(year: string, write: BonusUndo): Observable<BonusYear> {
		return this.http.post<BonusYear>(this.api(`bonus/${year}/undo`), write, QUIET);
	}

	/** TX1: an employee's year of income tax worked both ways, as saved. */
	incomeTax(employeeId: string, month: string): Observable<IncomeTaxView> {
		return this.http.get<IncomeTaxView>(
			this.api(`employees/${encodeURIComponent(employeeId)}/income-tax/${month}`),
		);
	}

	schemes(month: string): Observable<SchemeLine[]> {
		return this.http.get<SchemeLine[]>(this.api(`schemes/${month}`));
	}

	structures(): Observable<SalaryTemplate[]> {
		return this.http.get<SalaryTemplate[]>(this.api('structures'));
	}

	previewStructure(input: StructurePreviewInputValue): Observable<StructurePreview> {
		return this.http.post<StructurePreview>(this.api('structures/preview'), input);
	}

	/** `opening` names the opening of the form: its page stays open over several new structures. */
	createStructure(write: SalaryTemplateWriteInput, opening: string): Observable<SalaryTemplate> {
		const context = onceFor(opening, new HttpContext().set(QUIET_ERRORS, true));
		return this.http.post<SalaryTemplate>(this.api('structures'), write, { context });
	}

	updateStructure(id: string, write: SalaryTemplateWriteInput & { version: number }): Observable<SalaryTemplate> {
		return this.http.put<SalaryTemplate>(this.api(`structures/${encodeURIComponent(id)}`), write, QUIET);
	}

	payslip(month: string, employeeId: string): Observable<Payslip> {
		return this.http.get<Payslip>(this.api(`runs/${month}/payslips/${encodeURIComponent(employeeId)}`));
	}

	statutory(): Observable<StatutoryReturn[]> {
		return this.http.get<StatutoryReturn[]>(this.api('statutory'));
	}

	/** Professional tax and the welfare fund are one file per State (`state`, a GST State code). */
	statutoryFile(kind: StatutoryKind, period: string, state: string | null = null): Observable<StatutoryFile> {
		return this.http.get<StatutoryFile>(this.api(`statutory/${kind}/${period}/file`), {
			params: state ? { state } : {},
		});
	}

	/** NB-01: undo a posted run's posting (it is approved again). */
	undoPosting(month: string, write: { reason: string; version: number }): Observable<PayrollRun> {
		return this.http.post<PayrollRun>(this.api(`runs/${month}/posting/undo`), write, QUIET);
	}

	/** NB-01: undo a statutory payment recorded wrongly, named by its challan reference. */
	undoStatutoryPayment(
		kind: StatutoryKind,
		period: string,
		write: { reason: string; reference: string; stateCode: string | null },
	): Observable<{ undone: boolean }> {
		return this.http.post<{ undone: boolean }>(this.api(`statutory/${kind}/${period}/paid/undo`), write, QUIET);
	}

	/** A challan paying a PF, ESI, professional tax or welfare fund return; one challan is kept once. */
	payStatutory(kind: StatutoryKind, period: string, write: StatutoryPaymentWriteInput): Observable<StatutoryReturn> {
		return this.http.post<StatutoryReturn>(this.api(`statutory/${kind}/${period}/paid`), write, QUIET);
	}

	/** The employees' own PF and ESI of a financial year: when each was due and when it was paid. */
	statutoryLate(year: string): Observable<LateContribution[]> {
		return this.http.get<LateContribution[]>(this.api('statutory/late'), { params: { year } });
	}

	markFiled(kind: StatutoryKind, period: string, write: StatutoryFiling): Observable<StatutoryReturn> {
		return this.http.post<StatutoryReturn>(this.api(`statutory/${kind}/${period}/filed`), write, QUIET);
	}

	advances(): Observable<AdvanceSchedule[]> {
		return this.http.get<AdvanceSchedule[]>(this.api('advances'));
	}

	advance(employeeId: string): Observable<AdvanceSchedule> {
		return this.http.get<AdvanceSchedule>(this.api(`advances/${encodeURIComponent(employeeId)}`));
	}

	/** Everyone a posted or paid run paid for more days than they were employed that month, newest month first. */
	overpayments(): Observable<PayrollOverpayment[]> {
		return this.http.get<PayrollOverpayment[]>(this.api('overpayments'));
	}

	/** The money paid over for a month already run, recorded once for recovery through the staff advance. */
	recordOverpayment(month: string, employeeId: string, write: OverpaymentRecord): Observable<AdvanceSchedule> {
		return this.http.post<AdvanceSchedule>(
			this.api(`overpayments/${month}/${encodeURIComponent(employeeId)}`),
			write,
			QUIET,
		);
	}

	/** Money paid over to someone who has left: received back into cash or bank, or written off with its reason. */
	settleOverpayment(employeeId: string, write: OverpaymentSettle): Observable<AdvanceSchedule> {
		return this.http.post<AdvanceSchedule>(
			this.api(`overpayments/settle/${encodeURIComponent(employeeId)}`),
			write,
			QUIET,
		);
	}

	giveAdvance(employeeId: string, write: Omit<AdvanceGive, 'note'> & { note?: string }): Observable<AdvanceSchedule> {
		return this.http.post<AdvanceSchedule>(this.api(`advances/${encodeURIComponent(employeeId)}`), write, QUIET);
	}

	/** Undo an advance given by mistake; the pop-up says why it is refused, so nothing else does. */
	undoAdvance(employeeId: string, advanceId: string, write: DocumentUndo): Observable<AdvanceSchedule> {
		const path = `advances/${encodeURIComponent(employeeId)}/${encodeURIComponent(advanceId)}/undo`;
		return this.http.post<AdvanceSchedule>(this.api(path), write, QUIET);
	}
}
