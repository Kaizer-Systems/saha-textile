import { Reflector } from '@nestjs/core';
import {
	AttendanceOverviewQuery,
	CalendarDay as CalendarDaySchema,
	PersonCalendarQuery,
	type Attendance,
	type AttendanceDay,
	type CalendarDay,
	type Employee,
	type PayrollRun,
} from '@saha-textile/contracts';
import { WEST_BENGAL_LEAVE, type LeaveType } from '@saha-textile/core-domain';
import { describe, expect, it, vi } from 'vitest';

import { PERMISSIONS_KEY } from '../src/auth/session.guard';
import {
	AttendanceCalendarsController,
	AttendanceCalendarsService,
	monthsOf,
} from '../src/payroll/attendance-calendars';
import { AttendanceDaysService, shiftWords } from '../src/payroll/attendance-days';
import { inSteps } from './steps';

/**
 * The attendance calendars (Portal Animation Brief section 14, K A): the organisation calendar's days across the
 * stores in charge, a person's calendar for their manager and for themselves, and My calendar's change asked for a
 * past day and withdrawn.
 */

const status = (error: unknown) => (error as { status?: number }).status;
const code = (error: unknown) => (error as { response?: { message?: string } }).response?.message;
/** 2 Dec 2026, 11:05 in India. */
const NOW = new Date('2026-12-02T05:35:00.000Z');
const at = (day: string, ist: string) => new Date(Date.parse(`${day}T${ist}:00+05:30`)).toISOString();

const person = (id: string, over: Partial<Employee> = {}) =>
	({
		id,
		name: id,
		code: `ST-${id}`,
		designation: 'Sales associate',
		department: 'Sales',
		userId: `adm_${id}`,
		locationId: 'loc_gariahat',
		joinedOn: '2019-03-11',
		leftOn: null,
		structure: { basic: 8500, da: 0, hra: 3400, special: 2600, conveyance: 0, other: 0 },
		...over,
	}) as Employee;
const PEOPLE = [
	person('rina', {
		shiftKey: 'DAY',
		openingLeave: [
			{ typeKey: 'CL', asOf: '2026-10-01', carried: 0, credited: 10, creditedWorkedOut: 10, taken: 3 },
			{ typeKey: 'SL', asOf: '2026-03-01', carried: 4, credited: 14, creditedWorkedOut: 14, taken: 1 },
			{ typeKey: 'EL', asOf: '2027-02-01', carried: 8, credited: 6, creditedWorkedOut: 6, taken: 0 },
		],
		salaryHistory: [
			{
				from: '2019-03-11',
				structure: { basic: 8000, da: 0, hra: 3200, special: 2600, conveyance: 0, other: 0 },
			},
			{
				from: '2026-07-01',
				structure: { basic: 8500, da: 0, hra: 3400, special: 2600, conveyance: 0, other: 0 },
			},
		] as Employee['salaryHistory'],
	}),
	person('moumita', { shiftKey: 'DAY' }),
	person('ananya', { shiftKey: 'EVE' }),
	person('pradip', { locationId: 'loc_siliguri', department: 'Store managers' }),
	person('gopal', { locationId: 'loc_howrah', department: 'Warehouse', joinedOn: '2026-11-16' }),
	person('far', { locationId: 'loc_far' }),
];
const SHIFTS = [
	{ key: 'DAY', name: 'Day shift', start: '10:30', end: '19:30', fullDayHours: 8, graceMinutes: 10 },
	{ key: 'EVE', name: 'Evening shift', start: '12:00', end: '21:00', fullDayHours: 8, graceMinutes: 10 },
];
const LOCATIONS = [
	{ id: 'loc_gariahat', stateCode: '19', name: 'Gariahat store', active: true, shifts: SHIFTS },
	{ id: 'loc_siliguri', stateCode: '19', name: 'Siliguri store', active: true },
	{ id: 'loc_howrah', stateCode: '19', name: 'Howrah warehouse', active: true },
	{ id: 'loc_gone', stateCode: '19', name: 'Closed shop', active: false },
	{ id: 'loc_far', stateCode: '27', name: 'Far store', active: true },
];
const record = (employeeId: string, day: string, over: Partial<AttendanceDay> = {}): AttendanceDay => ({
	id: `${employeeId}_${day}`,
	employeeId,
	day,
	locationId: 'loc_gariahat',
	status: 'present',
	leaveKey: null,
	inAt: at(day, '10:25'),
	outAt: at(day, '19:38'),
	lateMinutes: 0,
	markedBy: `adm_${employeeId}`,
	changedBy: null,
	reason: null,
	pending: null,
	version: 0,
	...over,
});
const leaveDay = (employeeId: string, day: string, leaveKey: string, over: Partial<AttendanceDay> = {}) =>
	record(employeeId, day, {
		status: 'leave',
		leaveKey,
		inAt: null,
		outAt: null,
		markedBy: null,
		changedBy: 'adm_owner',
		...over,
	});
const CLOSED = CalendarDaySchema.parse({
	id: 'loc_siliguri_2026-10-31',
	locationId: 'loc_siliguri',
	day: '2026-10-31',
	kind: 'closed',
	reason: 'Town bandh',
	paid: true,
	at: '2026-10-30T06:00:00.000Z',
	version: 0,
});
const EXTRA = CalendarDaySchema.parse({
	id: 'loc_gariahat_2026-10-18',
	locationId: 'loc_gariahat',
	day: '2026-10-18',
	kind: 'extra',
	reason: 'Puja rush',
	rules: [{ pay: { kind: 'multiple', times: 2 }, who: 'all', employeeIds: [] }],
	at: '2026-10-01T06:00:00.000Z',
	version: 0,
});
const HOLIDAYS = [
	{ day: '2026-10-02', name: 'Gandhi Jayanti', locationId: null },
	{ day: '2026-12-25', name: 'Christmas Day', locationId: null },
	{ day: '2027-01-01', name: 'New Year’s Day', locationId: null },
	{ day: '2027-01-23', name: 'Netaji’s birthday', locationId: null },
	{ day: '2027-01-26', name: 'Republic Day', locationId: null },
	{ day: '2027-03-04', name: 'Dol Jatra', locationId: null },
];
const run = (month: string, status: PayrollRun['status'], rows: { employeeId: string; netPaise: number }[]) =>
	({ month, status, rows }) as unknown as PayrollRun;

interface Options {
	records?: AttendanceDay[];
	scope?: { worksAt: string[]; maySeeAll?: boolean };
	types?: readonly LeaveType[];
	seasons?: unknown[] | null;
	approvers?: boolean;
	runs?: PayrollRun[];
	locked?: string[];
}

function build(options: Options = {}) {
	const store = new Map((options.records ?? []).map((d) => [d.id, d]));
	const days = {
		get: vi.fn(async (employeeId: string, day: string) => store.get(`${employeeId}_${day}`) ?? null),
		month: vi.fn(async (month: string, f: { employeeIds?: readonly string[] }) =>
			[...store.values()].filter(
				(d) => d.day.startsWith(`${month}-`) && (!f.employeeIds || f.employeeIds.includes(d.employeeId)),
			),
		),
		range: vi.fn(async (employeeId: string, from: string, to: string) =>
			[...store.values()].filter((d) => d.employeeId === employeeId && d.day >= from && d.day <= to),
		),
		pending: vi.fn(async () => []),
		save: vi.fn(async (d: AttendanceDay, expected: number | null) => {
			const saved = { ...d, version: expected === null ? 0 : expected + 1 };
			store.set(d.id, saved);
			return saved;
		}),
	};
	const rules = {
		forMonth: async () => ({
			states: [{ stateCode: '19', leaveTypes: options.types ?? WEST_BENGAL_LEAVE, holidays: HOLIDAYS }],
			shifts: [],
		}),
	};
	const places = [
		{ userId: 'adm_manager', worksAt: ['loc_gariahat'], maySeeAll: false },
		{ userId: 'adm_owner', worksAt: [], maySeeAll: true },
		{ userId: 'adm_other', worksAt: ['loc_siliguri'], maySeeAll: false },
	];
	const locations = {
		adminUserLocations: async () =>
			options.scope ?? { worksAt: ['loc_gariahat', 'loc_siliguri', 'loc_howrah', 'loc_gone'] },
		allAdminUserLocations: async () => places,
		list: async () => LOCATIONS,
	};
	const marked = [CLOSED, EXTRA];
	const calendarStore = {
		month: async (month: string) => marked.filter((c) => c.day.startsWith(`${month}-`)),
	};
	const locked = new Set(options.locked ?? ['2026-10', '2026-11']);
	const monthStore = {
		get: async (month: string) =>
			locked.has(month) ? ({ month, lockedAt: '2026-12-01T06:00:00.000Z' } as Attendance) : null,
	};
	const runs = new Map((options.runs ?? []).map((r) => [r.month, r]));
	const runStore = { get: async (month: string) => runs.get(month) ?? null };
	const audit = { append: vi.fn(async (..._entry: unknown[]) => undefined) };
	const employees = { list: async () => PEOPLE };
	const attendance = new AttendanceDaysService(
		days as never,
		employees as never,
		locations as never,
		rules as never,
		monthStore as never,
		runStore as never,
		inSteps,
		audit as never,
		null,
		calendarStore as never,
	);
	const roles = {
		listAll: async () => [
			{ id: 'role_manager', permissions: ['attendance.index', 'attendance.approve'] },
			{ id: 'role_owner', permissions: ['attendance.approve'] },
			{ id: 'role_staff', permissions: ['attendance.use'] },
		],
	};
	const holders: Record<string, { userId: string }[]> = {
		role_manager: [{ userId: 'adm_manager' }, { userId: 'adm_other' }],
		role_owner: [{ userId: 'adm_owner' }, { userId: 'adm_nowhere' }],
	};
	const assignments = { listActiveForRole: async (roleId: string) => holders[roleId] ?? [] };
	const USERS: Record<string, unknown> = {
		adm_manager: { status: 'active', displayName: 'Subhajit Mondal' },
		adm_other: { status: 'active', displayName: 'Pradip Roy' },
		adm_owner: { status: 'active', displayName: 'Arindam Basu' },
	};
	const users = { findById: async (id: string) => USERS[id] ?? null };
	// Who holds Approve attendance in effect, as `AccessService` answers.
	const access = {
		holdersOf: async () =>
			['role_manager', 'role_owner'].flatMap((roleId) =>
				(holders[roleId] ?? []).map(({ userId }) => ({
					userId,
					administrator: userId === 'adm_nowhere',
					roleLabel: roleId,
				})),
			),
	};
	const insights = { settings: async () => ({ seasons: options.seasons ?? [] }) };
	const service = new AttendanceCalendarsService(
		attendance,
		employees as never,
		days as never,
		monthStore as never,
		runStore as never,
		locations as never,
		options.seasons === null ? null : (insights as never),
		options.approvers === false ? null : (roles as never),
		options.approvers === false ? null : (assignments as never),
		options.approvers === false ? null : (users as never),
		options.approvers === false ? null : (access as never),
	);
	return { service, store, audit, USERS };
}
const manager = { userId: 'adm_manager', permissions: ['attendance.index'] } as never;
/** Sees the calendars and the payroll detail on them. */
const owner = { userId: 'adm_owner', permissions: ['attendance.index', 'payroll.index'] } as never;
const rina = { userId: 'adm_rina', permissions: ['attendance.use'] } as never;
const q = (from: string, to: string, over: Record<string, string> = {}) =>
	AttendanceOverviewQuery.parse({ from, to, ...over });
const range = (from: string, to: string) => PersonCalendarQuery.parse({ from, to });

describe('the months a range touches (K A)', () => {
	it('lists each month once, across a year’s end', () => {
		expect(monthsOf('2026-11-30', '2027-01-04')).toEqual(['2026-11', '2026-12', '2027-01']);
		expect(monthsOf('2026-12-02', '2026-12-02')).toEqual(['2026-12']);
	});
});

describe('the ranges the calendars read (K A)', () => {
	it('takes the locations as a list, and refuses dates backwards or more than a year and its weeks', () => {
		expect(q('2026-10-01', '2026-10-31', { locationIds: 'a,b,' }).locationIds).toEqual(['a', 'b']);
		expect(q('2026-10-01', '2026-10-31').locationIds).toEqual([]);
		expect(AttendanceOverviewQuery.safeParse({ from: '2026-10-02', to: '2026-10-01' }).success).toBe(false);
		expect(AttendanceOverviewQuery.safeParse({ from: '2026-01-01', to: '2027-03-01' }).success).toBe(false);
		expect(PersonCalendarQuery.safeParse({ from: '2026-10-02', to: '2026-10-01' }).success).toBe(false);
		expect(PersonCalendarQuery.safeParse({ from: '2026-01-01', to: '2027-03-01' }).success).toBe(false);
	});
});

describe('a person’s shift as the calendars name it (K A)', () => {
	const shift = { start: '10:30', end: '19:30', fullDayHours: 8, graceMinutes: 10, weeklyOff: [0] };
	it('names the location’s shift they picked, else its first; their own times have no name', () => {
		expect(shiftWords({ shiftKey: 'EVE' }, { shifts: SHIFTS }, shift)).toMatchObject({
			key: 'EVE',
			name: 'Evening shift',
		});
		expect(shiftWords({ shiftKey: 'NONE' }, { shifts: SHIFTS }, shift)).toMatchObject({
			key: 'DAY',
			name: 'Day shift',
		});
		expect(shiftWords({ shiftKey: null }, {}, shift)).toEqual({
			key: null,
			name: '',
			start: '10:30',
			end: '19:30',
			graceMinutes: 10,
		});
		expect(shiftWords({ shift: { ...shift }, shiftKey: 'DAY' }, { shifts: SHIFTS }, shift).name).toBe('');
		expect(shiftWords({}, undefined, shift).key).toBeNull();
	});

	it('comes with each person on the store’s month, with their team', async () => {
		const { service } = build();
		const attendance = (service as unknown as { attendance: AttendanceDaysService }).attendance;
		const grid = await attendance.grid(manager, '2026-12', 'loc_gariahat', NOW);
		expect(grid.people.find((p) => p.employeeId === 'ananya')).toMatchObject({
			shift: { key: 'EVE', name: 'Evening shift', start: '12:00', end: '21:00' },
			department: 'Sales',
		});
	});
});

describe('the organisation calendar (K A)', () => {
	const records = [
		record('rina', '2026-10-01'),
		record('moumita', '2026-10-01', { lateMinutes: 12 }),
		leaveDay('ananya', '2026-10-01', 'CL'),
		record('pradip', '2026-10-01', {
			locationId: 'loc_siliguri',
			status: 'absent',
			inAt: null,
			outAt: null,
			markedBy: null,
			changedBy: 'adm_owner',
		}),
		record('rina', '2026-12-02', {
			status: 'incomplete',
			outAt: null,
			inAt: at('2026-12-02', '10:52'),
			lateMinutes: 12,
		}),
		record('moumita', '2026-12-01', {
			inAt: null,
			outAt: null,
			markedBy: null,
			pending: {
				status: 'present',
				leaveKey: null,
				inAt: null,
				outAt: null,
				reason: 'Missed',
				askedBy: 'adm_moumita',
				askedAt: NOW.toISOString(),
			},
		}),
		record('far', '2026-10-01', { locationId: 'loc_far' }),
	];

	it('counts each day across the stores in charge: who came, late, leave by type, absent and no answer', async () => {
		const { service } = build({
			records,
			runs: [{ ...run('2026-10', 'paid', []), paidOn: '2026-11-07' }, run('2026-11', 'draft', [])],
			seasons: [{ id: 's1', name: { en: 'Puja shopping 2026' }, from: '2026-09-23', to: '2026-10-21' }],
		});
		const view = await service.overview(manager, q('2026-09-28', '2026-12-06'), NOW);
		expect(view.locations.map((l) => l.name)).toEqual(['Gariahat store', 'Siliguri store', 'Howrah warehouse']);
		expect(view.departments).toEqual(['Sales', 'Store managers', 'Warehouse']);
		expect(view.people.map((p) => p.id)).toEqual(['rina', 'moumita', 'ananya', 'pradip', 'gopal']);
		const october = await service.overview(manager, q('2026-10-01', '2026-10-31'), NOW);
		// Gopal joined on 16 Nov; nobody left.
		expect(october.people.map((p) => p.id)).not.toContain('gopal');
		expect(view.today).toBe('2026-12-02');
		expect(view.seasons).toHaveLength(1);
		const day = (d: string) => view.days.find((x) => x.day === d);
		// 1 Oct: 4 expected (Gopal had not joined): Rina on time, Moumita late, Ananya on casual leave, Pradip absent.
		expect(day('2026-10-01')).toMatchObject({
			expected: 4,
			in: 2,
			late: 1,
			absent: 1,
			leave: { CL: 1 },
			unmarked: 0,
		});
		expect(day('2026-10-02')).toMatchObject({ holiday: 'Gandhi Jayanti', expected: 0 });
		expect(day('2026-10-04')).toMatchObject({ off: true, expected: 0 });
		expect(day('2026-10-18')).toMatchObject({
			off: false,
			extraDays: [
				{ locationId: 'loc_gariahat', reason: 'Puja rush', rules: [{ pay: { kind: 'multiple', times: 2 } }] },
			],
		});
		expect(day('2026-10-31')?.closures).toEqual([{ locationId: 'loc_siliguri', reason: 'Town bandh', paid: true }]);
		// 1 Dec: nobody answered; Moumita asked for a change.
		expect(day('2026-12-01')).toMatchObject({ expected: 5, unmarked: 5, asked: 1 });
		// 2 Dec at 11:05: Rina in (late); the day shift's others have no answer; Ananya's evening shift starts later.
		expect(day('2026-12-02')).toMatchObject({ expected: 5, in: 1, late: 1, unmarked: 3 });
		expect(day('2026-12-05')).toMatchObject({ expected: 5, in: 0, unmarked: 0 });
		expect(view.months).toEqual([
			{ month: '2026-09', locked: false, run: null, paidOn: null },
			{ month: '2026-10', locked: true, run: 'paid', paidOn: '2026-11-07' },
			{ month: '2026-11', locked: true, run: 'draft', paidOn: null },
			{ month: '2026-12', locked: false, run: null, paidOn: null },
		]);
		expect(view.leaveTypes.find((t) => t.key === 'ML')?.onRequest).toBe(true);
		expect(view.leaveTypes.find((t) => t.key === 'CL')?.onRequest).toBe(false);
	});

	it('reads only the stores picked, and one team', async () => {
		const { service } = build({ records });
		const view = await service.overview(
			manager,
			q('2026-10-01', '2026-10-01', { locationIds: 'loc_siliguri', department: 'Store managers' }),
			NOW,
		);
		expect(view.locations).toEqual([{ id: 'loc_siliguri', name: 'Siliguri store' }]);
		expect(view.days[0]).toMatchObject({ expected: 1, absent: 1, in: 0 });
		const sales = await service.overview(manager, q('2026-10-01', '2026-10-01', { department: 'Sales' }), NOW);
		expect(sales.days[0]).toMatchObject({ expected: 3 });
	});

	it('refuses a store outside the user’s charge, and reads none when nothing is picked or in charge', async () => {
		const { service } = build({ scope: { worksAt: ['loc_gariahat'] } });
		await expect(
			service.overview(manager, q('2026-10-01', '2026-10-01', { locationIds: 'loc_far' }), NOW),
		).rejects.toSatisfy((e: unknown) => status(e) === 403 && code(e) === 'attendance_not_your_store');
		const none = build({ scope: { worksAt: [] } });
		const empty = await none.service.overview(manager, q('2026-10-01', '2026-10-01'), NOW);
		expect(empty.days[0]).toMatchObject({ off: false, expected: 0 });
		expect(empty.leaveTypes).toEqual([]);
	});

	it('reads every store for those who see all, without seasons when Insights is not there', async () => {
		const { service } = build({
			scope: { worksAt: [], maySeeAll: true },
			seasons: null,
			types: [{ key: 'X', name: 'Odd', paid: 'full', active: true, rules: [] } as never],
		});
		const view = await service.overview(owner, q('2026-10-01', '2026-10-01'), NOW);
		expect(view.locations).toHaveLength(4);
		expect(view.seasons).toEqual([]);
		expect(view.leaveTypes).toEqual([{ key: 'X', name: 'Odd', onRequest: false }]);
	});
});

describe('a person’s calendar (K A)', () => {
	const records = [
		record('rina', '2026-11-02'),
		record('rina', '2026-11-05', { lateMinutes: 31, inAt: at('2026-11-05', '11:11') }),
		record('rina', '2026-11-04', { outAt: at('2026-11-04', '17:50') }),
		record('rina', '2026-11-06', { status: 'half', outAt: at('2026-11-06', '15:05') }),
		leaveDay('rina', '2026-11-12', 'SL'),
		leaveDay('rina', '2026-11-16', 'CL'),
		leaveDay('rina', '2026-12-07', 'CL'),
		record('rina', '2026-12-09', {
			inAt: null,
			outAt: null,
			markedBy: null,
			pending: {
				status: 'half',
				leaveKey: 'CL',
				inAt: null,
				outAt: null,
				reason: 'Wedding',
				askedBy: 'adm_rina',
				askedAt: NOW.toISOString(),
			},
		}),
		record('rina', '2026-12-08', { inAt: null, outAt: null, markedBy: null }),
	];

	it('gives the person, their days and calendar, the past days with no answer, the locked months', async () => {
		const { service } = build({ records });
		const cal = await service.person(manager, 'rina', range('2026-11-30', '2026-12-31'), NOW);
		expect(cal.employee).toMatchObject({
			name: 'rina',
			code: 'ST-rina',
			designation: 'Sales associate',
			locationName: 'Gariahat store',
			shift: { name: 'Day shift', start: '10:30', end: '19:30' },
		});
		expect(cal.days.map((d) => d.day)).toEqual(['2026-12-07', '2026-12-09']);
		expect(cal.holidays).toEqual([{ day: '2026-12-25', name: 'Christmas Day' }]);
		expect(cal.offDays).toContain('2026-12-06');
		expect(cal.unmarkedDays).toEqual(['2026-11-30', '2026-12-01']);
		expect(cal.lockedMonths).toEqual(['2026-11']);
		// Without See payroll: no pay.
		expect(cal.months.every((m) => m.payslip === null)).toBe(true);
		expect(cal.revisions).toEqual([]);
		expect(cal.approvers).toEqual(['Subhajit Mondal']);
		expect(cal.holidaysAhead.map((h) => h.day)).toEqual(['2026-12-25', '2027-01-01', '2027-01-23', '2027-01-26']);
	});

	it('sums each month: came in, late, left early, half days, without pay; and the payslip for See payroll', async () => {
		const { service } = build({
			records,
			runs: [
				run('2026-11', 'posted', [{ employeeId: 'rina', netPaise: 1_281_500 }]),
				run('2026-12', 'draft', []),
			],
		});
		const cal = await service.person(owner, 'rina', range('2026-11-01', '2026-12-31'), NOW);
		expect(cal.months[0]).toMatchObject({
			month: '2026-11',
			present: 3,
			late: 1,
			early: 1,
			half: 1,
			payslip: { status: 'posted', netPaise: 1_281_500 },
		});
		expect(cal.months[1]?.payslip).toBeNull();
		expect(cal.revisions).toEqual([{ from: '2026-07-01', beforeINR: 13800, afterINR: 14500 }]);
		const cl = cal.leave.find((l) => l.key === 'CL');
		// The opening (1 Oct, in this leave year) says 3 taken; then 16 Nov and 7 Dec; half a day waits.
		expect(cl).toMatchObject({ taken: 5, waiting: 0.5 });
		expect(cal.leave.find((l) => l.key === 'SL')?.taken).toBe(1);
		expect(cal.leave.find((l) => l.key === 'EL')?.taken).toBe(0);
		expect(cal.leave.find((l) => l.key === 'LOP')?.left).toBeNull();
		expect(cal.leaveTypes.find((t) => t.key === 'ML')?.onRequest).toBe(true);
	});

	it('is refused for someone unknown or outside the user’s charge', async () => {
		const { service } = build({ scope: { worksAt: ['loc_siliguri'] } });
		await expect(service.person(manager, 'nobody', range('2026-12-01', '2026-12-31'), NOW)).rejects.toSatisfy(
			(e: unknown) => status(e) === 404,
		);
		await expect(service.person(manager, 'rina', range('2026-12-01', '2026-12-31'), NOW)).rejects.toSatisfy(
			(e: unknown) => status(e) === 403,
		);
	});

	it('names who answers: the store’s own, else those who see all; none without the roles', async () => {
		const gopal = await build().service.person(owner, 'gopal', range('2026-12-01', '2026-12-31'), NOW);
		expect(gopal.approvers).toEqual(['Arindam Basu']);
		const quiet = build();
		(quiet.USERS as Record<string, unknown>).adm_owner = { status: 'disabled', displayName: 'Arindam Basu' };
		expect((await quiet.service.person(owner, 'gopal', range('2026-12-01', '2026-12-01'), NOW)).approvers).toEqual(
			[],
		);
		(quiet.USERS as Record<string, unknown>).adm_owner = { status: 'active' };
		expect((await quiet.service.person(owner, 'gopal', range('2026-12-01', '2026-12-01'), NOW)).approvers).toEqual(
			[],
		);
		// An Administrator answers for every location, whatever their own places say.
		(quiet.USERS as Record<string, unknown>).adm_nowhere = { status: 'active', displayName: 'Mitali Dutta' };
		expect((await quiet.service.person(owner, 'gopal', range('2026-12-01', '2026-12-01'), NOW)).approvers).toEqual([
			'Mitali Dutta',
		]);
		Object.assign(quiet.service, { users: null });
		expect((await quiet.service.person(owner, 'gopal', range('2026-12-01', '2026-12-01'), NOW)).approvers).toEqual(
			[],
		);
		const none = build({ approvers: false });
		expect((await none.service.person(owner, 'rina', range('2026-12-01', '2026-12-01'), NOW)).approvers).toEqual(
			[],
		);
	});

	it('greys nothing before joining for a new joiner, and finds fewer holidays ahead near the list’s end', async () => {
		const { service } = build();
		const cal = await service.person(
			owner,
			'gopal',
			range('2026-11-01', '2026-11-30'),
			new Date('2027-01-24T05:00:00Z'),
		);
		expect(cal.unmarkedDays[0]).toBe('2026-11-16');
		expect(cal.holidaysAhead.map((h) => h.day)).toEqual(['2027-01-26', '2027-03-04']);
		expect(cal.employee.locationName).toBe('Howrah warehouse');
	});

	it('gives the location’s closures and extra working days in the range', async () => {
		const { service } = build();
		const pradip = await service.person(owner, 'pradip', range('2026-10-01', '2026-10-31'), NOW);
		expect(pradip.closures).toEqual([{ day: '2026-10-31', reason: 'Town bandh', paid: true }]);
		const rinaOct = await service.person(owner, 'rina', range('2026-10-01', '2026-10-31'), NOW);
		expect(rinaOct.extraDays).toMatchObject([{ day: '2026-10-18', reason: 'Puja rush', rules: [{ who: 'all' }] }]);
	});

	it('lists only the people on the roll in the range for Find a person', async () => {
		const { service } = build();
		(PEOPLE as Employee[]).push(person('gone', { leftOn: '2026-09-30' }));
		try {
			const view = await service.overview(manager, q('2026-10-01', '2026-10-31'), NOW);
			expect(view.people.map((p) => p.id)).not.toContain('gone');
			const before = await service.overview(manager, q('2026-09-01', '2026-09-30'), NOW);
			expect(before.people.map((p) => p.id)).toContain('gone');
		} finally {
			(PEOPLE as Employee[]).pop();
		}
	});

	it('names a location it no longer knows by its id', async () => {
		const { service } = build({ scope: { worksAt: ['loc_x'] } });
		(PEOPLE as Employee[]).push(person('lost', { locationId: 'loc_x' }));
		try {
			const cal = await service.person(manager, 'lost', range('2026-12-01', '2026-12-01'), NOW);
			expect(cal.employee.locationName).toBe('loc_x');
		} finally {
			(PEOPLE as Employee[]).pop();
		}
	});
});

describe('My calendar (K A)', () => {
	it('gives the signed-in person their own, with their payslips', async () => {
		const { service } = build({ runs: [run('2026-11', 'posted', [{ employeeId: 'rina', netPaise: 1_281_500 }])] });
		const cal = await service.mine(rina, range('2026-11-01', '2026-11-30'), NOW);
		expect(cal.employee.id).toBe('rina');
		expect(cal.months[0]?.payslip).toEqual({ status: 'posted', netPaise: 1_281_500 });
		expect(cal.revisions).toHaveLength(1);
		await expect(
			service.mine({ userId: 'adm_x', permissions: [] } as never, range('2026-11-01', '2026-11-30'), NOW),
		).rejects.toSatisfy((e: unknown) => status(e) === 404);
	});

	const change = {
		status: 'present' as const,
		leaveKey: null,
		inAt: at('2026-12-01', '10:20'),
		outAt: at('2026-12-01', '19:40'),
		reason: 'The machine missed me',
	};

	it('asks for a change to a past day, which waits like a manager’s, and is written in the audit trail', async () => {
		const { service, audit, store } = build();
		const asked = await service.askMine(rina, '2026-12-01', change, NOW);
		expect(asked.pending).toMatchObject({
			status: 'present',
			askedBy: 'adm_rina',
			reason: 'The machine missed me',
		});
		expect(asked.version).toBe(0);
		expect(audit.append.mock.calls[0]?.[0]).toMatchObject({
			action: 'attendance.day.ask',
			metadata: { day: '2026-12-01', asked: 'present' },
		});
		await expect(service.askMine(rina, '2026-12-01', change, NOW)).rejects.toSatisfy(
			(e: unknown) => code(e) === 'attendance_already_asked',
		);
		store.set('rina_2026-11-30', record('rina', '2026-11-30', { locationId: 'loc_gariahat', version: 3 }));
		const open = build({ locked: [], records: [record('rina', '2026-11-30', { version: 3 })] });
		expect((await open.service.askMine(rina, '2026-11-30', change, NOW)).version).toBe(4);
	});

	it('refuses today, days to come, days before joining and a locked month', async () => {
		const { service } = build();
		for (const day of ['2026-12-02', '2026-12-03', '2019-03-10'])
			await expect(service.askMine(rina, day, change, NOW)).rejects.toSatisfy(
				(e: unknown) => code(e) === 'attendance_change_not_past',
			);
		await expect(service.askMine(rina, '2026-11-30', change, NOW)).rejects.toSatisfy(
			(e: unknown) => code(e) === 'attendance_locked',
		);
	});

	it('withdraws only what the person asked for, while it waits', async () => {
		const mine = record('rina', '2026-12-01', {
			inAt: null,
			outAt: null,
			markedBy: null,
			version: 1,
			pending: { ...change, askedBy: 'adm_rina', askedAt: NOW.toISOString() },
		});
		const theirs = record('rina', '2026-11-30', {
			pending: { ...change, askedBy: 'adm_manager', askedAt: NOW.toISOString() },
		});
		const { service, audit } = build({ records: [mine, theirs], locked: [] });
		const done = await service.withdrawMine(rina, '2026-12-01', NOW);
		expect(done).toMatchObject({ pending: null, version: 2 });
		expect(audit.append.mock.calls[0]?.[0]).toMatchObject({
			action: 'attendance.day.withdraw',
			metadata: { asked: 'present' },
		});
		for (const day of ['2026-12-01', '2026-11-30', '2026-11-29'])
			await expect(service.withdrawMine(rina, day, NOW)).rejects.toSatisfy(
				(e: unknown) => status(e) === 404 && code(e) === 'attendance_nothing_waiting',
			);
	});
});

describe('the calendars’ routes (K A)', () => {
	const calls = {
		overview: vi.fn(async () => 'org'),
		person: vi.fn(async () => 'person'),
		mine: vi.fn(async () => 'mine'),
		askMine: vi.fn(async () => 'asked'),
		withdrawMine: vi.fn(async () => 'withdrawn'),
	};
	const controller = new AttendanceCalendarsController(calls as never);

	it('hands each read and request to the service', async () => {
		const query = q('2026-10-01', '2026-10-31');
		expect(await controller.overview(query, manager)).toBe('org');
		expect(await controller.person('rina', range('2026-11-01', '2026-11-30'), manager)).toBe('person');
		expect(await controller.mine(range('2026-11-01', '2026-11-30'), rina)).toBe('mine');
		expect(await controller.askMine('2026-12-01', {} as never, rina)).toBe('asked');
		expect(await controller.withdrawMine('2026-12-01', rina)).toBe('withdrawn');
		expect(calls.person).toHaveBeenCalledWith(manager, 'rina', expect.anything());
	});

	it('opens the reads to those in charge and the read-only accountant, and My calendar to the person', () => {
		const reflector = new Reflector();
		const of = (name: keyof AttendanceCalendarsController) =>
			reflector.get(PERMISSIONS_KEY, AttendanceCalendarsController.prototype[name] as never);
		expect(of('overview')).toEqual([['attendance.index', 'attendance.export']]);
		expect(of('person')).toEqual([['attendance.index', 'attendance.export']]);
		expect(of('mine')).toEqual(['attendance.use']);
		expect(of('askMine')).toEqual(['attendance.use']);
		expect(of('withdrawMine')).toEqual(['attendance.use']);
	});
});

export type { CalendarDay };
