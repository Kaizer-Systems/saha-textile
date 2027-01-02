import { Reflector } from '@nestjs/core';
import {
	CalendarDay as CalendarDaySchema,
	PenaltyMonth as PenaltyMonthSchema,
	type Attendance,
	type AttendanceDay,
	type CalendarDay,
	type Employee,
	type PenaltyMonth,
} from '@saha-textile/contracts';
import { WEST_BENGAL_LEAVE } from '@saha-textile/core-domain';
import { describe, expect, it, vi } from 'vitest';

import { PERMISSIONS_KEY } from '../src/auth/session.guard';
import { AttendanceDaysController, AttendanceDaysService } from '../src/payroll/attendance-days';
import { PenaltiesService } from '../src/payroll/penalties';
import { inSteps, STEP } from './steps';

/**
 * A location's calendar and hours (brief 26 N4-N8): named shifts and the days a location is closed as its weekly offs,
 * extra working days with their pay rules and the days off they earn, closures by the company, no lock while an open
 * day waits for an answer, and one click to mark everyone not yet marked on a day.
 */

const status = (error: unknown) => (error as { status?: number }).status;
const code = (error: unknown) => (error as { response?: { message?: string } }).response?.message;
const now = new Date('2026-11-25T04:30:00.000Z');
const reason = 'Checked with the store';

const person = (id: string, over: Partial<Employee> = {}) =>
	({
		id,
		name: id,
		userId: `adm_${id}`,
		locationId: 'loc_gariahat',
		joinedOn: '2025-01-01',
		leftOn: null,
		...over,
	}) as Employee;
/** Rina has her own times with Wednesdays off; one joins on the 20th, one leaves on the 10th, one left in October. */
const PEOPLE = [
	person('priya'),
	person('amit'),
	person('rina', {
		shift: { start: '10:00', end: '19:00', fullDayHours: 8, graceMinutes: 0, weeklyOff: [0, 3] },
	}),
	person('new', { joinedOn: '2026-11-20' }),
	person('leaving', { leftOn: '2026-11-10' }),
	person('ravi'),
	person('gone', { leftOn: '2026-10-31' }),
	person('salt', { locationId: 'loc_salt' }),
];
const LOCATIONS = [
	{ id: 'loc_gariahat', stateCode: '19', name: 'Gariahat store', active: true },
	{ id: 'loc_salt', stateCode: '19', name: 'Salt Lake store', active: true },
	{ id: 'loc_far', stateCode: '27', name: 'Far store', active: true },
];
const at = (day: string, ist: string) => new Date(Date.parse(`${day}T${ist}:00+05:30`)).toISOString();
const record = (employeeId: string, day: string, over: Partial<AttendanceDay> = {}): AttendanceDay => ({
	id: `${employeeId}_${day}`,
	employeeId,
	day,
	locationId: 'loc_gariahat',
	status: 'present',
	leaveKey: null,
	inAt: at(day, '10:00'),
	outAt: at(day, '19:00'),
	lateMinutes: 0,
	markedBy: `adm_${employeeId}`,
	changedBy: null,
	reason: null,
	pending: null,
	version: 0,
	...over,
});
const NOV = Array.from({ length: 30 }, (_, i) => `2026-11-${String(i + 1).padStart(2, '0')}`);
/** Every day of November answered for these people, but for the days left out. */
const answered = (ids: string[], except: string[] = []) =>
	ids.flatMap((id) => NOV.filter((day) => !except.includes(day)).map((day) => record(id, day)));
/** Sunday 15 November: an extra working day for the Diwali sale. Twice a day's pay, a CL earned; Priya ₹500 more. */
const EXTRA = CalendarDaySchema.parse({
	id: 'loc_gariahat_2026-11-15',
	locationId: 'loc_gariahat',
	day: '2026-11-15',
	kind: 'extra',
	reason: 'Diwali sale',
	rules: [
		{ pay: { kind: 'multiple', times: 2 }, who: 'all', employeeIds: [] },
		{ pay: { kind: 'fixed', amountINR: 500 }, who: 'only', employeeIds: ['priya'] },
		{ pay: { kind: 'comp_off', leaveKey: 'CL', days: 1 }, who: 'except', employeeIds: ['rina'] },
	],
	at: '2026-11-01T06:00:00.000Z',
	version: 1,
});
const CLOSED = CalendarDaySchema.parse({
	id: 'loc_gariahat_2026-11-12',
	locationId: 'loc_gariahat',
	day: '2026-11-12',
	kind: 'closed',
	reason: 'Flooded street',
	paid: false,
	at: '2026-11-11T06:00:00.000Z',
	version: 0,
});
const penaltyMonth = (employeeId: string, month: string, over: Partial<PenaltyMonth> = {}) =>
	PenaltyMonthSchema.parse({ id: `${employeeId}_${month}`, employeeId, month, locationId: 'loc_gariahat', ...over });

interface Options {
	people?: Employee[];
	records?: AttendanceDay[];
	calendar?: CalendarDay[] | null;
	locations?: unknown[];
	month?: Attendance;
	kept?: PenaltyMonth[];
	penalties?: boolean;
	calendarSaveFails?: unknown;
}

function build(options: Options = {}) {
	const people = options.people ?? PEOPLE;
	const store = new Map((options.records ?? []).map((d) => [d.id, d]));
	const days = {
		get: vi.fn(async (employeeId: string, day: string) => store.get(`${employeeId}_${day}`) ?? null),
		month: vi.fn(async (month: string, f: { employeeIds?: readonly string[]; locationId?: string }) =>
			[...store.values()].filter(
				(d) =>
					d.day.startsWith(`${month}-`) &&
					(!f.employeeIds || f.employeeIds.includes(d.employeeId)) &&
					(!f.locationId || d.locationId === f.locationId),
			),
		),
		range: vi.fn(async (employeeId: string, from: string, to: string) =>
			[...store.values()].filter((d) => d.employeeId === employeeId && d.day >= from && d.day <= to),
		),
		pending: vi.fn(async (_stores: readonly string[] | null) => [...store.values()].filter((d) => d.pending)),
		save: vi.fn(async (d: AttendanceDay, expected: number | null) => {
			const saved = { ...d, version: expected === null ? 0 : expected + 1 };
			store.set(d.id, saved);
			return saved;
		}),
	};
	const rules = {
		forMonth: async () => ({
			states: [
				{
					stateCode: '19',
					leaveTypes: WEST_BENGAL_LEAVE,
					holidays: [{ day: '2026-11-09', name: 'Bhai Phonta', locationId: null }],
				},
			],
			shifts: [],
		}),
	};
	const locations = {
		adminUserLocations: async () => ({ worksAt: ['loc_gariahat', 'loc_salt'] }),
		list: async () => options.locations ?? LOCATIONS,
	};
	const marked = new Map((options.calendar ?? []).map((c) => [c.id, c]));
	const calendarStore = {
		month: vi.fn(async (month: string, locationIds?: readonly string[] | null) =>
			[...marked.values()].filter(
				(c) => c.day.startsWith(`${month}-`) && (!locationIds || locationIds.includes(c.locationId)),
			),
		),
		get: vi.fn(async (locationId: string, day: string) => marked.get(`${locationId}_${day}`) ?? null),
		save: vi.fn(async (c: CalendarDay, expected: number | null) => {
			if (options.calendarSaveFails !== undefined) throw options.calendarSaveFails;
			const saved = { ...c, version: expected === null ? 0 : expected + 1 };
			marked.set(c.id, saved);
			return saved;
		}),
		remove: vi.fn(async (locationId: string, day: string) => void marked.delete(`${locationId}_${day}`)),
	};
	const kept = new Map((options.kept ?? []).map((m) => [m.id, m]));
	const penaltyStore = {
		get: async (employeeId: string, month: string) => kept.get(`${employeeId}_${month}`) ?? null,
		month: async () => [],
		waiting: vi.fn(async (_stores: readonly string[] | null) =>
			[...kept.values()].filter((m) => m.corrections.some((c) => c.status === 'waiting')),
		),
		range: async (employeeId: string) => [...kept.values()].filter((m) => m.employeeId === employeeId),
		save: vi.fn(async (m: PenaltyMonth, expected: number | null) => {
			const saved = { ...m, version: expected === null ? 0 : expected + 1 };
			kept.set(m.id, saved);
			return saved;
		}),
	};
	const months = new Map<string, Attendance>(options.month ? [[options.month.month, options.month]] : []);
	const monthStore = {
		get: vi.fn(async (month: string) => months.get(month) ?? null),
		save: vi.fn(async (a: Attendance, expected: number | null) => {
			const saved = { ...a, version: expected === null ? 0 : expected + 1 };
			months.set(a.month, saved);
			return saved;
		}),
	};
	const audit = { append: vi.fn(async (..._entry: unknown[]) => undefined) };
	const service = new AttendanceDaysService(
		days as never,
		{ list: async () => people } as never,
		locations as never,
		rules as never,
		monthStore as never,
		{ get: async () => null } as never,
		inSteps,
		audit as never,
		options.penalties === false
			? null
			: new PenaltiesService(days as never, locations as never, rules as never, penaltyStore as never),
		options.calendar === null ? null : (calendarStore as never),
	);
	return { service, store, days, marked, calendarStore, penaltyStore, kept, months, monthStore, audit };
}
const manager = { userId: 'adm_manager', permissions: ['attendance.index'] } as never;
const accountant = {
	userId: 'adm_accountant',
	permissions: ['attendance.index', 'attendance.edit', 'attendance.approve'],
} as never;
const auditOf = (audit: ReturnType<typeof build>['audit'], i = 0) =>
	audit.append.mock.calls[i]?.[0] as { action: string; entityId: string; metadata: Record<string, unknown> };
const NOV_LOCKED = (): Attendance => ({
	month: '2026-11',
	daysInMonth: 30,
	rows: [],
	lockedAt: '2026-12-01T06:00:00.000Z',
	lockedBy: 'adm_accountant',
	version: 2,
});

describe('a location’s hours and named shifts (N4)', () => {
	const timed = [
		{
			...LOCATIONS[0],
			// Closed on Sundays and Tuesdays.
			hours: [0, 1, 2, 3, 4, 5, 6].map((day) => ({ day, open: day !== 0 && day !== 2 })),
			shifts: [
				{ key: 'day', start: '10:00', end: '19:00', fullDayHours: 8, graceMinutes: 0 },
				{ key: 'late', start: '12:00', end: '21:00', fullDayHours: 8, graceMinutes: 10 },
			],
		},
		...LOCATIONS.slice(1),
	];

	it('makes the days the location is closed its weekly offs', async () => {
		const grid = await build({ locations: timed }).service.grid(manager, '2026-11', 'loc_gariahat');
		expect(grid.offDays).toEqual(NOV.filter((day) => [0, 2].includes(new Date(`${day}T00:00:00Z`).getUTCDay())));
		// Without hours set: the store's shift from the rules, Sundays off.
		const plain = await build().service.grid(manager, '2026-11', 'loc_gariahat');
		expect(plain.offDays).toEqual(['2026-11-01', '2026-11-08', '2026-11-15', '2026-11-22', '2026-11-29']);
	});

	it('gives each person the named shift they work, the location’s first when none is picked, or their own times', async () => {
		const shiftOf = async (e: Employee) =>
			(await build({ people: [e], locations: timed }).service.summary({ userId: e.userId } as never, now)).shift;
		expect(await shiftOf(person('priya', { shiftKey: 'late' }))).toEqual({ start: '12:00', end: '21:00' });
		expect(await shiftOf(person('priya'))).toEqual({ start: '10:00', end: '19:00' });
		expect(
			await shiftOf(
				person('priya', {
					shiftKey: 'late',
					shift: { start: '08:00', end: '16:00', fullDayHours: 8, graceMinutes: 0, weeklyOff: [0] },
				}),
			),
		).toEqual({ start: '08:00', end: '16:00' });
	});
});

describe('the calendar on the store’s month (N5)', () => {
	it('shows the closures and extra working days marked, or none without a calendar', async () => {
		const grid = await build({ calendar: [EXTRA, CLOSED] }).service.grid(manager, '2026-11', 'loc_gariahat');
		expect(grid.closures).toEqual([{ day: '2026-11-12', reason: 'Flooded street', paid: false }]);
		expect(grid.extraDays).toEqual([{ day: '2026-11-15', reason: 'Diwali sale' }]);
		const none = await build({ calendar: null }).service.grid(manager, '2026-11', 'loc_gariahat');
		expect([none.closures, none.extraDays]).toEqual([[], []]);
	});

	it('lists a location’s marked days for those in charge of it, and none without a calendar', async () => {
		const { service, calendarStore } = build({ calendar: [EXTRA, CLOSED] });
		expect((await service.calendar(manager, '2026-11', 'loc_gariahat')).map((c) => c.day)).toEqual([
			'2026-11-15',
			'2026-11-12',
		]);
		expect(calendarStore.month).toHaveBeenCalledWith('2026-11', ['loc_gariahat']);
		expect(await build({ calendar: null }).service.calendar(manager, '2026-11', 'loc_gariahat')).toEqual([]);
		const outside = await service.calendar(manager, '2026-11', 'loc_far').catch((e: unknown) => e);
		expect([status(outside), code(outside)]).toEqual([403, 'attendance_not_your_store']);
	});
});

describe('extra working days at the lock (N6)', () => {
	/** Priya worked the extra Sunday, Amit half of it, Rina not at all; every other day answered. */
	const lockWith = (options: Options = {}) => {
		const people = [person('priya'), person('amit'), person('rina')];
		return build({
			people,
			calendar: [EXTRA],
			records: [
				...answered(['priya'], []),
				...answered(['amit'], ['2026-11-15']),
				record('amit', '2026-11-15', { status: 'half' }),
				...answered(['rina'], ['2026-11-15']),
			],
			...options,
		});
	};

	it('puts each extra day worked on the row with its pay rules for the person, a half day earning half', async () => {
		const locked = await lockWith().service.lock(accountant, '2026-11', now);
		const rowOf = (id: string) => locked.rows.find((r) => r.employeeId === id);
		expect(rowOf('priya')?.extraDays).toEqual([
			{ day: '2026-11-15', reason: 'Diwali sale', pay: { kind: 'multiple', times: 2 }, share: 1 },
			{ day: '2026-11-15', reason: 'Diwali sale', pay: { kind: 'fixed', amountINR: 500 }, share: 1 },
		]);
		expect(rowOf('amit')?.extraDays).toEqual([
			{ day: '2026-11-15', reason: 'Diwali sale', pay: { kind: 'multiple', times: 2 }, share: 0.5 },
		]);
		// Not worked: the day was her day off, nothing earned and nothing unmarked.
		expect(rowOf('rina')).not.toHaveProperty('extraDays');
	});

	it('keeps the days off earned, even with no penalty, and counts them in the leave left later', async () => {
		const { service, penaltyStore } = lockWith();
		await service.lock(accountant, '2026-11', now);
		expect(penaltyStore.save.mock.calls.map(([m, v]) => [m.employeeId, m.credited, m.taken, v])).toEqual([
			['priya', { CL: 1 }, { leaveByType: {}, withoutPay: 0 }, null],
			['amit', { CL: 0.5 }, { leaveByType: {}, withoutPay: 0 }, null],
		]);
		const priya = { userId: 'adm_priya' } as never;
		const leftOf = async (kept: PenaltyMonth[]) =>
			(await build({ people: [person('priya')], kept }).service.summary(priya, now)).leave.find(
				(l) => l.key === 'CL',
			)?.left as number;
		const earned = await leftOf([penaltyMonth('priya', '2026-10', { credited: { CL: 1 } })]);
		expect(earned - (await leftOf([]))).toBe(1);
	});

	it('refuses the lock while anyone on the roll has an open day nobody answered', async () => {
		const unanswered = lockWith({
			records: [...answered(['priya']), ...answered(['amit']), ...answered(['rina'], ['2026-11-16'])],
		});
		const error = await unanswered.service.lock(accountant, '2026-11', now).catch((e: unknown) => e);
		expect([status(error), code(error)]).toEqual([400, 'attendance_days_unmarked']);
		expect(unanswered.monthStore.save).not.toHaveBeenCalled();
	});
});

describe('marking a calendar day (N6, N7)', () => {
	const extra = {
		kind: 'extra' as const,
		locationId: 'loc_gariahat',
		reason: 'Diwali sale',
		rules: [{ pay: { kind: 'multiple' as const, times: 2 }, who: 'all' as const, employeeIds: [] }],
	};
	const closed = { kind: 'closed' as const, locationIds: ['loc_gariahat', 'loc_salt'], reason, paid: false };

	it('marks an extra working day at one location, logged', async () => {
		const { service, calendarStore, audit } = build();
		const saved = await service.markDay(accountant, '2026-11-15', extra, now);
		expect(saved).toEqual([
			{
				id: 'loc_gariahat_2026-11-15',
				locationId: 'loc_gariahat',
				day: '2026-11-15',
				kind: 'extra',
				reason: 'Diwali sale',
				paid: true,
				rules: extra.rules,
				by: 'adm_accountant',
				at: now.toISOString(),
				version: 0,
			},
		]);
		expect(calendarStore.save.mock.calls[0]?.[1]).toBeNull();
		expect(auditOf(audit)).toMatchObject({
			action: 'attendance.calendar.extra',
			entityId: '2026-11-15',
			metadata: { day: '2026-11-15', locationIds: ['loc_gariahat'], reason: 'Diwali sale', afterLock: false },
		});
	});

	it('closes several locations at once, each in your charge, over any mark already there', async () => {
		const { service, calendarStore, audit } = build({ calendar: [{ ...CLOSED, version: 2 }] });
		const saved = await service.markDay(accountant, '2026-11-12', closed, now);
		expect(saved.map((c) => [c.locationId, c.kind, c.paid, c.rules, c.version])).toEqual([
			['loc_gariahat', 'closed', false, [], 3],
			['loc_salt', 'closed', false, [], 0],
		]);
		expect(calendarStore.save.mock.calls.map(([, v]) => v)).toEqual([2, null]);
		expect(auditOf(audit).action).toBe('attendance.calendar.closed');
		const outside = await build()
			.service.markDay(accountant, '2026-11-12', { ...closed, locationIds: ['loc_gariahat', 'loc_far'] })
			.catch((e: unknown) => e);
		expect(status(outside)).toBe(403);
	});

	it('turns a day changed meanwhile into a conflict, and passes any other failure on', async () => {
		const mark = (fails: unknown) =>
			build({ calendarSaveFails: fails })
				.service.markDay(accountant, '2026-11-15', extra)
				.catch((e: unknown) => e);
		const changed = await mark(new Error('calendar_day_changed'));
		expect([status(changed), code(changed)]).toEqual([409, 'calendar_day_changed']);
		const diskFull = new Error('disk full');
		expect(await mark(diskFull)).toBe(diskFull);
		expect(await mark('odd')).toBe('odd');
	});

	it('in a locked month: refused without the right to change days; else every person there counted again', async () => {
		const locked = await build({ month: NOV_LOCKED() })
			.service.markDay(manager, '2026-11-12', closed)
			.catch((e: unknown) => e);
		expect(code(locked)).toBe('attendance_locked');
		const { service, months, monthStore, audit } = build({ month: NOV_LOCKED() });
		await service.markDay(accountant, '2026-11-12', { ...closed, locationIds: ['loc_gariahat'] }, now);
		// On the roll at Gariahat in November: Priya, Amit, Rina, the newcomer, the leaver and Ravi, in one save.
		expect(monthStore.save).toHaveBeenCalledOnce();
		expect(months.get('2026-11')?.rows.map((r) => r.employeeId)).toEqual([
			'priya',
			'amit',
			'rina',
			'new',
			'leaving',
			'ravi',
		]);
		expect(auditOf(audit).metadata).toMatchObject({ afterLock: true });
	});

	it('needs the calendar to be set up', async () => {
		const off = build({ calendar: null }).service;
		for (const attempt of [
			off.markDay(accountant, '2026-11-15', extra),
			off.unmarkDay(accountant, 'loc_gariahat', '2026-11-15'),
		]) {
			const error = await attempt.catch((e: unknown) => e);
			expect([status(error), code(error)]).toEqual([404, 'calendar_not_set_up']);
		}
	});
});

describe('taking a mark off a day (N6, N7)', () => {
	it('removes the mark, logged with what it was; refuses a day with no mark', async () => {
		const { service, calendarStore, audit } = build({ calendar: [EXTRA] });
		expect(await service.unmarkDay(accountant, 'loc_gariahat', '2026-11-15', now)).toEqual({ done: true });
		expect(calendarStore.remove).toHaveBeenCalledWith('loc_gariahat', '2026-11-15', STEP);
		expect(auditOf(audit)).toMatchObject({
			action: 'attendance.calendar.remove',
			entityId: 'loc_gariahat_2026-11-15',
			metadata: { day: '2026-11-15', locationId: 'loc_gariahat', was: 'extra', afterLock: false },
		});
		const none = await service.unmarkDay(accountant, 'loc_gariahat', '2026-11-16').catch((e: unknown) => e);
		expect([status(none), code(none)]).toEqual([404, 'calendar_day_not_found']);
	});

	it('counts the location’s people again in a locked month', async () => {
		const { service, monthStore } = build({ calendar: [CLOSED], month: NOV_LOCKED() });
		await service.unmarkDay(accountant, 'loc_gariahat', '2026-11-12', now);
		expect(monthStore.save).toHaveBeenCalledOnce();
	});
});

describe('marking everyone not yet marked on a day (N8)', () => {
	/** Wednesday 18 November: Priya marked herself; Ravi only asked for leave. */
	const asked = record('ravi', '2026-11-18', {
		status: 'absent',
		inAt: null,
		outAt: null,
		markedBy: null,
		version: 1,
		pending: {
			status: 'leave',
			leaveKey: 'CL',
			inAt: null,
			outAt: null,
			reason: 'Unwell',
			askedBy: 'adm_ravi',
			askedAt: '2026-11-18T03:00:00.000Z',
		},
	});

	it('marks everyone at the location who had to answer that day, with who and why, logged', async () => {
		const { service, store, audit } = build({ records: [record('priya', '2026-11-18'), asked] });
		const done = await service.markEveryone(
			accountant,
			'loc_gariahat',
			'2026-11-18',
			{ status: 'present', reason },
			now,
		);
		// Amit and Ravi; Priya was marked, it is Rina's day off, the newcomer hadn't joined, the leaver had left.
		expect(done).toEqual({ marked: 2 });
		expect(store.get('amit_2026-11-18')).toMatchObject({
			status: 'present',
			changedBy: 'adm_accountant',
			reason,
			pending: null,
			version: 0,
		});
		// Ravi's request is settled by the mark, saved over its version.
		expect(store.get('ravi_2026-11-18')).toMatchObject({ status: 'present', pending: null, version: 2 });
		expect(store.get('priya_2026-11-18')?.changedBy).toBeNull();
		expect(auditOf(audit)).toMatchObject({
			action: 'attendance.day.everyone',
			entityId: 'loc_gariahat_2026-11-18',
			metadata: { locationId: 'loc_gariahat', day: '2026-11-18', status: 'present', marked: 2, afterLock: false },
		});
	});

	it('marks nobody on a holiday or a closed day, and only for those who may change days', async () => {
		const { service } = build({ calendar: [CLOSED] });
		const everyone = (day: string, who: never = accountant) =>
			service.markEveryone(who, 'loc_gariahat', day, { status: 'absent', reason }, now);
		expect(await everyone('2026-11-09')).toEqual({ marked: 0 });
		expect(await everyone('2026-11-12')).toEqual({ marked: 0 });
		const refused = await everyone('2026-11-18', manager).catch((e: unknown) => e);
		expect([status(refused), code(refused)]).toEqual([403, 'forbidden']);
	});

	it('asks for the day of the one who marks everyone, unless something waits on it or the month is locked', async () => {
		const amit = {
			userId: 'adm_amit',
			permissions: ['attendance.index', 'attendance.edit', 'attendance.approve'],
		} as never;
		const everyone = (service: ReturnType<typeof build>['service']) =>
			service.markEveryone(amit, 'loc_gariahat', '2026-11-18', { status: 'present', reason }, now);
		const { service, store, audit } = build();
		// Priya and Ravi are marked; Amit asks for his own day.
		expect(await everyone(service)).toEqual({ marked: 2 });
		const asks = { status: 'present', leaveKey: null, inAt: null, outAt: null, reason, askedBy: 'adm_amit' };
		expect(store.get('amit_2026-11-18')).toMatchObject({
			status: 'absent',
			changedBy: null,
			pending: { ...asks, askedAt: now.toISOString() },
		});
		expect([0, 1].map((i) => auditOf(audit, i))).toMatchObject([
			{
				action: 'attendance.day.ask',
				entityId: 'amit_2026-11-18',
				metadata: { employeeId: 'amit', day: '2026-11-18', reason, afterLock: false, asked: 'present' },
			},
			{ action: 'attendance.day.everyone', metadata: { marked: 2 } },
		]);
		// Pressed again: his request stands as it was asked.
		const first = store.get('amit_2026-11-18');
		expect(await everyone(service)).toEqual({ marked: 0 });
		expect(store.get('amit_2026-11-18')).toBe(first);
		// A day read before, with nothing waiting: asked for over its version.
		const read = build({ records: [record('amit', '2026-11-18', { version: 3, inAt: null, markedBy: null })] });
		await everyone(read.service);
		expect(read.store.get('amit_2026-11-18')).toMatchObject({ version: 4, pending: asks });
		// A locked month takes no request.
		const locked = build({ month: NOV_LOCKED() });
		expect(await everyone(locked.service)).toEqual({ marked: 2 });
		expect(locked.store.has('amit_2026-11-18')).toBe(false);
	});

	it('counts the location’s people again in a locked month', async () => {
		const { service, monthStore } = build({ month: NOV_LOCKED() });
		await service.markEveryone(accountant, 'loc_gariahat', '2026-11-18', { status: 'present', reason }, now);
		expect(monthStore.save).toHaveBeenCalledOnce();
	});
});

describe('leave applied for someone else (N3)', () => {
	/** Tuesday 1 and Wednesday 2 December: two days of CL. */
	const ask = { leaveKey: 'CL', from: '2026-12-01', to: '2026-12-02', half: false, reason: 'Family wedding' };

	it('asks for the leave of the one who applies it, though they may change days', async () => {
		const { service, audit } = build();
		const priya = { userId: 'adm_priya', permissions: ['attendance.index', 'attendance.edit'] } as never;
		const days = await service.leaveForOther(priya, 'priya', ask, now);
		expect(days.map((d) => [d.day, d.changedBy, d.pending?.status, d.pending?.askedBy])).toEqual([
			['2026-12-01', null, 'leave', 'adm_priya'],
			['2026-12-02', null, 'leave', 'adm_priya'],
		]);
		expect(auditOf(audit).action).toBe('attendance.leave.ask');
	});

	it('takes the leave at once for someone who may change days, logged', async () => {
		const { service, store, audit } = build();
		const days = await service.leaveForOther(accountant, 'priya', ask, now);
		expect(days.map((d) => [d.day, d.status, d.leaveKey, d.changedBy, d.pending])).toEqual([
			['2026-12-01', 'leave', 'CL', 'adm_accountant', null],
			['2026-12-02', 'leave', 'CL', 'adm_accountant', null],
		]);
		expect(store.get('priya_2026-12-01')?.reason).toBe('Family wedding');
		expect(auditOf(audit)).toMatchObject({
			action: 'attendance.leave.apply',
			entityId: 'priya',
			metadata: { leaveKey: 'CL', from: '2026-12-01', to: '2026-12-02', days: 2, reason: 'Family wedding' },
		});
	});

	it('asks for it, waiting for approval, when applied by someone who may not change days', async () => {
		const { service, audit } = build();
		const [half] = await service.leaveForOther(
			manager,
			'priya',
			{ ...ask, to: '2026-12-01', half: true, reason: '' },
			now,
		);
		expect(half).toMatchObject({
			status: 'absent',
			pending: { status: 'half', leaveKey: 'CL', reason: 'Leave asked for', askedBy: 'adm_manager' },
		});
		expect(auditOf(audit)).toMatchObject({ action: 'attendance.leave.ask', metadata: { days: 0.5 } });
	});

	it('counts the days on the person’s own calendar: Rina’s Wednesday off is no leave', async () => {
		const { service, audit } = build();
		// Monday 7 to Friday 11 December; Wednesday the 9th is her own day off.
		const days = await service.leaveForOther(
			accountant,
			'rina',
			{ ...ask, from: '2026-12-07', to: '2026-12-11' },
			now,
		);
		expect(days.map((d) => d.day)).toEqual(['2026-12-07', '2026-12-08', '2026-12-10', '2026-12-11']);
		expect(auditOf(audit).metadata).toMatchObject({ days: 4 });
	});

	it('applies leave for someone serving their notice, still here until their last day', async () => {
		const notice = person('notice', { leftOn: '2026-12-31' });
		const days = await build({ people: [...PEOPLE, notice] }).service.leaveForOther(accountant, 'notice', ask, now);
		expect(days.map((d) => [d.day, d.status])).toEqual([
			['2026-12-01', 'leave'],
			['2026-12-02', 'leave'],
		]);
	});

	it('refuses leave that runs through a locked month between its first and its last', async () => {
		const { service, store } = build({ month: NOV_LOCKED() });
		const kept = new Map(store);
		const run = (from: string, to: string) =>
			service.leaveForOther(accountant, 'priya', { ...ask, from, to }, now).catch((e: unknown) => code(e));
		// November alone is locked: neither end of the first is in it.
		expect(await run('2026-10-30', '2026-12-02')).toBe('attendance_locked');
		expect(await run('2026-11-30', '2026-12-01')).toBe('attendance_locked');
		expect(store).toEqual(kept);
		expect(await run('2026-12-01', '2026-12-02')).toHaveLength(2);
	});

	it('refuses someone unknown or gone, a store not in your charge, and leave the rules don’t allow', async () => {
		const far = person('far', { locationId: 'loc_far' });
		const { service } = build({ people: [...PEOPLE, far] });
		const refused = (employeeId: string, write = ask) =>
			service.leaveForOther(accountant, employeeId, write, now).catch((e: unknown) => [status(e), code(e)]);
		expect(await refused('nobody')).toEqual([404, 'employee_not_found']);
		expect(await refused('leaving')).toEqual([404, 'employee_not_found']);
		expect(await refused('far')).toEqual([403, 'attendance_not_your_store']);
		expect(await refused('priya', { ...ask, leaveKey: 'ZZ' })).toEqual([400, 'leave_type_unknown']);
	});
});

describe('marking one’s own day while serving notice (N3)', () => {
	it('lets someone leaving later mark their day, and not someone already gone', async () => {
		// Judged on 25 November, the moment of the request.
		const notice = person('notice', { leftOn: '2026-12-31' });
		const { service } = build({ people: [...PEOPLE, notice] });
		const marked = await service.markIn({ userId: 'adm_notice', permissions: [] } as never, now);
		expect(marked).toMatchObject({ employeeId: 'notice', day: '2026-11-25', markedBy: 'adm_notice' });
		const gone = await service
			.markIn({ userId: 'adm_leaving', permissions: [] } as never, now)
			.catch((e: unknown) => [status(e), code(e)]);
		expect(gone).toEqual([404, 'attendance_no_employee']);
		// On New Year's Day she has gone too.
		const later = await service
			.markIn({ userId: 'adm_notice', permissions: [] } as never, new Date('2027-01-01T04:30:00.000Z'))
			.catch((e: unknown) => [status(e), code(e)]);
		expect(later).toEqual([404, 'attendance_no_employee']);
	});
});

describe('what I asked for that still waits (N1)', () => {
	const ask = () => ({ leaveKey: 'CL', from: '2026-12-01', to: '2026-12-01', half: false, reason });
	const asked = (employeeId: string, day: string, askedBy: string) =>
		record(employeeId, day, {
			status: 'absent',
			inAt: null,
			outAt: null,
			markedBy: null,
			pending: {
				status: 'present',
				leaveKey: null,
				inAt: null,
				outAt: null,
				reason,
				askedBy,
				askedAt: '2026-11-20T06:00:00.000Z',
			},
		});
	const correction = (id: string, askedBy: string, status: 'waiting' | 'applied' = 'waiting') => ({
		id,
		change: { kind: 'add' as const, leaveKey: null, days: 1, reason },
		askedBy,
		askedAt: '2026-11-20T06:00:00.000Z',
		status,
		decidedBy: null,
		decidedAt: null,
	});

	it('lists the days I asked to change across every store, and only mine', async () => {
		const { service, days } = build({
			records: [asked('amit', '2026-11-18', 'adm_manager'), asked('salt', '2026-11-19', 'adm_other')],
		});
		expect((await service.myRequests(manager)).map((d) => d.id)).toEqual(['amit_2026-11-18']);
		expect(days.pending).toHaveBeenCalledWith(null);
		expect(await service.myRequests(undefined)).toEqual([]);
	});

	it('lists the penalty corrections I asked for still waiting, and none without penalty rules', async () => {
		const kept = [
			penaltyMonth('amit', '2026-11', {
				corrections: [
					correction('pc_1', 'adm_manager'),
					correction('pc_2', 'adm_other'),
					correction('pc_3', 'adm_manager', 'applied'),
				],
			}),
		];
		const { service, penaltyStore } = build({ kept });
		expect((await service.myPenaltyRequests(manager)).map((r) => r.correction.id)).toEqual(['pc_1']);
		expect(penaltyStore.waiting).toHaveBeenCalledWith(null);
		expect(await service.myPenaltyRequests(undefined)).toEqual([]);
		expect(await build({ kept, penalties: false }).service.myPenaltyRequests(manager)).toEqual([]);
	});

	it('is applied for someone at POST leave/:employeeId by those who see attendance', () => {
		const attendance = { leaveForOther: vi.fn(() => 'done') };
		const c = new AttendanceDaysController(attendance as never);
		expect(c.leaveFor('priya', ask(), manager)).toBe('done');
		expect(attendance.leaveForOther).toHaveBeenCalledWith(manager, 'priya', ask());
		expect(new Reflector().get(PERMISSIONS_KEY, AttendanceDaysController.prototype.leaveFor)).toEqual([
			'attendance.index',
		]);
		expect(Reflect.getMetadata('path', AttendanceDaysController.prototype.leaveFor)).toBe('leave/:employeeId');
	});
});

describe('the calendar routes (N5-N8)', () => {
	it('hand each call on; reading needs attendance.index, changing attendance.edit', () => {
		const attendance = new Proxy(
			{},
			{
				get:
					(_target, name: string) =>
					(...args: unknown[]) => [name, ...args],
			},
		);
		const c = new AttendanceDaysController(attendance as never);
		const write = { kind: 'closed' as const, locationIds: ['loc_gariahat'], reason, paid: true };
		const everyone = { status: 'present' as const, reason };
		const where = { locationId: 'loc_gariahat', day: '2026-11-12' };
		expect([
			c.calendar({ month: '2026-11', locationId: 'loc_gariahat' }, manager),
			c.markDay('2026-11-12', write, accountant),
			c.unmarkDay(where, accountant),
			c.markEveryone(where, everyone),
		]).toEqual([
			['calendar', manager, '2026-11', 'loc_gariahat'],
			['markDay', accountant, '2026-11-12', write],
			['unmarkDay', accountant, 'loc_gariahat', '2026-11-12'],
			['markEveryone', undefined, 'loc_gariahat', '2026-11-12', everyone],
		]);
		const routes = ['calendar', 'markDay', 'unmarkDay', 'markEveryone'] as const;
		expect(routes.map((m) => new Reflector().get(PERMISSIONS_KEY, AttendanceDaysController.prototype[m]))).toEqual([
			// AC A: read by those in charge of a store, or read only for payroll.
			[['attendance.index', 'attendance.export']],
			['attendance.edit'],
			['attendance.edit'],
			['attendance.edit'],
		]);
		expect(routes.map((m) => Reflect.getMetadata('path', AttendanceDaysController.prototype[m]))).toEqual([
			'calendar',
			'calendar/:day',
			'calendar/:locationId/:day',
			'everyone/:locationId/:day',
		]);
	});
});
