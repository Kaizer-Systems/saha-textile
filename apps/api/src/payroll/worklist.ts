import { randomUUID } from 'node:crypto';

import {
	BadRequestException,
	Body,
	Controller,
	ForbiddenException,
	Get,
	Header,
	Inject,
	Injectable,
	NotFoundException,
	Optional,
	Param,
	Post,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { WorklistAnswer, type Employee, type WorklistRow } from '@saha-textile/contracts';
import {
	minimumWageShortfall,
	ruleFor,
	stateRulesFor,
	type AdjustmentRequestRepository,
	type AuditLogRepository,
	type EmployeeRepository,
	type LocationRepository,
	type PayrollRunRepository,
} from '@saha-textile/core-domain';

import { Principal } from '../auth/ownership';
import { Audience, type AuthenticatedPrincipal } from '../auth/session.guard';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import {
	ADJUSTMENT_REQUEST_REPOSITORY,
	AUDIT_LOG_REPOSITORY,
	EMPLOYEE_REPOSITORY,
	LOCATION_REPOSITORY,
	PAYROLL_RUN_REPOSITORY,
} from '../infra/tokens';
import { accountsRefusal } from '../ledger/accounts-refusal';
import { API_TAGS } from '../openapi-tags';
import { CashMovesService } from '../cash/cash-moves.service';
import { ClaimsService } from '../cash/claims.service';
import { TransfersService } from '../transfers/transfers.service';
import { AttendanceDaysService } from './attendance-days';
import { PayrollRulesService } from './payroll-rules.service';
import { SetupChecksService } from './setup-checks';

const paise = (inr: number) => Math.round(inr * 100);
const istDay = (now: Date) => new Date(now.getTime() + 5.5 * 3_600_000).toISOString().slice(0, 10);

/**
 * The worklist (brief 26 WL1, WL2; approved 2026-11-26): rows worked out from their own places for the signed-in
 * person, each only for those with the permission it needs (within their stores where it has one): attendance
 * changes and leave asked for (✓ ✕ in the row), payslips on a draft with a blocking check, salaries under the State's
 * minimum wage (PE5), opening leave carried above a type's cap, and stock write-offs and counts waiting (Stock ›
 * Approvals, opened there). A row leaves once its item is done; the first to act closes it for all.
 */
@Injectable()
export class WorklistService {
	constructor(
		@Inject(AttendanceDaysService)
		private readonly attendance: Pick<
			AttendanceDaysService,
			'pending' | 'decide' | 'waitingPenalties' | 'decidePenalty' | 'myRequests' | 'myPenaltyRequests'
		>,
		@Inject(PAYROLL_RUN_REPOSITORY) private readonly runs: Pick<PayrollRunRepository, 'list'>,
		@Inject(EMPLOYEE_REPOSITORY) private readonly employees: Pick<EmployeeRepository, 'list' | 'get' | 'save'>,
		@Inject(LOCATION_REPOSITORY) private readonly locations: Pick<LocationRepository, 'list'>,
		@Inject(PayrollRulesService) private readonly rules: Pick<PayrollRulesService, 'forMonth'>,
		@Inject(ADJUSTMENT_REQUEST_REPOSITORY) private readonly stock: Pick<AdjustmentRequestRepository, 'list'>,
		@Inject(AUDIT_LOG_REPOSITORY) private readonly audit: Pick<AuditLogRepository, 'append'>,
		// Brief 26 N2: transfers to approve and expense claims to decide (optional, so older compositions start).
		@Optional()
		@Inject(TransfersService)
		private readonly transfers: Pick<TransfersService, 'list' | 'decide'> | null = null,
		@Optional() @Inject(ClaimsService) private readonly claims: Pick<ClaimsService, 'list'> | null = null,
		/** Brief 26 B7: the "Setup to finish" tab, for administrators. */
		@Optional() @Inject(SetupChecksService) private readonly setup: Pick<SetupChecksService, 'rows'> | null = null,
		/** Brief 26 B4, B5: cash above a limit, deposits and moves to approve, cash arriving. */
		@Optional()
		@Inject(CashMovesService)
		private readonly cashMoves: Pick<CashMovesService, 'rows' | 'mine' | 'decide'> | null = null,
	) {}

	/** N2: a wide period for lists that page by dates. */
	private static readonly SINCE = '2020-01-01';

	/** N2: transfers asked for between locations, waiting for approval. */
	private async transferRows(principal: AuthenticatedPrincipal | undefined, today: string): Promise<WorklistRow[]> {
		if (!this.transfers) return [];
		const page = await this.transfers.list(
			{ from: WorklistService.SINCE, to: today, chip: 'requested', search: '', page: 1, pageSize: 100 },
			principal,
		);
		return page.items.map((t) => ({
			id: `transfer_request:${t.id}`,
			kind: 'transfer_request',
			needs: 'approve',
			area: 'stock',
			params: { number: t.number, from: t.fromName, to: t.toName, version: t.version },
			askedBy: t.requestedBy,
			since: t.createdAt,
			open: { path: ['/transfers'], query: { id: t.id } },
			answerable: true,
		}));
	}

	/** N2: staff expense claims waiting for a decision (decided on their page, where the pay-back is chosen). */
	private async claimRows(principal: AuthenticatedPrincipal | undefined, today: string): Promise<WorklistRow[]> {
		if (!this.claims) return [];
		const page = await this.claims.list(
			{ from: WorklistService.SINCE, to: today, chip: 'waiting', search: '', page: 1, pageSize: 100 },
			principal,
		);
		return page.items.map((c) => ({
			id: `expense_claim:${c.id}`,
			kind: 'expense_claim',
			needs: 'approve',
			area: 'purchases',
			params: { number: c.number, name: c.staffName, amount: c.amountPaise / 100, what: c.whatFor },
			askedBy: c.staffUserId,
			since: c.spentOn,
			open: { path: ['/cash/claims'], query: { id: c.id } },
			answerable: false,
		}));
	}

	async rows(principal: AuthenticatedPrincipal | undefined, now = new Date()): Promise<WorklistRow[]> {
		const may = (code: string) => !!principal?.permissions.includes(code);
		const people = may('attendance.approve') || may('accounts.edit') ? await this.employees.list() : [];
		const name = (id: string) => people.find((e) => e.id === id)?.name ?? id;
		const out: WorklistRow[] = [];
		if (may('attendance.approve'))
			for (const d of await this.attendance.pending(principal)) {
				const p = d.pending as NonNullable<typeof d.pending>;
				const leave = !!p.leaveKey && (p.status === 'leave' || p.status === 'half');
				out.push({
					id: `${leave ? 'leave_asked' : 'attendance_change'}:${d.id}`,
					kind: leave ? 'leave_asked' : 'attendance_change',
					needs: 'approve',
					area: 'attendance',
					params: {
						name: name(d.employeeId),
						day: d.day,
						from: d.status,
						to: p.status,
						leave: p.leaveKey ?? '',
					},
					askedBy: p.askedBy,
					since: p.askedAt,
					open: {
						path: ['/payroll/attendance'],
						query: {
							month: d.day.slice(0, 7),
							locationId: d.locationId,
							employeeId: d.employeeId,
							day: d.day,
						},
					},
					answerable: true,
				});
			}
		if (may('attendance.approve'))
			for (const { record, correction } of await this.attendance.waitingPenalties(principal)) {
				const c = correction.change;
				out.push({
					id: `penalty_correction:${record.employeeId}.${record.month}.${correction.id}`,
					kind: 'penalty_correction',
					needs: 'approve',
					area: 'attendance',
					params: {
						name: name(record.employeeId),
						month: record.month,
						change: c.kind,
						days: c.kind === 'cancel' ? 0 : c.days,
						leave: c.kind === 'add' ? (c.leaveKey ?? '') : '',
						reason: c.reason,
					},
					askedBy: correction.askedBy,
					since: correction.askedAt,
					open: {
						path: ['/payroll/attendance'],
						query: {
							month: record.month,
							locationId: record.locationId,
							employeeId: record.employeeId,
							tab: 'penalties',
						},
					},
					answerable: true,
				});
			}
		if (may('accounts.edit')) {
			for (const run of (await this.runs.list()).filter((r) => r.status === 'draft'))
				for (const r of run.rows.filter((x) => x.checks?.some((c) => c.blocking)))
					out.push({
						id: `payslip_blocking:${run.month}_${r.employeeId}`,
						kind: 'payslip_blocking',
						needs: 'fix',
						area: 'payroll',
						params: { name: r.name, month: run.month },
						askedBy: null,
						since: run.updatedAt,
						open: { path: ['/payroll/runs', run.month, 'payslips', r.employeeId, 'edit'], query: {} },
						answerable: false,
					});
			out.push(
				...(await this.peopleRows(
					people.filter((e) => !e.leftOn),
					now,
				)),
			);
		}
		if (may('stock.approve')) {
			const page = await this.stock.list({ status: 'pending', page: 1, pageSize: 100 });
			for (const a of page.items)
				out.push({
					id: `stock_approval:${a.id}`,
					kind: 'stock_approval',
					needs: 'approve',
					area: 'stock',
					params: { title: a.title, quantity: a.quantity, kind: a.kind },
					askedBy: a.requestedByName ?? a.requestedBy,
					since: a.requestedAt,
					open: { path: ['/stock/approvals'], query: { id: a.id } },
					answerable: false,
				});
		}
		const today = istDay(now);
		if (may('transfer.approve')) out.push(...(await this.transferRows(principal, today)));
		if (may('cash.manage')) out.push(...(await this.claimRows(principal, today)));
		if (may('setting.edit') && this.setup) out.push(...(await this.setup.rows(now)));
		if ((may('cash.count') || may('cash.manage')) && this.cashMoves)
			out.push(...(await this.cashMoves.rows(principal, now)));
		return out.sort((a, b) => b.since.localeCompare(a.since));
	}

	/**
	 * N1 "Asked by me": what the signed-in person asked for that still waits on someone else: days changed and leave
	 * asked, penalty corrections, stock write-offs and counts, transfers and expense claims.
	 */
	async mine(principal: AuthenticatedPrincipal | undefined, now = new Date()): Promise<WorklistRow[]> {
		const me = principal?.userId;
		if (!me) return [];
		const out: WorklistRow[] = [];
		const waiting = (
			id: string,
			kind: WorklistRow['kind'],
			area: WorklistRow['area'],
			params: WorklistRow['params'],
			since: string,
			open: WorklistRow['open'],
		): WorklistRow => ({ id, kind, needs: 'waiting', area, params, askedBy: me, since, open, answerable: false });
		const people = await this.employees.list();
		const name = (id: string) => people.find((e) => e.id === id)?.name ?? id;
		for (const d of await this.attendance.myRequests(principal)) {
			const p = d.pending as NonNullable<typeof d.pending>;
			const leave = !!p.leaveKey && (p.status === 'leave' || p.status === 'half');
			out.push(
				waiting(
					`${leave ? 'leave_asked' : 'attendance_change'}:${d.id}`,
					leave ? 'leave_asked' : 'attendance_change',
					'attendance',
					{ name: name(d.employeeId), day: d.day, from: d.status, to: p.status, leave: p.leaveKey ?? '' },
					p.askedAt,
					{ path: ['/payroll/attendance'], query: { month: d.day.slice(0, 7), locationId: d.locationId } },
				),
			);
		}
		for (const { record, correction } of await this.attendance.myPenaltyRequests(principal)) {
			const c = correction.change;
			out.push(
				waiting(
					`penalty_correction:${record.employeeId}.${record.month}.${correction.id}`,
					'penalty_correction',
					'attendance',
					{
						name: name(record.employeeId),
						month: record.month,
						change: c.kind,
						days: c.kind === 'cancel' ? 0 : c.days,
						leave: c.kind === 'add' ? (c.leaveKey ?? '') : '',
						reason: c.reason,
					},
					correction.askedAt,
					{
						path: ['/payroll/attendance'],
						query: { month: record.month, locationId: record.locationId, tab: 'penalties' },
					},
				),
			);
		}
		const stock = await this.stock.list({ status: 'pending', page: 1, pageSize: 100 });
		for (const a of stock.items.filter((x) => x.requestedBy === me))
			out.push(
				waiting(
					`stock_approval:${a.id}`,
					'stock_approval',
					'stock',
					{ title: a.title, quantity: a.quantity, kind: a.kind },
					a.requestedAt,
					{ path: ['/stock/approvals'], query: { id: a.id } },
				),
			);
		const today = istDay(now);
		for (const row of await this.transferRows(principal, today))
			if (row.askedBy === me) out.push({ ...row, needs: 'waiting', answerable: false });
		for (const row of await this.claimRows(principal, today))
			if (row.askedBy === me) out.push({ ...row, needs: 'waiting' });
		// Brief 26 B5: deposits and moves this person made, still waiting.
		if (this.cashMoves) out.push(...(await this.cashMoves.mine(principal)));
		return out.sort((a, b) => b.since.localeCompare(a.since));
	}

	/** PE5 and OB: salaries under the State's minimum wage, and opening leave carried above a type's cap. */
	private async peopleRows(people: readonly Employee[], now: Date): Promise<WorklistRow[]> {
		const today = istDay(now);
		const { states } = await this.rules.forMonth(today.slice(0, 7));
		const stateOf = new Map((await this.locations.list()).map((l) => [l.id, l.stateCode]));
		return people.flatMap((e): WorklistRow[] => {
			const state = stateRulesFor(states, stateOf.get(e.locationId) ?? e.ptState);
			const s = e.structure;
			const short = minimumWageShortfall(
				{
					basic: paise(s.basic),
					da: paise(s.da),
					hra: paise(s.hra),
					special: paise(s.special),
					conveyance: paise(s.conveyance),
					other: paise(s.other),
				},
				e.skillLevel,
				state?.minimumWages,
				today,
			);
			const rows: WorklistRow[] = short
				? [
						{
							id: `salary_below_minimum:${e.id}`,
							kind: 'salary_below_minimum',
							needs: 'fix',
							area: 'payroll',
							params: { name: e.name, short: short / 100 },
							askedBy: null,
							since: e.updatedAt,
							open: { path: ['/payroll/employees'], query: { employeeId: e.id } },
							answerable: false,
						},
					]
				: [];
			for (const o of e.openingLeave ?? []) {
				const type = state?.leaveTypes?.find((t) => t.key === o.typeKey);
				const rule = type ? ruleFor(type, e) : null;
				// Leave that never lapses (maternity) has no cap to pass.
				const cap = rule && rule.validity.kind !== 'never' ? rule.carryMax : null;
				const carried = o.carried ?? 0;
				if (cap === null || carried <= cap || (e.openingLeaveAccepted ?? []).includes(o.typeKey)) continue;
				rows.push({
					id: `opening_leave_over_cap:${e.id}_${o.typeKey}`,
					kind: 'opening_leave_over_cap',
					needs: 'check',
					area: 'payroll',
					params: { name: e.name, leave: o.typeKey, carried, cap },
					askedBy: null,
					since: e.createdAt,
					open: { path: ['/payroll/employees'], query: { employeeId: e.id } },
					// ✓ accepts it; ✕ is put right on the employee's form (the worklist opens it).
					answerable: true,
				});
			}
			return rows;
		});
	}

	/** WL2: opening leave carried above a type's cap, accepted as it is; kept on the person and in the audit log. */
	private async acceptOpening(
		principal: AuthenticatedPrincipal | undefined,
		employeeId: string,
		typeKey: string,
		now = new Date(),
	): Promise<{ done: true }> {
		if (!principal?.permissions.includes('accounts.edit'))
			throw new ForbiddenException(accountsRefusal('forbidden'));
		const e = await this.employees.get(employeeId);
		if (!e) throw new NotFoundException(accountsRefusal('employee_not_found'));
		const accepted = [...new Set([...(e.openingLeaveAccepted ?? []), typeKey])];
		await this.employees.save({ ...e, openingLeaveAccepted: accepted, updatedAt: now.toISOString() }, e.version);
		await this.audit.append({
			id: `aud_${randomUUID()}`,
			actorUserId: principal.userId,
			targetUserId: null,
			audience: 'admin',
			action: 'payroll.opening_leave.accept',
			entityType: 'employee',
			entityId: e.id,
			severity: 'info',
			retentionTier: 'financial_security',
			diffs: [],
			metadata: { typeKey },
			requestId: null,
			ipHash: null,
			userAgentHash: null,
			createdAt: now.toISOString(),
		});
		return { done: true };
	}

	/** The bell's count. */
	async count(principal: AuthenticatedPrincipal | undefined): Promise<{ count: number }> {
		return { count: (await this.rows(principal)).length };
	}

	/** ✓ or ✕ in a row: only yes-or-no items (attendance changes and leave asked for, by day). */
	async answer(
		principal: AuthenticatedPrincipal | undefined,
		id: string,
		approve: boolean,
		reason = '',
	): Promise<{ done: true }> {
		const [kind, ref] = id.split(':') as [string, string | undefined];
		const at = ref?.lastIndexOf('_') ?? -1;
		if (kind === 'transfer_request' && ref && this.transfers) {
			const t = (await this.rows(principal)).find((r) => r.id === id);
			if (!t) throw new NotFoundException(accountsRefusal('worklist_item_gone'));
			await this.transfers.decide(
				ref,
				{ approve, reason: reason || '', version: Number(t.params['version']) },
				principal,
			);
			return { done: true };
		}
		// Brief 26 B5: a deposit or a move made by someone else.
		if ((kind === 'cash_deposit' || kind === 'cash_move') && ref && this.cashMoves) {
			await this.cashMoves.decide(ref, approve, reason, principal);
			return { done: true };
		}
		if (kind === 'penalty_correction' && ref) {
			const [employeeId, month, correctionId] = ref.split('.') as [
				string,
				string | undefined,
				string | undefined,
			];
			if (!month || !correctionId) throw new BadRequestException(accountsRefusal('worklist_not_answerable'));
			await this.attendance.decidePenalty(principal, employeeId, month, correctionId, approve);
			return { done: true };
		}
		if (kind === 'opening_leave_over_cap' && ref && at > 0) {
			if (!approve) throw new BadRequestException(accountsRefusal('worklist_correct_on_page'));
			return this.acceptOpening(principal, ref.slice(0, at), ref.slice(at + 1));
		}
		if ((kind !== 'attendance_change' && kind !== 'leave_asked') || !ref || at < 1)
			throw new BadRequestException(accountsRefusal('worklist_not_answerable'));
		await this.attendance.decide(principal, ref.slice(0, at), ref.slice(at + 1), approve);
		return { done: true };
	}
}

@ApiTags(API_TAGS.orders)
@Audience('admin')
@Controller('admin/worklist')
export class WorklistController {
	constructor(private readonly worklist: WorklistService) {}

	@Get()
	@Header('Cache-Control', 'no-store')
	@ApiOperation({ operationId: 'worklist', summary: 'Everything waiting on me (WL1)' })
	rows(@Principal() principal?: AuthenticatedPrincipal) {
		return this.worklist.rows(principal);
	}

	@Get('count')
	@Header('Cache-Control', 'no-store')
	@ApiOperation({ operationId: 'worklistCount', summary: 'How many items wait on me, for the bell (WL1)' })
	count(@Principal() principal?: AuthenticatedPrincipal) {
		return this.worklist.count(principal);
	}

	@Post(':id/approve')
	@ApiOperation({ operationId: 'worklistApprove', summary: 'Answer a yes-or-no row with ✓ (WL1)' })
	approve(@Param('id') id: string, @Principal() principal?: AuthenticatedPrincipal) {
		return this.worklist.answer(principal, id, true);
	}

	@Post(':id/reject')
	@ApiOperation({ operationId: 'worklistReject', summary: 'Answer a yes-or-no row with ✕, with a reason (WL1)' })
	reject(
		@Param('id') id: string,
		@Body(new ZodValidationPipe(WorklistAnswer)) body: WorklistAnswer,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.worklist.answer(principal, id, false, body.reason);
	}

	@Get('mine')
	@Header('Cache-Control', 'no-store')
	@ApiOperation({ operationId: 'worklistMine', summary: 'What I asked for that still waits (N1)' })
	mine(@Principal() principal?: AuthenticatedPrincipal) {
		return this.worklist.mine(principal);
	}
}
