import { randomUUID } from 'node:crypto';

import {
	BadRequestException,
	Body,
	ConflictException,
	Controller,
	Inject,
	Injectable,
	NotFoundException,
	Optional,
	Param,
	Post,
	Put,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import {
	type AuditLog,
	type PayslipEditsInput,
	PayslipEditsWrite,
	type Employee,
	type SalaryRevisionInput,
	type PayrollRow,
	type PayrollRun,
	type PayslipByRules,
	PayslipKeepFiguresRequest,
	PayslipEditRowParams,
} from '@saha-textile/contracts';
import {
	keptLinesOf,
	minimumWageShortfall,
	payslipChecks,
	payslipFromLines,
	pfBaseOf,
	pfMonthOf,
	pfEstablishmentCharges,
	ptPersonOf,
	statePt,
	stateRulesFor,
	taxForYear,
	monthEnd,
	dayAfter,
	daysInMonth,
	type AuditLogRepository,
	type CompanyRepository,
	type EmployeeRepository,
	type IncomeTaxRules,
	type PayrollRules,
	type PayrollRunRepository,
	type PayrollSchemes,
	type PfCeilingPart,
	type SalaryStructure,
	type StateRules,
	type SwitchedScheme,
	type TaxYear,
	type TransactionContext,
	type TransactionManagerPort,
} from '@saha-textile/core-domain';
import { z } from 'zod';

import { Principal } from '../auth/ownership';
import { Audience, RequirePermissions, type AuthenticatedPrincipal } from '../auth/session.guard';
import { refusalCodeOf } from '../common/coded-refusal';
import { AddsEachOnce } from '../common/once/adds-once.decorator';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import {
	AUDIT_LOG_REPOSITORY,
	COMPANY_REPOSITORY,
	EMPLOYEE_REPOSITORY,
	PAYROLL_RUN_REPOSITORY,
	TRANSACTION_MANAGER,
} from '../infra/tokens';
import { accountsRefusal } from '../ledger/accounts-refusal';
import { API_TAGS } from '../openapi-tags';
import { PayrollRulesService } from './payroll-rules.service';
import { SalaryRevisionsService } from './salary-revisions';
import { switchedOffSchemes } from './switched-off';
import { NotPlaceBound } from '../locations/place.decorator';

const refuse = (code: string) => new BadRequestException(accountsRefusal(code));

/** A year's tax as a payslip keeps it: what it came to, and what it was worked from. */
export function taxKept(year: TaxYear, rules: IncomeTaxRules): NonNullable<PayrollRow['tax']> {
	const working = taxForYear(year.input, rules);
	return {
		regime: working.regime,
		yearSalaryPaise: working.salaryPaise,
		deductionsPaise:
			working.hraExemptPaise +
			working.standardDeductionPaise +
			working.deductionsPaise +
			working.professionalTaxPaise,
		taxablePaise: working.taxablePaise,
		yearTaxPaise: working.taxPaise,
		deductedBeforePaise: year.deductedBeforePaise,
		monthsLeft: year.monthsLeft,
		slabTaxPaise: working.slabTaxPaise,
		rebatePaise: working.rebatePaise,
		surchargePaise: working.surchargePaise + working.marginalReliefPaise,
		marginalReliefPaise: working.marginalReliefPaise,
		cessPaise: working.cessPaise,
		input: year.input,
	};
}

/** The pension share's own wages, where a payslip has them: in the month the scheme ends for the person. */
const epsWagesOf = ({ epsWagesPaise }: { epsWagesPaise?: number }) =>
	epsWagesPaise === undefined ? {} : { epsWagesPaise };

/** The payslip as the rules made it, kept the first time it is edited (payfix: with its PF wages and pension). */
export function byRulesOf(row: PayrollRow): PayslipByRules {
	return {
		headsPaise: { ...(row.headsPaise ?? {}) },
		grossPaise: row.grossPaise,
		pfEmployeePaise: row.pfEmployeePaise,
		pfEmployerPaise: row.pfEmployerPaise,
		esiEmployeePaise: row.esiEmployeePaise,
		esiEmployerPaise: row.esiEmployerPaise,
		ptPaise: row.ptPaise,
		tdsPaise: row.tdsPaise,
		advancePaise: row.advancePaise,
		netPaise: row.netPaise,
		pfWagesPaise: row.pfWagesPaise,
		epsPaise: row.epsPaise,
		...(row.pfBasePaise === undefined ? {} : { pfBasePaise: row.pfBasePaise }),
		...epsWagesOf(row),
		...(row.tax ? { tax: row.tax } : {}),
	};
}

/** Nothing typed over, nothing added: the payslip is the rules' again. */
const unedited = (e: PayslipEditsInput) =>
	!Object.values(e.heads).some((v) => v !== undefined) &&
	!Object.values(e.deductions).some((v) => v !== undefined) &&
	!e.added.length;

/**
 * Brief 26 PE2: a row with its edits applied: the payslip worked out from its lines (the rules' heads, typed over and
 * added to, beside the run's arrears, extra-day pay and welfare fund, which no edit drops), its checks, and the payslip
 * by the rules kept beside it. Edits that change nothing restore the rules'.
 *
 * The payslip is worked as the run works it: PF and ESI only for a person whose tick is on while the scheme's Feature
 * switch is on (`off`: the schemes switched off for the run), and professional tax on the same pay as the run's, with
 * what the State's tax period paid before this month (kept on the row) and the leaving month, for a State that taxes
 * the period's actual pay. Income tax is worked on the year with this month's pay as edited; an edit that leaves the
 * taxed pay alone keeps the run's figure.
 */
export function applyEdits(
	row: PayrollRow,
	edits: PayslipEditsInput,
	ctx: {
		e: Employee;
		month: string;
		rules: PayrollRules;
		/** The month's PF ceilings when one starts inside it, as the run reads them. */
		pfCeilings: readonly PfCeilingPart[];
		stateRules: StateRules | null;
		off: ReadonlySet<SwitchedScheme>;
		incomeTax: IncomeTaxRules;
	},
): PayrollRow {
	const base: PayslipByRules = row.byRules ?? byRulesOf(row);
	const { edits: _e, byRules: _b, checks: _c, otherDeductionsPaise: _o, reimbursementsPaise: _r, ...kept } = row;
	// The wages PF is worked on are the edited payslip's, or the rules' again: never the last edit's.
	const { pfBasePaise: _p, epsWagesPaise: _w, ...plain } = kept;
	if (unedited(edits)) return { ...plain, ...restore(base) };
	const person = ptPersonOf(ctx.e, ctx.month);
	// The State's tax on a changed gross; the run's own figure while the gross is the rules' (the gross professional
	// tax is worked on: without the Sales commission when the payroll rules leave it out).
	const ptOutside = row.commission && !row.commission.counts.pt ? row.commission.earnedPaise : 0;
	const period = (gross: number) => ({
		grossPaise: (row.ptPeriodBeforePaise ?? 0) + gross,
		leaving: ctx.e.leftOn?.slice(0, 7) === ctx.month,
	});
	const ptFor = (gross: number) =>
		gross === base.grossPaise - ptOutside
			? base.ptPaise
			: ctx.stateRules
				? statePt(ctx.month, gross, ctx.stateRules, person, period(gross))
				: 0;
	const head = (h: keyof SalaryStructure) => base.headsPaise[h] ?? 0;
	const rulesHeads: SalaryStructure = {
		basic: head('basic'),
		da: head('da'),
		hra: head('hra'),
		conveyance: head('conveyance'),
		special: head('special'),
		other: head('other'),
	};
	const common = {
		rulesHeads,
		pfOn: ctx.e.pfOn && !ctx.off.has('pf'),
		esiOn: ctx.e.esiOn && !ctx.off.has('esi'),
		rules: ctx.rules,
		// The person's last day in the pension scheme as the run had it: the row keeps it.
		...pfMonthOf(ctx.pfCeilings, row.employed, row.pensionTo),
		ptFor,
		tdsPaise: base.tdsPaise,
		tax: base.tax?.input ? { year: { ...base.tax, input: base.tax.input }, rules: ctx.incomeTax } : null,
		advancePaise: base.advancePaise,
		kept: keptLinesOf(row, base.pfWagesPaise),
	};
	const lines = payslipFromLines({ ...common, edits });
	const checks = payslipChecks({
		edited: lines,
		edits,
		ptFor,
		minimumWageShortfallPaise: minimumWageShortfall(
			lines.heads,
			ctx.e.skillLevel,
			ctx.stateRules?.minimumWages,
			monthEnd(ctx.month),
		),
	});
	return {
		...plain,
		grossPaise: lines.grossPaise,
		pfWagesPaise: lines.pfWagesPaise,
		pfBasePaise: lines.pfBasePaise,
		pfEmployeePaise: lines.pfEmployeePaise,
		pfEmployerPaise: lines.pfEmployerPaise,
		epsPaise: lines.epsPaise,
		...epsWagesOf(lines),
		esiEmployeePaise: lines.esiEmployeePaise,
		esiEmployerPaise: lines.esiEmployerPaise,
		ptPaise: lines.ptPaise,
		tdsPaise: lines.tdsPaise,
		advancePaise: lines.advancePaise,
		netPaise: lines.netPaise,
		headsPaise: lines.heads,
		otherDeductionsPaise: lines.otherDeductionsPaise,
		reimbursementsPaise: lines.reimbursementsPaise,
		...(base.tax ? { tax: lines.taxYear ? taxKept(lines.taxYear, ctx.incomeTax) : base.tax } : {}),
		edits,
		byRules: base,
		checks,
	};
}

/** The rules' figures back on a row whose edits were all undone (its PF wages and pension too, when they were kept). */
function restore(b: PayslipByRules): Partial<PayrollRow> {
	return {
		...(b.pfWagesPaise === undefined ? {} : { pfWagesPaise: b.pfWagesPaise }),
		...(b.epsPaise === undefined ? {} : { epsPaise: b.epsPaise }),
		...(b.pfBasePaise === undefined ? {} : { pfBasePaise: b.pfBasePaise }),
		...epsWagesOf(b),
		...(b.tax ? { tax: b.tax } : {}),
		headsPaise: b.headsPaise,
		grossPaise: b.grossPaise,
		pfEmployeePaise: b.pfEmployeePaise,
		pfEmployerPaise: b.pfEmployerPaise,
		esiEmployeePaise: b.esiEmployeePaise,
		esiEmployerPaise: b.esiEmployerPaise,
		ptPaise: b.ptPaise,
		tdsPaise: b.tdsPaise,
		advancePaise: b.advancePaise,
		netPaise: b.netPaise,
	};
}

/** The employer's EPF admin charges and EDLI on the PF wages the run's rows were worked on, as they stand. */
export function chargesOf(rows: readonly PayrollRow[], pay: PayrollRules, schemes: PayrollSchemes) {
	return pfEstablishmentCharges(
		rows.filter((r) => r.pfEmployeePaise > 0).map((r) => pfBaseOf(r, pay)),
		schemes,
	);
}

/**
 * Editing payslips before publishing (brief 26 PE2; approved 2026-11-26): on a draft run only, by someone who may
 * edit; each edit works the payslip out again, keeps its checks on the row, and is written to the audit log with who,
 * when, the lines changed and why.
 */
@Injectable()
export class PayslipEditsService {
	constructor(
		@Inject(PAYROLL_RUN_REPOSITORY) private readonly runs: Pick<PayrollRunRepository, 'get' | 'save'>,
		@Inject(EMPLOYEE_REPOSITORY) private readonly employees: Pick<EmployeeRepository, 'get'>,
		@Inject(PayrollRulesService) private readonly rules: Pick<PayrollRulesService, 'forMonth'>,
		@Inject(AUDIT_LOG_REPOSITORY) private readonly audit: Pick<AuditLogRepository, 'append'>,
		@Inject(SalaryRevisionsService) private readonly revisions: Pick<SalaryRevisionsService, 'keepFigures'>,
		/** The Feature switches, for a draft prepared before the run kept the schemes switched off for it. */
		@Optional()
		@Inject(COMPANY_REPOSITORY)
		private readonly company: Pick<CompanyRepository, 'getFeatures'> | null = null,
		/** Not optional where the app wires it. */
		@Inject(TRANSACTION_MANAGER) private readonly transactions: TransactionManagerPort | null = null,
	) {}

	/**
	 * PE4 "Yes", PE-D3: a published run's edited figures kept as each person's salary from the next month: the heads
	 * typed (for a whole month) and lines added every month into the other allowance, saved as a revision (the old
	 * salary kept as a dated version), and an advance's instalment typed; one-off lines never carry. A person refused
	 * keeps the refusal on their result; the others go on.
	 */
	async keep(
		month: string,
		employeeIds: readonly string[],
		principal: AuthenticatedPrincipal | undefined,
		now = new Date(),
	): Promise<{ employeeId: string; ok: boolean; problem: string | null }[]> {
		const run = await this.runs.get(month);
		if (!run) throw new NotFoundException(accountsRefusal('payroll_run_not_found'));
		if (run.status === 'draft') throw refuse('payroll_run_not_published');
		const next = dayAfter(monthEnd(month));
		const days = daysInMonth(month);
		const out: { employeeId: string; ok: boolean; problem: string | null }[] = [];
		for (const id of employeeIds) {
			const row = run.rows.find((r) => r.employeeId === id);
			const e = await this.employees.get(id);
			if (!row?.edits || !e) {
				out.push({ employeeId: id, ok: false, problem: 'payroll_row_not_found' });
				continue;
			}
			const edits = row.edits;
			// A head typed for the days paid, as a whole month's.
			const whole = (paise: number) =>
				(row.paidDays > 0 ? Math.round((paise * days) / row.paidDays) : paise) / 100;
			const recurring = edits.added
				.filter((l) => !l.oneOff && ['taxable', 'exempt'].includes(l.kind))
				.reduce((sum, l) => sum + l.paise, 0);
			const structure = { ...e.structure };
			for (const h of ['basic', 'da', 'hra', 'conveyance', 'special', 'other'] as const) {
				const typed = edits.heads[h];
				if (typed !== undefined) structure[h] = whole(typed);
			}
			structure.other += whole(recurring);
			const headsChanged = Object.values(edits.heads).some((v) => v !== undefined) || recurring > 0;
			const revision: SalaryRevisionInput | null = headsChanged
				? {
						way: { kind: 'heads', structure },
						from: next,
						templateId: null,
						typed: {},
						lockCtc: false,
						reason: `Kept from the payslip of ${month}`,
						agreed: true,
					}
				: null;
			const { advance } = edits.deductions;
			const typed = { revision, ...(advance === undefined ? {} : { advancePerMonthINR: advance / 100 }) };
			try {
				// A payslip with nothing typed that stays (a one-off line, a tax of that month) changes no pay.
				if (revision || advance !== undefined) await this.revisions.keepFigures(id, typed, principal, now);
				out.push({ employeeId: id, ok: true, problem: null });
			} catch (error) {
				out.push({ employeeId: id, ok: false, problem: refusalCodeOf(error) });
			}
		}
		return out;
	}

	async edit(
		month: string,
		employeeId: string,
		{ version, ...edits }: PayslipEditsWrite,
		principal: AuthenticatedPrincipal | undefined,
		now = new Date(),
	): Promise<PayrollRun> {
		const run = await this.runs.get(month);
		if (!run) throw new NotFoundException(accountsRefusal('payroll_run_not_found'));
		if (run.status !== 'draft') throw refuse('payroll_run_approved');
		if (run.version !== version) throw new ConflictException(accountsRefusal('payroll_run_changed'));
		const row = run.rows.find((r) => r.employeeId === employeeId);
		const e = await this.employees.get(employeeId);
		if (!row || !e) throw new NotFoundException(accountsRefusal('payroll_row_not_found'));
		const { pay, pfCeilings, schemes, states, incomeTax } = await this.rules.forMonth(month);
		const next = applyEdits(row, edits, {
			e,
			month,
			rules: pay,
			pfCeilings,
			stateRules: stateRulesFor(states, row.stateCode ?? e.ptState),
			// The schemes switched off for this run, as Prepare read them: every payslip of a draft follows the same
			// switches until the draft is prepared again.
			off: new Set(run.switchedOff ?? (await switchedOffSchemes(this.company))),
			incomeTax,
		});
		const rows = run.rows.map((r) => (r.employeeId === employeeId ? next : r));
		const charges = chargesOf(rows, pay, schemes);
		const changed: PayrollRun = {
			...run,
			rows,
			pfAdminPaise: charges.adminPaise,
			edliPaise: charges.edliPaise,
			updatedAt: now.toISOString(),
		};
		const line: AuditLog = {
			id: `aud_${randomUUID()}`,
			actorUserId: principal?.userId ?? null,
			targetUserId: null,
			audience: 'admin',
			action: 'payroll.payslip.edit',
			entityType: 'payrollRun',
			entityId: run.id,
			severity: 'info',
			retentionTier: 'financial_security',
			diffs: [],
			metadata: {
				month,
				employeeId,
				lines: [
					...Object.keys(edits.heads),
					...Object.keys(edits.deductions),
					...edits.added.map((l) => l.name),
				],
				reasons: edits.reasons,
				netBeforePaise: row.netPaise,
				netAfterPaise: next.netPaise,
			},
			requestId: null,
			ipHash: null,
			userAgentHash: null,
			createdAt: now.toISOString(),
		};
		// The run names nobody for a payslip that differs from the worked-out pay: the edit and its line are one step.
		const save = async (context?: TransactionContext) => {
			const saved = await this.runs.save(changed, run.version, context);
			await this.audit.append(line, context);
			return saved;
		};
		try {
			return await (this.transactions ? this.transactions.withTransaction(save) : save());
		} catch (error) {
			if (error instanceof Error && error.message === 'payroll_run_changed')
				throw new ConflictException(accountsRefusal('payroll_run_changed'));
			throw error;
		}
	}
}

@ApiTags(API_TAGS.payroll)
@Audience('admin')
@NotPlaceBound(
	'payroll is run for the whole company by the people given the Payroll permissions (Users and Roles round 2); a person’s shop decides their attendance, not who prepares their pay',
)
@Controller('admin/payroll/runs/:month')
export class PayslipEditsController {
	constructor(private readonly edits: PayslipEditsService) {}

	@Post('keep-figures')
	@AddsEachOnce('keptFigures')
	@RequirePermissions('payroll.edit')
	@ApiOperation({
		operationId: 'payrollKeepFigures',
		summary: 'Keep a published run’s edited figures as the salary (PE4)',
	})
	keep(
		@Param('month') month: string,
		@Body(new ZodValidationPipe(PayslipKeepFiguresRequest)) body: z.infer<typeof PayslipKeepFiguresRequest>,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.edits.keep(month, body.employeeIds, principal);
	}

	@Put('rows/:employeeId/edits')
	@RequirePermissions('payroll.edit')
	@ApiOperation({ operationId: 'payrollPayslipEdit', summary: 'Edit a payslip on a draft run (PE2)' })
	edit(
		@Param(new ZodValidationPipe(PayslipEditRowParams)) p: z.infer<typeof PayslipEditRowParams>,
		@Body(new ZodValidationPipe(PayslipEditsWrite)) body: PayslipEditsWrite,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.edits.edit(p.month, p.employeeId, body, principal);
	}
}
