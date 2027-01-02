import { randomUUID } from 'node:crypto';

import {
	BadRequestException,
	ConflictException,
	ForbiddenException,
	Inject,
	Injectable,
	NotFoundException,
	Optional,
} from '@nestjs/common';
import {
	AuditLog,
	PayrollRun as PayrollRunShape,
	SealedNumber,
	type Attendance,
	type AttendanceLeaveDifference,
	type AttendanceWrite,
	type AuditFieldDiff,
	type DetailRow,
	type Employee,
	type EmployeeEdit,
	type EmployeeView,
	type EmployeeWrite,
	type BonusPaid,
	type BonusPay,
	type BonusUndo,
	type BonusYear,
	type BonusYearRow,
	type CashOverLimit,
	type DateStamp,
	type IncomeTaxView,
	type PayrollRow,
	type PayslipFacts,
	type PayrollRun,
	type PayrollRunChange,
	type PayrollRunView,
	type PayrollStep,
	type PayrollStepResult,
	type PayrollPostingUndo,
} from '@saha-textile/contracts';
import {
	advanceAskedElsewhere,
	advanceAskedOf,
	advanceFromPay,
	ageBand,
	arrearsDue,
	extraDayPaise,
	extraDayTopUps,
	headsPaid,
	incomeTaxDeducted,
	structureTotal,
	taxAdjustmentPaise,
	bonusDue,
	bonusEntryKey,
	bonusInOneEntry,
	bonusOn,
	bonusPaidIn,
	bonusPaymentOf,
	bonusPayments,
	bonusWages,
	broughtInMonths,
	claimsForMonth,
	claimsOn,
	CODE_WAGE_HEADS,
	codeWages,
	commissionEarning,
	commissionGratuityPaise,
	type DateRecordFacts,
	daysOfMonth,
	daysOnRoll,
	employedOn,
	financialYearMonths,
	financialYearOf,
	gratuityProvision,
	grossFor,
	monthPay,
	monthlyTds,
	monthsAfter,
	partOfMonth,
	payrollRunChanges,
	payslipHeads,
	proofDue,
	taxForYear,
	pfBaseOf,
	pfHeadsOf,
	birthDateNeeded,
	pensionToOf,
	pfMonthOf,
	ptPeriodMonths,
	ptPersonOf,
	PAYROLL_EXPENSE_ROLES,
	rentCityCounts,
	resolveRole,
	rolesOf,
	roundMoney,
	stateLwf,
	statePt,
	stateRulesFor,
	payChangeUsedIn,
	payInsideMonth,
	toppedUpBy,
	schemesOffThatApply,
	SWITCHED_SCHEMES,
	settleCommissionRun,
	wagesWithCommission,
	istDay,
	monthEnd,
	daysInMonth,
	type AttendanceRepository,
	type BroughtInMonth,
	type CommissionRunPlan,
	type CompanyRepository,
	type SwitchedScheme,
	type AuditLogRepository,
	type EmployeeRepository,
	type IncomeTaxRules,
	type LocationRepository,
	type MonthFigures,
	type PayrollRules,
	type PayInput,
	type PayrollRunRepository,
	type StatutoryFilingRepository,
	type TaxYearInput,
	type TransactionContext,
	type TransactionManagerPort,
} from '@saha-textile/core-domain';

import type { AuthenticatedPrincipal } from '../auth/session.guard';
import { addingOnce } from '../common/once/adding-once';
import { CashPayments } from '../cash/cash-payments';
import { ClaimsService } from '../cash/claims.service';
import { codedRefusal } from '../common/coded-refusal';
import { commissionLedgers } from '../commission/commission-ledgers';
import { CommissionPayrollService } from '../commission/commission-payroll.service';
import { checkDay, type DayChecks } from '../date-rules/check-day';
import { datePersonOf } from '../date-rules/date-person';
import { DateRulesService } from '../date-rules/date-rules.service';
import { PersonDaysCheck } from '../date-rules/person-days';
import { inTheSheetOf } from '../date-rules/records-attendance';
import { bonusPaidFacts, salaryPaidFacts } from '../date-rules/records-payroll';
import { type DetailSave, DetailChangesService } from '../details/detail-changes.service';
import { NO_PAPERS_BY_HAND } from '../infra/steps-by-hand';
import {
	ATTENDANCE_REPOSITORY,
	AUDIT_LOG_REPOSITORY,
	COMPANY_REPOSITORY,
	EMPLOYEE_REPOSITORY,
	LOCATION_REPOSITORY,
	PAYROLL_RUN_REPOSITORY,
	STATUTORY_FILING_REPOSITORY,
	TRANSACTION_MANAGER,
} from '../infra/tokens';
import { changedFields } from '../infra/settings-log';
import { factsOf, factsWhenPaid, salaryOfMonth, workplaceOf } from '../documents/payslip-facts';
import { accountsRefusal } from '../ledger/accounts-refusal';
import { LedgerService } from '../ledger/ledger.service';
import { roleLedgerId } from '../ledger/ledgers-named';
import { TdsService } from '../ledger/tds.service';
import { DocumentNumbersService } from '../orders-setup/document-numbers.service';
import { AttendanceDaysService } from './attendance-days';
import { cashPaymentsOf, holdsMoney, isCashOrBank, movesAsCash } from './money-ledger';
import { OpeningPayService } from './opening-pay';
import { PayrollRulesService } from './payroll-rules.service';
import { PayslipEditsService, applyEdits, chargesOf, taxKept } from './payslip-edits';
import { switchedOffSchemes } from './switched-off';

const refuse = (code: string) => new BadRequestException(accountsRefusal(code));
/** More of a person's advance than is still due and not asked for by another month's run: never recovered twice. */
const advanceOver = (name: string, askedPaise: number, duePaise: number) =>
	new BadRequestException(
		accountsRefusal('payroll_advance_over', { name, askedINR: askedPaise / 100, dueINR: duePaise / 100 }),
	);
/** The draft no longer says what it would say if it were prepared now; the people it differs for are named. */
const prepareAgain = (names: readonly string[]) =>
	new ConflictException(accountsRefusal('payroll_prepare_again', { names: names.join(', ') }));
const paise = (inr: number) => Math.round(inr * 100);
/**
 * The approved run that would take more of a person's advance than `duePaise` (what a payroll may take of it) when it
 * is posted, with what it takes: what is due is not lowered below that until the run is posted.
 */
export async function approvedRunAsking(
	runs: Pick<PayrollRunRepository, 'list'>,
	employeeId: string,
	duePaise: number,
): Promise<{ month: string; askedINR: number } | null> {
	const approved = (await runs.list())
		.filter((run) => run.status === 'approved')
		.sort((a, b) => a.month.localeCompare(b.month));
	let askedPaise = 0;
	for (const run of approved) {
		askedPaise += run.rows.find((row) => row.employeeId === employeeId)?.advancePaise ?? 0;
		if (askedPaise > duePaise) return { month: run.month, askedINR: askedPaise / 100 };
	}
	return null;
}
export const refuseAdvanceInRun = (run: { month: string; askedINR: number }) =>
	new BadRequestException(accountsRefusal('employee_advance_in_run', run));
const mask = (value: string) => (value ? `••••${value.slice(-4)}` : '');

/**
 * What of an employee the edit log names beside their login and their pay, never what the server keeps for itself; the two
 * sealed numbers as the form masks them.
 */
function detailsChanged(before: Employee, after: Employee): AuditFieldDiff[] {
	const details = ({
		userId: _login,
		structure: _heads,
		ctcYearINR: _ctc,
		salaryHistory: _earlier,
		openingPay: _brought,
		repayInCashINR: _ownPart,
		unreadable: _sealed,
		...rest
	}: Employee) => rest;
	return changedFields(details(before), details(after)).map((diff) => {
		const sealed = SealedNumber.options.find((name) => name === diff.field);
		return sealed ? { field: sealed, before: mask(before[sealed]), after: mask(after[sealed]) } : diff;
	});
}

const pay = PAYROLL_EXPENSE_ROLES;

/**
 * The payroll ledgers, by name, and the group each sits in. The expense heads also carry a role (owner, 29 Nov 2026),
 * so the company profit and loss lists them under employee benefits and other expenses, and a renamed one is still found.
 */
export const PAYROLL_LEDGERS = {
	salaries: { name: 'Salaries and wages', group: 'indirect_expenses', role: pay.salaries },
	employerPf: { name: 'Employer PF contribution', group: 'indirect_expenses', role: pay.employerPf },
	employerEsi: { name: 'Employer ESI contribution', group: 'indirect_expenses', role: pay.employerEsi },
	// Brief 26 B13: in groups the balance sheet reads (Other current liabilities, Provisions), never straight under
	// Current liabilities, where no line of the statement found them.
	salaryPayable: { name: 'Salary payable', group: 'provisions' },
	pfPayable: { name: 'PF payable', group: 'duties_and_taxes' },
	esiPayable: { name: 'ESI payable', group: 'duties_and_taxes' },
	ptPayable: { name: 'Professional tax payable', group: 'duties_and_taxes' },
	employerLwf: { name: 'Employer labour welfare fund', group: 'indirect_expenses', role: pay.employerLwf },
	lwfPayable: { name: 'Labour welfare fund payable', group: 'duties_and_taxes' },
	gratuity: { name: 'Gratuity', group: 'indirect_expenses', role: pay.gratuity },
	gratuityProvision: { name: 'Provision for gratuity', group: 'provisions' },
	bonus: { name: 'Bonus', group: 'indirect_expenses', role: pay.bonus },
	bonusPayable: { name: 'Bonus payable', group: 'provisions' },
	// Brief 26 PE2: lines added to payslips: reimbursements paid beside the wages, and other deductions held.
	reimbursements: { name: 'Staff reimbursements', group: 'indirect_expenses', role: pay.reimbursements },
	otherDeductions: { name: 'Other salary deductions payable', group: 'provisions' },
	// F-20 (audit, 12 Dec 2026): salary paid over to someone who has left and will not be recovered, with its reason.
	overpaymentWrittenOff: { name: 'Salary overpaid, written off', group: 'indirect_expenses' },
} as const;

/**
 * A payroll ledger by its role, else by name in its group, made (with its role) when the chart doesn't have it. The
 * run posts to these, and paying a return (F-19, audit 12 Dec 2026) clears the same payable. It is made under a fixed id:
 * two first uses at the same moment make one, or the run would owe the salaries on one and pay them from the other.
 */
export async function payrollLedger(
	ledger: Pick<LedgerService, 'chart' | 'saveLedger' | 'addLedger'>,
	which: keyof typeof PAYROLL_LEDGERS,
	by: string | null,
): Promise<string> {
	const entry: { name: string; group: string; role?: string } = PAYROLL_LEDGERS[which];
	const { name, group, role } = entry;
	const onceId = role ? roleLedgerId(role) : `led_payroll_${which}`;
	const chart = await ledger.chart();
	// Found first by its role, or by its id where it plays none, so one renamed on Accounts › Ledgers is still the same.
	const playing = chart.ledgers.find(
		(l) => l.active !== false && (role ? rolesOf(l).includes(role) : l.id === onceId),
	);
	if (playing) return playing.id;
	const holder = chart.groups.find((g) => g.systemKey === group);
	if (!holder) throw refuse('books_not_set_up');
	const found = chart.ledgers.find((l) => l.groupId === holder.id && l.name === name);
	if (found) return found.id;
	// Brief 26 B13: books made before the payables moved to Duties and taxes and Provisions hold the same ledger
	// straight under Current liabilities, where the balance sheet never read it: move it, balance and all.
	const before = chart.groups.find((g) => g.systemKey === 'current_liabilities');
	const old = before && chart.ledgers.find((l) => l.groupId === before.id && l.name === name);
	if (old) {
		await ledger.saveLedger(old.id, { name, groupId: holder.id, active: old.active, expectedUpdatedAt: null }, by);
		return old.id;
	}
	const write = { name, groupId: holder.id, active: true, expectedUpdatedAt: null };
	return (await ledger.addLedger(write, by, role ? [role] : [], onceId)).id;
}

/** The brought-in months from one month up to another (not counted). */
const between = (months: readonly BroughtInMonth[], from: string, before: string) =>
	months.filter((m) => m.month >= from && m.month < before);

/** Audit A-70: a person's answer for cash above the day's limit, kept on their payment; nothing for one within it. */
const answerOf = (answers: ReadonlyMap<string, CashOverLimit | null>, employeeId: string) => {
	const cashOverLimit = answers.get(employeeId);
	return cashOverLimit ? { cashOverLimit } : {};
};

/** One person's pay so far in the financial year, from the runs before this month (TX). */
export interface YearToDate {
	grossPaise: number;
	tdsPaise: number;
	pfPaise: number;
	ptPaise: number;
	hraPaise: number;
	basicDaPaise: number;
}

/** GL-1: `broughtIn` is what this company paid them earlier in the year, before the books start: its own pay as well. */
export function yearToDate(
	runs: readonly PayrollRun[],
	employeeId: string,
	broughtIn: readonly BroughtInMonth[] = [],
): YearToDate {
	const out: YearToDate = { grossPaise: 0, tdsPaise: 0, pfPaise: 0, ptPaise: 0, hraPaise: 0, basicDaPaise: 0 };
	const paid = runs.flatMap((r) => r.rows).filter((r) => r.employeeId === employeeId);
	for (const row of [...broughtIn.map((b) => b.row), ...paid]) {
		// Sales commission is salary for TDS only when the payroll rules of its month count it (CA X1.2).
		out.grossPaise += grossFor('tds', row);
		// Tax taken beside the TDS line (a tax adjustment added to a payslip) is tax deducted so far as well.
		out.tdsPaise += incomeTaxDeducted(row);
		out.pfPaise += row.pfEmployeePaise;
		out.ptPaise += row.ptPaise;
		out.hraPaise += row.headsPaise?.['hra'] ?? 0;
		out.basicDaPaise += (row.headsPaise?.['basic'] ?? 0) + (row.headsPaise?.['da'] ?? 0);
	}
	return out;
}

/**
 * The year so far with the bonus a person was paid in it, up to a month: salary of the month it was paid, which that
 * month's run taxes (one paid after its month's run is taxed by the next).
 */
export const withBonus = (
	ytd: YearToDate,
	person: Pick<Employee, 'bonusPaid'>,
	month: string,
	from = `${financialYearOf(month).slice(0, 4)}-04`,
): YearToDate => ({ ...ytd, grossPaise: ytd.grossPaise + bonusPaidIn(person, from, month) });

/**
 * TX1: the year's tax for one person and this month's share. The year is what was paid in the earlier months, this
 * month, and a full month for each month left (to March, or to the month they leave), with an earlier employer's
 * salary and TDS from their declaration; declared deductions count until the proof month, then only those with proof.
 * The month's TDS is the year's tax less what was deducted, spread over the months left with this one.
 */
export function taxWorkingFor(input: {
	employee: Pick<Employee, 'taxRegime' | 'dateOfBirth' | 'taxDeclarations' | 'leftOn'>;
	month: string;
	ytd: YearToDate;
	thisMonth: MonthFigures;
	fullMonth: MonthFigures;
	rules: IncomeTaxRules;
	regime: 'new' | 'old' | null;
}) {
	const year = financialYearOf(input.month);
	const declared = input.employee.taxDeclarations.find((d) => d.year === year) ?? null;
	const regime = input.regime ?? declared?.regime ?? input.employee.taxRegime;
	const after = monthsAfter(input.month, input.employee.leftOn);
	const proof = proofDue(input.month, input.rules.proofFromMonth);
	const counts = (rupees: number, proven: boolean) => (proof && !proven ? 0 : paise(rupees));
	const year12 = (pick: (m: MonthFigures) => number, ytd: number) =>
		ytd + pick(input.thisMonth) + pick(input.fullMonth) * after;
	const band = ageBand(input.employee.dateOfBirth, year);
	// Brief 26 TX3: section 126's two groups; the family is senior by the employee's age or the spouse's as declared.
	const parentsProof = !!declared?.proof.s126Parents;
	const health = {
		selfPaise: counts(declared?.s80dINR ?? 0, !!declared?.proof.s80d),
		selfCheckupPaise: counts(declared?.s126SelfCheckupINR ?? 0, !!declared?.proof.s80d),
		selfSenior: band !== 'below_60' || !!declared?.s126SpouseSenior,
		parentsPaise: counts(declared?.s126ParentsINR ?? 0, parentsProof),
		parentsCheckupPaise: counts(declared?.s126ParentsCheckupINR ?? 0, parentsProof),
		parentsSenior: !!declared?.s126ParentsSenior,
		seniorMedicalPaise: counts(declared?.s126SeniorMedicalINR ?? 0, parentsProof),
		selfSeniorMedicalPaise: counts(declared?.s126SelfSeniorMedicalINR ?? 0, !!declared?.proof.s80d),
	};
	// TX5: the rent city against the version's list; a declaration saved before keeps its yes/no.
	const metro =
		declared?.rentCity === undefined ? !!declared?.metroCity : rentCityCounts(declared.rentCity, input.rules);
	const yearInput: TaxYearInput = {
		regime,
		ageBand: band,
		salaryPaise: year12((m) => m.grossPaise, input.ytd.grossPaise) + paise(declared?.previousSalaryINR ?? 0),
		hraPaise: year12((m) => m.hraPaise, input.ytd.hraPaise),
		basicDaPaise: year12((m) => m.basicDaPaise, input.ytd.basicDaPaise),
		pfPaise: year12((m) => m.pfPaise, input.ytd.pfPaise),
		professionalTaxPaise: year12((m) => m.ptPaise, input.ytd.ptPaise),
		rentPaise: counts((declared?.rentMonthlyINR ?? 0) * 12, !!declared?.proof.rent),
		metro,
		s80cPaise: counts(declared?.s80cINR ?? 0, !!declared?.proof.s80c),
		s80dPaise: counts(declared?.s80dINR ?? 0, !!declared?.proof.s80d),
		health,
		homeLoanInterestPaise: counts(declared?.homeLoanInterestINR ?? 0, !!declared?.proof.homeLoan),
	};
	const working = taxForYear(yearInput, input.rules);
	const deductedBeforePaise = input.ytd.tdsPaise + paise(declared?.previousTdsINR ?? 0);
	const monthsLeft = after + 1;
	return {
		regime,
		input: yearInput,
		working,
		deductedBeforePaise,
		monthsLeft,
		declarationsCount: !proof,
		monthPaise: monthlyTds(working.taxPaise, deductedBeforePaise, monthsLeft),
	};
}

/** A total split across weights, whole rupees each, the remainder on the last share that has weight. */
export function allocate(totalPaise: number, weights: readonly number[]): number[] {
	const all = weights.reduce((s, w) => s + w, 0);
	if (!all) return weights.map(() => 0);
	const out = weights.map((w) => Math.floor((totalPaise * w) / all / 100) * 100);
	const last = weights.findLastIndex((w) => w > 0);
	out[last] = (out[last] as number) + totalPaise - out.reduce((s, v) => s + v, 0);
	return out;
}

/** Why a month's payroll can't be posted on a day: its own month still running, or what the books would refuse. */
interface PostHold {
	code: 'payroll_month_not_over' | NonNullable<Awaited<ReturnType<LedgerService['postingHold']>>>;
	params: Record<string, string>;
}

/**
 * Payroll (accounts brief S). Employees with their statutory details (Aadhaar and bank numbers sealed, shown masked
 * unless the person may lock the books, each full view logged: D29); a month's attendance locked before the run; the
 * run prepared from it with the rules in force, approved, posted as one journal per location, and paid from a bank.
 */
@Injectable()
export class PayrollService {
	constructor(
		@Inject(EMPLOYEE_REPOSITORY) private readonly employees: EmployeeRepository,
		@Inject(ATTENDANCE_REPOSITORY) private readonly attendance: AttendanceRepository,
		@Inject(PAYROLL_RUN_REPOSITORY) private readonly runs: PayrollRunRepository,
		@Inject(LedgerService)
		private readonly ledger: Pick<
			LedgerService,
			| 'chart'
			| 'addLedger'
			| 'saveLedger'
			| 'post'
			| 'postingHold'
			| 'voucher'
			| 'voucherByKey'
			| 'undoHold'
			| 'undoByKeys'
		>,
		@Inject(TRANSACTION_MANAGER) private readonly transactions: TransactionManagerPort,
		@Inject(AUDIT_LOG_REPOSITORY) private readonly audit: Pick<AuditLogRepository, 'append'>,
		@Inject(PayrollRulesService) private readonly rules: Pick<PayrollRulesService, 'forMonth' | 'usedBy'>,
		@Inject(LOCATION_REPOSITORY) private readonly locations: Pick<LocationRepository, 'list'>,
		@Inject(DocumentNumbersService) private readonly numbers: Pick<DocumentNumbersService, 'issue'>,
		@Optional()
		@Inject(COMPANY_REPOSITORY)
		private readonly company: Pick<CompanyRepository, 'getFeatures'> | null = null,
		/**
		 * F-20 (audit, 12 Dec 2026): the leave record a sheet not yet saved starts from, and its lock is checked against.
		 * Its calendars also say whether only closed days are left in a month (without it, none is posted early).
		 */
		@Optional()
		@Inject(AttendanceDaysService)
		private readonly leaveRecord: Pick<
			AttendanceDaysService,
			'fromLeaveRecord' | 'onlyClosedDaysLeft'
		> | null = null,
		/**
		 * Salesman and commission brief (d3, S6–S8): what each person's Sales commission adds to the run, the claim that
		 * marks it paid on approval, and what the posting clears from the on-hold ledger. Not optional where the app wires
		 * it (a missing one stops the start-up instead of silently paying no commission).
		 */
		@Inject(CommissionPayrollService)
		private readonly commission: Pick<CommissionPayrollService, 'plans' | 'claim' | 'clearing'> | null = null,
		/** NB-01: what stands on a posted run (its returns filed or paid, its salary TDS paid), read before its undo. */
		@Optional()
		@Inject(STATUTORY_FILING_REPOSITORY)
		private readonly statutory: Pick<StatutoryFilingRepository, 'list' | 'payments'> | null = null,
		@Optional()
		@Inject(TdsService)
		private readonly salaryTds: Pick<TdsService, 'salaryTdsPaid'> | null = null,
		/** GL-1: checks and logs a person's pay from before the books start when their record is saved. */
		@Inject(OpeningPayService)
		private readonly openingPay: Pick<OpeningPayService, 'check' | 'log'> | null = null,
		/**
		 * Staff expense claims approved to go with a salary: the run holds them beside the wages, its approval takes them,
		 * its posting clears them and its payment pays them back. The app always wires it.
		 */
		@Inject(ClaimsService)
		private readonly claims: Pick<ClaimsService, 'waitingForSalary' | 'takenByRun' | 'paidByRun'> | null = null,
		/** Audit A-70: pay and a bonus in cash: the box's place, and the day's limit on cash to one person. */
		@Inject(CashPayments)
		private readonly cash: Pick<CashPayments, 'leaves' | 'answersFor'> | null = null,
		/** The date rules: the day money left. The app always wires it. */
		@Inject(DateRulesService)
		private readonly dates: DayChecks | null = null,
		/** The days a person joined, left and was born on, and what limits each. The app always wires it. */
		@Inject(PersonDaysCheck)
		private readonly personDays: Pick<PersonDaysCheck, 'check'> | null = null,
		/** PE4: keeps a published run's edited figures as the salary. The app always wires it. */
		@Inject(PayslipEditsService)
		private readonly edits: Pick<PayslipEditsService, 'keep'> | null = null,
		/** What kind of change a new name is, once payslips carry the old one. The app always wires it. */
		@Inject(DetailChangesService)
		private readonly details: Pick<DetailChangesService, 'keep'> = NO_PAPERS_BY_HAND,
	) {}

	switchedOff(): Promise<Set<SwitchedScheme>> {
		return switchedOffSchemes(this.company);
	}

	private mayseeWhole(principal: AuthenticatedPrincipal | undefined) {
		return !!principal?.permissions.includes('accounts.lock');
	}

	private async view(list: Employee[], principal: AuthenticatedPrincipal | undefined): Promise<EmployeeView[]> {
		const whole = this.mayseeWhole(principal);
		if (whole && list.some((e) => e.aadhaar || e.bankAccount))
			await this.audit.append({
				id: `aud_${randomUUID()}`,
				// Only someone signed in with accounts.lock sees the whole numbers.
				actorUserId: (principal as AuthenticatedPrincipal).userId,
				targetUserId: null,
				audience: 'admin',
				action: 'payroll.employee.view_full',
				entityType: 'employee',
				entityId: list.length === 1 ? (list[0] as Employee).id : null,
				severity: 'info',
				retentionTier: 'financial_security',
				diffs: [],
				metadata: { count: list.length },
				requestId: null,
				ipHash: null,
				createdAt: new Date().toISOString(),
			} as never);
		const runs = list.some((e) => (e.salaryHistory?.length ?? 0) > 1) ? await this.runs.list() : [];
		return list.map((e) => ({
			...e,
			...(whole
				? { masked: false }
				: { aadhaar: mask(e.aadhaar), bankAccount: mask(e.bankAccount), masked: true }),
			...(payChangeUsedIn(e, runs) ? { payByRevision: true } : {}),
		}));
	}

	async listEmployees(principal: AuthenticatedPrincipal | undefined): Promise<EmployeeView[]> {
		return this.view(await this.employees.list(), principal);
	}

	private async employee(id: string): Promise<Employee> {
		const employee = await this.employees.get(id);
		if (!employee) throw new NotFoundException(accountsRefusal('employee_not_found'));
		return employee;
	}

	private keyed<T>(work: () => Promise<T>): Promise<T> {
		return work().catch((error: unknown) => {
			if (error instanceof Error && error.message === 'payroll_pii_key_missing')
				throw refuse('payroll_pii_key_missing');
			if (error instanceof Error && error.message === 'employee_changed')
				throw new ConflictException(accountsRefusal('employee_changed'));
			// A claim the run holds was paid back another way at this very moment: the draft is prepared again.
			if (error instanceof Error && error.message === 'expense_claim_changed') throw prepareAgain([]);
			// The unique key on the login refused the write: someone linked the login at the same moment.
			if (error instanceof Error && error.message === 'employee_login_taken')
				throw new ConflictException(accountsRefusal('employee_login_taken'));
			throw error;
		});
	}

	/**
	 * Owner lock (12 Dec 2026): the State a person's professional tax follows is their work location's, never a State
	 * assumed; the one kept or sent stands only for a location no longer listed.
	 */
	private async stateOfWork(locationId: string, kept: string | undefined): Promise<string> {
		const state = (await this.locations.list()).find((l) => l.id === locationId)?.stateCode ?? kept;
		if (!state) throw refuse('employee_state_unknown');
		return state;
	}

	/**
	 * A login is one person's: My attendance, a person's own calendar and leave are found by it, so a login already
	 * linked to another employee is refused (`employee_login_taken`) instead of leaving two people to one login. Two
	 * saves at the same moment are decided by the unique key on the login (`once-per.ts`), which answers the same.
	 */
	private async loginFree(userId: string | null, employeeId: string | null): Promise<void> {
		if (!userId) return;
		const taken = (await this.employees.list()).some((e) => e.userId === userId && e.id !== employeeId);
		if (taken) throw new ConflictException(accountsRefusal('employee_login_taken'));
	}

	/** IB-6: a login linked to a person or taken off them: who did it, and which logins, in the audit log. */
	private async logLogin(
		before: Employee | null,
		after: Employee,
		principal: AuthenticatedPrincipal | undefined,
		now: Date,
		context?: TransactionContext,
	): Promise<void> {
		const was = before?.userId ?? null;
		if (was === after.userId) return;
		await this.audit.append(
			{
				id: `aud_${randomUUID()}`,
				actorUserId: principal?.userId ?? null,
				targetUserId: after.userId ?? was,
				audience: 'admin',
				action: 'payroll.employee.login',
				entityType: 'employee',
				entityId: after.id,
				severity: 'info',
				retentionTier: 'books',
				diffs: [{ field: 'userId', before: was, after: after.userId }],
				metadata: { name: after.name },
				requestId: null,
				ipHash: null,
				userAgentHash: null,
				createdAt: now.toISOString(),
			},
			context,
		);
	}

	/**
	 * What a save of the employee's form changed, each field from what to what: the pay on one line (one agreed in Revise
	 * pay has its own), everything else on another. The login and the pay from before the books have lines of their own.
	 */
	private async logForm(
		before: Employee,
		after: Employee,
		principal: AuthenticatedPrincipal | undefined,
		now: Date,
		context: TransactionContext,
		said: Record<string, unknown>,
	): Promise<void> {
		const pay = ({ structure, ctcYearINR }: Employee) => ({ structure, ctcYearINR });
		const lines = [
			['payroll.employee.pay', changedFields(pay(before), pay(after)), {}],
			['payroll.employee.details', detailsChanged(before, after), said],
		] as const;
		for (const [action, diffs, answered] of lines) {
			if (!diffs.length) continue;
			await this.audit.append(
				AuditLog.parse({
					id: `aud_${randomUUID()}`,
					actorUserId: principal?.userId ?? null,
					audience: 'admin',
					action,
					entityType: 'employee',
					entityId: after.id,
					retentionTier: 'financial_security',
					diffs,
					metadata: { name: after.name, ...answered },
					createdAt: now.toISOString(),
				}),
				context,
			);
		}
	}

	async createEmployee(
		write: EmployeeWrite,
		now = new Date(),
		principal?: AuthenticatedPrincipal,
	): Promise<Employee> {
		await this.loginFree(write.userId, null);
		await this.openingPay?.check(null, write, principal);
		const employee: Employee = {
			...write,
			ptState: await this.stateOfWork(write.locationId, write.ptState),
			id: `emp_${randomUUID()}`,
			createdAt: now.toISOString(),
			updatedAt: now.toISOString(),
			version: 0,
		};
		await this.personDays?.check(null, employee, datePersonOf(principal), now);
		if (birthDateNeeded(employee)) throw refuse('employee_birth_date_needed');
		const adding = async (context: TransactionContext): Promise<Employee> => {
			await this.employees.insert(employee, context);
			await this.openingPay?.log(null, employee, principal, now, context);
			await this.logLogin(null, employee, principal, now, context);
			return employee;
		};
		return this.keyed(() => addingOnce(this.transactions, 'payrollEmployee', adding, ({ id }) => ({ id })));
	}

	/** The second answer to an employee who was added: as the list shows them, by what the person may see now. */
	async added(id: string, principal: AuthenticatedPrincipal | undefined): Promise<EmployeeView> {
		const [view] = await this.view([await this.employee(id)], principal);
		return view as EmployeeView;
	}

	/** A masked number sent back unchanged keeps the stored one. */
	async updateEmployee(
		id: string,
		edit: EmployeeEdit,
		now = new Date(),
		principal?: AuthenticatedPrincipal,
	): Promise<Employee> {
		const current = await this.employee(id);
		const { version, change, ...write } = edit;
		await this.loginFree(write.userId, id);
		await this.openingPay?.check(current, write, principal);
		// The part to be repaid in cash is the server's own; it is never more than what is due.
		const repayInCashINR = Math.min(current.repayInCashINR ?? 0, write.advanceDueINR);
		await this.advanceKept(current, { advanceDueINR: write.advanceDueINR, repayInCashINR });
		const keep = (sent: string, stored: string) => (sent.startsWith('••••') ? stored : sent);
		const ptState = await this.stateOfWork(write.locationId, write.ptState ?? current.ptState);
		const { pay, drafts } = await this.payTyped(current, write);
		const next: Employee = {
			...current,
			...write,
			...pay,
			repayInCashINR,
			ptState,
			aadhaar: keep(write.aadhaar, current.aadhaar),
			bankAccount: keep(write.bankAccount, current.bankAccount),
			updatedAt: now.toISOString(),
		};
		await this.personDays?.check(current, next, datePersonOf(principal), now);
		if (birthDateNeeded(next)) throw refuse('employee_birth_date_needed');
		return this.keyed(() =>
			this.transactions.withTransaction(async (context) => {
				// A run being approved on the old pay at this very moment: one of the two waits, then finds the other's.
				for (const draft of drafts) await this.save(draft, draft.version, context);
				const saved = await this.employees.save(next, version, context);
				const answer = { change, by: principal?.userId ?? null, now };
				const said = await this.renamed(current, saved, answer, context);
				await this.openingPay?.log(current, saved, principal, now, context);
				await this.logLogin(current, saved, principal, now, context);
				await this.logForm(current, saved, principal, now, context, said);
				return saved;
			}),
		);
	}

	/**
	 * A new name. Payslips already given keep the name of their month, so once there is one the save says what kind of
	 * change it is. A month not paid yet takes the new name in the same step: the name on a run is a copy of the
	 * employee's until its payslips are given, and kept as issued on purpose from then on.
	 */
	private async renamed(
		before: Employee,
		after: Employee,
		answer: Pick<DetailSave<DetailRow>, 'change' | 'by' | 'now'>,
		context: TransactionContext,
	): Promise<Record<string, unknown>> {
		const { id, name } = after;
		if (name === before.name) return {};
		const { said } = await this.details.keep<DetailRow & { name: string }>(
			{
				...answer,
				subject: { kind: 'employee', id },
				rows: undefined,
				present: { name: before.name },
				next: { name },
				madeAt: before.createdAt,
			},
			context,
		);
		for (const run of await this.runs.list(context)) {
			if (run.status === 'paid' || !run.rows.some((row) => row.employeeId === id)) continue;
			const rows = run.rows.map((row) => (row.employeeId === id ? { ...row, name } : row));
			await this.save({ ...run, rows }, run.version, context);
		}
		return said;
	}

	/**
	 * The pay typed in the employee's form. After a pay change an approved month has used, only Revise pay changes it
	 * (`payChangeUsedIn`). A change no approved month has reached is put right here: its dated version takes the same
	 * heads and CTC in the same save, so the two never say different pay, and the drafts that hold the person are saved
	 * over the version read. Heads sent without a CTC no longer give the one on file: it goes. A change that starts
	 * inside a month is not made a cut here either (`payInsideMonth`): a cut starts on the 1st.
	 */
	private async payTyped(
		current: Employee,
		write: Pick<Employee, 'structure' | 'ctcYearINR'>,
	): Promise<{ pay: Pick<Employee, 'ctcYearINR' | 'salaryHistory'>; drafts: PayrollRun[] }> {
		const heads = Object.keys(current.structure) as (keyof Employee['structure'])[];
		const typed = heads.some((head) => write.structure[head] !== current.structure[head]);
		const before = current.ctcYearINR ?? null;
		const ctcYearINR = write.ctcYearINR === undefined ? (typed ? null : before) : write.ctcYearINR;
		if (!typed && ctcYearINR === before) return { pay: {}, drafts: [] };
		const [first, ...changes] = current.salaryHistory ?? [];
		const last = changes.pop();
		if (!first || !last) return { pay: { ctcYearINR }, drafts: [] };
		const runs = await this.runs.list();
		const month = payChangeUsedIn(current, runs);
		if (month) throw new BadRequestException(accountsRefusal('employee_pay_by_revision', { month }));
		const earlier = changes.at(-1) ?? first;
		const { joinedOn, leftOn } = current;
		const change = { from: last.from, now: earlier.structure, next: write.structure, joinedOn, leftOn };
		const lower = structureTotal(write.structure) < structureTotal(current.structure);
		if (lower && payInsideMonth({ ...change, after: earlier.from })?.cut)
			throw new BadRequestException(
				accountsRefusal('employee_cut_inside_month', { month: last.from.slice(0, 7) }),
			);
		return {
			pay: {
				ctcYearINR,
				salaryHistory: [first, ...changes, { ...last, structure: write.structure, ctcYearINR }],
			},
			drafts: runs.filter(
				(run) => run.status === 'draft' && run.rows.some((row) => row.employeeId === current.id),
			),
		};
	}

	/** An advance is not lowered by hand below what an approved run is about to take off it. */
	private async advanceKept(
		current: Employee,
		owed: Pick<Employee, 'advanceDueINR' | 'repayInCashINR'>,
	): Promise<void> {
		const leftPaise = advanceFromPay(owed);
		if (leftPaise >= advanceFromPay(current)) return;
		const run = await approvedRunAsking(this.runs, current.id, leftPaise);
		if (run) throw refuseAdvanceInRun(run);
	}

	/** Who is on the payroll in a month: joined by its end and not gone before it began. */
	private onRoll(e: Employee, month: string) {
		return e.joinedOn <= monthEnd(month) && (!e.leftOn || e.leftOn >= `${month}-01`);
	}

	/**
	 * F-20 (audit, 12 Dec 2026): what the leave record gives each person on the roll for a month: their days employed
	 * less leave without pay, paid leave as leave, weekly offs and holidays paid; with no daily attendance kept, the days
	 * employed alone.
	 */
	private async expectedRows(month: string): Promise<Attendance['rows']> {
		if (this.leaveRecord) return this.leaveRecord.fromLeaveRecord(month);
		return (await this.employees.list())
			.filter((e) => this.onRoll(e, month))
			.map((e) => ({ employeeId: e.id, paidDays: daysOnRoll(month, e), leaveTaken: 0, note: '' }));
	}

	/**
	 * S8: the month's attendance; until it is saved, each person on the roll from their days employed and the leave
	 * record (F-20), never full days for someone who joined or left inside the month or was on leave without pay.
	 */
	async getAttendance(month: string): Promise<Attendance> {
		const saved = await this.attendance.get(month);
		if (saved) return saved;
		return {
			month,
			daysInMonth: daysInMonth(month),
			rows: await this.expectedRows(month),
			lockedAt: null,
			lockedBy: null,
			version: 0,
		};
	}

	/** F-20: a locked month's rows whose paid days or leave differ from what the leave record gives. */
	private async leaveDifferences(month: string, rows: Attendance['rows']): Promise<AttendanceLeaveDifference[]> {
		const expected = new Map((await this.expectedRows(month)).map((r) => [r.employeeId, r]));
		return rows.flatMap((r) => {
			const want = expected.get(r.employeeId);
			const paidDays = want?.paidDays ?? 0;
			const leaveTaken = want?.leaveTaken ?? 0;
			return r.paidDays === paidDays && r.leaveTaken === leaveTaken
				? []
				: [
						{
							employeeId: r.employeeId,
							paidDays: r.paidDays,
							expectedPaidDays: paidDays,
							leaveTaken: r.leaveTaken,
							expectedLeaveTaken: leaveTaken,
						},
					];
		});
	}

	/**
	 * The days of a month's sheet, by the date rules: the month has begun, and an extra day lies in it, up to today, since
	 * that month's salary pays it. What the saved sheet already holds is not judged again.
	 */
	private async sheetDays(
		month: string,
		rows: Attendance['rows'],
		before: Attendance | null,
		principal: AuthenticatedPrincipal | undefined,
		now: Date,
	): Promise<void> {
		const by = { person: datePersonOf(principal), now };
		await this.dates?.check('attendance.month', month, { ...by, saved: before?.month, path: 'month' });
		const keyOf = (employeeId: string, day: string) => `${employeeId} ${day}`;
		const held = new Set(
			(before?.rows ?? []).flatMap((r) => (r.extraDays ?? []).map((x) => keyOf(r.employeeId, x.day))),
		);
		// Each day is asked about once, at the first row that adds it.
		const added = new Map<string, string>();
		rows.forEach((r, at) =>
			(r.extraDays ?? []).forEach((x, n) => {
				if (!held.has(keyOf(r.employeeId, x.day)) && !added.has(x.day))
					added.set(x.day, `rows.${at}.extraDays.${n}.day`);
			}),
		);
		for (const [day, path] of added)
			await this.dates?.check('attendance.extraDay', day, { ...by, record: inTheSheetOf(month), path });
	}

	async saveAttendance(
		month: string,
		write: AttendanceWrite,
		principal: AuthenticatedPrincipal | undefined,
		now = new Date(),
	) {
		const before = await this.attendance.get(month);
		if (before?.lockedAt) {
			// AT-D2, as for the days themselves: a locked month changes only by someone with "attendance.edit" and only
			// while its run is a draft (F-20: a leaving date entered after the lock is put right this way). It stays locked.
			if (!principal?.permissions.includes('attendance.edit')) throw refuse('attendance_locked');
			const run = await this.runs.get(month);
			if (run && run.status !== 'draft') throw refuse('attendance_run_not_draft');
		}
		// The first lock is the daily attendance's own (Payroll › Attendance): it refuses a month with unmarked days or
		// requests still waiting and works out the penalties. This sheet puts a month already locked right, no more.
		if (write.lock && !before?.lockedAt) throw refuse('attendance_lock_on_days');
		if (before && before.version !== write.version)
			throw new ConflictException(accountsRefusal('attendance_changed'));
		const days = daysInMonth(month);
		if (write.rows.some((r) => r.paidDays > days)) throw refuse('attendance_days_over');
		// F-20: no one is paid for days they were not employed (joining to leaving), nor for an extra day outside them.
		const people = new Map((await this.employees.list()).map((e) => [e.id, e]));
		write.rows.forEach((r, at) => {
			const e = people.get(r.employeeId);
			if (!e) return;
			if (r.paidDays > daysOnRoll(month, e) || (r.extraDays ?? []).some((x) => !employedOn(x.day, e)))
				throw new BadRequestException({
					...codedRefusal(
						'attendance_days_outside_employment',
						'Paid days are more than the days the person was employed this month',
						`rows.${at}.paidDays`,
						{ days: daysOnRoll(month, e), joinedOn: e.joinedOn, leftOn: e.leftOn ?? '' },
					),
					message: 'attendance_days_outside_employment',
				});
		});
		await this.sheetDays(month, write.rows, before, principal, now);
		let saved: Attendance;
		try {
			saved = await this.attendance.save(
				{
					month,
					daysInMonth: days,
					rows: write.rows,
					// A sheet is never locked here: it keeps the lock the daily attendance gave it, or none.
					lockedAt: before?.lockedAt ?? null,
					lockedBy: before?.lockedAt ? before.lockedBy : null,
					version: before?.version ?? 0,
				},
				before ? before.version : null,
			);
		} catch (error) {
			if (error instanceof Error && error.message === 'attendance_changed')
				throw new ConflictException(accountsRefusal('attendance_changed'));
			throw error;
		}
		// F-20: locking (or putting a locked month right) says which rows differ from the leave record, before the run.
		return saved.lockedAt ? { ...saved, leaveDifferences: await this.leaveDifferences(month, saved.rows) } : saved;
	}

	/** TX1: one person's year worked both ways, for this month (a full month's pay, the earlier runs so far). */
	async incomeTax(employeeId: string, month: string): Promise<IncomeTaxView> {
		const e = await this.employees.get(employeeId);
		if (!e) throw new NotFoundException(accountsRefusal('employee_not_found'));
		const { pay: rules, states, incomeTax } = await this.rules.forMonth(month);
		const fyStart = `${financialYearOf(month).slice(0, 4)}-04`;
		const allRuns = await this.runs.list();
		const earlier = allRuns.filter((r) => r.month >= fyStart && r.month < month);
		const ytd = withBonus(
			yearToDate(earlier, e.id, between(broughtInMonths(e, allRuns), fyStart, month)),
			e,
			month,
		);
		const stateOf = new Map((await this.locations.list()).map((l) => [l.id, l.stateCode]));
		const stateRules = stateRulesFor(states, stateOf.get(e.locationId) ?? e.ptState);
		const structure = {
			basic: paise(e.structure.basic),
			da: paise(e.structure.da),
			hra: paise(e.structure.hra),
			special: paise(e.structure.special),
			conveyance: paise(e.structure.conveyance),
			other: paise(e.structure.other),
		};
		const days = daysInMonth(month);
		// Worked both ways as the run would deduct: a switched-off PF or ESI isn't taken (owner, 2 Dec 2026).
		const off = await this.switchedOff();
		const p = monthPay({
			structure,
			daysInMonth: days,
			paidDays: days,
			pfOn: e.pfOn && !off.has('pf'),
			esiOn: e.esiOn && !off.has('esi'),
			advanceDuePaise: 0,
			tdsPaise: 0,
			rules,
			ptFor: (gross) => (stateRules ? statePt(month, gross, stateRules, ptPersonOf(e, month)) : 0),
		});
		const full: MonthFigures = {
			grossPaise: p.grossPaise,
			pfPaise: p.pfEmployeePaise,
			ptPaise: p.ptPaise,
			hraPaise: structure.hra,
			basicDaPaise: structure.basic + structure.da,
		};
		const both = (regime: 'new' | 'old') => {
			const t = taxWorkingFor({
				employee: e,
				month,
				ytd,
				thisMonth: full,
				fullMonth: full,
				rules: incomeTax,
				regime,
			});
			return { ...t, view: { ...t.working, monthlyPaise: t.monthPaise } };
		};
		const chosen = taxWorkingFor({
			employee: e,
			month,
			ytd,
			thisMonth: full,
			fullMonth: full,
			rules: incomeTax,
			regime: null,
		});
		const old = both('old');
		return {
			year: financialYearOf(month),
			regime: chosen.regime,
			ageBand: ageBand(e.dateOfBirth, financialYearOf(month)),
			declarationsCount: chosen.declarationsCount,
			old: old.view,
			new: both('new').view,
			deductedPaise: old.deductedBeforePaise,
			monthsLeft: old.monthsLeft,
		};
	}

	/** The year's rows by month: its posted and paid runs, and the pay brought in from before the books start. */
	private async bonusRows(year: string): Promise<{ month: string; row: PayrollRow }[]> {
		const runs = (await this.runs.list()).filter((r) => r.status === 'posted' || r.status === 'paid');
		const broughtIn = (await this.employees.list()).flatMap((e) => broughtInMonths(e, runs));
		return [...broughtIn, ...runs.flatMap((r) => r.rows.map((row) => ({ month: r.month, row })))].filter(
			(r) => financialYearOf(r.month) === year,
		);
	}

	/** BN1: the year's bonus per covered person from its posted runs: wages, what was provided, what the Act asks. */
	async bonusYear(year: string): Promise<BonusYear> {
		const paidRows = await this.bonusRows(year);
		const { bonus } = await this.rules.forMonth(`${Number(year.slice(0, 4)) + 1}-03`);
		const people = new Map<string, Omit<BonusYearRow, 'paidPaise' | 'restPaise'>>();
		for (const { row } of paidRows) {
			const one = people.get(row.employeeId) ?? {
				employeeId: row.employeeId,
				name: row.name,
				wagesPaise: 0,
				providedPaise: 0,
				daysWorked: 0,
				duePaise: 0,
			};
			one.wagesPaise += row.bonusWagesPaise ?? 0;
			one.providedPaise += row.bonusPaise ?? 0;
			one.daysWorked += row.paidDays;
			people.set(row.employeeId, one);
		}
		const records = new Map((await this.employees.list()).map((e) => [e.id, e]));
		const inOne = await this.bonusNotSplit(year, [...records.values()]);
		const paidOf = (id: string) => bonusPayments(records.get(id) ?? {}).filter((p) => p.year === year);
		const total = (pick: (r: BonusYearRow) => number) => rows.reduce((sum, r) => sum + pick(r), 0);
		const rows = [...people.values()]
			.filter((r) => r.wagesPaise > 0)
			.map((r) => {
				const duePaise = bonusDue(r.wagesPaise, bonus, r.daysWorked);
				const paidPaise = paidOf(r.employeeId).reduce((sum, p) => sum + p.paise, 0);
				return { ...r, duePaise, paidPaise, restPaise: Math.max(0, duePaise - paidPaise) };
			});
		const lastMonth = financialYearMonths(year).at(-1) as string;
		const lastMonthOpen = paidRows.some((r) => r.month === lastMonth) ? null : lastMonth;
		const paidPaise = total((r) => r.paidPaise) + (inOne?.paise ?? 0);
		const restPaise = inOne ? Math.max(0, total((r) => r.duePaise) - paidPaise) : total((r) => r.restPaise);
		const partsToPay = rows.some((r) => {
			const part = bonusPaymentOf({ ...r, paid: paidOf(r.employeeId), yearOver: !lastMonthOpen });
			return part.paise > 0 || part.fromPayablePaise > 0;
		});
		const payments = new Map<string, Omit<BonusYear['payments'][number], 'voucherId'>>();
		if (inOne) payments.set(inOne.paymentId, inOne);
		for (const e of records.values())
			for (const { paymentId, paidOn, paise: amount } of paidOf(e.id)) {
				const one = payments.get(paymentId) ?? { paymentId, paidOn, people: 0, paise: 0 };
				payments.set(paymentId, {
					...one,
					people: one.people + (amount ? 1 : 0),
					paise: one.paise + amount,
				});
			}
		return {
			year,
			ratePct: bonus.ratePct,
			rows,
			providedPaise: total((r) => r.providedPaise),
			duePaise: total((r) => r.duePaise),
			paidPaise,
			restPaise,
			lastMonthOpen,
			toPay: inOne ? restPaise > 0 : partsToPay,
			payments: await Promise.all(
				[...payments.values()]
					.sort((a, b) => a.paidOn.localeCompare(b.paidOn))
					.map(async ({ paymentId, paidOn, people: paidTo, paise: amount }) => ({
						paymentId,
						paidOn,
						people: paidTo,
						paise: amount,
						voucherId: (await this.ledger.voucherByKey(bonusEntryKey(year, paymentId)))?.id ?? null,
					})),
			),
		};
	}

	/**
	 * The year's bonus paid in one entry for everyone, while nobody's record holds their part of it (release step 0128
	 * writes the parts; a year it can't divide stays so): each person was paid with a line of their own. Null when there
	 * is none, when it was undone, and once the parts are kept.
	 */
	private async bonusNotSplit(
		year: string,
		people: readonly Employee[],
	): Promise<(Omit<BonusYear['payments'][number], 'voucherId'> & { number: string; key: string }) | null> {
		const paymentId = bonusInOneEntry(year);
		if (people.some((e) => e.bonusPaid?.some((p) => p.paymentId === paymentId))) return null;
		let entry = await this.ledger.voucherByKey(bonusEntryKey(year, paymentId));
		// An entry edited since is reversed by its own next version, which stands in its place.
		while (entry?.supersededById) entry = await this.ledger.voucher(entry.supersededById);
		if (!entry || entry.reversedById) return null;
		const chart = await this.ledger.chart();
		const paid = entry.lines.filter((l) => l.creditPaise > 0 && holdsMoney(chart, l.ledgerId));
		return {
			paymentId,
			key: entry.idempotencyKey ?? bonusEntryKey(year, paymentId),
			number: entry.number,
			paidOn: entry.ownDate ?? entry.date,
			people: paid.length,
			paise: paid.reduce((sum, l) => sum + l.creditPaise, 0),
		};
	}

	/**
	 * Pays what is left of a year's bonus: each covered person's bonus on the months posted so far, less what they were
	 * paid of it before. A part can be paid before the year is over (at Puja, say), and the rest later. What the runs
	 * set aside comes off the payable, anything more is the year's bonus expense, at each person's last location.
	 *
	 * Each person's record keeps their payment, saved over the version read in the posting's own transaction, so of two
	 * presses at once one is refused, and a press sent again with its key finds the payment made. While the year's bonus
	 * stands in one entry that nobody's record holds a part of, nothing more of it is paid (`bonus_paid_in_one`).
	 */
	async payBonus(
		year: string,
		write: BonusPay,
		principal: AuthenticatedPrincipal | undefined,
		now = new Date(),
	): Promise<BonusYear> {
		const people = new Map((await this.employees.list()).map((e) => [e.id, e]));
		if ([...people.values()].some((e) => e.bonusPaid?.some((p) => p.paymentId === write.requestKey)))
			return this.bonusYear(year);
		const inOne = await this.bonusNotSplit(year, [...people.values()]);
		if (inOne) throw new ConflictException(accountsRefusal('bonus_paid_in_one', { number: inOne.number }));
		const view = await this.bonusYear(year);
		if (!view.rows.length) throw refuse('bonus_nothing');
		const lastMonth = financialYearMonths(year).at(-1) as string;
		const yearOver = !view.lastMonthOpen || write.paidOn > monthEnd(lastMonth);
		const parts = view.rows.flatMap((r) => {
			// Everyone a run paid is on the list: a person's record is never deleted.
			const e = people.get(r.employeeId) as Employee;
			const paid = bonusPayments(e).filter((p) => p.year === year);
			const part = bonusPaymentOf({ ...r, paid, yearOver });
			return part.paise || part.fromPayablePaise ? [{ e, ...part }] : [];
		});
		if (!parts.length) throw new ConflictException(accountsRefusal('bonus_paid'));
		if (parts.reduce((sum, p) => sum + p.paise, 0) !== write.restPaise)
			throw new ConflictException(accountsRefusal('bonus_changed'));
		const { inCash, stamp } = await this.paidFrom(
			write.bankLedgerId,
			{ field: 'payroll.bonusPaidOn', on: write.paidOn, record: bonusPaidFacts(year) },
			principal,
			now,
		);
		const by = principal?.userId ?? null;
		// Each person's last location in the year's rows, as the year's bonus reads them.
		const lastAt = new Map<string, string>();
		const oldestFirst = (await this.bonusRows(year)).sort((a, b) => a.month.localeCompare(b.month));
		for (const { row } of oldestFirst) lastAt.set(row.employeeId, row.locationId);
		const [expense, payable] = [await this.ledgerFor('bonus', by), await this.ledgerFor('bonusPayable', by)];
		const lines = parts.flatMap((p) => {
			const locationId = lastAt.get(p.e.id) as string;
			return [
				{ ledger: { id: payable }, locationId, debitPaise: p.fromPayablePaise },
				{ ledger: { id: expense }, locationId, debitPaise: Math.max(0, p.expensePaise) },
				{ ledger: { id: expense }, locationId, creditPaise: Math.max(0, -p.expensePaise) },
				{ ledger: { id: write.bankLedgerId }, locationId, creditPaise: p.paise },
			].filter((l) => ((l.debitPaise ?? l.creditPaise) as number) > 0);
		});
		await this.keyed(() =>
			this.transactions.withTransaction(async (context) => {
				const answers = await this.cashAnswers(
					inCash,
					parts.filter((p) => p.paise > 0).map((p) => ({ ...p.e, employeeId: p.e.id, paise: p.paise })),
					{ day: write.paidOn, pick: write.cashOverLimit, by, at: now.toISOString() },
					context,
				);
				for (const { e, paise: amount, fromPayablePaise } of parts)
					await this.employees.save(
						{
							...e,
							bonusPaid: [
								...(e.bonusPaid ?? []),
								{
									paymentId: write.requestKey,
									year,
									paidOn: write.paidOn,
									paise: amount,
									fromPayablePaise,
									...(inCash ? { inCash } : {}),
									...answerOf(answers, e.id),
								},
							],
							updatedAt: now.toISOString(),
						},
						e.version,
						context,
					);
				await this.ledger.post(
					{
						kind: 'journal',
						date: write.paidOn,
						narration: `Bonus for ${year}`,
						source: { type: 'bonus', id: year, number: null },
						// A month's payroll is dated by rule (its last day): when that month is shut it moves to the first open day by itself.
						late: 'automatic',
						idempotencyKey: bonusEntryKey(year, write.requestKey),
						stamp,
						mayPostWhenClosed: !!principal?.permissions.includes('accounts.lock'),
						lines,
					},
					context,
					by,
				);
			}),
		);
		return this.bonusYear(year);
	}

	/**
	 * Undoes one payment of a year's bonus, with a reason: its entry is turned round and each person's payment is kept
	 * as undone, in one transaction, so what it paid is left to pay again and leaves the year's tax at the next run.
	 */
	async undoBonus(
		year: string,
		write: BonusUndo,
		principal: AuthenticatedPrincipal | undefined,
		now = new Date(),
	): Promise<BonusYear> {
		const of = (p: BonusPaid) => p.year === year && p.paymentId === write.paymentId;
		const people = await this.employees.list();
		const paid = people.filter((e) => e.bonusPaid?.some(of));
		// Paid in one entry with nobody's part kept: only the entry is turned round.
		const notSplit = await this.bonusNotSplit(year, people);
		const inOne = notSplit?.paymentId === write.paymentId ? notSplit : null;
		if (!paid.length && !inOne) throw new NotFoundException(accountsRefusal('bonus_payment_not_found'));
		const standing = paid.filter((e) => bonusPayments(e).some(of));
		if (!standing.length && !inOne) return this.bonusYear(year);
		const by = principal?.userId ?? null;
		const key = inOne?.key ?? bonusEntryKey(year, write.paymentId);
		const on = write.on ?? istDay(now);
		const hold = await this.ledger.undoHold([key], on, istDay(now));
		if (hold) throw refuse(hold);
		await this.keyed(() =>
			this.transactions.withTransaction(async (context) => {
				const reversal = await this.ledger.undoByKeys(
					[key],
					{ on, reason: `Bonus for ${year} undone: ${write.reason}` },
					context,
					by,
					!!principal?.permissions.includes('accounts.lock'),
				);
				const undone = {
					on,
					reason: write.reason,
					at: now.toISOString(),
					by,
					voucherId: reversal?.id ?? null,
				};
				for (const e of standing)
					await this.employees.save(
						{
							...e,
							bonusPaid: e.bonusPaid?.map((p) => (of(p) ? { ...p, undone } : p)),
							updatedAt: now.toISOString(),
						},
						e.version,
						context,
					);
			}),
		);
		return this.bonusYear(year);
	}

	listRuns(): Promise<PayrollRun[]> {
		return this.runs.list();
	}

	/**
	 * A month's run, and on a draft whether what it was worked out from has changed since, and why it couldn't be posted
	 * today: its page says so before anyone presses Approve or Publish.
	 */
	async getRun(month: string, principal?: AuthenticatedPrincipal, now = new Date()): Promise<PayrollRunView | null> {
		const run = await this.runs.get(month);
		if (!run) return null;
		if (run.status !== 'draft') return { ...run, outOfDate: null, postHold: null };
		const postHold = await this.postHold(run, principal, now);
		const sheet = await this.attendance.get(month);
		// A month whose sheet is no longer locked cannot be worked out: it is locked, then prepared again.
		if (!sheet?.lockedAt) return { ...run, outOfDate: [], postHold };
		return { ...run, outOfDate: await this.changesSince(run, sheet, now), postHold };
	}

	/**
	 * The day a month's payroll entry carries when it is posted on `day`, or null while that month may not be posted yet.
	 * The one place that decides it, for Post, Publish and the run's page. From the month's last day on, in India, the
	 * entry carries that last day. Before it, once only closed days are left for everybody on the run, it carries the day
	 * it is posted on: the salary stays in its month, and no entry carries a day to come.
	 */
	private async entryDay({ month, rows }: Pick<PayrollRun, 'month' | 'rows'>, day: string): Promise<string | null> {
		const last = monthEnd(month);
		if (day >= last) return last;
		if (day < `${month}-01` || !this.leaveRecord) return null;
		const people = rows.map(({ employeeId }) => employeeId);
		return (await this.leaveRecord.onlyClosedDaysLeft(day, people)) ? day : null;
	}

	/** Why a month can't be posted today, or null: its own day first, then what the books take. */
	private async postHold(
		run: Pick<PayrollRun, 'month' | 'rows'>,
		principal: AuthenticatedPrincipal | undefined,
		now: Date,
	): Promise<PostHold | null> {
		const today = istDay(now);
		const on = await this.entryDay(run, today);
		if (!on) return { code: 'payroll_month_not_over', params: { month: run.month } };
		const mayPostWhenClosed = !!principal?.permissions.includes('accounts.lock');
		const shut = await this.ledger.postingHold(on, 'payroll', mayPostWhenClosed, today);
		return shut ? { code: shut, params: {} } : null;
	}

	/**
	 * PE4: the figures Publish was told to keep, kept as each person's salary once the month is in the books, in the name
	 * of the approver who answered. Post does it; what a stop in between left, Mark paid does. A second run changes no
	 * salary (its revision must start after the last one), and the answer is emptied over the version just saved: a run
	 * someone moved on at this moment is left to that step.
	 */
	private async keepAnswered(
		run: PayrollRun,
		principal: AuthenticatedPrincipal,
		now: Date,
	): Promise<PayrollStepResult> {
		const { approvedBy, keepFigures } = run;
		if (!this.edits || !approvedBy || !keepFigures?.length) return run;
		const kept = await this.edits.keep(run.month, keepFigures, { ...principal, userId: approvedBy }, now);
		const done = await this.runs.save({ ...run, keepFigures: [] }, run.version).catch((error: unknown) => {
			if (error instanceof Error && error.message === 'payroll_run_changed') return run;
			throw error;
		});
		return { ...done, kept };
	}

	/**
	 * On approval, inside its transaction: the run takes each advance recovery it holds. It must still be due after
	 * what every other approved run takes, and the person's record is saved over the version read (nothing in it
	 * changes). The runs and the person are read in that transaction, so of two runs approved at once on the same
	 * advance the second to save the person runs again and finds it taken. Posting takes it off what is due.
	 */
	private async claimAdvances(run: PayrollRun, context: TransactionContext): Promise<void> {
		const rows = run.rows.filter((row) => row.advancePaise > 0);
		if (!rows.length) return;
		const approved = (await this.runs.list(context)).filter((other) => other.status === 'approved');
		for (const row of rows) {
			const e = await this.employees.get(row.employeeId, context);
			if (!e) continue;
			const duePaise = advanceFromPay(e) - advanceAskedElsewhere(e.id, run.month, approved);
			if (row.advancePaise > duePaise) throw advanceOver(row.name, row.advancePaise, Math.max(0, duePaise));
			await this.employees.save(e, e.version, context);
		}
	}

	/** What the draft would say if it were prepared now, beside what it says; both read as a saved run is read. */
	private async changesSince(run: PayrollRun, sheet: Attendance, now: Date): Promise<PayrollRunChange[] | null> {
		const fresh = await this.workedOut(run.month, sheet, run, now);
		const [kept, fromNow] = await Promise.all([this.rules.usedBy(run), this.rules.usedBy(fresh)]);
		return payrollRunChanges(PayrollRunShape.parse(run), PayrollRunShape.parse(fresh), { kept, now: fromNow });
	}

	/**
	 * Brief 26 SR4: arrears due to a person in a month: each earlier month paid (approved, posted or paid) since their
	 * first revision, on the salary in force then for the days paid, less what it paid and arrears paid for it since.
	 */
	private async arrearsFor(e: Employee, month: string, runs: readonly PayrollRun[], rules: PayrollRules) {
		const history = e.salaryHistory ?? [];
		if (history.length < 2) return { paise: 0, pfWagesPaise: 0, byMonth: [], extraPaise: 0, extraDays: [] };
		const closed = runs.filter((r) => r.status !== 'draft' && r.month < month);
		const mine = closed.flatMap((r) =>
			r.rows.filter((x) => x.employeeId === e.id).map((x) => ({ run: r, row: x })),
		);
		const dueOn = (m: string) => salaryOfMonth(e, m);
		const heads = arrearsDue({
			since: (history[1] as (typeof history)[number]).from,
			// What the heads paid: never the extra-day pay or lines added on the payslip (2 Dec 2026).
			months: mine.map(({ run, row }) => {
				const paid = headsPaid(row);
				return {
					month: run.month,
					paidDays: row.paidDays,
					daysInMonth: daysOfMonth(run.month).length,
					paidPaise: paid.paise,
					paidPfWagesPaise: paid.pfWagesPaise,
				};
			}),
			dueOn,
			pfHeads: pfHeadsOf(rules),
			arrearsPaid: (m) =>
				mine.reduce(
					(sum, { row }) =>
						sum + (row.arrearsFor ?? []).filter((x) => x.month === m).reduce((s, x) => s + x.paise, 0),
					0,
				),
		});
		// Extra-day arrears brief (3 Dec 2026): a month whose salary in force was accepted with "heads and extra days"
		// tops up its extra days to a day of that salary, from the month's locked attendance; a day is topped up once.
		const extraMonths = [];
		for (const { run, row } of mine) {
			const version = [...history].reverse().find((v) => v.from <= monthEnd(run.month));
			if (version?.arrearsOn !== 'heads_and_extra_days' || !row.extraDayPaise) continue;
			const sheet = await this.attendance.get(run.month);
			if (!sheet) continue;
			const worked = sheet.rows.find((a) => a.employeeId === e.id)?.extraDays ?? [];
			extraMonths.push({ month: run.month, daysInMonth: sheet.daysInMonth, worked, paid: row.extraDays ?? [] });
		}
		const extra = extraDayTopUps({
			months: extraMonths,
			dueOn,
			toppedUp: toppedUpBy(mine.map(({ row }) => row)),
		}).filter((d) => d.paise > 0);
		return {
			...heads,
			extraPaise: extra.reduce((sum, d) => sum + d.paise, 0),
			extraDays: extra.map((d) => ({ month: d.month, day: d.day, paise: d.paise })),
		};
	}

	/** S5 Prepare: each person's pay from the locked attendance; a draft is worked out again, never one approved. */
	async prepare(month: string, now = new Date()): Promise<PayrollRun> {
		const existing = await this.runs.get(month);
		if (existing && existing.status !== 'draft') throw refuse('payroll_run_approved');
		const attendance = await this.attendance.get(month);
		if (!attendance?.lockedAt) throw refuse('payroll_attendance_not_locked');
		const run = await this.workedOut(month, attendance, existing, now);
		return this.save(run, existing ? existing.version : null);
	}

	/**
	 * The month's run as its locked sheet and everything else it reads give it at this moment, not saved: what Prepare
	 * keeps, and what a draft is compared with before it is approved. A draft being worked out again keeps its
	 * payslips' edits.
	 */
	private async workedOut(
		month: string,
		attendance: Attendance,
		existing: PayrollRun | null,
		now: Date,
	): Promise<PayrollRun> {
		const people = new Map((await this.employees.list()).map((e) => [e.id, e]));
		const {
			pay: rules,
			pfCeilings,
			pension,
			schemes,
			states,
			incomeTax,
			bonus,
			earnings,
		} = await this.rules.forMonth(month);
		const off = await this.switchedOff();
		// Sales commission: what falls due by the month's end, the take-backs to recover and what stays on hold; in the
		// leaving month, everything (S8). Earned commission is paid whether or not Sales commission is still on (R3-5).
		const plans: ReadonlyMap<string, CommissionRunPlan> = this.commission
			? await this.commission.plans(
					month,
					attendance.rows.flatMap((a) => people.get(a.employeeId) ?? []),
				)
			: new Map();
		// TX: the year so far, from the runs of the financial year before this month.
		const fyStart = `${financialYearOf(month).slice(0, 4)}-04`;
		const allRuns = await this.runs.list();
		const earlier = allRuns.filter((r) => r.month >= fyStart && r.month < month);
		// Staff claims approved to be paid back with a salary, that no run has taken yet.
		const claims = (await this.claims?.waitingForSalary()) ?? [];
		// ST2: a person's State is their work location's; one not found keeps the State saved on the person.
		const stateOf = new Map((await this.locations.list()).map((l) => [l.id, l.stateCode]));
		const missing = new Set<string>();
		// F-20: the locked days checked again against the employee's dates, which may have changed since the lock.
		const beyond = attendance.rows
			.filter((a) => {
				const e = people.get(a.employeeId);
				return (
					!!e && (a.paidDays > daysOnRoll(month, e) || (a.extraDays ?? []).some((x) => !employedOn(x.day, e)))
				);
			})
			.map((a) => a.employeeId);
		const headcount = attendance.rows.filter((a) => people.has(a.employeeId)).length;
		const gratuityApplies = headcount >= schemes.gratuityHeadcount && !off.has('gratuity');
		// BN1: the Bonus Act applies from its headcount; covered people's bonus is provided monthly when the rules say so.
		const bonusApplies = headcount >= schemes.bonusHeadcount && !off.has('bonus');
		// A welfare fund due this month for someone, switched off or not: the run then warns that it isn't taken.
		let lwfDue = false;
		// Brief 26 PE2: the payslips edited on the draft being worked out again.
		const edited = new Map((existing?.rows ?? []).map((r) => [r.employeeId, r.edits] as const));
		// SR4 and XA: each person's arrears of a revision dated back, worked out first (they read earlier attendance).
		const owedOf = new Map<string, Awaited<ReturnType<PayrollService['arrearsFor']>>>();
		for (const a of attendance.rows) {
			const e = people.get(a.employeeId);
			if (e) owedOf.set(e.id, await this.arrearsFor(e, month, allRuns, rules));
		}
		const rows: PayrollRow[] = attendance.rows.flatMap((a) => {
			const e = people.get(a.employeeId);
			if (!e) return [];
			// Brief 26 SR2: the salary in force in the month.
			const structure = salaryOfMonth(e, month);
			const stateCode = stateOf.get(e.locationId) ?? e.ptState;
			const stateRules = stateRulesFor(states, stateCode);
			if (!stateRules) missing.add(stateCode);
			// Brief 26 PT2, PT3: who the State's rules ask about, and what the PT period paid before this month.
			const person = ptPersonOf(e, month);
			const periodBefore = new Set(stateRules ? ptPeriodMonths(month, stateRules) : []);
			periodBefore.delete(month);
			// The pay professional tax is worked on: a month's Sales commission is in it only as that month's rules say.
			const before = broughtInMonths(e, allRuns);
			const paidBefore = [
				...allRuns
					.filter((r) => periodBefore.has(r.month))
					.flatMap((r) => r.rows.filter((x) => x.employeeId === e.id)),
				...before.filter((b) => periodBefore.has(b.month)).map((b) => b.row),
			].reduce((sum, x) => sum + grossFor('pt', x), 0);
			const leaving = e.leftOn?.slice(0, 7) === month;
			const base = {
				structure,
				daysInMonth: attendance.daysInMonth,
				pfOn: e.pfOn && !off.has('pf'),
				esiOn: e.esiOn && !off.has('esi'),
				advanceDuePaise: advanceAskedOf(month, {
					leftOn: e.leftOn ?? null,
					perMonthPaise: paise(e.advancePerMonthINR),
					// What an earlier month's draft or an approved run already asks for is not asked for twice.
					duePaise: Math.max(0, advanceFromPay(e) - advanceAskedElsewhere(e.id, month, allRuns)),
				}),
				rules,
				ptFor: (gross: number) =>
					stateRules
						? statePt(month, gross, stateRules, person, { grossPaise: paidBefore + gross, leaving })
						: 0,
			};
			// Sales commission due this month, less the take-backs it covers: an earning inside the gross, counted for PF,
			// ESI, bonus, gratuity, TDS and professional tax as the payroll rules of the month say (dated rule data).
			const plan = plans.get(e.id) ?? null;
			const commissionPaise = plan ? commissionEarning(plan) : 0;
			const commission: PayInput['commission'] =
				commissionPaise > 0 ? { paise: commissionPaise, counts: earnings.salesCommission } : undefined;
			// SR4: arrears of a revision dated back, for months already paid on the older salary.
			const owed = owedOf.get(e.id) as Awaited<ReturnType<PayrollService['arrearsFor']>>;
			// Brief 26 N6: extra working days, each paid from a day's pay (the month's salary over its days).
			const dayPay = structureTotal(structure) / attendance.daysInMonth;
			const extraDays = (a.extraDays ?? []).map((x) => ({
				day: x.day,
				reason: x.reason,
				paise: extraDayPaise(x.pay, dayPay, x.share),
			}));
			const extraPaise = extraDays.reduce((sum, x) => sum + x.paise, 0);
			// Paid with this month beside the heads: arrears (XA: extra days topped up ride with them, inside the gross and
			// never in PF wages) and extra-day pay.
			const part = partOfMonth(month, { joinedOn: e.joinedOn, leftOn: e.leftOn ?? null });
			const pensionTo = base.pfOn ? pensionToOf(e, month, pension) : undefined;
			const beside: Pick<PayInput, 'arrears' | 'extraPaise' | 'pfMonth'> = {
				// This month's own PF ceilings; the months still to come have the rules' one ceiling. And the person's
				// last day in the pension scheme, which moves only the employer's share between it and their PF.
				...pfMonthOf(pfCeilings, part, pensionTo),
				...(owed.paise || owed.extraPaise
					? { arrears: { grossPaise: owed.paise + owed.extraPaise, pfWagesPaise: owed.pfWagesPaise } }
					: {}),
				...(extraPaise ? { extraPaise } : {}),
			};
			const figures = (
				paidDays: number,
				more: Pick<PayInput, 'arrears' | 'extraPaise' | 'commission' | 'pfMonth'> = {},
			): MonthFigures => {
				const p = monthPay({ ...base, paidDays, tdsPaise: 0, ...more });
				const earning = more.commission;
				const headsGross =
					p.grossPaise - (earning?.paise ?? 0) - (more.arrears?.grossPaise ?? 0) - (more.extraPaise ?? 0);
				const h = payslipHeads(structure, attendance.daysInMonth, paidDays, headsGross);
				return {
					// Commission is salary for the year's tax only when the rules count it.
					grossPaise: p.grossPaise - (earning && !earning.counts.tds ? earning.paise : 0),
					pfPaise: p.pfEmployeePaise,
					ptPaise: p.ptPaise,
					hraPaise: h.hra,
					basicDaPaise: h.basic + h.da,
				};
			};
			const headsOnly = figures(a.paidDays);
			// Everything this month pays is in the year's tax; the months still to come are a full month of the heads.
			const thisMonth = figures(a.paidDays, { ...beside, ...(commission ? { commission } : {}) });
			// Brief 26 BN2: the month's wages as the Code defines them, earned and for a full month.
			const wageHeads = rules.wageHeads ?? CODE_WAGE_HEADS;
			const earnedHeads = payslipHeads(structure, attendance.daysInMonth, a.paidDays, headsOnly.grossPaise);
			const wages = bonusApplies
				? bonusWages(
						{
							basicDaPaise:
								headsOnly.basicDaPaise + (commission?.counts.bonusWages ? commissionPaise : 0),
							fullBasicDaPaise: structure.basic + structure.da,
							paidDays: a.paidDays,
							daysInMonth: attendance.daysInMonth,
							codeWagesPaise: wagesWithCommission(
								codeWages(earnedHeads, wageHeads),
								headsOnly.grossPaise,
								commissionPaise,
								!!commission?.counts.bonusWages,
								!!commission?.counts.halfPayAddBack,
							),
							fullCodeWagesPaise: codeWages(structure, wageHeads),
						},
						bonus,
					)
				: 0;
			const tax = taxWorkingFor({
				employee: e,
				month,
				ytd: withBonus(yearToDate(earlier, e.id, between(before, fyStart, month)), e, month),
				thisMonth,
				fullMonth: figures(attendance.daysInMonth),
				rules: incomeTax,
				regime: null,
			});
			const payInput: PayInput = { ...base, paidDays: a.paidDays, tdsPaise: tax.monthPaise, ...beside };
			const pay = monthPay({ ...payInput, ...(commission ? { commission } : {}) });
			const due = stateRules
				? stateLwf(month, pay.grossPaise, stateRules)
				: { employeePaise: 0, employerPaise: 0 };
			lwfDue ||= due.employeePaise + due.employerPaise > 0;
			const lwf = off.has('lwf') ? { employeePaise: 0, employerPaise: 0 } : due;
			// S7: a take-back the month's commission doesn't cover comes off the salary, within what the limit on
			// deductions (the payroll rules' dated figure) leaves after PF, ESI, professional tax, TDS, the welfare fund
			// and the advance; what doesn't fit waits a month, or is written off in the full and final settlement (S8).
			const room =
				Math.floor((pay.grossPaise * rules.maxDeductionPct) / 100) -
				(pay.pfEmployeePaise + pay.esiEmployeePaise + pay.ptPaise + pay.tdsPaise) -
				lwf.employeePaise -
				pay.advancePaise;
			const settled = plan ? settleCommissionRun(plan, room) : null;
			const paidBack = claimsForMonth(e.id, month, claims, allRuns);
			const onPayslip =
				!!plan && !!settled && (plan.duePaise > 0 || plan.takeBacks.length > 0 || plan.onHold.length > 0);
			const made: PayrollRow = {
				employeeId: e.id,
				name: e.name,
				locationId: e.locationId,
				stateCode,
				// Kept for a payslip edited on the draft, which is taxed on the same period's pay (a copy of the earlier
				// runs' rows, read again each time the draft is prepared).
				...(stateRules?.ptBasis === 'actual' && paidBefore ? { ptPeriodBeforePaise: paidBefore } : {}),
				paidDays: a.paidDays,
				...(part ? { employed: part } : {}),
				...(pensionTo === undefined ? {} : { pensionTo }),
				monthSalaryPaise: structureTotal(structure),
				...pay,
				netPaise:
					pay.netPaise - lwf.employeePaise - (settled?.deductionPaise ?? 0) + claimsOn({ claims: paidBack }),
				...(paidBack.length ? { claims: paidBack } : {}),
				lwfEmployeePaise: lwf.employeePaise,
				lwfEmployerPaise: lwf.employerPaise,
				gratuityPaise:
					gratuityProvision(structure, gratuityApplies, schemes) +
					(commission
						? commissionGratuityPaise(commissionPaise, commission.counts, gratuityApplies, schemes)
						: 0),
				headsPaise: payslipHeads(
					structure,
					attendance.daysInMonth,
					a.paidDays,
					pay.grossPaise - owed.paise - owed.extraPaise - extraPaise - commissionPaise,
				),
				...(onPayslip
					? {
							commission: {
								earnedPaise: settled.earnedPaise,
								duePaise: plan.duePaise,
								takenBackPaise: settled.takenBackPaise,
								deductionPaise: settled.deductionPaise,
								carriedPaise: settled.carriedPaise,
								writtenOffPaise: settled.writtenOffPaise,
								entries: plan.entries,
								takeBacks: settled.takeBacks,
								onHold: plan.onHold,
								finalSettlement: plan.finalSettlement,
								counts: earnings.salesCommission,
								// What the commission added to the PF wages (counted as wages, or the half-of-pay add-back).
								pfWagesPaise: commission ? pay.pfWagesPaise - monthPay(payInput).pfWagesPaise : 0,
							},
						}
					: {}),
				...(extraPaise ? { extraDayPaise: extraPaise, extraDays } : {}),
				...(owed.paise
					? { arrearsPaise: owed.paise, arrearsFor: owed.byMonth, arrearsPfWagesPaise: owed.pfWagesPaise }
					: {}),
				...(owed.extraPaise ? { arrearsExtraPaise: owed.extraPaise, arrearsExtraDays: owed.extraDays } : {}),
				bonusWagesPaise: wages,
				bonusPaise: bonus.provision === 'monthly' ? bonusOn(wages, bonus) : 0,
				tax: taxKept(tax, incomeTax),
			};
			// Brief 26 PE2: a draft worked out again keeps each payslip's edits, applied to the fresh figures.
			const edits = edited.get(e.id);
			const ctx = { e, month, rules, pfCeilings, stateRules, off, incomeTax };
			return [edits ? applyEdits(made, edits, ctx) : made];
		});
		const charges = chargesOf(rows, rules, schemes);
		return {
			id: existing?.id ?? `pay_${randomUUID()}`,
			month,
			status: 'draft',
			rows,
			rulesFrom: rules.from,
			schemesFrom: schemes.from,
			pfAdminPaise: charges.adminPaise,
			edliPaise: charges.edliPaise,
			statesMissing: [...missing].sort(),
			paidBeyondEmployment: beyond,
			schemesOff: schemesOffThatApply({ headcount, lwfDue }, schemes, off),
			// A copy of Settings › Features for the draft's edited payslips, read again at each Prepare.
			switchedOff: SWITCHED_SCHEMES.filter((key) => off.has(key)),
			voucherId: null,
			payVoucherId: null,
			approvedBy: null,
			approvedAt: null,
			createdAt: existing?.createdAt ?? now.toISOString(),
			updatedAt: now.toISOString(),
			version: existing?.version ?? 0,
		};
	}

	/**
	 * The run's rows, each with what its payslip says of the person beside the figures, read in the step that saves them.
	 * Kept as issued on purpose ("When a detail changes", 31 Dec 2026): an old payslip printed again says what was paid.
	 */
	private async keepingFacts(
		{ month, rows }: Pick<PayrollRun, 'month' | 'rows'>,
		factsFor: (row: PayrollRow, e: Employee, workplace: string) => PayslipFacts,
		now: Date,
		context: TransactionContext,
	): Promise<PayrollRow[]> {
		const places = await this.locations.list(context);
		const kept: PayrollRow[] = [];
		for (const row of rows) {
			const e = await this.employees.get(row.employeeId, context);
			const place = places.find(({ id }) => id === row.locationId);
			const workplace = place ? workplaceOf(place, month, now) : '';
			kept.push(e ? { ...row, onPayslip: factsFor(row, e, workplace) } : row);
		}
		return kept;
	}

	private async save(run: PayrollRun, version: number | null, context?: Parameters<PayrollRunRepository['save']>[2]) {
		try {
			return await this.runs.save(run, version, context);
		} catch (error) {
			if (error instanceof Error && error.message === 'payroll_run_changed')
				throw new ConflictException(accountsRefusal('payroll_run_changed'));
			throw error;
		}
	}

	/**
	 * Money that left the company (net pay, the bonus) left a cash or bank ledger, on a day from what it pays for to today:
	 * any other ledger or day is refused before anything is posted. The answer is whether it left as cash (a cash box is
	 * one at a location the person works at) and the day's stamp, for the payment's line in the edit log.
	 */
	private async paidFrom(
		ledgerId: string,
		paid: { field: 'payroll.paidOn' | 'payroll.bonusPaidOn'; on: string; record: DateRecordFacts },
		principal: AuthenticatedPrincipal | undefined,
		now: Date,
	): Promise<{ inCash: boolean; stamp: DateStamp | null }> {
		const { field, on, record } = paid;
		const stamp = await checkDay(this.dates, field, on, principal, { record, now, path: 'paidOn' });
		const chart = await this.ledger.chart();
		if (!isCashOrBank(chart, ledgerId)) throw refuse('pay_from_cash_or_bank');
		return { inCash: await movesAsCash(this.cash, chart, ledgerId, principal), stamp };
	}

	/**
	 * The day's limit on cash to one person (audit A-70), for everyone paid in cash with one press: called first in the
	 * payment's transaction. Each person above it with the answer their payment keeps; nobody when it left a bank.
	 */
	private async cashAnswers(
		inCash: boolean,
		paid: readonly (Pick<Employee, 'name' | 'pan'> & { employeeId: string; paise: number })[],
		payment: { day: string; pick: string | null | undefined; by: string | null; at: string },
		context: TransactionContext,
	): Promise<Map<string, CashOverLimit | null>> {
		if (!inCash) return new Map();
		const to = paid.map(({ employeeId, name, pan, paise }) => ({
			to: { supplierId: null, employeeId, name, pan },
			cashINR: paise / 100,
		}));
		const answers = await cashPaymentsOf(this.cash).answersFor({ ...payment, paid: to }, context);
		return new Map(paid.map((p, i) => [p.employeeId, answers[i] ?? null]));
	}

	/** A payroll ledger by its role, else by name in its group, made (with its role) when the chart doesn't have it. */
	private ledgerFor(which: keyof typeof PAYROLL_LEDGERS, by: string | null): Promise<string> {
		return payrollLedger(this.ledger, which, by);
	}

	/**
	 * NB-01 (owner, 23 Dec 2026): a posted run's posting is undone here, never on its voucher's page; the run goes
	 * back to approved, to be posted again under a new key. An approved run never goes back to a draft.
	 *
	 * Never once the run is paid (`payroll_undo_paid`): salaries that left the bank are corrected in the next run.
	 * Refused while something stands on it: a later month's run approved, posted or paid, whose tax and advances were
	 * worked out after this one (`payroll_undo_later_run`); a statutory return of the month filed or paid
	 * (`payroll_undo_statutory`: undo that payment first); a challan that paid the month's salary TDS
	 * (`payroll_undo_tds_paid`: undo that challan first).
	 *
	 * In one transaction the run's entry is turned round (`reverseByKey`, keyed, so a second run posts nothing), each
	 * advance the posting recovered is owed again, and the run is saved over the version read as approved with its run
	 * number moved on.
	 */
	async undoPosting(
		month: string,
		write: PayrollPostingUndo,
		principal: AuthenticatedPrincipal | undefined,
		now = new Date(),
	): Promise<PayrollRun> {
		const run = await this.runs.get(month);
		if (!run) throw new NotFoundException(accountsRefusal('payroll_run_not_found'));
		if (run.version !== write.version) throw new ConflictException(accountsRefusal('payroll_run_changed'));
		if (run.status === 'paid') throw refuse('payroll_undo_paid');
		if (run.status !== 'posted') throw refuse('payroll_wrong_step');
		const later = (await this.runs.list()).find((other) => other.month > month && other.status !== 'draft');
		if (later) throw new BadRequestException(accountsRefusal('payroll_undo_later_run', { month: later.month }));
		const [filings, payments] = await Promise.all([this.statutory?.list() ?? [], this.statutory?.payments() ?? []]);
		if ([...filings, ...payments].some((kept) => kept.period === month)) throw refuse('payroll_undo_statutory');
		// The section salary TDS goes under is rule data (RS-TDS): the TDS service reads it and answers for the month.
		if (await this.salaryTds?.salaryTdsPaid(month)) throw refuse('payroll_undo_tds_paid');
		const key = run.postRun ? `payroll:${month}:${run.postRun}` : `payroll:${month}`;
		const on = write.on ?? istDay(now);
		const hold = await this.ledger.undoHold([key], on, istDay(now));
		if (hold) throw refuse(hold);
		const by = principal?.userId ?? null;
		return this.keyed(() =>
			this.transactions.withTransaction(async (context) => {
				const reversal = await this.ledger.undoByKeys(
					[key],
					{ on, reason: `Payroll for ${month} undone: ${write.reason}` },
					context,
					by,
					!!principal?.permissions.includes('accounts.lock'),
				);
				// What the posting recovered from each advance is owed again (the posting took it off in its transaction).
				for (const row of run.rows) {
					if (!row.advancePaise) continue;
					const e = await this.employees.get(row.employeeId, context);
					if (e)
						await this.employees.save(
							{
								...e,
								// Exactly what the posting took off it: a posting never takes more than was due.
								advanceDueINR: roundMoney(e.advanceDueINR + row.advancePaise / 100),
								updatedAt: now.toISOString(),
							},
							e.version,
							context,
						);
				}
				const saved = await this.save(
					{
						...run,
						status: 'approved',
						voucherId: null,
						// Publish's answer goes back with the posting it was given for: a new posting changes no salary by it.
						...(run.keepFigures ? { keepFigures: [] } : {}),
						postRun: (run.postRun ?? 0) + 1,
						postingsUndone: [
							...(run.postingsUndone ?? []),
							{ on, reason: write.reason, at: now.toISOString(), by, voucherId: reversal?.id ?? null },
						],
						updatedAt: now.toISOString(),
					},
					run.version,
					context,
				);
				await this.audit.append(
					{
						id: `aud_${randomUUID()}`,
						actorUserId: by,
						targetUserId: null,
						audience: 'admin',
						action: 'payroll.run.posting_undone',
						entityType: 'payrollRun',
						entityId: run.id,
						severity: 'info',
						retentionTier: 'books',
						diffs: [{ field: 'status', before: 'posted', after: 'approved' }],
						metadata: { month, reason: write.reason, on },
						requestId: null,
						ipHash: null,
						userAgentHash: null,
						createdAt: now.toISOString(),
					},
					context,
				);
				return saved;
			}),
		);
	}

	/**
	 * S5: Approve (the Approve payroll permission alone), Post (one journal, its lines location by location) and Paid
	 * (net pay from a cash or bank ledger, location by location as it was posted), both the Pay payroll permission's.
	 */
	async step(
		month: string,
		write: PayrollStep,
		principal: AuthenticatedPrincipal | undefined,
		now = new Date(),
	): Promise<PayrollStepResult> {
		const run = await this.runs.get(month);
		if (!run) throw new NotFoundException(accountsRefusal('payroll_run_not_found'));
		if (run.version !== write.version) throw new ConflictException(accountsRefusal('payroll_run_changed'));
		const by = principal?.userId ?? null;
		if (write.to === 'approved') {
			if (run.status !== 'draft') throw refuse('payroll_wrong_step');
			// Approving a run is its own permission, apart from preparing it, paying it, and from closing and locking
			// months: it asks for "Approve payroll" alone, never also for "Pay payroll".
			if (!principal?.permissions.includes('payroll.approve')) throw refuse('payroll_approver_only');
			// With nobody on it there is nothing to post, and an approved run can't be prepared again: it stays a draft.
			if (!run.rows.length) throw refuse('payroll_wrong_step');
			// PE1: Publish approves only what it can post at once. Approve alone may come before that day.
			const keepFigures = write.publish?.keepFigures ?? [];
			if (write.publish) {
				if (!principal.permissions.includes('payroll.post')) throw refuse('payroll_payer_only');
				if (keepFigures.length && !principal.permissions.includes('payroll.edit'))
					throw new ForbiddenException('Insufficient permissions');
				const hold = await this.postHold(run, principal, now);
				if (hold) throw new BadRequestException(accountsRefusal(hold.code, hold.params));
			}
			// ST1: someone works in a State the rules don't cover yet; add its set, then prepare the run again.
			if (run.statesMissing?.length) throw refuse('payroll_state_rules_missing');
			// F-20: nobody is paid for days they were not employed; the month's attendance is put right first.
			if (run.paidBeyondEmployment?.length) throw refuse('payroll_paid_beyond_employment');
			// Brief 26 PE-D2: an edited payslip with a blocking check is put right before publishing.
			if (run.rows.some((r) => r.checks?.some((c) => c.blocking)))
				throw refuse('payroll_payslip_checks_blocking');
			// Nothing the draft was worked out from may have changed since it was prepared: it is worked out again and
			// compared, and a draft that would now say anything else is prepared again first.
			const sheet = await this.attendance.get(month);
			if (!sheet?.lockedAt) throw refuse('payroll_attendance_not_locked');
			const changes = await this.changesSince(run, sheet, now);
			if (changes) throw prepareAgain(changes.map((change) => change.name));
			// The run takes its Sales commission in the approval's own transaction: each entry it pays is marked paid by
			// this run over the version read, so an entry reaches payroll once. A second approval, another month's run
			// prepared on the same entries, or a return since the run was prepared is refused; the run saved over its own
			// version decides between two approvals at once, and the loser's claims roll back with it.
			// Two runs approved at the same moment on one person's advance: the record is saved by one of them, and the
			// other is told to try again, then finds the advance asked for.
			return this.keyed(() =>
				this.transactions.withTransaction(async (context) => {
					await this.commission?.claim(run, context);
					await this.claimAdvances(run, context);
					await this.claims?.takenByRun(run, context);
					// The sheet is saved over the version just compared: attendance put right at this very moment, which reads
					// the run as still a draft, either lands first (and this approval is refused) or finds the sheet moved on.
					await this.attendance.save(sheet, sheet.version, context).catch((error: unknown) => {
						if (error instanceof Error && error.message === 'attendance_changed') throw prepareAgain([]);
						throw error;
					});
					return this.save(
						{
							...run,
							rows: await this.keepingFacts(
								run,
								(_row, e, workplace) => factsOf(e, month, workplace),
								now,
								context,
							),
							status: 'approved',
							approvedBy: by,
							approvedAt: now.toISOString(),
							// The answer's people, not their figures: `keepAnswered` reads those from this run, whose figures
							// stay as approved, and empties the answer; undoing the posting empties what was left of it.
							...(keepFigures.length ? { keepFigures } : {}),
							updatedAt: now.toISOString(),
						},
						run.version,
						context,
					);
				}),
			);
		}
		// Posting and paying are the "Pay payroll" permission's; the route also lets in someone who may only approve.
		if (!principal?.permissions.includes('payroll.post')) throw refuse('payroll_payer_only');
		if (write.to === 'posted') {
			if (run.status !== 'approved') throw refuse('payroll_wrong_step');
			const entryDay = await this.entryDay(run, istDay(now));
			if (!entryDay) throw new BadRequestException(accountsRefusal('payroll_month_not_over', { month }));
			const ids = {
				salaries: await this.ledgerFor('salaries', by),
				employerPf: await this.ledgerFor('employerPf', by),
				employerEsi: await this.ledgerFor('employerEsi', by),
				salaryPayable: await this.ledgerFor('salaryPayable', by),
				pfPayable: await this.ledgerFor('pfPayable', by),
				esiPayable: await this.ledgerFor('esiPayable', by),
				ptPayable: await this.ledgerFor('ptPayable', by),
			};
			const chart = await this.ledger.chart();
			const role = (key: string) => {
				try {
					return resolveRole(chart.ledgers, key).id;
				} catch {
					throw refuse('books_not_set_up');
				}
			};
			const tds = role('tds_payable');
			const advance = role('staff_advance');
			const sum = (rows: PayrollRow[], pick: (r: PayrollRow) => number) => rows.reduce((s, r) => s + pick(r), 0);
			const lwfOf = (r: PayrollRow) => (r.lwfEmployeePaise ?? 0) + (r.lwfEmployerPaise ?? 0);
			const hasLwf = sum(run.rows, lwfOf) > 0;
			const hasGratuity = sum(run.rows, (r) => r.gratuityPaise ?? 0) > 0;
			const hasBonus = sum(run.rows, (r) => r.bonusPaise ?? 0) > 0;
			const hasReimbursements = sum(run.rows, (r) => r.reimbursementsPaise ?? 0) > 0;
			// A tax adjustment added to a payslip is income tax: it goes to TDS payable, not to the other deductions.
			const otherOf = (r: PayrollRow) => (r.otherDeductionsPaise ?? 0) - taxAdjustmentPaise(r);
			const hasOther = sum(run.rows, otherOf) > 0;
			const more = {
				bonus: hasBonus ? await this.ledgerFor('bonus', by) : '',
				bonusPayable: hasBonus ? await this.ledgerFor('bonusPayable', by) : '',
				employerLwf: hasLwf ? await this.ledgerFor('employerLwf', by) : '',
				lwfPayable: hasLwf ? await this.ledgerFor('lwfPayable', by) : '',
				gratuity: hasGratuity ? await this.ledgerFor('gratuity', by) : '',
				gratuityProvision: hasGratuity ? await this.ledgerFor('gratuityProvision', by) : '',
				reimbursements: hasReimbursements ? await this.ledgerFor('reimbursements', by) : '',
				otherDeductions: hasOther ? await this.ledgerFor('otherDeductions', by) : '',
			};
			const byLocation = new Map<string, PayrollRow[]>();
			for (const row of run.rows)
				byLocation.set(row.locationId, [...(byLocation.get(row.locationId) ?? []), row]);
			// The employer's EPF admin charges and EDLI, shared by each location's PF wages.
			const groups = [...byLocation.entries()];
			const { pay } = await this.rules.usedBy(run);
			const capped = (r: PayrollRow) => (r.pfEmployeePaise > 0 ? pfBaseOf(r, pay) : 0);
			const pfShare = allocate(
				(run.pfAdminPaise ?? 0) + (run.edliPaise ?? 0),
				groups.map(([, rows]) => sum(rows, capped)),
			);
			const lines = groups.flatMap(([locationId, rows], index) =>
				[
					// Sales commission in the gross was booked as its own expense on the sale day (S9): not salaries again.
					{
						ledger: { id: ids.salaries },
						debitPaise: sum(rows, (r) => r.grossPaise - (r.commission?.earnedPaise ?? 0)),
					},
					{
						ledger: { id: ids.employerPf },
						debitPaise: sum(rows, (r) => r.pfEmployerPaise) + (pfShare[index] as number),
					},
					{ ledger: { id: ids.employerEsi }, debitPaise: sum(rows, (r) => r.esiEmployerPaise) },
					{ ledger: { id: more.employerLwf }, debitPaise: sum(rows, (r) => r.lwfEmployerPaise ?? 0) },
					{ ledger: { id: more.gratuity }, debitPaise: sum(rows, (r) => r.gratuityPaise ?? 0) },
					{ ledger: { id: more.bonus }, debitPaise: sum(rows, (r) => r.bonusPaise ?? 0) },
					{ ledger: { id: more.reimbursements }, debitPaise: sum(rows, (r) => r.reimbursementsPaise ?? 0) },
					{ ledger: { id: more.otherDeductions }, creditPaise: sum(rows, otherOf) },
					{ ledger: { id: ids.salaryPayable }, creditPaise: sum(rows, (r) => r.netPaise) },
					{
						ledger: { id: ids.pfPayable },
						creditPaise:
							sum(rows, (r) => r.pfEmployeePaise + r.pfEmployerPaise) + (pfShare[index] as number),
					},
					{ ledger: { id: more.lwfPayable }, creditPaise: sum(rows, lwfOf) },
					{ ledger: { id: more.gratuityProvision }, creditPaise: sum(rows, (r) => r.gratuityPaise ?? 0) },
					{ ledger: { id: more.bonusPayable }, creditPaise: sum(rows, (r) => r.bonusPaise ?? 0) },
					{
						ledger: { id: ids.esiPayable },
						creditPaise: sum(rows, (r) => r.esiEmployeePaise + r.esiEmployerPaise),
					},
					{ ledger: { id: ids.ptPayable }, creditPaise: sum(rows, (r) => r.ptPaise) },
					{ ledger: { id: tds }, creditPaise: sum(rows, incomeTaxDeducted) },
					{ ledger: { id: advance }, creditPaise: sum(rows, (r) => r.advancePaise) },
				]
					// Each line is a debit or a credit: a line of nothing is left out.
					.filter((l) => ((l.debitPaise ?? l.creditPaise) as number) > 0)
					.map((l) => ({ ...l, locationId })),
			);
			// S9: the commission the run pays comes off "Commission payable — on hold" at the shop it was earned at; a
			// take-back recovered (from commission or from salary) goes back onto it; one a full and final settlement
			// could not recover moves from it to the expense.
			const clearing = this.commission ? await this.commission.clearing(run) : [];
			// A claim paid back with the salary was expensed when it was approved: the run moves what is owed for it, at the
			// place that owes it, into the salary to pay.
			const owedFor = new Map<string, number>();
			for (const claim of run.rows.flatMap((r) => r.claims ?? []))
				owedFor.set(claim.locationId, (owedFor.get(claim.locationId) ?? 0) + claim.paise);
			for (const [locationId, debitPaise] of owedFor)
				lines.push({ ledger: { id: role('employee_payable') }, debitPaise, locationId });
			if (clearing.length) {
				const held = await commissionLedgers(this.ledger, by);
				for (const shop of clearing) {
					const net = shop.paidPaise - shop.recoveredPaise - shop.writtenOffPaise;
					if (net > 0)
						lines.push({ ledger: { id: held.onHold }, debitPaise: net, locationId: shop.locationId });
					if (net < 0)
						lines.push({ ledger: { id: held.onHold }, creditPaise: -net, locationId: shop.locationId });
					if (shop.writtenOffPaise > 0)
						lines.push({
							ledger: { id: held.expense },
							debitPaise: shop.writtenOffPaise,
							locationId: shop.locationId,
						});
				}
			}
			const posted = await this.keyed(() =>
				this.transactions.withTransaction(async (context) => {
					// Nobody was paid for a day and nothing was taken: the run is posted, with no entry to make.
					const voucher = lines.length
						? await this.ledger.post(
								{
									kind: 'journal',
									date: entryDay,
									narration: `Payroll for ${month}`,
									source: { type: 'payroll', id: run.id, number: null },
									// A month's payroll is dated by rule (`entryDay`): when that month is shut it moves to the first open day by itself.
									late: 'automatic',
									idempotencyKey: run.postRun
										? `payroll:${month}:${run.postRun}`
										: `payroll:${month}`,
									mayPostWhenClosed: !!principal?.permissions.includes('accounts.lock'),
									lines,
								},
								context,
								by,
							)
						: null;
					for (const row of run.rows) {
						if (!row.advancePaise) continue;
						const e = await this.employees.get(row.employeeId, context);
						if (!e) continue;
						// The approval made sure of it; an advance is never recorded as recovered beyond what was due.
						if (row.advancePaise > advanceFromPay(e))
							throw advanceOver(row.name, row.advancePaise, advanceFromPay(e));
						await this.employees.save(
							{
								...e,
								advanceDueINR: roundMoney(e.advanceDueINR - row.advancePaise / 100),
								updatedAt: now.toISOString(),
							},
							e.version,
							context,
						);
					}
					return this.save(
						{ ...run, status: 'posted', voucherId: voucher?.id ?? null, updatedAt: now.toISOString() },
						run.version,
						context,
					);
				}),
			);
			return this.keepAnswered(posted, principal, now);
		}
		if (run.status !== 'posted') throw refuse('payroll_wrong_step');
		if (!write.bankLedgerId || !write.paidOn) throw refuse('payroll_bank_needed');
		if (!run.rows.length) throw refuse('payroll_wrong_step');
		const bank = write.bankLedgerId;
		const { inCash, stamp } = await this.paidFrom(
			bank,
			{ field: 'payroll.paidOn', on: write.paidOn, record: salaryPaidFacts(month) },
			principal,
			now,
		);
		const pans = new Map((await this.employees.list()).map((e) => [e.id, e.pan]));
		const payable = await this.ledgerFor('salaryPayable', by);
		// Post credited Salary payable location by location, each with its own people's net pay; paying it clears the
		// same amount at the same location, so the payable of every location comes to nothing.
		const netAt = new Map<string, number>();
		for (const row of run.rows) netAt.set(row.locationId, (netAt.get(row.locationId) ?? 0) + row.netPaise);
		const lines = [...netAt]
			.filter(([, paise]) => paise > 0)
			.flatMap(([locationId, paise]) => [
				{ ledger: { id: payable }, locationId, debitPaise: paise },
				{ ledger: { id: bank }, locationId, creditPaise: paise },
			]);
		const paid = await this.transactions.withTransaction(async (context) => {
			const answers = await this.cashAnswers(
				inCash,
				run.rows
					.filter((row) => row.netPaise > 0)
					.map((row) => ({
						employeeId: row.employeeId,
						name: row.name,
						pan: pans.get(row.employeeId) ?? '',
						paise: row.netPaise,
					})),
				{ day: write.paidOn as string, pick: write.cashOverLimit, by, at: now.toISOString() },
				context,
			);
			// Everybody's net came to nothing (advances took it, or nobody worked): no money moves, and no entry is made.
			const voucher = lines.length
				? await this.ledger.post(
						{
							kind: 'payment',
							date: write.paidOn as string,
							narration: `Salaries paid for ${month}`,
							source: { type: 'payrollPay', id: run.id, number: null },
							idempotencyKey: `payrollPay:${month}`,
							stamp,
							mayPostWhenClosed: !!principal?.permissions.includes('accounts.lock'),
							...(write.bookOn ? { late: { bookOn: write.bookOn } } : {}),
							lines,
						},
						context,
						by,
					)
				: null;
			const payVoucherId = voucher?.id ?? null;
			// PS-D2: each payslip takes its number now, in the year of the day paid; a reprint carries the same one.
			const rows: PayrollRow[] = [];
			const withFacts = await this.keepingFacts(
				run,
				(row, e, workplace) => factsWhenPaid(row, e, month, workplace),
				now,
				context,
			);
			for (const row of withFacts)
				rows.push({
					...row,
					...answerOf(answers, row.employeeId),
					payslipNo:
						row.payslipNo ??
						(await this.numbers.issue(
							'payslip',
							{
								date: write.paidOn as string,
								holder: { kind: 'payslip', id: `${run.id}:${row.employeeId}` },
								by,
							},
							context,
						)),
				});
			await this.claims?.paidByRun(run, payVoucherId, now.toISOString(), context);
			return this.save(
				{
					...run,
					rows,
					status: 'paid',
					payVoucherId,
					paidOn: write.paidOn,
					...(inCash ? { paidInCash: true } : {}),
					updatedAt: now.toISOString(),
				},
				run.version,
				context,
			);
		});
		return this.keepAnswered(paid, principal, now);
	}
}
