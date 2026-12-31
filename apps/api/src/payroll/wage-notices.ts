import { randomUUID } from 'node:crypto';

import {
	BadRequestException,
	Body,
	Controller,
	Get,
	Header,
	Inject,
	Injectable,
	NotFoundException,
	Param,
	Post,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import {
	WageNoticeWrite,
	type Employee,
	type StatePayrollRules,
	type WageNotice,
	type WageNoticePerson,
	type WageNoticeView,
} from '@saha-textile/contracts';
import {
	belowNotice,
	daysInMonth,
	monthPlus,
	wagesWithNotices,
	type AuditLogRepository,
	type BelowNotice,
	type EmployeeRepository,
	type LocationRepository,
	type MinimumWages,
	type PayrollRunRepository,
	type TransactionManagerPort,
	type WageNoticeRepository,
} from '@saha-textile/core-domain';

import { Principal } from '../auth/ownership';
import { Audience, RequirePermissions, type AuthenticatedPrincipal } from '../auth/session.guard';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { checkDay, type DayChecks } from '../date-rules/check-day';
import { DateRulesService } from '../date-rules/date-rules.service';
import {
	AUDIT_LOG_REPOSITORY,
	EMPLOYEE_REPOSITORY,
	LOCATION_REPOSITORY,
	PAYROLL_RUN_REPOSITORY,
	TRANSACTION_MANAGER,
	WAGE_NOTICE_REPOSITORY,
} from '../infra/tokens';
import { accountsRefusal } from '../ledger/accounts-refusal';
import { NotPlaceBound } from '../locations/place.decorator';
import { API_TAGS } from '../openapi-tags';
import { PayrollRulesService } from './payroll-rules.service';
import { paiseOf, rupeesOf, SalaryRevisionsService } from './salary-revisions';

const inr = (paise: number) => paise / 100;
const idOf = ({ stateCode, from }: WageNoticeWrite) => `wn_${stateCode}_${from}`;
/** What a notice says, whoever saved it and when. */
const said = (notice: WageNoticeWrite) => JSON.stringify(WageNoticeWrite.parse(notice));

/**
 * The States' minimum-wage notices (developer, 26 Dec 2026): the only part of the payroll rules that may start in a month
 * already paid. A notice raises nobody and posts nothing. It says who is below the new least pay, and Increments, filled
 * in from it, raises them: the months already paid keep their payslips and entries, and their difference goes with the
 * next pay, worked out by the revision itself.
 */
@Injectable()
export class WageNoticesService {
	constructor(
		@Inject(WAGE_NOTICE_REPOSITORY) private readonly store: WageNoticeRepository,
		@Inject(PayrollRulesService) private readonly rules: Pick<PayrollRulesService, 'list'>,
		@Inject(EMPLOYEE_REPOSITORY) private readonly employees: Pick<EmployeeRepository, 'list'>,
		@Inject(LOCATION_REPOSITORY) private readonly locations: Pick<LocationRepository, 'list'>,
		@Inject(PAYROLL_RUN_REPOSITORY) private readonly runs: Pick<PayrollRunRepository, 'list'>,
		@Inject(SalaryRevisionsService) private readonly revisions: Pick<SalaryRevisionsService, 'preview'>,
		@Inject(AUDIT_LOG_REPOSITORY) private readonly audit: Pick<AuditLogRepository, 'append'>,
		@Inject(TRANSACTION_MANAGER) private readonly transactions: TransactionManagerPort,
		@Inject(DateRulesService) private readonly dates: DayChecks | null = null,
	) {}

	/** The State's minimum wages in the newest version that has the State; a notice being replaced can be left out. */
	private async wagesOf(stateCode: string, withoutNotice?: string): Promise<MinimumWages[]> {
		const state = (await this.rules.list(withoutNotice))
			.flatMap((version): StatePayrollRules[] => version.states)
			.filter((one) => one.stateCode === stateCode)
			.at(-1);
		if (!state) throw new BadRequestException(accountsRefusal('wage_notice_state_missing'));
		return state.minimumWages ?? [];
	}

	/** Who stands below a notice, by the pay and the runs as they are now. */
	private async against(notice: WageNoticeWrite, wages: readonly MinimumWages[]): Promise<WageNoticeView> {
		const closed = (await this.runs.list()).filter((run) => run.status !== 'draft');
		const latest = closed
			.map((run) => run.month)
			.sort()
			.at(-1);
		const nextMonth = latest ? monthPlus(latest, 1) : null;
		const places = new Map((await this.locations.list()).map((one) => [one.id, one]));
		const here = (await this.employees.list()).filter(
			(e) =>
				(places.get(e.locationId)?.stateCode ?? e.ptState) === notice.stateCode &&
				(!e.leftOn || e.leftOn >= notice.from),
		);
		const people: WageNoticePerson[] = [];
		for (const e of here) {
			const paid = closed.flatMap((run) =>
				run.rows
					.filter((row) => row.employeeId === e.id)
					.map(({ paidDays }) => ({ month: run.month, paidDays, daysInMonth: daysInMonth(run.month) })),
			);
			const one = await this.standing(e, paid, { from: notice.from, wages, nextMonth });
			if (one) people.push({ ...one, place: places.get(e.locationId)?.name ?? '' });
		}
		const months = [...new Set(people.flatMap(({ raise }) => raise?.months ?? []))].sort();
		return {
			id: idOf(notice),
			stateCode: notice.stateCode,
			dated: notice.dated,
			number: notice.number,
			from: notice.from,
			paidIn: months.length ? nextMonth : null,
			months,
			owedINR: people.reduce((sum, { raise }) => sum + (raise?.owedINR ?? 0), 0),
			byHandINR: people.reduce((sum, { byHand }) => sum + (byHand?.inr ?? 0), 0),
			people,
			unrated: here.filter((e) => !e.skillLevel).map((e) => e.name),
			replaces: null,
		};
	}

	/** One person against a notice; what the months already paid owe is what accepting the raise would pay. */
	private async standing(
		e: Employee,
		paid: Parameters<typeof belowNotice>[0]['paid'],
		notice: Parameters<typeof belowNotice>[1],
	): Promise<Omit<WageNoticePerson, 'place'> | null> {
		if (!e.skillLevel) return null;
		const found = belowNotice(
			{
				level: e.skillLevel,
				structure: paiseOf(e.structure),
				history: (e.salaryHistory ?? []).map((v) => ({ from: v.from, structure: paiseOf(v.structure) })),
				joinedOn: e.joinedOn,
				leftOn: e.leftOn,
				paid,
			},
			notice,
		);
		if (!found) return null;
		const { byHand } = found;
		return {
			employeeId: e.id,
			name: e.name,
			skillLevel: e.skillLevel,
			nowINR: inr(found.nowPaise),
			leastINR: inr(found.leastPaise),
			raise: found.raise && (await this.raiseOf(e.id, found.raise)),
			byHand: byHand && { why: byHand.why, on: byHand.on, months: byHand.months, inr: inr(byHand.paise) },
		};
	}

	private async raiseOf(employeeId: string, { from, structure, morePaise }: NonNullable<BelowNotice['raise']>) {
		const heads = rupeesOf(structure);
		const { changePct, arrears } = await this.revisions.preview(employeeId, {
			way: { kind: 'heads', structure: heads },
			from,
			templateId: null,
			typed: {},
			lockCtc: true,
			reason: '',
			agreed: false,
		});
		return {
			from,
			structure: heads,
			pct: changePct,
			moreINR: inr(morePaise),
			months: arrears?.months ?? [],
			owedINR: arrears?.inr ?? 0,
		};
	}

	private async checkDays(write: WageNoticeWrite, principal: AuthenticatedPrincipal | undefined, now: Date) {
		await checkDay(this.dates, 'payrollRules.noticeDated', write.dated, principal, { now, path: 'dated' });
		await checkDay(this.dates, 'payrollRules.wagesFrom', write.from, principal, { now, path: 'from' });
	}

	/** A notice before it is saved: who is below it, what the months already paid owe, and the notice it replaces. */
	async preview(
		write: WageNoticeWrite,
		principal: AuthenticatedPrincipal | undefined,
		now = new Date(),
	): Promise<WageNoticeView> {
		await this.checkDays(write, principal, now);
		const before = await this.store.get(idOf(write));
		const wages = wagesWithNotices(await this.wagesOf(write.stateCode, before?.id), [write]);
		return { ...(await this.against(write, wages)), replaces: before?.number ?? null };
	}

	/** Save a notice; one a State and starting day, so a second one takes the place of the first. */
	async save(
		write: WageNoticeWrite,
		principal: AuthenticatedPrincipal | undefined,
		now = new Date(),
	): Promise<WageNoticeView> {
		await this.checkDays(write, principal, now);
		await this.wagesOf(write.stateCode);
		const id = idOf(write);
		const before = await this.store.get(id);
		// Pressed twice, or saved again as it stands: nothing changes, and nothing more is logged.
		if (before && said(before) === said(write)) return this.view(id);
		const notice: WageNotice = {
			...write,
			id,
			createdBy: principal?.userId ?? null,
			createdAt: now.toISOString(),
		};
		const { dated, number, levels, stateCode, from } = notice;
		await this.transactions.withTransaction(async (context) => {
			await this.store.save(notice, context);
			await this.audit.append(
				{
					id: `aud_${randomUUID()}`,
					actorUserId: notice.createdBy,
					targetUserId: null,
					audience: 'admin',
					action: 'payroll.wage_notice.save',
					entityType: 'payrollRules',
					entityId: id,
					severity: 'info',
					retentionTier: 'financial_security',
					diffs: [],
					metadata: {
						stateCode,
						from,
						dated,
						number,
						levels,
						before: before && { dated: before.dated, number: before.number, levels: before.levels },
					},
					requestId: null,
					ipHash: null,
					userAgentHash: null,
					createdAt: notice.createdAt,
				},
				context,
			);
		});
		return this.view(id);
	}

	/** A saved notice against the pay as it stands now: whoever was raised since is no longer in it. */
	async view(id: string): Promise<WageNoticeView> {
		const notice = await this.store.get(id);
		if (!notice) throw new NotFoundException(accountsRefusal('wage_notice_not_found'));
		return this.against(notice, await this.wagesOf(notice.stateCode));
	}
}

@ApiTags(API_TAGS.payroll)
@Audience('admin')
@NotPlaceBound(
	'payroll is run for the whole company by the people given the Payroll permissions (Users and Roles round 2); a person’s shop decides their attendance, not who prepares their pay',
)
@Controller('admin/payroll/wage-notices')
export class WageNoticesController {
	constructor(private readonly notices: WageNoticesService) {}

	@Post('preview')
	@RequirePermissions('accounts.lock', 'payroll.index')
	@ApiOperation({ operationId: 'payrollWageNoticePreview', summary: 'Who is below a State’s new minimum wages' })
	preview(
		@Body(new ZodValidationPipe(WageNoticeWrite)) body: WageNoticeWrite,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.notices.preview(body, principal);
	}

	@Post()
	@RequirePermissions('accounts.lock', 'payroll.index')
	@ApiOperation({ operationId: 'payrollWageNoticeSave', summary: 'Save a State’s minimum-wage notice' })
	save(
		@Body(new ZodValidationPipe(WageNoticeWrite)) body: WageNoticeWrite,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.notices.save(body, principal);
	}

	@Get(':id')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('payroll.index')
	@ApiOperation({
		operationId: 'payrollWageNotice',
		summary: 'A saved minimum-wage notice and who is still below it',
	})
	view(@Param('id') id: string) {
		return this.notices.view(id);
	}
}
