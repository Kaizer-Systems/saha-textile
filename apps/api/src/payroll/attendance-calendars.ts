import {
	BadRequestException,
	Body,
	Controller,
	Delete,
	ForbiddenException,
	Get,
	Header,
	Inject,
	Injectable,
	NotFoundException,
	Optional,
	Param,
	Post,
	Query,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import {
	AttendanceOverviewQuery,
	DayChange,
	IsoDate,
	PersonCalendarQuery,
	type AttendanceDay,
	type AttendanceOverview,
	type CalendarDay,
	type Employee,
	type PersonCalendar,
} from '@saha-textile/contracts';
import {
	calendarDayOf,
	daysOfMonth,
	tallyDay,
	everyPlaceOf,
	monthPlus,
	istDay,
	indiaClockOf,
	type AdminUserRepository,
	type AdminUserRoleAssignmentRepository,
	type AttendanceDayRepository,
	type AttendanceRepository,
	type CalendarDayOf,
	type EmployeeRepository,
	type InsightsRepository,
	type LeaveType,
	type LocationRepository,
	type PayrollRunRepository,
	type RoleRepository,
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
	INSIGHTS_REPOSITORY,
	LOCATION_REPOSITORY,
	PAYROLL_RUN_REPOSITORY,
	ROLE_REPOSITORY,
} from '../infra/tokens';
import { accountsRefusal } from '../ledger/accounts-refusal';
import { API_TAGS } from '../openapi-tags';
import { AttendanceDaysService, blankDay, isSet, shiftWords } from './attendance-days';
import { AtPlace, NotPlaceBound, WithinReach } from '../locations/place.decorator';

const refuse = (code: string) => new BadRequestException(accountsRefusal(code));
const monthOf = (day: string) => day.slice(0, 7);
/** The months a range touches, `YYYY-MM`, in order. */
export function monthsOf(from: string, to: string): string[] {
	const out: string[] = [];
	for (let month = monthOf(from); month <= monthOf(to); month = monthPlus(month, 1)) out.push(month);
	return out;
}
/** Minutes since midnight in India. */
const istMinutes = (now: Date) => {
	const [hours, minutes] = indiaClockOf(now).split(':').map(Number) as [number, number];
	return hours * 60 + minutes;
};
const rupees = (s: Employee['structure']) => s.basic + s.da + s.hra + s.special + s.conveyance + s.other;
/** A type given on request (maternity): no balance, shown in a legend only once someone takes it. */
const onRequest = (type: LeaveType) => type.rules.length > 0 && type.rules.every((r) => r.credit.kind === 'on_request');
const CAME_IN = new Set<CalendarDayOf['kind']>(['present', 'late', 'early', 'incomplete']);
/** N6: what working an extra day at a location pays, as it was marked. */
const rulesOf = (marked: readonly CalendarDay[], locationId: string, day: string) =>
	marked.filter((m) => m.kind === 'extra' && m.locationId === locationId && m.day === day).flatMap((m) => m.rules);

/**
 * The attendance calendars (Portal Animation Brief section 14, K A; owner, 5 Dec 2026). The organisation calendar's
 * days across the locations in the user's charge (or those picked, and a team), with the festival seasons; each
 * person's calendar for their manager and for themselves; and, from My calendar, a change asked for a past day and
 * a request withdrawn. Every day is read the way the attendance page reads it (`calendarDayOf`), from the same days,
 * calendars and shifts.
 */
@Injectable()
export class AttendanceCalendarsService {
	constructor(
		@Inject(AttendanceDaysService) private readonly attendance: AttendanceDaysService,
		@Inject(EMPLOYEE_REPOSITORY) private readonly employees: Pick<EmployeeRepository, 'list'>,
		@Inject(ATTENDANCE_DAY_REPOSITORY) private readonly days: AttendanceDayRepository,
		@Inject(ATTENDANCE_REPOSITORY) private readonly months: Pick<AttendanceRepository, 'get'>,
		@Inject(PAYROLL_RUN_REPOSITORY) private readonly runs: Pick<PayrollRunRepository, 'get'>,
		@Inject(LOCATION_REPOSITORY)
		private readonly locations: Pick<LocationRepository, 'list' | 'allAdminUserLocations'>,
		// The festival seasons of Settings › Insights (optional, so an older composition still starts).
		@Optional()
		@Inject(INSIGHTS_REPOSITORY)
		private readonly insights: Pick<InsightsRepository, 'settings'> | null = null,
		// Who answers a person's requests (optional: without them none is named).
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

	/**
	 * The organisation calendar: each day of the range across the locations picked (every one in the user's charge
	 * when none is), counted for the people there (of one team when asked); each month's lock and payroll run.
	 */
	async overview(
		principal: AuthenticatedPrincipal | undefined,
		query: AttendanceOverviewQuery,
		now = new Date(),
	): Promise<AttendanceOverview> {
		const scope = await this.attendance.scope(principal);
		const mine = (await this.locations.list()).filter((l) => l.active && (!scope || scope.includes(l.id)));
		if (query.locationIds.some((id) => !mine.some((l) => l.id === id)))
			throw new ForbiddenException(accountsRefusal('attendance_not_your_store'));
		const picked = query.locationIds.length ? mine.filter((l) => query.locationIds.includes(l.id)) : mine;
		const ids = new Set(picked.map((l) => l.id));
		const there = (await this.employees.list()).filter((e) => ids.has(e.locationId));
		const people = query.department ? there.filter((e) => e.department === query.department) : there;
		const today = istDay(now);
		const minutesNow = istMinutes(now);
		const days: AttendanceOverview['days'] = [];
		const months: AttendanceOverview['months'] = [];
		const types = new Map<string, LeaveType>();
		for (const month of monthsOf(query.from, query.to)) {
			const context = await this.attendance.monthContext(month);
			for (const l of picked) for (const t of context.leaveTypes(l.id)) types.set(t.key, t);
			const records = new Map(
				(await this.days.month(month, {}))
					.filter((d) => ids.has(d.locationId))
					.map((d) => [`${d.employeeId}_${d.day}`, d]),
			);
			const own = people.map((e) => ({
				e,
				roll: { joinedOn: e.joinedOn, leftOn: e.leftOn ?? null },
				calendar: context.calendarFor(e),
				shift: context.shiftFor(e),
			}));
			const calendars = picked.map((l) => ({ id: l.id, ...context.calendar(l.id) }));
			for (const day of daysOfMonth(month).filter((d) => d >= query.from && d <= query.to)) {
				const kinds = own.map(({ e, roll, calendar, shift }) =>
					calendarDayOf({
						day,
						today,
						minutesNow,
						roll,
						record: records.get(`${e.id}_${day}`) ?? null,
						calendar,
						shift,
					}),
				);
				const extraDays = calendars.flatMap((c) =>
					c.extraDays
						.filter((x) => x.day === day)
						.map((x) => ({
							locationId: c.id,
							reason: x.reason,
							rules: rulesOf(context.marked, c.id, day),
						})),
				);
				days.push({
					day,
					holiday: calendars.flatMap((c) => c.holidays.filter((h) => h.day === day))[0]?.name ?? null,
					closures: calendars.flatMap((c) =>
						c.closures
							.filter((x) => x.day === day)
							.map((x) => ({ locationId: c.id, reason: x.reason, paid: x.paid })),
					),
					extraDays,
					off:
						calendars.length > 0 &&
						calendars.every((c) => c.offDays.includes(day) && !c.extraDays.some((x) => x.day === day)),
					...tallyDay(kinds),
				});
			}
			const run = await this.runs.get(month);
			months.push({
				month,
				locked: !!(await this.months.get(month))?.lockedAt,
				run: run?.status ?? null,
				paidOn: run?.paidOn ?? null,
			});
		}
		return {
			from: query.from,
			to: query.to,
			today,
			locations: picked.map((l) => ({ id: l.id, name: l.name })),
			departments: [...new Set(there.map((e) => e.department).filter(Boolean))].sort(),
			people: people
				.filter((e) => e.joinedOn <= query.to && (!e.leftOn || e.leftOn >= query.from))
				.map((e) => ({ id: e.id, name: e.name, code: e.code, locationId: e.locationId })),
			leaveTypes: [...types.values()].map((t) => ({ key: t.key, name: t.name, onRequest: onRequest(t) })),
			seasons: (await this.insights?.settings())?.seasons ?? [],
			days,
			months,
		};
	}

	/** A person's calendar for their manager (a store in the user's charge); pay shows to those who see the accounts. */
	async person(
		principal: AuthenticatedPrincipal | undefined,
		employeeId: string,
		query: PersonCalendarQuery,
		now = new Date(),
	): Promise<PersonCalendar> {
		const e = (await this.employees.list()).find((x) => x.id === employeeId);
		if (!e) throw new NotFoundException(accountsRefusal('employee_not_found'));
		const who = await this.attendance.inScope(principal, e.locationId);
		// Users and Roles round 2: the payroll detail on a person's calendar is See payroll, no longer See the books.
		return this.calendarOf(principal, e, query, now, who.permissions.includes('payroll.index'));
	}

	/** My calendar: the signed-in person's own, with their own payslips. */
	async mine(principal: AuthenticatedPrincipal | undefined, query: PersonCalendarQuery, now = new Date()) {
		const { e } = await this.attendance.me(principal, now);
		return this.calendarOf(principal, e, query, now, true);
	}

	private async calendarOf(
		principal: AuthenticatedPrincipal | undefined,
		e: Employee,
		query: PersonCalendarQuery,
		now: Date,
		payShown: boolean,
	): Promise<PersonCalendar> {
		const today = istDay(now);
		const inRange = (day: string) => day >= query.from && day <= query.to;
		const locations = await this.locations.list();
		const location = locations.find((l) => l.id === e.locationId);
		// Whole months, so each month's summary counts all its days.
		const records = await this.days.range(e.id, `${monthOf(query.from)}-01`, `${monthOf(query.to)}-31`);
		const out: Omit<
			PersonCalendar,
			'employee' | 'leave' | 'leaveTypes' | 'revisions' | 'approvers' | 'holidaysAhead'
		> = {
			today,
			askFrom: (await this.attendance.openDays('attendance.askedDay', principal, e, now)).first,
			from: query.from,
			to: query.to,
			days: records.filter((d) => inRange(d.day) && (isSet(d) || !!d.pending)),
			offDays: [],
			holidays: [],
			closures: [],
			extraDays: [],
			unmarkedDays: [],
			lockedMonths: [],
			months: [],
		};
		const roll = { joinedOn: e.joinedOn, leftOn: e.leftOn ?? null };
		for (const month of monthsOf(query.from, query.to)) {
			const context = await this.attendance.monthContext(month);
			const calendar = context.calendarFor(e);
			const shift = context.shiftFor(e);
			out.offDays.push(...calendar.offDays.filter(inRange));
			out.holidays.push(...calendar.holidays.filter((h) => inRange(h.day)));
			out.closures.push(...calendar.closures.filter((c) => inRange(c.day)));
			out.extraDays.push(
				...calendar.extraDays
					.filter((x) => inRange(x.day))
					.map((x) => ({ ...x, rules: rulesOf(context.marked, e.locationId, x.day) })),
			);
			const mineThisMonth = records.filter((d) => d.day.startsWith(month));
			const counted = this.attendance.count(month, e, mineThisMonth, context, today);
			out.unmarkedDays.push(...counted.unmarkedDays.filter((d) => inRange(d) && d < today));
			if ((await this.months.get(month))?.lockedAt) out.lockedMonths.push(month);
			const kinds = daysOfMonth(month).map((day) =>
				calendarDayOf({
					day,
					today,
					roll,
					record: mineThisMonth.find((d) => d.day === day) ?? null,
					calendar,
					shift,
				}),
			);
			const run = payShown ? await this.runs.get(month) : null;
			const row = run?.rows.find((r) => r.employeeId === e.id);
			out.months.push({
				month,
				present: kinds.filter((k) => CAME_IN.has(k.kind)).length,
				late: kinds.filter((k) => k.kind === 'late').length,
				early: kinds.filter((k) => k.kind === 'early').length,
				half: kinds.filter((k) => k.kind === 'half').length,
				unpaid: counted.withoutPay,
				payslip: run && row ? { status: run.status, netPaise: row.netPaise } : null,
			});
		}
		const context = await this.attendance.monthContext(monthOf(today));
		const types = context.leaveTypes(e.locationId);
		const leave = await this.attendance.leaveOf(e, today, types);
		const history = payShown ? (e.salaryHistory ?? []) : [];
		return {
			...out,
			employee: {
				id: e.id,
				name: e.name,
				code: e.code,
				designation: e.designation,
				department: e.department,
				locationId: e.locationId,
				locationName: location?.name ?? e.locationId,
				shift: shiftWords(e, location, context.shiftFor(e)),
				joinedOn: e.joinedOn,
				leftOn: e.leftOn ?? null,
			},
			leaveTypes: types.map((t) => ({ key: t.key, name: t.name, onRequest: onRequest(t) })),
			leave: leave.map((l) => ({
				key: l.type.key,
				name: l.type.name,
				taken: l.taken,
				waiting: l.waiting,
				left: l.left,
			})),
			revisions: history.slice(1).map((v, i) => ({
				from: v.from,
				beforeINR: rupees((history[i] as (typeof history)[number]).structure),
				afterINR: rupees(v.structure),
			})),
			approvers: await this.approversAt(e.locationId),
			holidaysAhead: await this.holidaysAhead(e, today),
		};
	}

	/** The next four holidays at the person's location after today, within a year. */
	private async holidaysAhead(e: Employee, today: string): Promise<PersonCalendar['holidaysAhead']> {
		const ahead: PersonCalendar['holidaysAhead'] = [];
		for (let i = 0; i < 12 && ahead.length < 4; i += 1) {
			const month = monthPlus(today, i);
			const calendar = (await this.attendance.monthContext(month)).calendarFor(e);
			ahead.push(...calendar.holidays.filter((h) => h.day > today));
		}
		return ahead.slice(0, 4);
	}

	/**
	 * Who answers a request from a location: the people whose role may approve attendance and who work there (its own
	 * managers); when none, those who see every location. Named as Users names them.
	 */
	private async approversAt(locationId: string): Promise<string[]> {
		const { access, users } = this;
		if (!access || !users) return [];
		// Whoever holds Approve attendance in effect, by their role or as an extra permission (`AccessService`).
		const holding = await access.holdersOf('attendance.approve');
		const holders = new Set(holding.map((holder) => holder.userId));
		const administrators = new Set(holding.filter((holder) => holder.administrator).map((holder) => holder.userId));
		const places = await this.locations.allAdminUserLocations();
		const at = (userId: string) => places.find((p) => p.userId === userId);
		// Looking adds no approver: only an Administrator, or someone who WORKS at every location, answers for all.
		const all = (id: string) => administrators.has(id) || everyPlaceOf(at(id)) === 'work';
		const local = [...holders].filter((id) => !all(id) && !!at(id)?.worksAt.includes(locationId));
		const chosen = local.length ? local : [...holders].filter(all);
		const named = await Promise.all(chosen.map((id) => users.findById(id)));
		return named.flatMap((u) => (u?.status === 'active' && u.displayName ? [u.displayName] : [])).sort();
	}

	/**
	 * From My calendar: ask for a change to one of my own past days (what it should say, and why); it waits for the
	 * people who answer requests, like a manager's change. One request at a time per day; never in a locked month.
	 */
	async askMine(
		principal: AuthenticatedPrincipal | undefined,
		day: string,
		change: DayChange,
		now = new Date(),
	): Promise<AttendanceDay> {
		const { e, userId } = await this.attendance.me(principal, now);
		if (day >= istDay(now) || day < e.joinedOn) throw refuse('attendance_change_not_past');
		await this.attendance.refuseLocked(monthOf(day));
		await this.attendance.judge('attendance.askedDay', principal, e, day, now);
		const saved = await this.days.get(e.id, day);
		if (saved?.pending) throw refuse('attendance_already_asked');
		const next: AttendanceDay = {
			...(saved ?? blankDay(e, day)),
			pending: { ...this.attendance.typed(day, change, now), askedBy: userId, askedAt: now.toISOString() },
		};
		return this.attendance.inStep(async (step) => {
			await this.attendance.stillOpen([monthOf(day)], step);
			const done = await this.attendance.saveOrConflict(next, saved ? saved.version : null, step);
			await this.attendance.log(
				userId,
				'attendance.day.ask',
				{ type: 'attendanceDay', id: done.id },
				[],
				{ employeeId: e.id, day, reason: change.reason, afterLock: false, asked: change.status },
				now,
				step,
			);
			return done;
		});
	}

	/** From My calendar: withdraw a change or leave I asked for on a day, while it still waits. */
	async withdrawMine(
		principal: AuthenticatedPrincipal | undefined,
		day: string,
		now = new Date(),
	): Promise<AttendanceDay> {
		const { e, userId } = await this.attendance.me(principal, now);
		const saved = await this.days.get(e.id, day);
		if (!saved?.pending || saved.pending.askedBy !== userId)
			throw new NotFoundException(accountsRefusal('attendance_nothing_waiting'));
		const { pending } = saved;
		return this.attendance.inStep(async (step) => {
			const done = await this.attendance.saveOrConflict({ ...saved, pending: null }, saved.version, step);
			await this.attendance.log(
				userId,
				'attendance.day.withdraw',
				{ type: 'attendanceDay', id: done.id },
				[],
				{ employeeId: e.id, day, asked: pending.status },
				now,
				step,
			);
			return done;
		});
	}
}

/** Section 14 (K A): the calendars' reads, and My calendar's change asked and withdrawn. */
@ApiTags(API_TAGS.payroll)
@Audience('admin')
@Controller('admin/attendance')
export class AttendanceCalendarsController {
	constructor(private readonly calendars: AttendanceCalendarsService) {}

	@WithinReach('act')
	@Get('calendars/org')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions(['attendance.index', 'attendance.export'])
	@ApiOperation({ operationId: 'attendanceOverview', summary: 'The organisation calendar’s days (K A)' })
	overview(
		@Query(new ZodValidationPipe(AttendanceOverviewQuery)) query: AttendanceOverviewQuery,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.calendars.overview(principal, query);
	}

	@AtPlace('employee', 'see', 'employeeId')
	@Get('calendars/person/:employeeId')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions(['attendance.index', 'attendance.export'])
	@ApiOperation({ operationId: 'attendancePersonCalendar', summary: 'A person’s calendar (K A)' })
	person(
		@Param('employeeId') employeeId: string,
		@Query(new ZodValidationPipe(PersonCalendarQuery)) query: PersonCalendarQuery,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.calendars.person(principal, employeeId, query);
	}

	@NotPlaceBound('the reader’s own attendance calendar')
	@Get('me/calendar')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('attendance.use')
	@ApiOperation({ operationId: 'attendanceMyCalendar', summary: 'My calendar (K A)' })
	mine(
		@Query(new ZodValidationPipe(PersonCalendarQuery)) query: PersonCalendarQuery,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.calendars.mine(principal, query);
	}

	@NotPlaceBound('the reader asks for a change to their own day')
	@Post('me/days/:day/ask')
	@RequirePermissions('attendance.use')
	@ApiOperation({ operationId: 'attendanceAskMyChange', summary: 'Ask for a change to one of my past days (K A)' })
	askMine(
		@Param('day', new ZodValidationPipe(IsoDate)) day: string,
		@Body(new ZodValidationPipe(DayChange)) change: DayChange,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.calendars.askMine(principal, day, change);
	}

	@NotPlaceBound('the reader withdraws their own request')
	@Delete('me/days/:day/ask')
	@RequirePermissions('attendance.use')
	@ApiOperation({ operationId: 'attendanceWithdrawMine', summary: 'Withdraw what I asked for on a day (K A)' })
	withdrawMine(
		@Param('day', new ZodValidationPipe(IsoDate)) day: string,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.calendars.withdrawMine(principal, day);
	}
}
