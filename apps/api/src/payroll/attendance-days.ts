import { randomUUID } from 'node:crypto';

import {
	BadRequestException,
	Body,
	ConflictException,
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
	Put,
	Query,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import {
	BiometricUploadWrite,
	type DayChange,
	DayChangeWrite,
	IsoDate,
	CalendarDayWrite,
	LeaveAsk,
	MarkEveryone,
	PenaltyCorrectionWrite,
	YearMonth,
	type Attendance,
	type AttendanceDay,
	type AttendanceMonthGrid,
	type AttendanceRow,
	type BiometricPreview,
	type CalendarDay,
	type CalendarShift,
	type Location,
	type Employee,
	type MyAttendance,
	type PenaltyCorrection,
	type PenaltyMonth,
	type PenaltyMonthView,
	type PersonLeave,
	AttendanceDayParams,
	AttendancePenaltyParams,
	AttendanceCalendarDayParams,
	AttendancePenaltyDecisionParams,
	AttendanceMonthQuery,
} from '@saha-textile/contracts';
import {
	biometricPlan,
	calendarDayOf,
	closedDay,
	crossesMidnight,
	timesTyped,
	extraDayEarned,
	halfOnLeave,
	halfShift,
	locationShift,
	daysOfMonth,
	lateMinutes,
	leaveLeft,
	leaveYearOn,
	markedDay,
	monthEnd,
	monthFromDays,
	personShift,
	readDay,
	readTime,
	ruleFor,
	settledMonth,
	shiftToWork,
	shiftOf,
	workedShare,
	monthsBetween,
	storeCalendar,
	addDays,
	dayAfter,
	istDay,
	dayBefore,
	type AttendanceDayRepository,
	type AttendanceRepository,
	type AuditLogRepository,
	type CalendarDayRepository,
	type CashRepository,
	type EmployeeRepository,
	type LeaveRule,
	type LeaveType,
	type LocationRepository,
	type PayrollRunRepository,
	type PunchRow,
	type Shift,
	type TransactionContext,
	type TransactionManagerPort,
} from '@saha-textile/core-domain';
import { z } from 'zod';

import { Principal } from '../auth/ownership';
import { Audience, RequirePermissions, type AuthenticatedPrincipal } from '../auth/session.guard';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { datePersonOf } from '../date-rules/date-person';
import { DateRulesService } from '../date-rules/date-rules.service';
import { type AttendanceField, onTheRoll } from '../date-rules/records-attendance';
import {
	ATTENDANCE_DAY_REPOSITORY,
	ATTENDANCE_REPOSITORY,
	AUDIT_LOG_REPOSITORY,
	CALENDAR_DAY_REPOSITORY,
	CASH_REPOSITORY,
	EMPLOYEE_REPOSITORY,
	LOCATION_REPOSITORY,
	PAYROLL_RUN_REPOSITORY,
	TRANSACTION_MANAGER,
} from '../infra/tokens';
import { TURNS_BY_HAND } from '../infra/steps-by-hand';
import { accountsRefusal } from '../ledger/accounts-refusal';
import { LocationsService } from '../locations/locations.service';
import { API_TAGS } from '../openapi-tags';
import { PenaltiesService } from './penalties';
import { readReport } from './biometric-report';
import { isOwnRecord } from './own-record';
import { PayrollRulesService } from './payroll-rules.service';
import { AtPlace, NotPlaceBound, PlaceNamed, WithinReach } from '../locations/place.decorator';
import { addingOnce } from '../common/once/adding-once';
import { stillThere } from '../common/once/still-there';
import { AddsOnce } from '../common/once/adds-once.decorator';

const refuse = (code: string) => new BadRequestException(accountsRefusal(code));
const monthOf = (day: string) => day.slice(0, 7);
/** The turn (`CashRepository.takeTurns`) of a month's attendance: taken by its lock and by every save of one of its days. */
const attendanceTurn = (month: string) => `attendance:${month}`;
/** The day after the last any leave can be asked for: the end of the range read for leave waiting. */
const FAR = '2999-12-31';
/** A day someone marked or set; a record kept only for a request (or one turned down) is not. */
export const isSet = (d: AttendanceDay) => !!(d.inAt || d.markedBy || d.changedBy);
/** On the payroll in a month: joined by its end and not gone before it began. */
export const onRoll = (e: Employee, month: string) =>
	e.joinedOn <= (daysOfMonth(month).at(-1) as string) && (!e.leftOn || e.leftOn >= `${month}-01`);
export const blankDay = (e: Pick<Employee, 'id' | 'locationId'>, day: string): AttendanceDay => ({
	id: `${e.id}_${day}`,
	employeeId: e.id,
	day,
	locationId: e.locationId,
	status: 'absent',
	leaveKey: null,
	inAt: null,
	outAt: null,
	lateMinutes: 0,
	markedBy: null,
	changedBy: null,
	reason: null,
	pending: null,
	version: 0,
});

/** K A: the shift a person works as the calendars name it: the location's named shift (none for their own times). */
export function shiftWords(
	e: Pick<Employee, 'shift' | 'shiftKey'>,
	location: Pick<Location, 'shifts'> | undefined,
	shift: Shift,
): CalendarShift {
	const named = e.shift
		? null
		: (location?.shifts?.find((x) => x.key === e.shiftKey) ?? location?.shifts?.[0] ?? null);
	return {
		key: named?.key ?? null,
		name: named?.name ?? '',
		start: shift.start,
		end: shift.end,
		graceMinutes: shift.graceMinutes,
	};
}

/**
 * A day as a change leaves it, its lateness counted again from the times it now has. Half a day of leave applied for
 * (`leave`) says nothing of the other half: the marks already made stay, and their hours say whether it was worked.
 */
export function changedDay(base: AttendanceDay, change: DayChange, shift: Shift, leave: boolean): AttendanceDay {
	const next: AttendanceDay = { ...base, ...change, halfOf: change.halfOf ?? null };
	delete next.halfAbsent;
	if (leave && change.status === 'half' && change.leaveKey && !change.inAt && !change.outAt) {
		Object.assign(next, { inAt: base.inAt, outAt: base.outAt });
		next.halfOf = halfOnLeave(next, shift);
		if (base.inAt) Object.assign(next, markedDay(next, { key: change.leaveKey, half: true }, shift));
	}
	next.lateMinutes = next.inAt ? lateMinutes(next.inAt, shiftToWork(next, shift)) : 0;
	return next;
}

/** Whether a day's change is leave: a whole or half day of a leave type. */
export const isLeave = (change: { status: string; leaveKey?: string | null }): boolean =>
	!!change.leaveKey && (change.status === 'leave' || change.status === 'half');

/** Whether a day's change may lie ahead: a day off is planned, a day of work or an absence only happens. */
const plansDayOff = (change: DayChange): boolean =>
	isLeave(change) || change.status === 'weekly_off' || change.status === 'holiday';

/** PN3: a person's month with no correction yet. */
const blankPenaltyMonth = (e: Pick<Employee, 'id' | 'locationId'>, month: string): PenaltyMonth => ({
	id: `${e.id}_${month}`,
	employeeId: e.id,
	month,
	locationId: e.locationId,
	corrections: [],
	taken: null,
	credited: {},
	version: 0,
});

/** AT3: the fields of a day a change sets, before and after, for the audit trail. */
function dayDiffs(before: AttendanceDay, change: DayChange): { field: string; before: unknown; after: unknown }[] {
	return (['status', 'leaveKey', 'inAt', 'outAt'] as const).map((field) => ({
		field,
		before: before[field] ?? null,
		after: change[field] ?? null,
	}));
}

/** The turn (`CashRepository.takeTurns`) each request for one person's leave takes before it reads their balance. */
const leaveTurn = (employeeId: string) => `leave:${employeeId}`;

/** A month's rules for each store, as `monthContext` answers. */
type MonthRules = Awaited<ReturnType<AttendanceDaysService['monthContext']>>;

/**
 * Attendance day by day (brief 26 AT1-AT3; approved 2026-11-26). Each person marks their own day from their phone
 * (the server's time); people with "attendance.index" see and report on the stores in their charge; with
 * "attendance.edit" they change a day at once (with a reason); without it their change waits for someone with
 * "attendance.approve", who never approves their own. Leave asked for waits the same way.
 */
@Injectable()
export class AttendanceDaysService {
	constructor(
		@Inject(ATTENDANCE_DAY_REPOSITORY) private readonly days: AttendanceDayRepository,
		@Inject(EMPLOYEE_REPOSITORY) private readonly employees: Pick<EmployeeRepository, 'list'>,
		@Inject(LOCATION_REPOSITORY)
		private readonly locations: Pick<LocationRepository, 'adminUserLocations' | 'list' | 'save'>,
		@Inject(PayrollRulesService) private readonly rules: Pick<PayrollRulesService, 'forMonth'>,
		@Inject(ATTENDANCE_REPOSITORY) private readonly months: AttendanceRepository,
		@Inject(PAYROLL_RUN_REPOSITORY) private readonly runs: Pick<PayrollRunRepository, 'get'>,
		@Inject(TRANSACTION_MANAGER) private readonly transactions: TransactionManagerPort,
		@Optional()
		@Inject(AUDIT_LOG_REPOSITORY)
		private readonly audit: Pick<AuditLogRepository, 'append'> | null = null,
		// Brief 26 PN: penalty leave (optional, so an older composition still starts).
		@Optional()
		@Inject(PenaltiesService)
		private readonly penalties: PenaltiesService | null = null,
		// Brief 26 N6, N7: extra working days and closures (optional, so an older composition still starts).
		@Optional()
		@Inject(CALENDAR_DAY_REPOSITORY)
		private readonly calendarDays: CalendarDayRepository | null = null,
		// Brief 26 B13: whose stores these are, as every other screen works it out (a super admin's are all of them).
		@Optional()
		@Inject(LocationsService)
		private readonly reach: Pick<LocationsService, 'scope'> | null = null,
		@Inject(DateRulesService) private readonly dates: Pick<DateRulesService, 'check' | 'limits'> | null = null,
		@Inject(CASH_REPOSITORY) private readonly turns: Pick<CashRepository, 'takeTurns'> = TURNS_BY_HAND,
	) {}

	/**
	 * Adds one request for leave with its line in the edit log: every day of it, or none. Each day is saved over the
	 * version it was read at, so a day somebody changed since then stops the whole request. Requests for one person take
	 * turns, and each reads the balance in its own: of two at the same moment the second counts the first's days.
	 */
	requestOnce(
		employeeId: string,
		add: (step: TransactionContext) => Promise<AttendanceDay[]>,
	): Promise<AttendanceDay[]> {
		return addingOnce(
			this.transactions,
			'leaveRequest',
			async (step) => {
				await this.turns.takeTurns([leaveTurn(employeeId)], null, step);
				return add(step);
			},
			(days) => days.map(({ id }) => ({ id })),
		);
	}

	/** The days of a request that was saved, as they are now: the second answer to it. */
	async requested(added: readonly { readonly id: string }[]): Promise<AttendanceDay[]> {
		const days: AttendanceDay[] = [];
		for (const { id } of added) {
			const at = id.lastIndexOf('_');
			days.push(stillThere(await this.days.get(id.slice(0, at), id.slice(at + 1))));
		}
		return days;
	}

	/** Somebody's penalties of a month as they are now: the second answer to a correction. */
	async penaltyMonth(employeeId: string, month: string): Promise<PenaltyMonth> {
		return stillThere(await this.need().store.get(employeeId, month));
	}

	/**
	 * Which days somebody may enter for a person (date rules): inside their employment, no further back than the one who
	 * enters may go, and ahead only for leave. The calendars draw these days, and `judge` refuses the others.
	 */
	async openDays(
		field: AttendanceField,
		principal: AuthenticatedPrincipal | undefined,
		person: Pick<Employee, 'joinedOn' | 'leftOn'> | null,
		now: Date,
	): Promise<{ first: string | null; last: string | null }> {
		const record = person ? onTheRoll(person) : {};
		const limits = await this.dates?.limits(field, { person: datePersonOf(principal), record, now });
		return { first: limits?.first?.on ?? null, last: limits?.last?.on ?? null };
	}

	async judge(
		field: AttendanceField,
		principal: AuthenticatedPrincipal | undefined,
		person: Pick<Employee, 'joinedOn' | 'leftOn'> | null,
		day: string,
		now: Date,
		path = 'day',
	): Promise<void> {
		const record = person ? onTheRoll(person) : {};
		await this.dates?.check(field, day, { person: datePersonOf(principal), record, now, path });
	}

	/**
	 * A change to attendance is one step: the days, the locked month counted again with the people's penalties and days
	 * off earned, and the line in the audit trail are all saved or none is. Also the calendars' (K A) and the leave
	 * forms' (L A).
	 */
	inStep<T>(work: (context: TransactionContext) => Promise<T>): Promise<T> {
		return this.transactions.withTransaction(work);
	}

	/**
	 * AT3, AU1: each change to attendance in the audit trail, saved in the change's own step: who, the day or month, each
	 * field before and after, and the reason given; a change made after the month's lock says so.
	 */
	async log(
		actor: string | null,
		action: string,
		entity: { type: string; id: string },
		diffs: { field: string; before: unknown; after: unknown }[],
		metadata: Record<string, unknown>,
		now: Date,
		context: TransactionContext,
	): Promise<void> {
		if (!this.audit) return;
		await this.audit.append(
			{
				id: `aud_${randomUUID()}`,
				actorUserId: actor,
				targetUserId: null,
				audience: 'admin',
				action,
				entityType: entity.type,
				entityId: entity.id,
				severity: 'info',
				retentionTier: 'financial_security',
				diffs: diffs.filter((d) => d.before !== d.after),
				metadata,
				requestId: null,
				ipHash: null,
				userAgentHash: null,
				createdAt: now.toISOString(),
			},
			context,
		);
	}

	/**
	 * A month's rules for each store: its shift, its calendar (weekly offs and its State's holidays), leave paid. Read
	 * one after the other: a step that counts a locked month again reads them too, and takes one read at a time.
	 */
	async monthContext(month: string) {
		const { states, shifts } = await this.rules.forMonth(month);
		const locations = await this.locations.list();
		const marked = (await this.calendarDays?.month(month)) ?? [];
		const locationOf = (locationId: string) => locations.find((l) => l.id === locationId);
		const stateOf = (locationId: string) => states.find((s) => s.stateCode === locationOf(locationId)?.stateCode);
		// N4: the location's named shift (its first) and its closed days, else the store's shift in the rules.
		const shift = (locationId: string) => locationShift(locationOf(locationId), null, shiftOf(shifts, locationId));
		// PN2, N4: a person's own times, else the named shift they work, else their location's.
		const shiftFor = (e: Pick<Employee, 'locationId' | 'shift' | 'shiftKey'>) =>
			personShift(e, locationOf(e.locationId), shifts);
		return {
			marked,
			shift,
			shiftFor,
			/** Whether somebody's weekly offs are set: their own, their location's open days, or its shift in the rules. */
			offsSet: (e: Pick<Employee, 'locationId' | 'shift'>) =>
				!!e.shift ||
				!!locationOf(e.locationId)?.hours?.length ||
				shifts.some((s) => s.locationId === e.locationId),
			calendar: (locationId: string) =>
				storeCalendar(month, locationId, shift(locationId), stateOf(locationId)?.holidays ?? [], marked),
			calendarFor: (e: Pick<Employee, 'locationId' | 'shift' | 'shiftKey'>) =>
				storeCalendar(month, e.locationId, shiftFor(e), stateOf(e.locationId)?.holidays ?? [], marked),
			paidAs: (locationId: string) => {
				const paid = new Map((stateOf(locationId)?.leaveTypes ?? []).map((t) => [t.key, t.paid] as const));
				return (key: string) => paid.get(key) ?? 'unpaid';
			},
			leaveTypes: (locationId: string): readonly LeaveType[] =>
				(stateOf(locationId)?.leaveTypes ?? []).filter((t) => t.active),
		};
	}

	/**
	 * AT1: each active leave type of the person's State with the rule that applies to them, and the days left; null
	 * for a type given on request or without pay, which has no balance to keep.
	 */
	async leaveOf(e: Employee, today: string, types: readonly LeaveType[], exceptMonth: string | null = null) {
		const days = await this.days.range(e.id, e.joinedOn, FAR);
		// PN3: leave taken by penalties in months already locked (the month being counted again left out).
		const penalised = (await this.penalties?.store.range(e.id, monthOf(e.joinedOn), monthOf(FAR))) ?? [];
		// A month's penalties count on its last day: a leave year that starts within a month never shares them with the one before.
		const within = (month: string, from: string, to: string) =>
			month !== exceptMonth && monthEnd(month) >= from && monthEnd(month) <= to;
		const byPenalty = (key: string, from: string, to: string) =>
			penalised
				.filter((m) => within(m.month, from, to))
				// N6: compensatory days off earned on extra working days count against the leave taken.
				.reduce((sum, m) => sum + (m.taken?.leaveByType[key] ?? 0) - (m.credited[key] ?? 0), 0);
		const credited = (key: string, from: string, to: string) =>
			penalised.filter((m) => within(m.month, from, to)).reduce((sum, m) => sum + (m.credited[key] ?? 0), 0);
		const taken = (key: string, waiting: boolean) => (from: string, to: string) =>
			days
				.filter((d) => d.day >= from && d.day <= to)
				.map((d) => (waiting ? d.pending : isSet(d) ? d : null))
				.reduce(
					(sum, d) =>
						sum + (d?.leaveKey !== key ? 0 : d.status === 'leave' ? 1 : d.status === 'half' ? 0.5 : 0),
					waiting ? 0 : byPenalty(key, from, to),
				);
		// Days worked, for a type credited by them: counted from the days marked (a day present is one, a half day half)
		// from the first day the attendance holds for the person; the calendar stands in before it, and where none is kept.
		const marked = days.filter(isSet);
		const since = marked.map((d) => d.day).sort()[0];
		const worked = since
			? {
					since,
					between: (from: string, to: string) =>
						marked.filter((d) => d.day >= from && d.day <= to).reduce((sum, d) => sum + workedShare(d), 0),
				}
			: null;
		return types.flatMap((type) => {
			const rule = ruleFor(type, e);
			if (!rule) return [];
			const kept = rule.credit.kind !== 'on_request' && type.paid !== 'unpaid';
			const opening = e.openingLeave?.find((o) => o.typeKey === type.key) ?? null;
			const left = kept
				? leaveLeft(rule, { joinedOn: e.joinedOn, today, opening, taken: taken(type.key, false), worked })
				: null;
			// K A: this leave year's leave taken, counted as the balance counts it (from the opening, when it is in it).
			const year = leaveYearOn(rule.year, today, e.joinedOn);
			const fromOpening = !!opening && opening.asOf >= year.start && opening.asOf <= year.end;
			// The days earned on extra working days (N6) are left out of "taken": they are leave given, not used.
			const from = fromOpening ? dayAfter(opening.asOf) : year.start;
			const used =
				(fromOpening ? opening.taken : 0) +
				taken(type.key, false)(from, year.end) +
				credited(type.key, from, year.end);
			return [{ type, rule, left, taken: used, waiting: taken(type.key, true)(today, FAR) }];
		});
	}

	/** AT1: My attendance: today, the month so far and the leave left. */
	async summary(principal: AuthenticatedPrincipal | undefined, now = new Date()): Promise<MyAttendance> {
		const { e } = await this.me(principal, now);
		const today = istDay(now);
		const context = await this.monthContext(monthOf(today));
		const shift = context.shiftFor(e);
		const set = (await this.days.month(monthOf(today), { employeeIds: [e.id] })).filter(isSet);
		const leaveByType: Record<string, number> = {};
		for (const d of set)
			if (d.leaveKey && (d.status === 'leave' || d.status === 'half'))
				leaveByType[d.leaveKey] = (leaveByType[d.leaveKey] ?? 0) + (d.status === 'leave' ? 1 : 0.5);
		const location = (await this.locations.list()).find((l) => l.id === e.locationId);
		return {
			employeeId: e.id,
			name: e.name,
			locationId: e.locationId,
			locationName: location?.name ?? e.locationId,
			today,
			shift: { start: shift.start, end: shift.end },
			day: set.find((d) => d.day === today) ?? null,
			present: set.reduce((n, d) => n + workedShare(d), 0),
			leaveByType,
			penalties: ((await this.penalties?.fired(e, monthOf(today)))?.fired ?? []).map((f) => ({
				ruleName: f.ruleName,
				on: f.on,
				action: f.action,
			})),
			leave: await this.leaveLines(e, today, context),
		};
	}

	/** AT1: each type's leave left, what already waits, and how it may be taken (My attendance, and leave for someone). */
	private async leaveLines(
		e: Employee,
		today: string,
		context: Awaited<ReturnType<AttendanceDaysService['monthContext']>>,
	): Promise<MyAttendance['leave']> {
		return (await this.leaveOf(e, today, context.leaveTypes(e.locationId))).map(
			({ type, rule, left, waiting }) => ({
				key: type.key,
				name: type.name,
				left,
				waiting,
				halfDays: rule.taking.halfDays,
				noticeDays: rule.taking.noticeDays ?? null,
			}),
		);
	}

	/**
	 * Payfix (REQUEST-23): the leave left by type of someone at a store in the user's charge, for the "Apply leave for
	 * someone" pop-up, so its type list shows that person's days left before Save.
	 */
	async personLeave(
		principal: AuthenticatedPrincipal | undefined,
		employeeId: string,
		now = new Date(),
	): Promise<PersonLeave> {
		const today = istDay(now);
		const e = (await this.employees.list()).find((x) => x.id === employeeId && (!x.leftOn || x.leftOn >= today));
		if (!e) throw new NotFoundException(accountsRefusal('employee_not_found'));
		await this.inScope(principal, e.locationId);
		return { employeeId, leave: await this.leaveLines(e, today, await this.monthContext(monthOf(today))) };
	}

	/** AT2: a person's month counted from the days set, the rest settled by the store's calendar. */
	count(
		month: string,
		e: Employee,
		records: readonly AttendanceDay[],
		context: Awaited<ReturnType<AttendanceDaysService['monthContext']>>,
		asOf: string | null = null,
	) {
		const set = records.filter(isSet);
		const { days, unmarked, unmarkedDays } = settledMonth(month, e, set, context.calendarFor(e), asOf);
		return {
			...monthFromDays(days, context.paidAs(e.locationId)),
			unmarked,
			unmarkedDays,
			lateMarks: set.filter((d) => d.lateMinutes > 0).length,
		};
	}

	/**
	 * F-20 (audit, 12 Dec 2026): each person on the roll's month as their leave record and the calendar give it, the
	 * starting figures of a payroll sheet not yet saved: the days between joining and leaving; leave without pay and
	 * days set absent (or half) not paid; paid leave counted as leave; weekly offs and holidays from the month's payroll
	 * rules paid. A day nobody marked counts as worked here (the sheet's start), never in the daily lock, which refuses it.
	 */
	async fromLeaveRecord(month: string): Promise<AttendanceRow[]> {
		const [people, days, context] = await Promise.all([
			this.employees.list(),
			this.days.month(month, {}),
			this.monthContext(month),
		]);
		return people
			.filter((e) => onRoll(e, month))
			.map((e) => {
				const counted = this.count(
					month,
					e,
					days.filter((d) => d.employeeId === e.id),
					context,
				);
				const leave = Object.entries(counted.leaveByType);
				return {
					employeeId: e.id,
					paidDays: counted.paidDays + counted.unmarked,
					leaveTaken: leave.reduce((sum, [, n]) => sum + n, 0),
					note: leave.map(([key, n]) => `${key} ${n}`).join(' · '),
				};
			});
	}

	/**
	 * Whether only closed days are left in a day's month for everybody named, each by their own calendar (`closedDay`):
	 * the month's salaries may then be booked and paid on that day. Leave is no closed day. A Sunday nobody has set as
	 * the weekly off counts as a day of work, and so does every day of somebody without a record.
	 */
	async onlyClosedDaysLeft(day: string, employeeIds: readonly string[]): Promise<boolean> {
		const month = monthOf(day);
		const left = daysOfMonth(month).filter((each) => each > day);
		const [people, records, context] = await Promise.all([
			this.employees.list(),
			this.days.month(month, { employeeIds: [...employeeIds] }),
			this.monthContext(month),
		]);
		return employeeIds.every((id) => {
			const e = people.find((one) => one.id === id);
			if (!e) return false;
			const own = context.calendarFor(e);
			const calendar = context.offsSet(e) ? own : { ...own, offDays: [] };
			const roll = { joinedOn: e.joinedOn, leftOn: e.leftOn ?? null };
			return left.every((each) => {
				const record = records.find((d) => d.employeeId === id && d.day === each) ?? null;
				return closedDay(
					calendarDayOf({ day: each, today: day, roll, record, calendar, shift: context.shiftFor(e) }),
				);
			});
		});
	}

	/** PN3: the month's penalties settled against the person's leave left at the month's end; null without rules. */
	private async penaltyTaken(
		e: Employee,
		month: string,
		context: Awaited<ReturnType<AttendanceDaysService['monthContext']>>,
	) {
		if (!this.penalties) return null;
		const end = daysOfMonth(month).at(-1) as string;
		const left = new Map(
			(await this.leaveOf(e, end, context.leaveTypes(e.locationId), month)).map((l) => [l.type.key, l.left]),
		);
		return this.penalties.taken(e, month, (key) => left.get(key) ?? null);
	}

	/**
	 * The month's row the payroll run reads: paid days, leave days, and the leave by type as its note; penalties (PN3)
	 * take leave by type and, when none is left, pay.
	 */
	private async row(
		month: string,
		e: Employee,
		records: readonly AttendanceDay[],
		context: Awaited<ReturnType<AttendanceDaysService['monthContext']>>,
	): Promise<{
		row: AttendanceRow;
		penalty: Awaited<ReturnType<AttendanceDaysService['penaltyTaken']>>;
		credited: Record<string, number>;
	}> {
		const counted = this.count(month, e, records, context);
		const penalty = await this.penaltyTaken(e, month, context);
		const leave = Object.entries(counted.leaveByType);
		const penaltyLeave = Object.entries(penalty?.leaveByType ?? {});
		const withoutPay = penalty?.withoutPay ?? 0;
		// Brief 26 N6: the extra working days at the person's location they worked: pay lines and days off earned.
		const extraDays: NonNullable<AttendanceRow['extraDays']> = [];
		const credited: Record<string, number> = {};
		for (const m of context.marked.filter((x) => x.kind === 'extra' && x.locationId === e.locationId)) {
			const record = records.find((d) => d.day === m.day && isSet(d));
			const earned = extraDayEarned(m.rules, e.id, record && workedShare(record) ? record.status : null);
			for (const pay of earned.pay) extraDays.push({ day: m.day, reason: m.reason, pay, share: earned.share });
			for (const [key, days] of Object.entries(earned.compOff)) credited[key] = (credited[key] ?? 0) + days;
		}
		return {
			row: {
				employeeId: e.id,
				paidDays: Math.max(0, counted.paidDays - withoutPay),
				leaveTaken: [...leave, ...penaltyLeave].reduce((sum, [, n]) => sum + n, 0),
				note: [
					...leave.map(([key, n]) => `${key} ${n}`),
					...penaltyLeave.map(([key, n]) => `${key} ${n} penalty`),
					...(withoutPay ? [`penalty without pay ${withoutPay}`] : []),
				].join(' · '),
				...(extraDays.length ? { extraDays } : {}),
			},
			penalty,
			credited,
		};
	}

	/** PN3: what the lock took for a person's penalties, kept for their leave balance in later months. */
	private async keepPenalty(
		e: Employee,
		month: string,
		penalty: Awaited<ReturnType<AttendanceDaysService['penaltyTaken']>>,
		credited: Record<string, number>,
		context: TransactionContext,
	): Promise<void> {
		if (!penalty) return;
		const taken = { leaveByType: penalty.leaveByType, withoutPay: penalty.withoutPay };
		const nothing =
			!penalty.withoutPay && !Object.keys(penalty.leaveByType).length && !Object.keys(credited).length;
		if (!penalty.record && nothing) return;
		const record: PenaltyMonth = penalty.record ?? blankPenaltyMonth(e, month);
		await this.savePenalty({ ...record, taken, credited }, penalty.record ? penalty.record.version : null, context);
	}

	private async savePenalty(
		record: PenaltyMonth,
		expected: number | null,
		context: TransactionContext,
	): Promise<PenaltyMonth> {
		try {
			return await (this.penalties as PenaltiesService).store.save(record, expected, context);
		} catch (error) {
			if (error instanceof Error && error.message === 'penalty_month_changed')
				throw new ConflictException(accountsRefusal('penalty_month_changed'));
			throw error;
		}
	}

	/** Nobody marks or asks for leave in a locked month. */
	async refuseLocked(month: string): Promise<void> {
		if ((await this.months.get(month))?.lockedAt) throw refuse('attendance_locked');
	}

	/**
	 * These months' attendance as it stands in the step, with each month's turn taken. Of a lock and a save of one of the
	 * month's days at the same moment, in one copy of the app or two, the second runs again on what the first saved: the
	 * lock counts the day, or the day finds the month locked.
	 */
	private async inTurn(months: readonly string[], step: TransactionContext): Promise<(Attendance | null)[]> {
		await this.turns.takeTurns(months.map(attendanceTurn), null, step);
		const found: (Attendance | null)[] = [];
		for (const month of months) found.push(await this.months.get(month, step));
		return found;
	}

	/** Which of these months are locked as the step finds them, with each month's turn taken. */
	async lockedOf(months: readonly string[], step: TransactionContext): Promise<string[]> {
		const found = await this.inTurn(months, step);
		return months.filter((_, at) => !!found[at]?.lockedAt);
	}

	/** `refuseLocked` in the step that marks a day or asks for leave: none of these months was locked meanwhile. */
	async stillOpen(months: readonly string[], step: TransactionContext): Promise<void> {
		if ((await this.lockedOf(months, step)).length) throw refuse('attendance_locked');
	}

	/** Whether a change to this person's attendance applies at once: with "attendance.edit", and never to one's own. */
	atOnce(who: AuthenticatedPrincipal, e: Employee): boolean {
		return who.permissions.includes('attendance.edit') && !isOwnRecord(who, e);
	}

	/**
	 * AT-D2: a locked month changes only by someone with "attendance.edit", and only while its payroll run is a draft;
	 * the locked month, when it is one, for counting its people again. Read in the step of the change: of two changes to
	 * one locked month at the same moment the second runs again and counts on the first's.
	 */
	private async lockedFor(
		who: AuthenticatedPrincipal,
		month: string,
		context: TransactionContext,
		// A change that only asks (one's own, or without the permission) is as shut out of a locked month as leave is.
		atOnce = who.permissions.includes('attendance.edit'),
	): Promise<Attendance | null> {
		const [locked] = await this.inTurn([month], context);
		if (!locked?.lockedAt) return null;
		if (!atOnce) throw refuse('attendance_locked');
		const run = await this.runs.get(month, context);
		if (run && run.status !== 'draft') throw refuse('attendance_run_not_draft');
		return locked;
	}

	/**
	 * A change in a locked month counts its people's rows again, with their penalties and days off earned, in the step
	 * that made the change: the days, the calendar and the corrections are read as they stand in it.
	 */
	private async recount(locked: Attendance, people: readonly Employee[], context: TransactionContext): Promise<void> {
		const rules = await this.monthContext(locked.month);
		const records = await this.days.month(locked.month, { employeeIds: people.map((e) => e.id) });
		const rows = new Map(locked.rows.map((r) => [r.employeeId, r] as const));
		for (const e of people) {
			const { row, penalty, credited } = await this.row(
				locked.month,
				e,
				records.filter((d) => d.employeeId === e.id),
				rules,
			);
			await this.keepPenalty(e, locked.month, penalty, credited, context);
			rows.set(e.id, row);
		}
		await this.saveMonth({ ...locked, rows: [...rows.values()] }, locked.version, context);
	}

	private async saveMonth(
		month: Attendance,
		expected: number | null,
		context: TransactionContext,
	): Promise<Attendance> {
		try {
			return await this.months.save(month, expected, context);
		} catch (error) {
			if (error instanceof Error && error.message === 'attendance_changed')
				throw new ConflictException(accountsRefusal('attendance_changed'));
			throw error;
		}
	}

	/** The employee a login belongs to (AT-D1: the employee's user), and the login. */
	async me(
		principal: AuthenticatedPrincipal | undefined,
		now = new Date(),
	): Promise<{ e: Employee; userId: string }> {
		const userId = principal?.userId;
		const today = istDay(now);
		// Someone serving notice (leaving later) is still here until their last day.
		const mine = (await this.employees.list()).find(
			(e) => !!userId && e.userId === userId && (!e.leftOn || e.leftOn >= today),
		);
		if (!mine || !userId) throw new NotFoundException(accountsRefusal('attendance_no_employee'));
		return { e: mine, userId };
	}

	/** The stores a user is in charge of; null for every store. */
	async scope(principal: AuthenticatedPrincipal | undefined): Promise<string[] | null> {
		if (!principal) return [];
		if (this.reach) {
			const reach = await this.reach.scope(principal);
			return reach.all ? null : [...reach.ids];
		}
		const access = await this.locations.adminUserLocations(principal.userId);
		if (access?.maySeeAll) return null;
		return access?.worksAt ?? [];
	}

	/** The signed-in person, when the store is in their charge. */
	async inScope(principal: AuthenticatedPrincipal | undefined, locationId: string): Promise<AuthenticatedPrincipal> {
		const stores = await this.scope(principal);
		if (!principal || (stores && !stores.includes(locationId)))
			throw new ForbiddenException(accountsRefusal('attendance_not_your_store'));
		return principal;
	}

	async saveOrConflict(
		day: AttendanceDay,
		expected: number | null,
		context?: TransactionContext,
	): Promise<AttendanceDay> {
		try {
			return await this.days.save(day, expected, context);
		} catch (error) {
			if (error instanceof Error && error.message === 'attendance_day_changed')
				throw new ConflictException(accountsRefusal('attendance_day_changed'));
			throw error;
		}
	}

	/** Several days saved in one step, each over the version it was read at (null for a day not kept before). */
	async saveDays(
		days: readonly { day: AttendanceDay; over: number | null }[],
		context: TransactionContext,
	): Promise<AttendanceDay[]> {
		const saved: AttendanceDay[] = [];
		for (const { day, over } of days) saved.push(await this.saveOrConflict(day, over, context));
		return saved;
	}

	/** AT1: mark in, once a day, at the server's time. */
	async markIn(principal: AuthenticatedPrincipal | undefined, now = new Date()): Promise<AttendanceDay> {
		const { e, userId } = await this.me(principal, now);
		const day = istDay(now);
		await this.refuseLocked(monthOf(day));
		const saved = await this.days.get(e.id, day);
		if (saved?.inAt) throw refuse('attendance_already_in');
		const at = now.toISOString();
		const base = saved ?? blankDay(e, day);
		const shift = (await this.monthContext(monthOf(day))).shiftFor(e);
		// On half a day of leave the person is due for the other half: late against it, and the day keeps which half.
		const halfOf = halfOnLeave({ ...base, inAt: at }, shift);
		const marked: AttendanceDay = {
			...base,
			status: 'incomplete',
			...(halfOf ? { halfOf } : {}),
			inAt: at,
			lateMinutes: lateMinutes(at, halfOf ? halfShift(shift, halfOf) : shift),
			markedBy: userId,
		};
		return this.saveMark(marked, saved ? saved.version : null);
	}

	/** One's own mark, in or out, saved while its month is still open. */
	private saveMark(day: AttendanceDay, expected: number | null): Promise<AttendanceDay> {
		return this.inStep(async (step) => {
			await this.stillOpen([monthOf(day.day)], step);
			return this.saveOrConflict(day, expected, step);
		});
	}

	/** AT1: mark out after marking in; the day's status follows the hours, and leave on the day stands beside them. */
	async markOut(principal: AuthenticatedPrincipal | undefined, now = new Date()): Promise<AttendanceDay> {
		const { e } = await this.me(principal, now);
		const today = istDay(now);
		const shift0 = (await this.monthContext(monthOf(today))).shiftFor(e);
		// Brief 26 PN-D3: after midnight, Mark out closes a shift begun the evening before when it is still open.
		const yesterday = dayBefore(today);
		const open = crossesMidnight(shift0) ? await this.days.get(e.id, yesterday) : null;
		const day = open?.inAt && !open.outAt ? yesterday : today;
		await this.refuseLocked(monthOf(day));
		const saved = day === today ? await this.days.get(e.id, day) : open;
		if (!saved?.inAt) throw refuse('attendance_not_in');
		const at = now.toISOString();
		const shift = (await this.monthContext(monthOf(day))).shiftFor(e);
		const out = { ...saved, outAt: at };
		const next = { ...out, ...markedDay(out, { key: saved.leaveKey, half: !!saved.halfOf }, shift) };
		// Leave on the day: late against the half that was to be worked, and never on a day that stays leave.
		if (saved.leaveKey)
			next.lateMinutes = next.status === 'leave' ? 0 : lateMinutes(saved.inAt, shiftToWork(next, shift));
		return this.saveMark(next, saved.version);
	}

	/** AT1: my month's days. */
	async mine(principal: AuthenticatedPrincipal | undefined, month: string): Promise<AttendanceDay[]> {
		const { e } = await this.me(principal);
		return this.days.month(month, { employeeIds: [e.id] });
	}

	/** AT1: ask for leave; each day waits for the manager's approval. */
	async askLeave(
		principal: AuthenticatedPrincipal | undefined,
		ask: LeaveAsk,
		now = new Date(),
	): Promise<AttendanceDay[]> {
		const { e, userId } = await this.me(principal, now);
		await this.judge('attendance.leaveDay', principal, e, ask.from, now, 'from');
		await this.judge('attendance.leaveDay', principal, e, ask.to, now, 'to');
		return this.leaveFor(e, userId, ask, false, now);
	}

	/**
	 * Brief 26 N3: leave applied for someone else (a person without a login): with "attendance.edit" it is taken at
	 * once; otherwise it is asked for and waits on the worklist, like a day's change. The same rules as asking for it
	 * oneself: the type in force, half days, notice, the balance. One's own leave is asked for this way too, never taken.
	 */
	async leaveForOther(
		principal: AuthenticatedPrincipal | undefined,
		employeeId: string,
		ask: LeaveAsk,
		now = new Date(),
	): Promise<AttendanceDay[]> {
		const today = istDay(now);
		const e = (await this.employees.list()).find((x) => x.id === employeeId && (!x.leftOn || x.leftOn >= today));
		if (!e) throw new NotFoundException(accountsRefusal('employee_not_found'));
		const who = await this.inScope(principal, e.locationId);
		const field = isOwnRecord(who, e) ? 'attendance.leaveDay' : 'attendance.leaveDayFor';
		await this.judge(field, principal, e, ask.from, now, 'from');
		await this.judge(field, principal, e, ask.to, now, 'to');
		return this.leaveFor(e, who.userId, ask, this.atOnce(who, e), now);
	}

	private async leaveFor(
		e: Employee,
		userId: string,
		ask: LeaveAsk,
		direct: boolean,
		now: Date,
	): Promise<AttendanceDay[]> {
		const today = istDay(now);
		const types = (await this.monthContext(monthOf(today))).leaveTypes(e.locationId);
		const months = monthsBetween(monthOf(ask.from), monthOf(ask.to));
		const rules = new Map<string, MonthRules>();
		for (const month of months) rules.set(month, await this.monthContext(month));
		const rulesOn = (day: string) => rules.get(monthOf(day)) as MonthRules;
		return this.requestOnce(e.id, async (step) => {
			// Every month the leave runs through: a locked one between its first and last month is as shut as those.
			await this.stillOpen(months, step);
			const asked = (await this.leaveOf(e, today, types)).find((l) => l.type.key === ask.leaveKey);
			if (!asked) throw refuse('leave_type_unknown');
			const days = this.leaveDays(e, ask, asked.rule, rulesOn);
			if (ask.half && !asked.rule.taking.halfDays) throw refuse('leave_no_half_days');
			if (asked.rule.taking.noticeDays && ask.from < addDays(today, asked.rule.taking.noticeDays))
				throw refuse('leave_notice');
			if (!days.length) throw refuse('leave_no_working_days');
			const asking = ask.half ? 0.5 : days.length;
			const most =
				asked.rule.credit.kind === 'on_request'
					? asked.rule.credit.days - asked.waiting
					: asked.left === null || asked.rule.taking.canGoNegative
						? Number.POSITIVE_INFINITY
						: asked.left - asked.waiting;
			if (asking > most) throw refuse('leave_not_enough');
			const next: { day: AttendanceDay; over: number | null }[] = [];
			for (const d of days) {
				const saved = await this.days.get(e.id, d);
				const change: DayChange = {
					status: ask.half ? 'half' : 'leave',
					leaveKey: ask.leaveKey,
					inAt: null,
					outAt: null,
					reason: ask.reason || 'Leave asked for',
				};
				const base = saved ?? blankDay(e, d);
				next.push({
					day: direct
						? {
								...changedDay(base, change, rulesOn(d).shiftFor(e), true),
								changedBy: userId,
								pending: null,
							}
						: { ...base, pending: { ...change, askedBy: userId, askedAt: now.toISOString() } },
					over: saved ? saved.version : null,
				});
			}
			const done = await this.saveDays(next, step);
			await this.log(
				userId,
				direct ? 'attendance.leave.apply' : 'attendance.leave.ask',
				{ type: 'employee', id: e.id },
				[],
				{ leaveKey: ask.leaveKey, from: ask.from, to: ask.to, days: asking, reason: ask.reason },
				now,
				step,
			);
			return done;
		});
	}

	/**
	 * AT1: the days a leave asked for covers: the person's weekly offs, holidays and the days their location is closed
	 * are left out unless the type counts them, as the leave form leaves them out (one count for both ways of asking).
	 */
	private leaveDays(e: Employee, ask: LeaveAsk, rule: LeaveRule, rulesOn: (day: string) => MonthRules): string[] {
		const out: string[] = [];
		for (let d = ask.from; d <= ask.to; d = dayAfter(d)) {
			if (!rule.taking.countOffsBetween) {
				// The person's own weekly offs (their own shift), not only the store's.
				const calendar = rulesOn(d).calendarFor(e);
				const nobodyWorks =
					calendar.offDays.includes(d) ||
					calendar.holidays.some((h) => h.day === d) ||
					calendar.closures.some((c) => c.day === d);
				if (nobodyWorks) continue;
			}
			out.push(d);
		}
		return out;
	}

	/**
	 * AT2: a store's month, each person's days and what the lock will count. Payfix (T A): counted so far in a month
	 * still running (days to come are upcoming, never unmarked), and what still holds the company's lock at every
	 * location, so the page offers Lock only when the lock would be taken.
	 */
	async grid(
		principal: AuthenticatedPrincipal | undefined,
		month: string,
		locationId: string,
		now = new Date(),
	): Promise<AttendanceMonthGrid> {
		const who = await this.inScope(principal, locationId);
		const today = istDay(now);
		const everyone = await this.employees.list();
		const people = everyone.filter((e) => e.locationId === locationId && onRoll(e, month));
		const all = await this.days.month(month, {});
		const days = all.filter((d) => d.locationId === locationId);
		const context = await this.monthContext(month);
		const calendar = context.calendar(locationId);
		const lockedAt = (await this.months.get(month))?.lockedAt ?? null;
		const location = (await this.locations.list()).find((l) => l.id === locationId);
		return {
			month,
			locationId,
			today,
			changeFrom: (await this.openDays('attendance.changedDay', principal, null, now)).first,
			lockBlockers: lockedAt ? [] : await this.lockBlockers(principal, month, today, everyone, all, context),
			lockedAt,
			offDays: calendar.offDays,
			holidays: calendar.holidays,
			closures: calendar.closures,
			extraDays: calendar.extraDays,
			leaveTypes: context.leaveTypes(locationId).map((t) => ({ key: t.key, name: t.name })),
			people: people.map((e) => {
				const mine = days.filter((d) => d.employeeId === e.id);
				const counted = this.count(month, e, mine, context, today);
				return {
					employeeId: e.id,
					name: e.name,
					code: e.code ?? '',
					own: isOwnRecord(who, e),
					joinedOn: e.joinedOn,
					leftOn: e.leftOn ?? null,
					shift: shiftWords(e, location, context.shiftFor(e)),
					department: e.department,
					days: mine.filter((d) => isSet(d) || d.pending),
					paidDays: counted.paidDays,
					leaveByType: counted.leaveByType,
					withoutPay: counted.withoutPay,
					lateMarks: counted.lateMarks,
					unmarked: counted.unmarked,
					unmarkedDays: counted.unmarkedDays,
				};
			}),
		};
	}

	/**
	 * Payfix (T A, bug 6): what holds the company's lock, location by location: past days nobody answered, days still
	 * to come with no answer, changes waiting and incomplete days, exactly as `lock` refuses them. A store outside the
	 * user's charge is counted without its name.
	 */
	private async lockBlockers(
		principal: AuthenticatedPrincipal | undefined,
		month: string,
		today: string,
		everyone: readonly Employee[],
		all: readonly AttendanceDay[],
		context: Awaited<ReturnType<AttendanceDaysService['monthContext']>>,
	): Promise<AttendanceMonthGrid['lockBlockers']> {
		const scope = await this.scope(principal);
		const locations = await this.locations.list();
		const by = new Map<string, AttendanceMonthGrid['lockBlockers'][number]>();
		const of = (locationId: string) => {
			const known = by.get(locationId);
			if (known) return known;
			const name =
				!scope || scope.includes(locationId)
					? (locations.find((l) => l.id === locationId)?.name ?? locationId)
					: '';
			const fresh = { locationId, name, unmarked: 0, upcoming: 0, waiting: 0, incomplete: 0 };
			by.set(locationId, fresh);
			return fresh;
		};
		for (const e of everyone.filter((x) => onRoll(x, month))) {
			const open = this.count(
				month,
				e,
				all.filter((d) => d.employeeId === e.id),
				context,
			).unmarkedDays;
			if (!open.length) continue;
			const at = of(e.locationId);
			at.unmarked += open.filter((d) => d < today).length;
			at.upcoming += open.filter((d) => d >= today).length;
		}
		for (const d of all) {
			if (d.pending) of(d.locationId).waiting += 1;
			else if (isSet(d) && d.status === 'incomplete') of(d.locationId).incomplete += 1;
		}
		// In the stores list's order (by name, as every store list shows them); a location no longer listed comes last.
		const place = (id: string) => {
			const at = locations.findIndex((l) => l.id === id);
			return at < 0 ? locations.length : at;
		};
		return [...by.values()].sort((a, b) => place(a.locationId) - place(b.locationId));
	}

	/**
	 * AT2: lock the month from the days: each person on the roll counted (days nobody marked absent, weekly offs and
	 * holidays paid), for the payroll run; refused while a change waits for approval or a day is incomplete. The days are
	 * read in the step that locks, with the month's turn taken, so what is locked is what stands on them.
	 */
	async lock(principal: AuthenticatedPrincipal | undefined, month: string, now = new Date()): Promise<Attendance> {
		await this.refuseLocked(month);
		// Not from the month's last day on: with the last days closed, a month is locked and paid on its last working day.
		await this.judge('attendance.month', principal, null, month, now, 'month');
		return this.inStep(async (step) => {
			const saved = (await this.inTurn([month], step))[0] ?? null;
			if (saved?.lockedAt) throw refuse('attendance_locked');
			const days = await this.days.month(month, {});
			if (days.some((d) => d.pending)) throw refuse('attendance_requests_waiting');
			if (days.some((d) => isSet(d) && d.status === 'incomplete')) throw refuse('attendance_days_incomplete');
			const context = await this.monthContext(month);
			const roll = (await this.employees.list())
				.filter((e) => onRoll(e, month))
				.map((e) => ({ e, own: days.filter((d) => d.employeeId === e.id) }));
			// Brief 26 N8: a day with no answer is never guessed: every open day is marked, or the location closed, first.
			if (roll.some(({ e, own }) => this.count(month, e, own, context).unmarked > 0))
				throw refuse('attendance_days_unmarked');
			const rows: AttendanceRow[] = [];
			for (const { e, own } of roll) {
				const { row, penalty, credited } = await this.row(month, e, own, context);
				await this.keepPenalty(e, month, penalty, credited, step);
				rows.push(row);
			}
			const locked = await this.saveMonth(
				{
					month,
					daysInMonth: daysOfMonth(month).length,
					rows,
					lockedAt: now.toISOString(),
					lockedBy: principal?.userId ?? null,
					version: saved?.version ?? 0,
				},
				saved ? saved.version : null,
				step,
			);
			await this.log(
				locked.lockedBy,
				'attendance.month.lock',
				{ type: 'attendanceMonth', id: month },
				[],
				{ people: rows.length },
				now,
				step,
			);
			return locked;
		});
	}

	/** A day's change with its times as they are kept: never on another day, and never ahead of now. */
	typed(day: string, change: DayChange, now: Date): DayChange {
		const times = timesTyped(day, change, now.toISOString());
		if (typeof times === 'string') throw refuse(times);
		return { ...change, ...times };
	}

	/** AT3: change a day: at once with "attendance.edit", otherwise, or when it is one's own, as a request that waits. */
	async change(
		principal: AuthenticatedPrincipal | undefined,
		employeeId: string,
		day: string,
		{ version, ...sent }: DayChangeWrite,
		now = new Date(),
	): Promise<AttendanceDay> {
		const e = (await this.employees.list()).find((x) => x.id === employeeId);
		if (!e) throw new NotFoundException(accountsRefusal('employee_not_found'));
		const who = await this.inScope(principal, e.locationId);
		const field = plansDayOff(sent) ? 'attendance.leaveDayFor' : 'attendance.changedDay';
		await this.judge(field, principal, e, day, now);
		const change = this.typed(day, sent, now);
		const saved = await this.days.get(employeeId, day);
		if ((saved?.version ?? null) !== version)
			throw new ConflictException(accountsRefusal('attendance_day_changed'));
		const base = saved ?? blankDay(e, day);
		const shift = (await this.monthContext(monthOf(day))).shiftFor(e);
		const direct = this.atOnce(who, e);
		const next: AttendanceDay = direct
			? { ...changedDay(base, change, shift, false), changedBy: who.userId, pending: null }
			: { ...base, pending: { ...change, askedBy: who.userId, askedAt: now.toISOString() } };
		return this.inStep(async (step) => {
			const locked = await this.lockedFor(who, monthOf(day), step, direct);
			const done = await this.saveOrConflict(next, version, step);
			if (locked) await this.recount(locked, [e], step);
			await this.log(
				who.userId,
				direct ? 'attendance.day.change' : 'attendance.day.ask',
				{ type: 'attendanceDay', id: done.id },
				direct ? dayDiffs(base, change) : [],
				{
					employeeId,
					day,
					reason: change.reason,
					afterLock: !!locked,
					...(direct ? {} : { asked: change.status }),
				},
				now,
				step,
			);
			return done;
		});
	}

	/** AT2: the stores in the user's charge, for the store picker (every active one for those who see all). */
	async stores(principal: AuthenticatedPrincipal | undefined): Promise<{ id: string; name: string }[]> {
		const scope = await this.scope(principal);
		return (await this.locations.list())
			.filter((l) => l.active && (!scope || scope.includes(l.id)))
			.map((l) => ({ id: l.id, name: l.name }));
	}

	/** AT3, WL: the days waiting on approval in the user's stores. */
	async pending(principal: AuthenticatedPrincipal | undefined): Promise<AttendanceDay[]> {
		return this.days.pending(await this.scope(principal));
	}

	/** AT3: approve or turn down a waiting change; nobody decides what they asked for, nor a change to their own days. */
	async decide(
		principal: AuthenticatedPrincipal | undefined,
		employeeId: string,
		day: string,
		approve: boolean,
		now = new Date(),
	): Promise<AttendanceDay> {
		const saved = await this.days.get(employeeId, day);
		if (!saved?.pending) throw new NotFoundException(accountsRefusal('attendance_nothing_waiting'));
		const who = await this.inScope(principal, saved.locationId);
		if (saved.pending.askedBy === who.userId)
			throw new ForbiddenException(accountsRefusal('attendance_own_request'));
		const e = (await this.employees.list()).find((x) => x.id === employeeId);
		if (isOwnRecord(who, e)) throw new ForbiddenException(accountsRefusal('attendance_own_record'));
		const { askedBy, askedAt: _b, ...change } = saved.pending;
		const context = await this.monthContext(monthOf(day));
		const shift = e ? context.shiftFor(e) : context.shiftFor({ locationId: saved.locationId });
		const next: AttendanceDay = approve
			? { ...changedDay(saved, change, shift, true), changedBy: who.userId, pending: null }
			: { ...saved, pending: null };
		return this.inStep(async (step) => {
			const locked = await this.lockedFor(who, monthOf(day), step);
			const done = await this.saveOrConflict(next, saved.version, step);
			if (locked && approve && e) await this.recount(locked, [e], step);
			await this.log(
				who.userId,
				approve ? 'attendance.day.approve' : 'attendance.day.reject',
				{ type: 'attendanceDay', id: done.id },
				approve ? dayDiffs(saved, change) : [],
				{ employeeId, day, askedBy, reason: change.reason, afterLock: !!locked },
				now,
				step,
			);
			return done;
		});
	}

	/* ------------------------------------------------------------ brief 26 N5-N8: the calendar and the lock */

	private needCalendar(): CalendarDayRepository {
		if (!this.calendarDays) throw new NotFoundException(accountsRefusal('calendar_not_set_up'));
		return this.calendarDays;
	}

	/** N5: the days marked on a location's calendar in a month. */
	async calendar(
		principal: AuthenticatedPrincipal | undefined,
		month: string,
		locationId: string,
	): Promise<CalendarDay[]> {
		await this.inScope(principal, locationId);
		return (await this.calendarDays?.month(month, [locationId])) ?? [];
	}

	/** A locked month's people at some locations counted again after their calendar changed. */
	private async recountAt(
		locked: Attendance | null,
		locationIds: readonly string[],
		context: TransactionContext,
	): Promise<void> {
		if (!locked) return;
		const people = (await this.employees.list()).filter(
			(e) => locationIds.includes(e.locationId) && onRoll(e, locked.month),
		);
		await this.recount(locked, people, context);
	}

	/**
	 * N6, N7: mark a day: an extra working day at one location with its pay rules, or closed by the company at one or
	 * more. Only someone who may change days at once; a locked month only while its payroll run is a draft.
	 */
	async markDay(
		principal: AuthenticatedPrincipal | undefined,
		day: string,
		write: CalendarDayWrite,
		now = new Date(),
	): Promise<CalendarDay[]> {
		const store = this.needCalendar();
		const locationIds = write.kind === 'extra' ? [write.locationId] : write.locationIds;
		let who: AuthenticatedPrincipal | undefined;
		for (const id of locationIds) who = await this.inScope(principal, id);
		const by = who as AuthenticatedPrincipal;
		await this.judge('attendance.calendarDay', principal, null, day, now);
		const at = now.toISOString();
		const next: { entry: CalendarDay; over: number | null }[] = [];
		for (const locationId of locationIds) {
			const current = await store.get(locationId, day);
			next.push({
				entry: {
					id: `${locationId}_${day}`,
					locationId,
					day,
					kind: write.kind,
					reason: write.reason,
					paid: write.kind === 'closed' ? write.paid : true,
					rules: write.kind === 'extra' ? write.rules : [],
					by: by.userId,
					at,
					version: current?.version ?? 0,
				},
				over: current ? current.version : null,
			});
		}
		return this.inStep(async (step) => {
			const locked = await this.lockedFor(by, monthOf(day), step);
			const saved: CalendarDay[] = [];
			try {
				for (const { entry, over } of next) saved.push(await store.save(entry, over, step));
			} catch (error) {
				if (error instanceof Error && error.message === 'calendar_day_changed')
					throw new ConflictException(accountsRefusal('calendar_day_changed'));
				throw error;
			}
			await this.recountAt(locked, locationIds, step);
			await this.log(
				by.userId,
				`attendance.calendar.${write.kind}`,
				{ type: 'calendarDay', id: day },
				[],
				{ day, locationIds, reason: write.reason, afterLock: !!locked },
				now,
				step,
			);
			return saved;
		});
	}

	/** N6, N7: take a mark off a day. */
	async unmarkDay(
		principal: AuthenticatedPrincipal | undefined,
		locationId: string,
		day: string,
		now = new Date(),
	): Promise<{ done: true }> {
		const store = this.needCalendar();
		const who = await this.inScope(principal, locationId);
		return this.inStep(async (step) => {
			const locked = await this.lockedFor(who, monthOf(day), step);
			// Read in the step: of two who take one mark off at the same moment, the second finds it gone.
			const current = await store.get(locationId, day);
			if (!current) throw new NotFoundException(accountsRefusal('calendar_day_not_found'));
			await store.remove(locationId, day, step);
			await this.recountAt(locked, [locationId], step);
			await this.log(
				who.userId,
				'attendance.calendar.remove',
				{ type: 'calendarDay', id: current.id },
				[],
				{ day, locationId, was: current.kind, afterLock: !!locked },
				now,
				step,
			);
			return { done: true };
		});
	}

	/**
	 * Brief 26 B1: a location's month from its biometric machine's report. The first call (no columns yet) returns the
	 * report's headings to match; a preview lists each person's days, late days and problems, machine IDs nobody has
	 * and days outside the month; Confirm marks the days against each person's shift and keeps the matched columns on
	 * the location. A day already marked by hand is kept unless replaced; a request that waits on a day stays. Somebody
	 * who has left is marked up to their last day. A locked month refuses an upload.
	 */
	async biometric(
		principal: AuthenticatedPrincipal | undefined,
		write: BiometricUploadWrite,
		now = new Date(),
	): Promise<BiometricPreview> {
		const who = await this.inScope(principal, write.locationId);
		if (!who.permissions.includes('attendance.edit'))
			throw new ForbiddenException(accountsRefusal('attendance_biometric_needs_edit'));
		await this.judge('attendance.month', principal, null, write.month, now, 'month');
		await this.refuseLocked(write.month);
		const table = await readReport(write.fileName, write.fileBase64);
		if (typeof table === 'string') throw refuse(table);
		const [heading = [], ...body] = table;
		const headings = heading.map((h) => String(h).trim());
		const location = (await this.locations.list()).find((l) => l.id === write.locationId);
		if (!location) throw refuse('location_unknown');
		const columns = write.columns ?? location.biometricColumns ?? null;
		if (!columns)
			return { headings, columns: null, people: [], unknown: [], outsideMonth: 0, toMark: 0, marked: 0 };
		const at = (name: string) => {
			const index = headings.findIndex((h) => h.toLowerCase() === name.trim().toLowerCase());
			if (index < 0) throw refuse(`biometric_column_missing:${name}`);
			return index;
		};
		const index = {
			id: at(columns.machineId),
			day: at(columns.day),
			in: at(columns.firstIn),
			out: at(columns.lastOut),
		};
		const today = istDay(now);
		const rows: PunchRow[] = body.flatMap((cells) => {
			// A day the calendar doesn't have (31/02/2026), or one still to come, was in no month: its row is counted with
			// those left out.
			const written = String(cells[index.day] ?? '').trim();
			const read = readDay(cells[index.day], columns.dateOrder);
			const day = read && read <= today ? read : written && 'no such day';
			const machineId = String(cells[index.id] ?? '').trim();
			return day && machineId
				? [{ machineId, day, firstIn: readTime(cells[index.in]), lastOut: readTime(cells[index.out]) }]
				: [];
		});
		const [ctx, staff, saved] = await Promise.all([
			this.monthContext(write.month),
			this.employees.list(),
			this.days.month(write.month, { locationId: write.locationId }),
		]);
		const people = staff.flatMap((e) =>
			e.locationId === write.locationId && e.machineId && onRoll(e, write.month)
				? [
						{
							employeeId: e.id,
							name: e.name,
							machineId: e.machineId,
							shift: ctx.shiftFor(e),
							joinedOn: e.joinedOn,
							leftOn: e.leftOn ?? null,
						},
					]
				: [],
		);
		const kept = new Map(saved.map((d) => [d.id, d] as const));
		const plan = biometricPlan({
			rows,
			month: write.month,
			people,
			saved: new Map(saved.filter(isSet).map((d) => [d.id, { biometric: d.via === 'biometric' }] as const)),
			replaceHand: write.replaceHand,
		});
		const { days, ...found } = plan;
		const preview = { headings, columns, ...found, toMark: days.length, marked: 0 };
		if (!write.confirm) return preview;
		const next = days.map((d) => {
			const before = kept.get(`${d.employeeId}_${d.day}`);
			return {
				day: {
					// Everyone read is at this location. A request that waits on the day goes on waiting beside the marks.
					...(before ?? blankDay({ id: d.employeeId, locationId: write.locationId }, d.day)),
					status: d.status,
					leaveKey: null,
					inAt: d.inAt,
					outAt: d.outAt,
					lateMinutes: d.lateMinutes,
					markedBy: who.userId,
					via: 'biometric' as const,
				},
				over: before ? before.version : null,
			};
		});
		const { columns: matched } = write;
		await this.inStep(async (step) => {
			await this.stillOpen([write.month], step);
			await this.saveDays(next, step);
			if (matched)
				await this.locations.save({ ...location, biometricColumns: matched }, location.updatedAt, {}, step);
			await this.log(
				who.userId,
				'attendance.biometric.upload',
				{ type: 'attendanceMonth', id: `${write.locationId}_${write.month}` },
				[],
				{ fileName: write.fileName, marked: days.length, replaceHand: write.replaceHand, via: 'biometric' },
				now,
				step,
			);
		});
		return { ...preview, marked: days.length };
	}

	/**
	 * N8: one click for a day: everyone at the location on the roll and not yet marked that day gets the status, with
	 * the reason; only someone who may change days at once. Their own day is asked for instead, and waits for somebody
	 * else; in a locked month, which takes no request, it stays as it was.
	 */
	async markEveryone(
		principal: AuthenticatedPrincipal | undefined,
		locationId: string,
		day: string,
		write: MarkEveryone,
		now = new Date(),
	): Promise<{ marked: number }> {
		const who = await this.inScope(principal, locationId);
		if (!who.permissions.includes('attendance.edit')) throw new ForbiddenException(accountsRefusal('forbidden'));
		await this.judge('attendance.changedDay', principal, null, day, now);
		const records = await this.days.month(monthOf(day), { locationId });
		const people = (await this.employees.list()).filter(
			(e) =>
				e.locationId === locationId &&
				onRoll(e, monthOf(day)) &&
				e.joinedOn <= day &&
				(!e.leftOn || e.leftOn >= day),
		);
		const context = await this.monthContext(monthOf(day));
		const next: { day: AttendanceDay; over: number | null }[] = [];
		const own: { day: AttendanceDay; over: number | null }[] = [];
		for (const e of people) {
			const saved = records.find((d) => d.employeeId === e.id && d.day === day);
			if (saved && isSet(saved)) continue;
			// Only people who had to mark that day: their weekly off, a holiday or a closure needs no answer.
			const calendar = context.calendarFor(e);
			const free = [
				...calendar.offDays,
				...calendar.holidays.map((h) => h.day),
				...calendar.closures.map((c) => c.day),
			];
			if (free.includes(day)) continue;
			const base = saved ?? blankDay(e, day);
			const over = saved ? saved.version : null;
			if (!isOwnRecord(who, e)) {
				const set = { status: write.status, changedBy: who.userId, reason: write.reason, pending: null };
				next.push({ day: { ...base, ...set }, over });
				continue;
			}
			if (saved?.pending) continue;
			const change: DayChange = { ...write, leaveKey: null, inAt: null, outAt: null };
			const pending = { ...change, askedBy: who.userId, askedAt: now.toISOString() };
			own.push({ day: { ...base, pending }, over });
		}
		const marked = next.length;
		return this.inStep(async (step) => {
			const locked = await this.lockedFor(who, monthOf(day), step);
			const asked = locked ? [] : own;
			await this.saveDays([...next, ...asked], step);
			await this.recountAt(locked, [locationId], step);
			for (const { day: mine } of asked)
				await this.log(
					who.userId,
					'attendance.day.ask',
					{ type: 'attendanceDay', id: mine.id },
					[],
					{ employeeId: mine.employeeId, day, reason: write.reason, afterLock: false, asked: write.status },
					now,
					step,
				);
			await this.log(
				who.userId,
				'attendance.day.everyone',
				{ type: 'attendanceDay', id: `${locationId}_${day}` },
				[],
				{ locationId, day, status: write.status, marked, reason: write.reason, afterLock: !!locked },
				now,
				step,
			);
			return { marked };
		});
	}

	private need(): PenaltiesService {
		if (!this.penalties) throw new NotFoundException(accountsRefusal('penalties_not_set_up'));
		return this.penalties;
	}

	/** PN3: the Penalties tab: each person on the roll at the store, what the rules gave, corrections, what is taken. */
	async penaltyView(
		principal: AuthenticatedPrincipal | undefined,
		month: string,
		locationId: string,
		now = new Date(),
	): Promise<PenaltyMonthView> {
		const penalties = this.need();
		const who = await this.inScope(principal, locationId);
		const context = await this.monthContext(month);
		const people = (await this.employees.list()).filter((e) => e.locationId === locationId && onRoll(e, month));
		const rows = [];
		for (const e of people) {
			const { set, fired } = await penalties.fired(e, month);
			// need() above makes sure the penalties service is there, so this is always worked out.
			const taken = (await this.penaltyTaken(e, month, context)) as NonNullable<
				Awaited<ReturnType<AttendanceDaysService['penaltyTaken']>>
			>;
			rows.push({
				employeeId: e.id,
				name: e.name,
				own: isOwnRecord(who, e),
				setName: set?.name ?? null,
				fired,
				corrections: taken.record?.corrections ?? [],
				taken: { leaveByType: taken.leaveByType, withoutPay: taken.withoutPay },
			});
		}
		return {
			month,
			locationId,
			lockedAt: (await this.months.get(month))?.lockedAt ?? null,
			addUntil: (await this.openDays('attendance.month', principal, null, now)).last,
			leaveTypes: context.leaveTypes(locationId).map((t) => ({ key: t.key, name: t.name })),
			people: rows,
		};
	}

	/**
	 * PN3, PN-D2: correct a month's penalties: add one (in a month the person worked in, this one at the latest), change
	 * one's days, or cancel one, with a reason. With "attendance.edit" it applies at once; otherwise, or to one's own
	 * month, it waits on the worklist of someone who approves attendance.
	 */
	async correctPenalty(
		principal: AuthenticatedPrincipal | undefined,
		employeeId: string,
		month: string,
		write: PenaltyCorrectionWrite,
		now = new Date(),
	): Promise<PenaltyMonth> {
		const penalties = this.need();
		const e = (await this.employees.list()).find((x) => x.id === employeeId);
		if (!e) throw new NotFoundException(accountsRefusal('employee_not_found'));
		const who = await this.inScope(principal, e.locationId);
		if (write.kind === 'add') await this.judge('attendance.month', principal, e, month, now, 'month');
		if (write.kind !== 'add') {
			const { fired } = await penalties.fired(e, month);
			if (!fired.some((f) => f.id === write.penaltyId && f.action.kind !== 'warning'))
				throw new NotFoundException(accountsRefusal('penalty_not_found'));
		}
		const direct = this.atOnce(who, e);
		const at = now.toISOString();
		const correction: PenaltyCorrection = {
			id: `pc_${randomUUID()}`,
			change: write,
			askedBy: who.userId,
			askedAt: at,
			status: direct ? 'applied' : 'waiting',
			decidedBy: direct ? who.userId : null,
			decidedAt: direct ? at : null,
		};
		const record = await penalties.store.get(e.id, month);
		const base = record ?? blankPenaltyMonth(e, month);
		const correct = async (step: TransactionContext) => {
			const locked = await this.lockedFor(who, month, step, direct);
			await this.savePenalty(
				{ ...base, corrections: [...base.corrections, correction] },
				record ? record.version : null,
				step,
			);
			if (locked) await this.recount(locked, [e], step);
			await this.log(
				who.userId,
				direct ? 'attendance.penalty.correct' : 'attendance.penalty.ask',
				{ type: 'penaltyMonth', id: base.id },
				[],
				{ employeeId, month, ...write, afterLock: !!locked },
				now,
				step,
			);
			return correction;
		};
		await addingOnce(this.transactions, 'penaltyCorrection', correct, ({ id }) => ({ id }));
		return (await penalties.store.get(e.id, month)) as PenaltyMonth;
	}

	/** Brief 26 N1: the days the signed-in person asked to change, or leave they asked for, still waiting. */
	async myRequests(principal: AuthenticatedPrincipal | undefined): Promise<AttendanceDay[]> {
		const me = principal?.userId;
		if (!me) return [];
		return (await this.days.pending(null)).filter((d) => d.pending?.askedBy === me);
	}

	/** N1: the penalty corrections the signed-in person asked for, still waiting. */
	async myPenaltyRequests(
		principal: AuthenticatedPrincipal | undefined,
	): Promise<{ record: PenaltyMonth; correction: PenaltyCorrection }[]> {
		const me = principal?.userId;
		if (!me || !this.penalties) return [];
		const records = await this.penalties.store.waiting(null);
		return records.flatMap((record) =>
			record.corrections
				.filter((c) => c.status === 'waiting' && c.askedBy === me)
				.map((correction) => ({ record, correction })),
		);
	}

	/** PN3, WL: the penalty corrections waiting on approval in the user's stores. */
	async waitingPenalties(
		principal: AuthenticatedPrincipal | undefined,
	): Promise<{ record: PenaltyMonth; correction: PenaltyCorrection }[]> {
		if (!this.penalties) return [];
		const records = await this.penalties.store.waiting(await this.scope(principal));
		return records.flatMap((record) =>
			record.corrections.filter((c) => c.status === 'waiting').map((correction) => ({ record, correction })),
		);
	}

	/** PN3: approve or turn down a waiting penalty correction; nobody decides what they asked for, nor on their own month. */
	async decidePenalty(
		principal: AuthenticatedPrincipal | undefined,
		employeeId: string,
		month: string,
		correctionId: string,
		approve: boolean,
		now = new Date(),
	): Promise<PenaltyMonth> {
		const penalties = this.need();
		const record = await penalties.store.get(employeeId, month);
		const waiting = record?.corrections.find((c) => c.id === correctionId && c.status === 'waiting');
		if (!record || !waiting) throw new NotFoundException(accountsRefusal('penalty_nothing_waiting'));
		const who = await this.inScope(principal, record.locationId);
		if (waiting.askedBy === who.userId) throw new ForbiddenException(accountsRefusal('attendance_own_request'));
		const e = (await this.employees.list()).find((x) => x.id === employeeId);
		if (isOwnRecord(who, e)) throw new ForbiddenException(accountsRefusal('attendance_own_record'));
		const at = now.toISOString();
		const corrections = record.corrections.map((c) =>
			c.id === correctionId
				? {
						...c,
						status: approve ? ('applied' as const) : ('turned_down' as const),
						decidedBy: who.userId,
						decidedAt: at,
					}
				: c,
		);
		await this.inStep(async (step) => {
			const locked = await this.lockedFor(who, month, step);
			await this.savePenalty({ ...record, corrections }, record.version, step);
			if (locked && approve && e) await this.recount(locked, [e], step);
			await this.log(
				who.userId,
				approve ? 'attendance.penalty.approve' : 'attendance.penalty.reject',
				{ type: 'penaltyMonth', id: record.id },
				[],
				{ employeeId, month, askedBy: waiting.askedBy, ...waiting.change, afterLock: !!locked },
				now,
				step,
			);
		});
		return (await penalties.store.get(employeeId, month)) as PenaltyMonth;
	}
}

/**
 * AC A (owner, 5 Dec 2026): the month, its calendar, its penalties and the store list are read by those in charge of a
 * store (`attendance.index`, who may also ask for changes and apply leave) or read only, for payroll
 * (`attendance.export`, as the accountant has it).
 */
@ApiTags(API_TAGS.payroll)
@Audience('admin')
@Controller('admin/attendance')
export class AttendanceDaysController {
	constructor(private readonly attendance: AttendanceDaysService) {}

	@NotPlaceBound('the reader’s own attendance')
	@Get('me')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('attendance.use')
	@ApiOperation({ operationId: 'attendanceMe', summary: 'My attendance: today, the month and leave left (AT1)' })
	summary(@Principal() principal?: AuthenticatedPrincipal) {
		return this.attendance.summary(principal);
	}

	@NotPlaceBound('the reader marks themselves in')
	@Post('me/in')
	@RequirePermissions('attendance.use')
	@ApiOperation({ operationId: 'attendanceMarkIn', summary: 'Mark my day in (AT1)' })
	markIn(@Principal() principal?: AuthenticatedPrincipal) {
		return this.attendance.markIn(principal);
	}

	@NotPlaceBound('the reader marks themselves out')
	@Post('me/out')
	@RequirePermissions('attendance.use')
	@ApiOperation({ operationId: 'attendanceMarkOut', summary: 'Mark my day out (AT1)' })
	markOut(@Principal() principal?: AuthenticatedPrincipal) {
		return this.attendance.markOut(principal);
	}

	@NotPlaceBound('the reader’s own month of attendance')
	@Get('me/:month')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('attendance.use')
	@ApiOperation({ operationId: 'attendanceMine', summary: 'My month’s days (AT1)' })
	mine(
		@Param('month', new ZodValidationPipe(YearMonth)) month: string,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.attendance.mine(principal, month);
	}

	@NotPlaceBound('the reader asks for their own leave')
	@Post('me/leave')
	@AddsOnce<AttendanceDaysController>('leaveRequest', ({ attendance }, { added }) => attendance.requested(added))
	@RequirePermissions('attendance.use')
	@ApiOperation({ operationId: 'attendanceAskLeave', summary: 'Ask for leave (AT1)' })
	askLeave(@Body(new ZodValidationPipe(LeaveAsk)) body: LeaveAsk, @Principal() principal?: AuthenticatedPrincipal) {
		return this.attendance.askLeave(principal, body);
	}

	@AtPlace('employee', 'see', 'employeeId')
	@Get('leave/:employeeId')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('attendance.index')
	@ApiOperation({ operationId: 'attendancePersonLeave', summary: 'Someone’s leave left by type (payfix, N3)' })
	personLeave(@Param('employeeId') employeeId: string, @Principal() principal?: AuthenticatedPrincipal) {
		return this.attendance.personLeave(principal, employeeId);
	}

	@AtPlace('employee', 'act', 'employeeId')
	@Post('leave/:employeeId')
	@AddsOnce<AttendanceDaysController>('leaveRequest', ({ attendance }, { added }) => attendance.requested(added))
	@RequirePermissions('attendance.index')
	@ApiOperation({ operationId: 'attendanceLeaveFor', summary: 'Apply leave for someone, or ask for it (N3)' })
	leaveFor(
		@Param('employeeId') employeeId: string,
		@Body(new ZodValidationPipe(LeaveAsk)) body: LeaveAsk,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.attendance.leaveForOther(principal, employeeId, body);
	}

	@WithinReach('act')
	@Get('grid')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions(['attendance.index', 'attendance.export'])
	@ApiOperation({ operationId: 'attendanceGrid', summary: 'A store’s month, day by day (AT2)' })
	grid(
		@Query(new ZodValidationPipe(AttendanceMonthQuery)) q: z.infer<typeof AttendanceMonthQuery>,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.attendance.grid(principal, q.month, q.locationId);
	}

	@AtPlace('employee', 'act', 'employeeId')
	@Put('days/:employeeId/:day')
	@RequirePermissions('attendance.index')
	@ApiOperation({ operationId: 'attendanceChange', summary: 'Change a day, or ask for the change (AT3)' })
	change(
		@Param(new ZodValidationPipe(AttendanceDayParams)) p: z.infer<typeof AttendanceDayParams>,
		@Body(new ZodValidationPipe(DayChangeWrite)) body: DayChangeWrite,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.attendance.change(principal, p.employeeId, p.day, body);
	}

	@WithinReach('act')
	@Post('lock/:month')
	@RequirePermissions('attendance.edit')
	@ApiOperation({ operationId: 'attendanceLock', summary: 'Lock a month from the days, for the payroll run (AT2)' })
	lock(
		@Param('month', new ZodValidationPipe(YearMonth)) month: string,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.attendance.lock(principal, month);
	}

	@WithinReach('act')
	@Get('stores')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions(['attendance.index', 'attendance.export'])
	@ApiOperation({ operationId: 'attendanceStores', summary: 'The stores in my charge (AT2)' })
	stores(@Principal() principal?: AuthenticatedPrincipal) {
		return this.attendance.stores(principal);
	}

	@WithinReach('act')
	@Get('pending')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('attendance.approve')
	@ApiOperation({ operationId: 'attendancePending', summary: 'Days waiting on approval (AT3)' })
	pending(@Principal() principal?: AuthenticatedPrincipal) {
		return this.attendance.pending(principal);
	}

	@AtPlace('employee', 'act', 'employeeId')
	@Post('days/:employeeId/:day/approve')
	@RequirePermissions('attendance.approve')
	@ApiOperation({ operationId: 'attendanceApprove', summary: 'Approve a waiting change (AT3)' })
	approve(
		@Param(new ZodValidationPipe(AttendanceDayParams)) p: z.infer<typeof AttendanceDayParams>,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.attendance.decide(principal, p.employeeId, p.day, true);
	}

	@AtPlace('employee', 'act', 'employeeId')
	@Post('days/:employeeId/:day/reject')
	@RequirePermissions('attendance.approve')
	@ApiOperation({ operationId: 'attendanceReject', summary: 'Turn down a waiting change (AT3)' })
	reject(
		@Param(new ZodValidationPipe(AttendanceDayParams)) p: z.infer<typeof AttendanceDayParams>,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.attendance.decide(principal, p.employeeId, p.day, false);
	}

	@WithinReach('act')
	@Get('calendar')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions(['attendance.index', 'attendance.export'])
	@ApiOperation({ operationId: 'attendanceCalendar', summary: 'Days marked on a location’s calendar (N5)' })
	calendar(
		@Query(new ZodValidationPipe(AttendanceMonthQuery)) q: z.infer<typeof AttendanceMonthQuery>,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.attendance.calendar(principal, q.month, q.locationId);
	}

	@WithinReach('act')
	@Post('calendar/:day')
	@RequirePermissions('attendance.edit')
	@ApiOperation({ operationId: 'attendanceMarkDay', summary: 'Mark an extra working day or a closure (N6, N7)' })
	markDay(
		@Param('day', new ZodValidationPipe(IsoDate)) day: string,
		@Body(new ZodValidationPipe(CalendarDayWrite)) body: CalendarDayWrite,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.attendance.markDay(principal, day, body);
	}

	@PlaceNamed('act', 'params', 'locationId')
	@Delete('calendar/:locationId/:day')
	@RequirePermissions('attendance.edit')
	@ApiOperation({ operationId: 'attendanceUnmarkDay', summary: 'Take a mark off a calendar day (N6, N7)' })
	unmarkDay(
		@Param(new ZodValidationPipe(AttendanceCalendarDayParams)) p: z.infer<typeof AttendanceCalendarDayParams>,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.attendance.unmarkDay(principal, p.locationId, p.day);
	}

	@PlaceNamed('act', 'params', 'locationId')
	@Post('everyone/:locationId/:day')
	@RequirePermissions('attendance.edit')
	@ApiOperation({ operationId: 'attendanceMarkEveryone', summary: 'Mark everyone not yet marked on a day (N8)' })
	markEveryone(
		@Param(new ZodValidationPipe(AttendanceCalendarDayParams)) p: z.infer<typeof AttendanceCalendarDayParams>,
		@Body(new ZodValidationPipe(MarkEveryone)) body: MarkEveryone,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.attendance.markEveryone(principal, p.locationId, p.day, body);
	}

	@WithinReach('act')
	@Post('biometric')
	@RequirePermissions('attendance.edit')
	@ApiOperation({
		operationId: 'attendanceBiometric',
		summary: 'Preview, then mark, a month from the biometric machine’s report (brief 26 B1)',
	})
	biometric(
		@Body(new ZodValidationPipe(BiometricUploadWrite)) body: BiometricUploadWrite,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.attendance.biometric(principal, body);
	}

	@WithinReach('act')
	@Get('penalties')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions(['attendance.index', 'attendance.export'])
	@ApiOperation({ operationId: 'attendancePenalties', summary: 'A store’s penalties for a month (PN3)' })
	penalties(
		@Query(new ZodValidationPipe(AttendanceMonthQuery)) q: z.infer<typeof AttendanceMonthQuery>,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.attendance.penaltyView(principal, q.month, q.locationId);
	}

	@AtPlace('employee', 'act', 'employeeId')
	@Post('penalties/:employeeId/:month')
	@AddsOnce<AttendanceDaysController>('penaltyCorrection', ({ attendance }, { params }) =>
		attendance.penaltyMonth(String(params['employeeId']), String(params['month'])),
	)
	@RequirePermissions('attendance.index')
	@ApiOperation({ operationId: 'attendancePenaltyCorrect', summary: 'Correct a month’s penalties, or ask to (PN3)' })
	correctPenalty(
		@Param(new ZodValidationPipe(AttendancePenaltyParams)) p: z.infer<typeof AttendancePenaltyParams>,
		@Body(new ZodValidationPipe(PenaltyCorrectionWrite)) body: PenaltyCorrectionWrite,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.attendance.correctPenalty(principal, p.employeeId, p.month, body);
	}

	@AtPlace('employee', 'act', 'employeeId')
	@Post('penalties/:employeeId/:month/:correctionId/approve')
	@RequirePermissions('attendance.approve')
	@ApiOperation({ operationId: 'attendancePenaltyApprove', summary: 'Approve a waiting penalty correction (PN3)' })
	approvePenalty(
		@Param(new ZodValidationPipe(AttendancePenaltyDecisionParams))
		p: z.infer<typeof AttendancePenaltyDecisionParams>,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.attendance.decidePenalty(principal, p.employeeId, p.month, p.correctionId, true);
	}

	@AtPlace('employee', 'act', 'employeeId')
	@Post('penalties/:employeeId/:month/:correctionId/reject')
	@RequirePermissions('attendance.approve')
	@ApiOperation({ operationId: 'attendancePenaltyReject', summary: 'Turn down a waiting penalty correction (PN3)' })
	rejectPenalty(
		@Param(new ZodValidationPipe(AttendancePenaltyDecisionParams))
		p: z.infer<typeof AttendancePenaltyDecisionParams>,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.attendance.decidePenalty(principal, p.employeeId, p.month, p.correctionId, false);
	}
}
