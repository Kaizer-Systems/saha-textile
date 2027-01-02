import {
	BadRequestException,
	Body,
	Controller,
	Delete,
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
import {
	IsoDate,
	LeaveRequestWrite,
	type AttendanceDay,
	type DayChange,
	type Employee,
	type LeaveFormType,
	type LeaveFormView,
	type LeavePick,
	type LeaveRequestView,
} from '@saha-textile/contracts';
import {
	checkLeave,
	everyPlaceOf,
	istDay,
	leaveMost,
	type AdminUserRepository,
	type AdminUserRoleAssignmentRepository,
	type AttendanceDayRepository,
	type AttendanceRepository,
	type EmployeeRepository,
	type LeaveRule,
	type LeaveType,
	type LocationRepository,
	type RoleRepository,
	type Shift,
} from '@saha-textile/core-domain';

import { AccessService } from '../access/access.service';
import { Principal } from '../auth/ownership';
import { Audience, RequirePermissions, type AuthenticatedPrincipal } from '../auth/session.guard';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import {
	ADMIN_USER_REPOSITORY,
	ADMIN_USER_ROLE_ASSIGNMENT_REPOSITORY,
	ATTENDANCE_DAY_REPOSITORY,
	ATTENDANCE_REPOSITORY,
	EMPLOYEE_REPOSITORY,
	LOCATION_REPOSITORY,
	ROLE_REPOSITORY,
} from '../infra/tokens';
import { accountsRefusal } from '../ledger/accounts-refusal';
import { API_TAGS } from '../openapi-tags';
import { AttendanceDaysService, blankDay, changedDay, isLeave } from './attendance-days';
import { monthsOf } from './attendance-calendars';
import { isOwnRecord } from './own-record';
import { AtPlace, NotPlaceBound } from '../locations/place.decorator';
import { AddsOnce } from '../common/once/adds-once.decorator';

const refuse = (code: string) => new BadRequestException(accountsRefusal(code));
/** The day after the last any leave can be asked for. */
const FAR = '2999-12-31';
/** Leave for oneself and for another are dated back as far as each may (Settings › Date rules). */
const leaveField = (self: boolean) => (self ? 'attendance.leaveDay' : 'attendance.leaveDayFor');
/** One request's days share the type, the asker and the moment (as the worklist groups them). */
const requestKey = (d: AttendanceDay) => {
	const p = d.pending as NonNullable<AttendanceDay['pending']>;
	return [d.employeeId, p.askedBy, p.askedAt, p.leaveKey].join('|');
};

/** How a type is given, for the form's words: a balance kept, on request, only earned on extra days, without pay. */
export function givenOf(type: Pick<LeaveType, 'paid'>, rule: LeaveRule): LeaveFormType['given'] {
	if (type.paid === 'unpaid') return 'unpaid';
	if (rule.credit.kind === 'on_request') return 'on_request';
	return rule.credit.kind === 'none' ? 'earned' : 'kept';
}

/** Waiting leave days grouped into the requests that asked for them, each with its days' parts. */
export function requestsOf(days: readonly AttendanceDay[], viewer: string): LeaveRequestView[] {
	const groups = new Map<string, AttendanceDay[]>();
	for (const d of [...days].sort((a, b) => a.day.localeCompare(b.day)))
		if (d.pending && isLeave(d.pending)) groups.set(requestKey(d), [...(groups.get(requestKey(d)) ?? []), d]);
	return [...groups.values()].map((list) => {
		const p = (list[0] as AttendanceDay).pending as NonNullable<AttendanceDay['pending']>;
		return {
			id: (list[0] as AttendanceDay).id,
			leaveKey: p.leaveKey as string,
			askedAt: p.askedAt,
			mine: p.askedBy === viewer,
			days: list.map((d) => ({ day: d.day, part: partOf(d.pending as NonNullable<AttendanceDay['pending']>) })),
		};
	});
}

/** A waiting day's part: a whole day, or the half asked for (the first when an older request did not say). */
const partOf = (p: Pick<DayChange, 'status' | 'halfOf'>): LeavePick['part'] =>
	p.status === 'half' ? (p.halfOf ?? 'first') : 'full';

/**
 * The leave forms (Portal Animation Brief section 15, L A; owner, 5 Dec 2026). What the form reads (the person's
 * types with their rules and balance, their requests waiting, who answers, what Save does), a request of days apart
 * or together, each whole or a half, checked here by every rule the form shows (core's `checkLeave`), and a waiting
 * request withdrawn by whoever asked for it. Leave for yourself always waits for your manager; for someone else it
 * applies at once for those who may change days, else it waits on the worklist.
 */
@Injectable()
export class LeaveRequestsService {
	constructor(
		@Inject(AttendanceDaysService) private readonly attendance: AttendanceDaysService,
		@Inject(EMPLOYEE_REPOSITORY) private readonly employees: Pick<EmployeeRepository, 'list'>,
		@Inject(ATTENDANCE_DAY_REPOSITORY) private readonly days: Pick<AttendanceDayRepository, 'get' | 'range'>,
		@Inject(ATTENDANCE_REPOSITORY) private readonly months: Pick<AttendanceRepository, 'get'>,
		@Inject(LOCATION_REPOSITORY)
		private readonly locations: Pick<LocationRepository, 'list' | 'allAdminUserLocations'>,
		// Who answers a request (optional: without them none is named).
		@Optional() @Inject(ROLE_REPOSITORY) private readonly roles: Pick<RoleRepository, 'listAll'> | null = null,
		@Optional()
		@Inject(ADMIN_USER_ROLE_ASSIGNMENT_REPOSITORY)
		private readonly assignments: Pick<AdminUserRoleAssignmentRepository, 'listActiveForRole'> | null = null,
		@Optional()
		@Inject(ADMIN_USER_REPOSITORY)
		private readonly users: Pick<AdminUserRepository, 'findById'> | null = null,
		// Who holds a permission in effect, role plus extras (without it, as in a unit test built by hand, none is named).
		@Optional() @Inject(AccessService) private readonly access: Pick<AccessService, 'holdersOf'> | null = null,
	) {}

	/** The person a manager acts for: on the payroll today, at a store in their charge. */
	private async someone(principal: AuthenticatedPrincipal | undefined, employeeId: string, now: Date) {
		const today = istDay(now);
		const e = (await this.employees.list()).find((x) => x.id === employeeId && (!x.leftOn || x.leftOn >= today));
		if (!e) throw new NotFoundException(accountsRefusal('employee_not_found'));
		const who = await this.attendance.inScope(principal, e.locationId);
		return { e, viewer: who.userId, direct: this.attendance.atOnce(who, e), own: isOwnRecord(who, e) };
	}

	/** Whose form it is, who reads it, and what their Save does. */
	private async whose(
		principal: AuthenticatedPrincipal | undefined,
		employeeId: string | null,
		now: Date,
	): Promise<{ e: Employee; viewer: string; outcome: LeaveFormView['outcome'] }> {
		if (!employeeId) {
			const { e, userId } = await this.attendance.me(principal, now);
			return { e, viewer: userId, outcome: 'self' };
		}
		const { e, viewer, direct, own } = await this.someone(principal, employeeId, now);
		if (own) return { e, viewer, outcome: 'self' };
		return { e, viewer, outcome: direct ? 'direct' : 'worklist' };
	}

	/** The form for yourself (no person) or for someone else. */
	async form(
		principal: AuthenticatedPrincipal | undefined,
		employeeId: string | null,
		now = new Date(),
	): Promise<LeaveFormView> {
		const today = istDay(now);
		const { e, viewer, outcome } = await this.whose(principal, employeeId, now);
		const context = await this.attendance.monthContext(today.slice(0, 7));
		const leave = await this.attendance.leaveOf(e, today, context.leaveTypes(e.locationId));
		const location = (await this.locations.list()).find((l) => l.id === e.locationId);
		return {
			employee: {
				id: e.id,
				name: e.name,
				code: e.code,
				locationId: e.locationId,
				locationName: location?.name ?? e.locationId,
			},
			today,
			open: await this.attendance.openDays(leaveField(outcome === 'self'), principal, e, now),
			outcome,
			approvers: await this.approvers(e, outcome === 'direct' ? null : viewer),
			types: leave.map(({ type, rule, taken, waiting, left }) => ({
				key: type.key,
				name: type.name,
				paid: type.paid,
				given: givenOf(type, rule),
				onRequestDays: rule.credit.kind === 'on_request' ? rule.credit.days : null,
				halfDays: rule.taking.halfDays,
				noticeDays: rule.taking.noticeDays ?? null,
				countOffsBetween: rule.taking.countOffsBetween,
				canGoNegative: rule.taking.canGoNegative,
				taken,
				waiting,
				left,
			})),
			requests: requestsOf(await this.days.range(e.id, e.joinedOn, FAR), viewer),
		};
	}

	/**
	 * Who answers a request at a location: the people whose role may approve attendance and who work there, else
	 * those who see every location (an administrator, or someone set to see all); never the person asking, nor the
	 * one whose leave it is. Named as Users names them, with the role that lets them.
	 */
	private async approvers(e: Employee, asker: string | null): Promise<LeaveFormView['approvers']> {
		const { access, users } = this;
		if (!access || !users) return [];
		// Whoever holds Approve attendance in effect, by their role or as an extra permission (`AccessService`).
		const holding = (await access.holdersOf('attendance.approve')).filter(
			(holder) => holder.userId !== asker && !isOwnRecord(holder, e),
		);
		const roleOf = new Map(holding.map((holder) => [holder.userId, holder.roleLabel ?? '']));
		const administrators = new Set(holding.filter((holder) => holder.administrator).map((holder) => holder.userId));
		const holders = [...roleOf.keys()];
		const places = await this.locations.allAdminUserLocations();
		const at = (userId: string) => places.find((p) => p.userId === userId);
		// Looking adds no approver: only an Administrator, or someone who WORKS at every location, answers for all.
		const all = (id: string) => administrators.has(id) || everyPlaceOf(at(id)) === 'work';
		const local = holders.filter((id) => !all(id) && !!at(id)?.worksAt.includes(e.locationId));
		const chosen = local.length ? local : holders.filter(all);
		const named = await Promise.all(chosen.map(async (id) => ({ id, user: await users.findById(id) })));
		return named
			.flatMap(({ id, user }) =>
				user?.status === 'active' && user.displayName
					? [{ name: user.displayName, role: roleOf.get(id) as string }]
					: [],
			)
			.sort((a, b) => a.name.localeCompare(b.name));
	}

	/** Leave for yourself: it always waits for your manager. */
	async askMine(principal: AuthenticatedPrincipal | undefined, write: LeaveRequestWrite, now = new Date()) {
		const { e, userId } = await this.attendance.me(principal, now);
		return this.request(principal, { e, userId, self: true, direct: false }, write, now);
	}

	/** Leave for someone else: at once for those who may change days, else, or for oneself, it waits on the worklist. */
	async askFor(
		principal: AuthenticatedPrincipal | undefined,
		employeeId: string,
		write: LeaveRequestWrite,
		now = new Date(),
	) {
		const { e, viewer, direct, own } = await this.someone(principal, employeeId, now);
		return this.request(principal, { e, userId: viewer, self: own, direct }, write, now);
	}

	/** Every rule the form shows, checked again here, then each day counted kept (or asked for) as one request. */
	private async request(
		principal: AuthenticatedPrincipal | undefined,
		{ e, userId, self, direct }: { e: Employee; userId: string; self: boolean; direct: boolean },
		write: LeaveRequestWrite,
		now: Date,
	): Promise<AttendanceDay[]> {
		const today = istDay(now);
		const context = await this.attendance.monthContext(today.slice(0, 7));
		const asked = (await this.attendance.leaveOf(e, today, context.leaveTypes(e.locationId))).find(
			(l) => l.type.key === write.leaveKey,
		);
		if (!asked) throw refuse('leave_type_unknown');
		const picks = [...write.days].sort((a, b) => a.day.localeCompare(b.day));
		const from = (picks[0] as LeavePick).day;
		const to = (picks.at(-1) as LeavePick).day;
		const offDays: string[] = [];
		const lockedMonths: string[] = [];
		const shifts = new Map<string, Shift>();
		for (const month of monthsOf(from, to)) {
			const inMonth = await this.attendance.monthContext(month);
			const calendar = inMonth.calendarFor(e);
			shifts.set(month, inMonth.shiftFor(e));
			offDays.push(
				...calendar.offDays,
				...calendar.holidays.map((h) => h.day),
				...calendar.closures.map((c) => c.day),
			);
			if ((await this.months.get(month))?.lockedAt) lockedMonths.push(month);
		}
		const saved = new Map((await this.days.range(e.id, from, to)).map((d) => [d.day, d] as const));
		const check = checkLeave(
			{
				halfDays: asked.rule.taking.halfDays,
				noticeDays: asked.rule.taking.noticeDays ?? null,
				countOffsBetween: asked.rule.taking.countOffsBetween,
				most: leaveMost({
					onRequestDays: asked.rule.credit.kind === 'on_request' ? asked.rule.credit.days : null,
					left: asked.left,
					waiting: asked.waiting,
					canGoNegative: asked.rule.taking.canGoNegative,
				}),
			},
			picks,
			{
				today,
				roll: { joinedOn: e.joinedOn, leftOn: e.leftOn ?? null },
				open: await this.attendance.openDays(leaveField(self), principal, e, now),
				offDays,
				asked: [...saved.values()].filter((d) => !!d.pending).map((d) => d.day),
				lockedMonths,
			},
		);
		const problem = check.problems[0];
		if (problem) throw refuse(problem);
		const askedAt = now.toISOString();
		const reason = write.reason || 'Leave asked for';
		const next: { day: AttendanceDay; over: number | null }[] = [];
		for (const p of check.counted) {
			const before = saved.get(p.day) ?? null;
			const change: DayChange = {
				status: p.part === 'full' ? 'leave' : 'half',
				leaveKey: write.leaveKey,
				inAt: null,
				outAt: null,
				reason,
				halfOf: p.part === 'full' ? null : p.part,
			};
			const base = before ?? blankDay(e, p.day);
			next.push({
				day: direct
					? {
							...changedDay(base, change, shifts.get(p.day.slice(0, 7)) as Shift, true),
							changedBy: userId,
							pending: null,
						}
					: { ...base, pending: { ...change, askedBy: userId, askedAt } },
				over: before ? before.version : null,
			});
		}
		return this.attendance.requestOnce(async (step) => {
			await this.attendance.stillOpen([...new Set(next.map(({ day }) => day.day.slice(0, 7)))], step);
			const done = await this.attendance.saveDays(next, step);
			await this.attendance.log(
				userId,
				direct ? 'attendance.leave.apply' : 'attendance.leave.ask',
				{ type: 'employee', id: e.id },
				[],
				{
					leaveKey: write.leaveKey,
					days: check.counted.map((p) => (p.part === 'full' ? p.day : `${p.day} ${p.part} half`)),
					skipped: check.skipped,
					total: check.days,
					reason: write.reason,
				},
				now,
				step,
			);
			return done;
		});
	}

	/** The days of a request that was saved, as they are now: the second answer to it. */
	requested(added: readonly { readonly id: string }[]): Promise<AttendanceDay[]> {
		return this.attendance.requested(added);
	}

	/** Withdraw my own waiting request (the one holding the day). */
	async withdrawMine(principal: AuthenticatedPrincipal | undefined, day: string, now = new Date()) {
		const { e, userId } = await this.attendance.me(principal, now);
		return this.withdraw(e, userId, day, now);
	}

	/** Withdraw a request I asked for someone else, while it waits. */
	async withdrawFor(
		principal: AuthenticatedPrincipal | undefined,
		employeeId: string,
		day: string,
		now = new Date(),
	) {
		const { e, viewer } = await this.someone(principal, employeeId, now);
		return this.withdraw(e, viewer, day, now);
	}

	/** Every day of the waiting request that holds the day, cleared; only by whoever asked for it. */
	private async withdraw(e: Employee, userId: string, day: string, now: Date): Promise<{ withdrawn: number }> {
		const held = await this.days.get(e.id, day);
		if (!held?.pending || !isLeave(held.pending) || held.pending.askedBy !== userId)
			throw new NotFoundException(accountsRefusal('attendance_nothing_waiting'));
		const key = requestKey(held);
		const list = (await this.days.range(e.id, e.joinedOn, FAR)).filter(
			(d) => !!d.pending && isLeave(d.pending) && requestKey(d) === key,
		);
		const { leaveKey } = held.pending;
		return this.attendance.inStep(async (step) => {
			await this.attendance.saveDays(
				list.map((d) => ({ day: { ...d, pending: null }, over: d.version })),
				step,
			);
			await this.attendance.log(
				userId,
				'attendance.leave.withdraw',
				{ type: 'employee', id: e.id },
				[],
				{ leaveKey, days: list.map((d) => d.day) },
				now,
				step,
			);
			return { withdrawn: list.length };
		});
	}
}

/** Section 15 (L A): the leave forms' reads, requests and withdrawals. */
@ApiTags(API_TAGS.payroll)
@Audience('admin')
@Controller('admin/attendance')
export class LeaveRequestsController {
	constructor(private readonly leave: LeaveRequestsService) {}

	@NotPlaceBound('the reader’s own leave form')
	@Get('me/leave/form')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('attendance.use')
	@ApiOperation({ operationId: 'attendanceMyLeaveForm', summary: 'My leave form: types, balance, requests (L A)' })
	myForm(@Principal() principal?: AuthenticatedPrincipal) {
		return this.leave.form(principal, null);
	}

	@NotPlaceBound('the reader asks for their own leave')
	@Post('me/leave/requests')
	@AddsOnce<LeaveRequestsController>('leaveRequest', ({ leave }, { added }) => leave.requested(added))
	@RequirePermissions('attendance.use')
	@ApiOperation({ operationId: 'attendanceAskMyLeave', summary: 'Ask for leave, days apart or together (L A)' })
	askMine(
		@Body(new ZodValidationPipe(LeaveRequestWrite)) write: LeaveRequestWrite,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.leave.askMine(principal, write);
	}

	@NotPlaceBound('the reader withdraws their own leave request')
	@Delete('me/leave/requests/:day')
	@RequirePermissions('attendance.use')
	@ApiOperation({ operationId: 'attendanceWithdrawMyLeave', summary: 'Withdraw my waiting leave request (L A)' })
	withdrawMine(
		@Param('day', new ZodValidationPipe(IsoDate)) day: string,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.leave.withdrawMine(principal, day);
	}

	@AtPlace('employee', 'see', 'employeeId')
	@Get('leave/:employeeId/form')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('attendance.index')
	@ApiOperation({ operationId: 'attendanceLeaveForm', summary: 'Someone’s leave form (L A)' })
	form(@Param('employeeId') employeeId: string, @Principal() principal?: AuthenticatedPrincipal) {
		return this.leave.form(principal, employeeId);
	}

	@AtPlace('employee', 'act', 'employeeId')
	@Post('leave/:employeeId/requests')
	@AddsOnce<LeaveRequestsController>('leaveRequest', ({ leave }, { added }) => leave.requested(added))
	@RequirePermissions('attendance.index')
	@ApiOperation({ operationId: 'attendanceLeaveRequestFor', summary: 'Apply leave for someone, or ask for it (L A)' })
	askFor(
		@Param('employeeId') employeeId: string,
		@Body(new ZodValidationPipe(LeaveRequestWrite)) write: LeaveRequestWrite,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.leave.askFor(principal, employeeId, write);
	}

	@AtPlace('employee', 'act', 'employeeId')
	@Delete('leave/:employeeId/requests/:day')
	@RequirePermissions('attendance.index')
	@ApiOperation({ operationId: 'attendanceWithdrawLeaveFor', summary: 'Withdraw a leave request I asked for (L A)' })
	withdrawFor(
		@Param('employeeId') employeeId: string,
		@Param('day', new ZodValidationPipe(IsoDate)) day: string,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.leave.withdrawFor(principal, employeeId, day);
	}
}
