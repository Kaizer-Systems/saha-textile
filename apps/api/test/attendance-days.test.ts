import type { Attendance, AttendanceDay, DayChange, Employee } from '@saha-textile/contracts';
import { WEST_BENGAL_LEAVE, daysOfMonth, monthFromDays, type LeaveType } from '@saha-textile/core-domain';
import { describe, expect, it, vi } from 'vitest';

import { PERMISSIONS_KEY } from '../src/auth/session.guard';
import { AttendanceDaysController, AttendanceDaysService } from '../src/payroll/attendance-days';
import { penaltyDay } from '../src/payroll/penalties';
import { inSteps } from './steps';

/**
 * Brief 26 AT1-AT3: marking one's own day at the server's time, asking for leave, a store's month for those in charge
 * of it, changes made at once or asked for, and approvals nobody gives themselves.
 */
const status = (error: unknown) => (error as { status?: number }).status;
const code = (error: unknown) => (error as { response?: { message?: string } }).response?.message;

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
const CL_RULE = (WEST_BENGAL_LEAVE[1] as LeaveType).rules[0] as LeaveType['rules'][number];
/** A compensatory off: whole days, two days' notice, weekly offs counted, and it may go below nothing. */
const CO: LeaveType = {
	key: 'CO',
	name: 'Compensatory off',
	paid: 'full',
	active: true,
	rules: [
		{
			...CL_RULE,
			taking: { halfDays: false, noticeDays: 2, countOffsBetween: true, canGoNegative: true },
		},
	],
};
/** A type whose only rule is for someone else, and one switched off. */
const NOBODY: LeaveType = { ...CO, key: 'NR', rules: [{ ...CL_RULE, when: { designation: 'Nobody' } }] };
const OFF: LeaveType = { ...CO, key: 'OF', active: false };
const PEOPLE = [
	person('priya'),
	person('amit'),
	person('gone', { leftOn: '2026-01-01' }),
	person('far', { locationId: 'loc_far' }),
];

function build(
	options: {
		access?: { worksAt?: string[]; maySeeAll?: boolean } | null;
		saveFails?: Error;
		month?: Attendance;
		run?: { status: string };
		monthSaveFails?: Error;
		audited?: boolean;
		/** Days a location is closed, as the calendar keeps them. */
		closed?: { id: string; day: string }[];
	} = {},
) {
	const store = new Map<string, AttendanceDay>();
	const days = {
		get: vi.fn(async (employeeId: string, day: string) => store.get(`${employeeId}_${day}`) ?? null),
		month: vi.fn(async (_month: string, f: { employeeIds?: readonly string[]; locationId?: string }) =>
			[...store.values()].filter(
				(d) =>
					(!f.employeeIds || f.employeeIds.includes(d.employeeId)) &&
					(!f.locationId || d.locationId === f.locationId),
			),
		),
		range: vi.fn(async (employeeId: string, from: string, to: string) =>
			[...store.values()]
				.filter((d) => d.employeeId === employeeId && d.day >= from && d.day <= to)
				.sort((a, b) => a.day.localeCompare(b.day)),
		),
		pending: vi.fn(async (stores: readonly string[] | null) =>
			[...store.values()].filter((d) => d.pending && (!stores || stores.includes(d.locationId))),
		),
		save: vi.fn(async (d: AttendanceDay, expected: number | null) => {
			if (options.saveFails) throw options.saveFails;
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
					leaveTypes: [...WEST_BENGAL_LEAVE, CO, NOBODY, OFF],
					holidays: [
						{ day: '2026-11-08', name: 'Kali Puja', locationId: null },
						{ day: '2026-12-25', name: 'Christmas', locationId: null },
					],
				},
				{ stateCode: '27' },
			],
			// The far store opens at 11:00 with ten minutes' grace and closes on Tuesdays; the night store runs 22:00-06:00.
			shifts: [
				{
					locationId: 'loc_night',
					start: '22:00',
					end: '06:00',
					fullDayHours: 8,
					graceMinutes: 0,
					weeklyOff: [],
				},
				{
					locationId: 'loc_far',
					start: '11:00',
					end: '20:00',
					fullDayHours: 8,
					graceMinutes: 10,
					weeklyOff: [2],
				},
			],
		}),
	};
	const audit = { append: vi.fn(async () => undefined) };
	const access = options.access === undefined ? { worksAt: ['loc_gariahat'] } : options.access;
	const months = new Map<string, Attendance>(options.month ? [[options.month.month, options.month]] : []);
	const monthStore = {
		get: vi.fn(async (month: string) => months.get(month) ?? null),
		save: vi.fn(async (a: Attendance, expected: number | null) => {
			if (options.monthSaveFails) throw options.monthSaveFails;
			const saved = { ...a, version: expected === null ? 0 : expected + 1 };
			months.set(a.month, saved);
			return saved;
		}),
	};
	const service = new AttendanceDaysService(
		days as never,
		{ list: async () => PEOPLE } as never,
		{
			adminUserLocations: async () => access,
			list: async () => [
				{ id: 'loc_gariahat', stateCode: '19', name: 'Gariahat store', active: true },
				{ id: 'loc_far', stateCode: '27', name: 'Far store', active: true },
				{ id: 'loc_night', stateCode: '19', name: 'Night store', active: false },
				{ id: 'loc_shut', stateCode: '19', name: 'Shut store', active: false },
			],
		} as never,
		rules as never,
		monthStore as never,
		{ get: async () => options.run ?? null } as never,
		inSteps,
		...(options.audited ? [audit as never] : []),
		...(options.closed
			? [
					null,
					null,
					{
						month: async (month: string) => options.closed?.filter((c) => c.day.startsWith(month)) ?? [],
					} as never,
				]
			: []),
	);
	const over = service.change.bind(service);
	/** A day changed from a grid that has just been read: the change names the version the day has now. */
	const change = async (
		who: Parameters<typeof over>[0],
		id: string,
		day: string,
		sent: DayChange & { version?: number | null },
		now?: Date,
	) => over(who, id, day, { version: (await days.get(id, day))?.version ?? null, ...sent }, now);
	return { service: Object.assign(service, { change }), days, store, months, monthStore, audit };
}
const staff = (id: string) => ({ userId: `adm_${id}`, permissions: ['attendance.use'] }) as never;
const manager = { userId: 'adm_manager', permissions: ['attendance.index'] } as never;
const accountant = {
	userId: 'adm_accountant',
	permissions: ['attendance.index', 'attendance.edit', 'attendance.approve'],
} as never;
const at = (ist: string) => new Date(Date.parse(`2026-11-25T${ist}:00+05:30`));

describe('marking one’s own day (AT1)', () => {
	it('marks in once at the server’s time, late minutes kept, then out with the day’s status', async () => {
		const { service } = build();
		const day = await service.markIn(staff('priya'), at('10:02'));
		expect(day).toMatchObject({
			id: 'priya_2026-11-25',
			status: 'incomplete',
			lateMinutes: 2,
			markedBy: 'adm_priya',
		});
		await expect(service.markIn(staff('priya'), at('10:05'))).rejects.toSatisfy(
			(e) => code(e) === 'attendance_already_in',
		);
		expect(await service.markOut(staff('priya'), at('19:00'))).toMatchObject({ status: 'present', version: 1 });
		expect(await service.mine(staff('priya'), '2026-11')).toHaveLength(1);
	});

	it('refuses marking out before in, and a login with no current employee', async () => {
		const { service } = build();
		await expect(service.markOut(staff('amit'), at('19:00'))).rejects.toSatisfy(
			(e) => code(e) === 'attendance_not_in',
		);
		await expect(service.markIn(staff('gone'))).rejects.toSatisfy((e) => status(e) === 404);
		await expect(service.markIn(undefined)).rejects.toSatisfy((e) => status(e) === 404);
	});

	it('marks in on a day a manager already set, over its version', async () => {
		const { service } = build();
		await service.change(accountant, 'amit', '2026-11-25', {
			status: 'absent',
			leaveKey: null,
			inAt: null,
			outAt: null,
			reason: 'set early',
		});
		expect(await service.markIn(staff('amit'), at('09:50'))).toMatchObject({ lateMinutes: 0, version: 1 });
	});

	it('asks for leave day by day, each waiting for approval, a half day for one day', async () => {
		const { service } = build();
		const asked = await service.askLeave(
			staff('priya'),
			{ leaveKey: 'CL', from: '2026-12-03', to: '2026-12-04', half: false, reason: '' },
			at('09:00'),
		);
		expect(asked.map((d) => [d.day, d.pending?.status, d.pending?.reason])).toEqual([
			['2026-12-03', 'leave', 'Leave asked for'],
			['2026-12-04', 'leave', 'Leave asked for'],
		]);
		const half = await service.askLeave(staff('priya'), {
			leaveKey: 'SL',
			from: '2026-12-03',
			to: '2026-12-03',
			half: true,
			reason: 'Doctor',
		});
		expect(half[0]).toMatchObject({ version: 1, pending: { status: 'half', leaveKey: 'SL', reason: 'Doctor' } });
		// The second answer: the request's days as they are now.
		const days = await service.requested(asked);
		expect(days.map((d) => [d.day, d.pending?.leaveKey])).toEqual([
			['2026-12-03', 'SL'],
			['2026-12-04', 'CL'],
		]);
		await expect(service.requested([{ id: 'priya_2026-12-30' }])).rejects.toMatchObject({ status: 404 });
	});
});

describe('a store’s month and changes to it (AT2, AT3)', () => {
	it('counts each person’s month, leave paid as its type says, late marks, for a store in the user’s charge', async () => {
		const { service } = build();
		await service.markIn(staff('priya'), at('10:10'));
		await service.markOut(staff('priya'), at('19:00'));
		const change = (day: string, leaveKey: string) =>
			service.change(accountant, 'amit', day, {
				status: 'leave',
				leaveKey,
				inAt: null,
				outAt: null,
				reason: 'Unwell',
			});
		await change('2026-11-10', 'SL');
		await change('2026-11-11', 'XX');
		const grid = await service.grid(manager, '2026-11', 'loc_gariahat');
		// Five Sundays paid (the 8th a holiday too), the days nobody marked counted absent; whoever left is not shown.
		expect(
			grid.people.map((p) => [p.employeeId, p.paidDays, p.leaveByType, p.withoutPay, p.lateMarks, p.unmarked]),
		).toEqual([
			['priya', 6, {}, 24, 1, 24],
			['amit', 5.5, { SL: 1, XX: 1 }, 24.5, 0, 23],
		]);
		expect(grid.offDays).toEqual(['2026-11-01', '2026-11-08', '2026-11-15', '2026-11-22', '2026-11-29']);
		expect(grid.holidays).toEqual([{ day: '2026-11-08', name: 'Kali Puja' }]);
		expect(grid.leaveTypes.map((t) => t.key)).toEqual(['EL', 'CL', 'SL', 'ML', 'LOP', 'CO', 'NR']);
		expect(grid.lockedAt).toBeNull();
		await expect(service.grid(manager, '2026-11', 'loc_far')).rejects.toSatisfy((e) => status(e) === 403);
		await expect(service.grid(undefined, '2026-11', 'loc_gariahat')).rejects.toSatisfy((e) => status(e) === 403);
	});

	it('changes a day at once for an accountant, as a request for a manager, and refuses an unknown person', async () => {
		const { service } = build({ access: { maySeeAll: true } });
		const direct = await service.change(accountant, 'amit', '2026-11-07', {
			status: 'present',
			leaveKey: null,
			inAt: null,
			outAt: null,
			reason: 'CCTV checked',
		});
		expect(direct).toMatchObject({ status: 'present', changedBy: 'adm_accountant', pending: null });
		const asked = await service.change(
			manager,
			'amit',
			'2026-11-08',
			{
				status: 'present',
				leaveKey: null,
				inAt: null,
				outAt: null,
				reason: 'Forgot to mark out',
			},
			at('18:40'),
		);
		expect(asked).toMatchObject({ status: 'absent', pending: { status: 'present', askedBy: 'adm_manager' } });
		await expect(
			service.change(undefined, 'far', '2026-11-08', {
				status: 'present',
				leaveKey: null,
				inAt: null,
				outAt: null,
				reason: 'no one',
			}),
		).rejects.toSatisfy((e) => status(e) === 403);
		await expect(
			service.change(accountant, 'nobody', '2026-11-08', {
				status: 'present',
				leaveKey: null,
				inAt: null,
				outAt: null,
				reason: 'x x x',
			}),
		).rejects.toSatisfy((e) => status(e) === 404);
	});

	it('lists what waits, approves or turns it down, never by the one who asked', async () => {
		const { service } = build({ access: { worksAt: ['loc_gariahat'] } });
		const change = {
			status: 'present' as const,
			leaveKey: null,
			inAt: null,
			outAt: null,
			reason: 'Forgot to mark out',
		};
		await service.change(manager, 'amit', '2026-11-08', change);
		await service.change(manager, 'priya', '2026-11-09', change);
		expect((await service.pending(accountant)).map((d) => d.id)).toEqual(['amit_2026-11-08', 'priya_2026-11-09']);
		await expect(service.decide(manager, 'amit', '2026-11-08', true)).rejects.toSatisfy((e) => status(e) === 403);
		expect(await service.decide(accountant, 'amit', '2026-11-08', true)).toMatchObject({
			status: 'present',
			reason: 'Forgot to mark out',
			changedBy: 'adm_accountant',
			pending: null,
		});
		expect(await service.decide(accountant, 'priya', '2026-11-09', false)).toMatchObject({
			status: 'absent',
			pending: null,
		});
		await expect(service.decide(accountant, 'priya', '2026-11-09', true)).rejects.toSatisfy(
			(e) => status(e) === 404,
		);
		await expect(service.decide(undefined, 'amit', '2026-11-30', true)).rejects.toSatisfy((e) => status(e) === 404);
	});
});

describe('one’s own days, for somebody who may change other people’s', () => {
	const rights = ['attendance.index', 'attendance.edit', 'attendance.approve'];
	const priya = { userId: 'adm_priya', permissions: rights } as never;
	const administrator = { userId: 'adm_priya', permissions: rights, administrator: true } as never;
	const change = { status: 'present' as const, leaveKey: null, inAt: null, outAt: null, reason: 'Forgot to mark' };
	const day = '2026-11-09';

	it('a change is asked for and answered by somebody else, whoever asked for it', async () => {
		const { service } = build();
		expect(await service.change(priya, 'priya', day, change)).toMatchObject({
			status: 'absent',
			changedBy: null,
			pending: { status: 'present', askedBy: 'adm_priya' },
		});
		await expect(service.decide(priya, 'priya', day, true)).rejects.toSatisfy(
			(e) => status(e) === 403 && code(e) === 'attendance_own_request',
		);
		// Asked for by the manager: still not the person's own to answer, yes or no.
		await service.change(manager, 'priya', day, change);
		for (const yes of [true, false])
			await expect(service.decide(priya, 'priya', day, yes)).rejects.toSatisfy(
				(e) => status(e) === 403 && code(e) === 'attendance_own_record',
			);
		expect(await service.decide(accountant, 'priya', day, true)).toMatchObject({
			status: 'present',
			pending: null,
		});
		// Everyone else's day changes at once, as before.
		expect(await service.change(priya, 'amit', day, change)).toMatchObject({ status: 'present', pending: null });
	});

	it('takes no change to them once the month is locked', async () => {
		const month = { month: '2026-11', daysInMonth: 30, rows: [], lockedAt: '2026-12-01T06:00:00.000Z' };
		const { service, days } = build({ month: month as unknown as Attendance, run: { status: 'draft' } });
		await expect(service.change(priya, 'priya', day, change)).rejects.toSatisfy(
			(e) => status(e) === 400 && code(e) === 'attendance_locked',
		);
		expect(days.save).not.toHaveBeenCalled();
		expect(await service.change(priya, 'amit', day, change)).toMatchObject({ status: 'present' });
	});

	it('an Administrator’s own change applies at once, and the month marks whose row is the reader’s', async () => {
		const { service } = build();
		expect(await service.change(administrator, 'priya', day, change)).toMatchObject({
			status: 'present',
			changedBy: 'adm_priya',
			pending: null,
		});
		const own = async (who: never) =>
			(await service.grid(who, '2026-11', 'loc_gariahat', at('12:00'))).people.map((p) => [p.employeeId, p.own]);
		expect(await own(priya)).toEqual([
			['priya', true],
			['amit', false],
		]);
		expect(await own(administrator)).toEqual([
			['priya', false],
			['amit', false],
		]);
	});
});

describe('a user with no stores, and a day changed twice', () => {
	it('refuses a store month to a login with no stores set, and changes an existing day over its version', async () => {
		const none = build({ access: null }).service;
		await expect(none.grid(manager, '2026-11', 'loc_gariahat')).rejects.toSatisfy((e) => status(e) === 403);
		const { service } = build();
		const change = { status: 'present' as const, leaveKey: null, inAt: null, outAt: null, reason: 'First check' };
		await service.change(accountant, 'amit', '2026-11-12', change);
		expect(await service.change(accountant, 'amit', '2026-11-12', { ...change, status: 'half' })).toMatchObject({
			status: 'half',
			version: 1,
		});
	});
});

describe('saving over another’s change', () => {
	it('refuses a change made from the grid as it was read before, and keeps the day', async () => {
		const { service, days, store } = build();
		const change = { status: 'present' as const, leaveKey: null, inAt: null, outAt: null, reason: 'First check' };
		const stale = (version: number | null) =>
			service.change(accountant, 'amit', '2026-11-12', { ...change, status: 'absent', version });
		const refused = (e: unknown) => status(e) === 409 && code(e) === 'attendance_day_changed';
		await expect(stale(0)).rejects.toSatisfy(refused);
		await service.change(accountant, 'amit', '2026-11-12', change);
		const kept = [...store.values()];
		await expect(stale(null)).rejects.toSatisfy(refused);
		expect([[...store.values()], days.save.mock.calls.length]).toEqual([kept, 1]);
		expect(kept[0]).not.toHaveProperty('pending.version');
	});

	it('answers 409 for a day changed meanwhile, and passes any other failure on', async () => {
		const conflict = build({ saveFails: new Error('attendance_day_changed') }).service;
		await expect(conflict.markIn(staff('priya'))).rejects.toSatisfy((e) => status(e) === 409);
		const broken = build({ saveFails: new Error('disk full') }).service;
		await expect(broken.markIn(staff('priya'))).rejects.toThrow('disk full');
	});
});

describe('the attendance routes', () => {
	it('hand each request to the service with the signed-in person', async () => {
		const service = {
			markIn: vi.fn(),
			markOut: vi.fn(),
			mine: vi.fn(),
			askLeave: vi.fn(),
			grid: vi.fn(),
			change: vi.fn(),
			pending: vi.fn(),
			decide: vi.fn(),
			lock: vi.fn(),
			summary: vi.fn(),
			stores: vi.fn(),
		};
		const c = new AttendanceDaysController(service as never);
		const p = { employeeId: 'amit', day: '2026-11-08' };
		c.markIn(manager);
		c.markOut(manager);
		c.mine('2026-11', manager);
		c.askLeave({ leaveKey: 'CL' } as never, manager);
		c.grid({ month: '2026-11', locationId: 'loc_gariahat' }, manager);
		c.change(p, { status: 'present' } as never, manager);
		c.pending(manager);
		c.approve(p, manager);
		c.reject(p, manager);
		c.lock('2026-11', manager);
		c.summary(manager);
		c.stores(manager);
		expect(service.stores).toHaveBeenCalledWith(manager);
		expect(service.summary).toHaveBeenCalledWith(manager);
		expect(service.lock).toHaveBeenCalledWith(manager, '2026-11');
		expect(service.markIn).toHaveBeenCalledWith(manager);
		expect(service.grid).toHaveBeenCalledWith(manager, '2026-11', 'loc_gariahat');
		expect(service.decide.mock.calls).toEqual([
			[manager, 'amit', '2026-11-08', true],
			[manager, 'amit', '2026-11-08', false],
		]);
	});

	it('lets the month and the store list be read read-only, and keeps every change with the store’s managers (AC A)', () => {
		const need = (m: 'grid' | 'stores' | 'change' | 'leaveFor' | 'personLeave' | 'lock') =>
			Reflect.getMetadata(PERMISSIONS_KEY, AttendanceDaysController.prototype[m]);
		expect([need('grid'), need('stores')]).toEqual([
			[['attendance.index', 'attendance.export']],
			[['attendance.index', 'attendance.export']],
		]);
		expect([need('change'), need('leaveFor'), need('personLeave'), need('lock')]).toEqual([
			['attendance.index'],
			['attendance.index'],
			['attendance.index'],
			['attendance.edit'],
		]);
	});
});

const NOV = (over: Partial<Attendance> = {}): Attendance => ({
	month: '2026-11',
	daysInMonth: 30,
	rows: [{ employeeId: 'priya', paidDays: 30, leaveTaken: 0, note: '' }],
	lockedAt: '2026-12-01T05:00:00.000Z',
	lockedBy: 'adm_accountant',
	version: 2,
	...over,
});
const present = { status: 'present' as const, leaveKey: null, inAt: null, outAt: null, reason: 'CCTV checked' };

describe('a store’s own shift', () => {
	it('marks late against the store’s start and grace', async () => {
		const { service } = build();
		const far = { userId: 'adm_far', permissions: ['attendance.use'] } as never;
		expect(await service.markIn(far, at('11:15'))).toMatchObject({ lateMinutes: 5 });
		// Eight hours from 11:15 is a full day by the far store's shift.
		expect(await service.markOut(far, at('19:20'))).toMatchObject({ status: 'present' });
	});

	it('reads a store whose location is unknown as having no State: no holidays, every leave unpaid', async () => {
		const { service } = build({ access: { maySeeAll: true } });
		PEOPLE.push(person('lost', { locationId: 'loc_lost' }));
		try {
			await service.change(accountant, 'lost', '2026-11-10', { ...present, status: 'leave', leaveKey: 'CL' });
			const grid = await service.grid(accountant, '2026-11', 'loc_lost');
			expect(grid.holidays).toEqual([]);
			expect(grid.people[0]).toMatchObject({ leaveByType: { CL: 1 }, paidDays: 5 });
		} finally {
			PEOPLE.pop();
		}
	});
});

/** Brief 26 N8: every open day answered before a lock: the days nobody marked set absent, one click a day. */
async function answerRest(service: AttendanceDaysService, month = '2026-11'): Promise<void> {
	for (const loc of ['loc_gariahat', 'loc_far', 'loc_night'])
		for (const d of daysOfMonth(month))
			await service.markEveryone(accountant, loc, d, { status: 'absent', reason: 'Not worked' });
}

describe('the payroll sheet’s start from the leave record (F-20)', () => {
	it('gives each person on the roll their days employed, leave without pay off, paid leave as leave, a day nobody marked worked', async () => {
		const { service } = build({ access: { maySeeAll: true } });
		PEOPLE.push(person('left', { leftOn: '2026-11-15' }), person('joined', { joinedOn: '2026-11-23' }));
		try {
			await service.change(accountant, 'amit', '2026-11-10', { ...present, status: 'leave', leaveKey: 'SL' });
			await service.change(accountant, 'amit', '2026-11-11', { ...present, status: 'leave', leaveKey: 'CL' });
			await service.change(accountant, 'priya', '2026-11-12', { ...present, status: 'leave', leaveKey: 'LOP' });
			// A change still waiting for approval is not the leave record yet.
			await service.change(manager, 'left', '2026-11-03', { ...present, status: 'absent' });
			expect(await service.fromLeaveRecord('2026-11')).toEqual([
				// Leave without pay is not paid; it is leave all the same.
				{ employeeId: 'priya', paidDays: 29, leaveTaken: 1, note: 'LOP 1' },
				// Sick leave at half pay, casual leave in full.
				{ employeeId: 'amit', paidDays: 29.5, leaveTaken: 2, note: 'SL 1 · CL 1' },
				// The far store's Tuesdays off are paid days off.
				{ employeeId: 'far', paidDays: 30, leaveTaken: 0, note: '' },
				// Left on the 15th: fifteen days; joined on the 23rd: eight.
				{ employeeId: 'left', paidDays: 15, leaveTaken: 0, note: '' },
				{ employeeId: 'joined', paidDays: 8, leaveTaken: 0, note: '' },
			]);
		} finally {
			PEOPLE.splice(-2, 2);
		}
	});
});

describe('locking the month from the days (AT2)', () => {
	it('refuses a month with a day nobody answered (N8)', async () => {
		const { service } = build({ access: { maySeeAll: true } });
		await expect(service.lock(accountant, '2026-11')).rejects.toSatisfy(
			(e) => code(e) === 'attendance_days_unmarked',
		);
	});

	it('counts everyone on the roll, leave by type in the note, for the payroll run', async () => {
		const { service, months } = build({ access: { maySeeAll: true } });
		await service.markIn(staff('priya'), at('10:00'));
		await service.markOut(staff('priya'), at('19:00'));
		await service.change(accountant, 'amit', '2026-11-10', { ...present, status: 'leave', leaveKey: 'SL' });
		await service.change(accountant, 'amit', '2026-11-11', { ...present, status: 'leave', leaveKey: 'CL' });
		// A request turned down leaves a record nobody set: the day falls back to the calendar.
		await service.change(manager, 'amit', '2026-11-12', present);
		await service.decide(accountant, 'amit', '2026-11-12', false);
		await answerRest(service);
		const locked = await service.lock(accountant, '2026-11', new Date('2026-12-01T05:00:00Z'));
		expect(locked).toMatchObject({ daysInMonth: 30, lockedBy: 'adm_accountant', version: 0 });
		expect(locked.rows).toEqual([
			{ employeeId: 'priya', paidDays: 6, leaveTaken: 0, note: '' },
			{ employeeId: 'amit', paidDays: 6.5, leaveTaken: 2, note: 'SL 1 · CL 1' },
			// The far store closes on Tuesdays and has no holidays.
			{ employeeId: 'far', paidDays: 4, leaveTaken: 0, note: '' },
		]);
		expect(months.get('2026-11')?.lockedAt).toBe('2026-12-01T05:00:00.000Z');
		expect((await service.grid(accountant, '2026-11', 'loc_gariahat')).lockedAt).toBe('2026-12-01T05:00:00.000Z');
		await expect(service.lock(accountant, '2026-11')).rejects.toSatisfy((e) => code(e) === 'attendance_locked');
	});

	it('locks over a month saved by hand, and refuses while a change waits or a day is incomplete', async () => {
		const open = NOV({ lockedAt: null, lockedBy: null });
		const waiting = build({ month: open });
		await waiting.service.change(manager, 'amit', '2026-11-12', present);
		await expect(waiting.service.lock(accountant, '2026-11')).rejects.toSatisfy(
			(e) => code(e) === 'attendance_requests_waiting',
		);
		const half = build({ month: open });
		await half.service.markIn(staff('priya'), at('10:00'));
		await expect(half.service.lock(accountant, '2026-11')).rejects.toSatisfy(
			(e) => code(e) === 'attendance_days_incomplete',
		);
		const ok = build({ month: open, access: { maySeeAll: true } });
		await answerRest(ok.service);
		expect(await ok.service.lock(undefined, '2026-11')).toMatchObject({ version: 3, lockedBy: null });
	});

	it('answers 409 when the month was saved meanwhile, and passes any other failure on', async () => {
		const conflict = build({
			monthSaveFails: new Error('attendance_changed'),
			access: { maySeeAll: true },
		}).service;
		await answerRest(conflict);
		await expect(conflict.lock(accountant, '2026-11')).rejects.toSatisfy((e) => status(e) === 409);
		const broken = build({ monthSaveFails: new Error('disk full'), access: { maySeeAll: true } }).service;
		await answerRest(broken);
		await expect(broken.lock(accountant, '2026-11')).rejects.toThrow('disk full');
	});
});

describe('a month locked between the reading and the saving', () => {
	/** Open until the step that saves has the month's turn: whoever had it before has locked the month. */
	const locksMeanwhile = (made: ReturnType<typeof build>) => {
		const takeTurns = async () => void made.monthStore.get.mockResolvedValue(NOV());
		Reflect.set(made.service, 'turns', { takeTurns });
		return made;
	};
	const leave = { leaveKey: 'CL', from: '2026-11-26', to: '2026-11-26', half: false, reason: '' };
	const saves: [string, (service: AttendanceDaysService) => Promise<unknown>][] = [
		['a mark in', (service) => service.markIn(staff('priya'), at('10:00'))],
		['leave asked for', (service) => service.askLeave(staff('priya'), leave, at('09:00'))],
		['leave given for somebody', (service) => service.leaveForOther(accountant, 'amit', leave, at('09:00'))],
		['a second lock', (service) => service.lock(accountant, '2026-11', new Date('2026-12-01T05:00:00Z'))],
	];
	it.each(saves)('refuses %s', async (_what, save) => {
		const { service, days, monthStore } = locksMeanwhile(build({ access: { maySeeAll: true } }));
		await expect(save(service)).rejects.toSatisfy((e) => code(e) === 'attendance_locked');
		expect(days.save).not.toHaveBeenCalled();
		expect(monthStore.save).not.toHaveBeenCalled();
	});

	it('refuses a mark out', async () => {
		const made = build();
		const { service, days } = made;
		await service.markIn(staff('priya'), at('10:00'));
		locksMeanwhile(made);
		await expect(service.markOut(staff('priya'), at('19:00'))).rejects.toSatisfy(
			(e) => code(e) === 'attendance_locked',
		);
		expect(days.save).toHaveBeenCalledOnce();
	});
});

describe('a locked month (AT-D2)', () => {
	it('takes no marks and no leave asked for', async () => {
		const { service } = build({ month: NOV() });
		await expect(service.markIn(staff('priya'), at('10:00'))).rejects.toSatisfy(
			(e) => code(e) === 'attendance_locked',
		);
		await expect(service.markOut(staff('priya'), at('19:00'))).rejects.toSatisfy(
			(e) => code(e) === 'attendance_locked',
		);
		const ask = { leaveKey: 'CL', half: false, reason: '' };
		await expect(
			service.askLeave(staff('priya'), { ...ask, from: '2026-11-30', to: '2026-12-01' }),
		).rejects.toSatisfy((e) => code(e) === 'attendance_locked');
		await expect(
			service.askLeave(staff('priya'), { ...ask, from: '2026-10-31', to: '2026-11-01' }),
		).rejects.toSatisfy((e) => code(e) === 'attendance_locked');
	});

	it('changes only by someone who may edit, while the run is a draft, counting the person again', async () => {
		const { service, months } = build({ month: NOV(), run: { status: 'draft' } });
		await expect(service.change(manager, 'priya', '2026-11-10', present)).rejects.toSatisfy(
			(e) => code(e) === 'attendance_locked',
		);
		await service.change(accountant, 'priya', '2026-11-10', present);
		expect(months.get('2026-11')?.rows).toEqual([{ employeeId: 'priya', paidDays: 6, leaveTaken: 0, note: '' }]);
		await service.change(accountant, 'amit', '2026-11-10', { ...present, status: 'leave', leaveKey: 'CL' });
		await service.change(accountant, 'priya', '2026-11-11', present);
		expect(months.get('2026-11')?.rows.map((r) => [r.employeeId, r.paidDays, r.note])).toEqual([
			['priya', 7, ''],
			['amit', 6, 'CL 1'],
		]);
		const posted = build({ month: NOV(), run: { status: 'posted' } });
		await expect(posted.service.change(accountant, 'priya', '2026-11-10', present)).rejects.toSatisfy(
			(e) => code(e) === 'attendance_run_not_draft',
		);
		const noRun = build({ month: NOV() });
		expect(await noRun.service.change(accountant, 'priya', '2026-11-10', present)).toMatchObject({
			status: 'present',
		});
	});

	it('approves a waiting change only by someone who may edit, counting again; a refusal or a gone person counts nothing', async () => {
		const { service, store, months, monthStore } = build({ month: NOV({ lockedAt: null }) });
		await service.change(manager, 'priya', '2026-11-10', present);
		await service.change(manager, 'amit', '2026-11-11', present);
		months.set('2026-11', NOV());
		const approver = { userId: 'adm_approver', permissions: ['attendance.approve'] } as never;
		await expect(service.decide(approver, 'priya', '2026-11-10', true)).rejects.toSatisfy(
			(e) => code(e) === 'attendance_locked',
		);
		await service.decide(accountant, 'priya', '2026-11-10', true);
		expect(monthStore.save).toHaveBeenCalledTimes(1);
		await service.decide(accountant, 'amit', '2026-11-11', false);
		expect(monthStore.save).toHaveBeenCalledTimes(1);
		store.set('ghost_2026-11-12', {
			...(store.get('priya_2026-11-10') as AttendanceDay),
			id: 'ghost_2026-11-12',
			employeeId: 'ghost',
			day: '2026-11-12',
			pending: { ...present, askedBy: 'adm_manager', askedAt: '2026-11-12T10:00:00.000Z' },
		});
		expect(await service.decide(accountant, 'ghost', '2026-11-12', true)).toMatchObject({ pending: null });
		expect(monthStore.save).toHaveBeenCalledTimes(1);
	});

	it('counts a day as set when only its marker is kept', async () => {
		const { service, store } = build({ access: { maySeeAll: true } });
		store.set('priya_2026-11-03', {
			...(await service.change(accountant, 'priya', '2026-11-02', present)),
			id: 'priya_2026-11-03',
			day: '2026-11-03',
			changedBy: null,
			markedBy: 'adm_priya',
		});
		const grid = await service.grid(accountant, '2026-11', 'loc_gariahat');
		expect(grid.people[0]?.days.map((d) => d.day)).toEqual(['2026-11-02', '2026-11-03']);
	});
});

describe('My attendance and asking for leave (AT1)', () => {
	const leave = (over: Partial<{ leaveKey: string; from: string; to: string; half: boolean }> = {}) => ({
		leaveKey: 'CL',
		from: '2026-12-01',
		to: '2026-12-01',
		half: false,
		reason: '',
		...over,
	});

	it('shows today, the month so far and each type’s leave left by its rules', async () => {
		const { service } = build();
		await service.change(accountant, 'priya', '2026-11-02', present);
		await service.change(accountant, 'priya', '2026-11-03', { ...present, status: 'present', leaveKey: 'CL' });
		await service.change(accountant, 'priya', '2026-11-10', { ...present, status: 'leave', leaveKey: 'CL' });
		await service.change(accountant, 'priya', '2026-11-11', { ...present, status: 'half', leaveKey: 'SL' });
		await service.change(accountant, 'priya', '2026-11-12', { ...present, status: 'leave', leaveKey: 'CL' });
		await service.markIn(staff('priya'), at('10:02'));
		const me = await service.summary(staff('priya'), at('12:00'));
		expect(me).toMatchObject({
			name: 'priya',
			locationName: 'Gariahat store',
			today: '2026-11-25',
			shift: { start: '10:00', end: '19:00' },
			day: { status: 'incomplete', lateMinutes: 2 },
			present: 2.5,
			leaveByType: { CL: 2, SL: 0.5 },
		});
		// EL, one day for every 20 worked: 15.5 carried from 2025 (313 days by the calendar, no day marked then) and
		// 13 this year: 261 days by the calendar up to 1 Nov, the day before the first day marked, and 2.5 days marked
		// since (two present, one half), 263.5 in all. CL: 10 less 2; SL: 3.5 + 14 carried, 14 less a half.
		expect(Object.fromEntries(me.leave.map((l) => [l.key, l.left]))).toEqual({
			EL: 28.5,
			CL: 8,
			SL: 31,
			ML: null,
			LOP: null,
			CO: 10,
		});
		expect(me.leave.find((l) => l.key === 'CO')).toMatchObject({ halfDays: false, noticeDays: 2 });
	});

	it('starts a type from the leave the person had when added', async () => {
		const { service } = build();
		const opening = { asOf: '2026-10-01', carried: 5, credited: 14, creditedWorkedOut: 14, taken: 2 };
		PEOPLE.push(
			person('opened', {
				openingLeave: [
					{ typeKey: 'CL', ...opening, carried: null },
					{ typeKey: 'SL', ...opening },
				],
			}),
		);
		try {
			const me = await service.summary(staff('opened'), at('12:00'));
			expect(me.leave.find((l) => l.key === 'SL')?.left).toBe(17);
		} finally {
			PEOPLE.pop();
		}
	});

	it('names the store by its id when the store is unknown, and starts the month empty', async () => {
		const { service } = build({ access: { maySeeAll: true } });
		PEOPLE.push(person('lost', { locationId: 'loc_lost' }));
		try {
			expect(await service.summary(staff('lost'), at('12:00'))).toMatchObject({
				locationName: 'loc_lost',
				day: null,
				present: 0,
				leave: [],
			});
		} finally {
			PEOPLE.pop();
		}
	});

	it('refuses a type not in force, half days or short notice where the rules forbid them, and days with none to take', async () => {
		const { service } = build();
		const ask = (over: Parameters<typeof leave>[0]) => service.askLeave(staff('priya'), leave(over), at('09:00'));
		for (const key of ['XX', 'NR', 'OF'])
			await expect(ask({ leaveKey: key })).rejects.toSatisfy((e) => code(e) === 'leave_type_unknown');
		await expect(ask({ leaveKey: 'CO', half: true })).rejects.toSatisfy((e) => code(e) === 'leave_no_half_days');
		await expect(ask({ leaveKey: 'CO', from: '2026-11-26', to: '2026-11-26' })).rejects.toSatisfy(
			(e) => code(e) === 'leave_notice',
		);
		// A Sunday alone, for a type that does not count weekly offs.
		await expect(ask({ from: '2026-11-29', to: '2026-11-29' })).rejects.toSatisfy(
			(e) => code(e) === 'leave_no_working_days',
		);
	});

	it('leaves out weekly offs and holidays unless the type counts them, across months', async () => {
		const { service } = build();
		const days = async (over: Parameters<typeof leave>[0]) =>
			(await service.askLeave(staff('priya'), leave(over), at('09:00'))).map((d) => d.day);
		expect(await days({ from: '2026-11-28', to: '2026-12-01' })).toEqual([
			'2026-11-28',
			'2026-11-30',
			'2026-12-01',
		]);
		expect(await days({ from: '2026-12-24', to: '2026-12-26' })).toEqual(['2026-12-24', '2026-12-26']);
		expect(await days({ leaveKey: 'CO', from: '2026-12-05', to: '2026-12-06' })).toEqual([
			'2026-12-05',
			'2026-12-06',
		]);
	});

	it('refuses more than is left, counting leave already waiting; unpaid leave and a type that may go below nothing have no limit', async () => {
		const { service } = build();
		const ask = (over: Parameters<typeof leave>[0]) => service.askLeave(staff('priya'), leave(over), at('09:00'));
		// December 1-12 holds eleven working days; casual leave has ten.
		await expect(ask({ to: '2026-12-12' })).rejects.toSatisfy((e) => code(e) === 'leave_not_enough');
		await ask({ from: '2026-12-01', to: '2026-12-05' });
		await expect(ask({ from: '2026-12-07', to: '2026-12-12' })).rejects.toSatisfy(
			(e) => code(e) === 'leave_not_enough',
		);
		expect(await ask({ from: '2026-12-07', to: '2026-12-11' })).toHaveLength(5);
		expect(await ask({ leaveKey: 'LOP', from: '2027-01-04', to: '2027-01-30' })).toHaveLength(24);
		expect(await ask({ leaveKey: 'CO', from: '2027-02-01', to: '2027-02-28' })).toHaveLength(28);
	});

	it('gives leave on request up to its days, less what already waits', async () => {
		const { service } = build();
		const ask = (from: string, to: string) =>
			service.askLeave(staff('priya'), leave({ leaveKey: 'ML', from, to }), at('09:00'));
		await expect(ask('2027-01-01', '2027-08-31')).rejects.toSatisfy((e) => code(e) === 'leave_not_enough');
		expect(await ask('2027-01-01', '2027-06-30')).toHaveLength(155);
		await expect(ask('2027-07-01', '2027-08-31')).rejects.toSatisfy((e) => code(e) === 'leave_not_enough');
	});
});

describe('half a day kept as a whole day of leave, and days a location is closed', () => {
	it('counts no lateness on a day that stays leave after marking out', async () => {
		const { service, store } = build();
		await service.markIn(staff('priya'), at('10:40'));
		const marked = store.get('priya_2026-11-25') as AttendanceDay;
		// A whole day of leave on which the person looked in for twenty minutes: it stays leave, and nobody is late for it.
		store.set(marked.id, { ...marked, leaveKey: 'CL', halfOf: null, lateMinutes: 40 });
		expect(await service.markOut(staff('priya'), at('11:00'))).toMatchObject({
			status: 'leave',
			leaveKey: 'CL',
			lateMinutes: 0,
		});
	});

	it('leaves the days the location is closed out of the leave asked for', async () => {
		const closed = { locationId: 'loc_gariahat', kind: 'closed', reason: 'Stock-taking', paid: true, rules: [] };
		const { service } = build({ closed: [{ ...closed, id: 'loc_gariahat_2026-12-02', day: '2026-12-02' }] });
		const asked = await service.askLeave(
			staff('priya'),
			{ leaveKey: 'CL', from: '2026-12-01', to: '2026-12-03', half: false, reason: '' },
			at('09:00'),
		);
		expect(asked.map((d) => d.day)).toEqual(['2026-12-01', '2026-12-03']);
	});
});

describe('the store picker (AT2)', () => {
	it('lists the open stores in the user’s charge, or every open store for those who see all', async () => {
		expect(await build().service.stores(manager)).toEqual([{ id: 'loc_gariahat', name: 'Gariahat store' }]);
		expect((await build({ access: { maySeeAll: true } }).service.stores(manager)).map((l) => l.id)).toEqual([
			'loc_gariahat',
			'loc_far',
		]);
	});
});

describe('a night shift (PN-D3)', () => {
	it('closes the shift begun the evening before when marking out after midnight, and today’s when there is none open', async () => {
		const { service } = build({ access: { maySeeAll: true } });
		PEOPLE.push(person('owl', { locationId: 'loc_night' }));
		try {
			const owl = staff('owl');
			const evening = new Date(Date.parse('2026-11-25T22:20:00+05:30'));
			expect(await service.markIn(owl, evening)).toMatchObject({ day: '2026-11-25', lateMinutes: 20 });
			const morning = new Date(Date.parse('2026-11-26T06:30:00+05:30'));
			expect(await service.markOut(owl, morning)).toMatchObject({ day: '2026-11-25', status: 'present' });
			await expect(service.markOut(owl, new Date(Date.parse('2026-11-26T07:00:00+05:30')))).rejects.toSatisfy(
				(e) => code(e) === 'attendance_not_in',
			);
		} finally {
			PEOPLE.pop();
		}
	});
});

describe('half a day of paid leave (AT1, AT2)', () => {
	const DAY = '2026-11-25';
	const ist = (time: string) => new Date(`${DAY}T${time}:00+05:30`);
	const accountant = { userId: 'adm_books', permissions: ['attendance.index', 'attendance.edit'] } as never;
	const leave = { status: 'half', leaveKey: 'CL', inAt: null, outAt: null, reason: 'Bank work' } as const;
	/** Half a day of casual leave on the day, at once, and the day as it then stands. */
	const withLeave = async (halfOf?: 'first' | 'second') => {
		const b = build();
		await b.service.change(accountant, 'priya', DAY, { ...leave, ...(halfOf ? { halfOf } : {}) }, ist('09:00'));
		const priyas = async () => {
			const grid = await b.service.grid(accountant, '2026-11', 'loc_gariahat', new Date('2026-12-02T05:00:00Z'));
			const row = grid.people.find((p) => p.employeeId === 'priya');
			return { day: b.store.get(`priya_${DAY}`), leaveByType: row?.leaveByType, lateMarks: row?.lateMarks };
		};
		return { ...b, priyas };
	};

	it('worked: the whole day is paid, half of it leave, and nobody is late for the half on leave', async () => {
		for (const halfOf of ['first', undefined] as const) {
			const { service, priyas } = await withLeave(halfOf);
			const marked = await service.markIn(staff('priya'), ist('14:30'));
			expect(marked).toMatchObject({ status: 'incomplete', lateMinutes: 0, halfOf: 'first', leaveKey: 'CL' });
			await service.markOut(staff('priya'), ist('19:00'));
			const { day, leaveByType, lateMarks } = await priyas();
			expect(day).toMatchObject({ status: 'half', halfAbsent: false, leaveKey: 'CL', lateMinutes: 0 });
			expect({ leaveByType, lateMarks }).toEqual({ leaveByType: { CL: 0.5 }, lateMarks: 0 });
			const shift = (await service.monthContext('2026-11')).shiftFor(person('priya'));
			expect(penaltyDay(day as AttendanceDay, shift)).toMatchObject({
				lateMinutes: 0,
				earlyMinutes: 0,
				shortMinutes: 0,
				absent: false,
			});
			expect(monthFromDays([day as AttendanceDay], () => 'full')).toMatchObject({ paidDays: 1, withoutPay: 0 });
		}
	});

	it('left after an hour: the leave stands and is paid, the other half is not', async () => {
		const { service, priyas } = await withLeave('first');
		expect(await service.markIn(staff('priya'), ist('14:45'))).toMatchObject({ lateMinutes: 15 });
		await service.markOut(staff('priya'), ist('15:45'));
		const { day } = await priyas();
		expect(day).toMatchObject({ status: 'half', halfAbsent: true, leaveKey: 'CL' });
		expect(monthFromDays([day as AttendanceDay], () => 'full')).toMatchObject({ paidDays: 0.5, withoutPay: 0.5 });
	});

	it('asked for after a morning at work: approving it keeps the marks and counts the half they show', async () => {
		const { service, store } = build();
		await service.markIn(staff('priya'), ist('10:10'));
		await service.markOut(staff('priya'), ist('14:20'));
		await service.askLeave(
			staff('priya'),
			{ leaveKey: 'CL', from: DAY, to: DAY, half: true, reason: 'Unwell' },
			ist('14:25'),
		);
		await service.decide(accountant, 'priya', DAY, true, ist('18:00'));
		expect(store.get(`priya_${DAY}`)).toMatchObject({
			status: 'half',
			leaveKey: 'CL',
			halfOf: 'second',
			halfAbsent: false,
			lateMinutes: 10,
			inAt: ist('10:10').toISOString(),
			outAt: ist('14:20').toISOString(),
		});
	});

	it('a change of the time in counts the lateness again', async () => {
		const { service } = build();
		await service.markIn(staff('priya'), ist('11:00'));
		const put = { status: 'present', leaveKey: null, inAt: ist('10:05').toISOString(), reason: 'Machine was down' };
		const outAt = ist('19:00').toISOString();
		const saved = await service.change(accountant, 'priya', DAY, { ...put, outAt } as never, ist('19:30'));
		expect(saved.lateMinutes).toBe(5);
	});
});

describe('attendance in the audit trail (AT3, AU1)', () => {
	type Logged = { action: string; actorUserId: string | null; entityId: string; diffs: unknown[]; metadata: object };
	const logged = (audit: { append: { mock: { calls: unknown[][] } } }) =>
		audit.append.mock.calls.map((c) => c[0] as Logged);

	it('records a direct change with the fields that changed, a request without them, and the answer to it', async () => {
		const { service, audit } = build({ access: { maySeeAll: true }, audited: true });
		await service.markIn(staff('priya'), at('10:02'));
		await service.change(accountant, 'priya', '2026-11-25', { ...present, status: 'leave', leaveKey: 'CL' });
		await service.change(manager, 'amit', '2026-11-08', present);
		await service.decide(accountant, 'amit', '2026-11-08', true);
		await service.change(manager, 'amit', '2026-11-09', present);
		await service.decide(accountant, 'amit', '2026-11-09', false);
		const [change, ask, approve, ask2, reject] = logged(audit);
		expect(change).toMatchObject({
			action: 'attendance.day.change',
			actorUserId: 'adm_accountant',
			entityId: 'priya_2026-11-25',
			metadata: { employeeId: 'priya', day: '2026-11-25', reason: 'CCTV checked', afterLock: false },
		});
		// Only the fields that changed: the day was marked in, so its time in goes, and leave comes.
		expect(change?.diffs).toEqual([
			{ field: 'status', before: 'incomplete', after: 'leave' },
			{ field: 'leaveKey', before: null, after: 'CL' },
			{ field: 'inAt', before: expect.any(String), after: null },
		]);
		expect(ask).toMatchObject({ action: 'attendance.day.ask', diffs: [], metadata: { asked: 'present' } });
		expect(approve).toMatchObject({
			action: 'attendance.day.approve',
			metadata: { askedBy: 'adm_manager', afterLock: false },
			diffs: [{ field: 'status', before: 'absent', after: 'present' }],
		});
		expect(ask2?.action).toBe('attendance.day.ask');
		expect(reject).toMatchObject({ action: 'attendance.day.reject', diffs: [] });
	});

	it('says when a change came after the month was locked, and records the lock and leave asked for', async () => {
		const locked = build({ month: NOV(), run: { status: 'draft' }, audited: true });
		await locked.service.change(accountant, 'priya', '2026-11-10', present);
		expect(logged(locked.audit)[0]?.metadata).toMatchObject({ afterLock: true });
		const open = build({ access: { maySeeAll: true }, audited: true });
		await answerRest(open.service);
		open.audit.append.mockClear();
		await open.service.lock(accountant, '2026-11', at('09:00'));
		await open.service.askLeave(
			staff('priya'),
			{ leaveKey: 'CL', from: '2026-12-03', to: '2026-12-04', half: false, reason: 'Wedding' },
			at('09:00'),
		);
		const [lock, leave] = logged(open.audit);
		expect(lock).toMatchObject({
			action: 'attendance.month.lock',
			actorUserId: 'adm_accountant',
			entityId: '2026-11',
			metadata: { people: expect.any(Number) },
		});
		expect(leave).toMatchObject({
			action: 'attendance.leave.ask',
			actorUserId: 'adm_priya',
			entityId: 'priya',
			metadata: { leaveKey: 'CL', from: '2026-12-03', to: '2026-12-04', days: 2, reason: 'Wedding' },
		});
	});
});

describe('a month still running, and what holds the lock (payfix T A, bugs 2 and 6)', () => {
	it('counts the month so far: days to come are upcoming, never unmarked, and today is open until marked', async () => {
		const { service } = build({ access: { maySeeAll: true } });
		await service.markIn(staff('priya'), at('10:00'));
		await service.change(accountant, 'amit', '2026-11-03', present);
		const grid = await service.grid(accountant, '2026-11', 'loc_gariahat', at('12:00'));
		expect(grid.today).toBe('2026-11-25');
		const [priya, amit] = grid.people;
		expect(priya).toMatchObject({ code: '', joinedOn: '2025-01-01', leftOn: null });
		for (const p of grid.people) expect(p.unmarkedDays.every((d) => d < '2026-11-25')).toBe(true);
		expect(amit?.unmarkedDays).toContain('2026-11-24');
		expect(amit?.unmarkedDays).not.toContain('2026-11-03');
		expect(amit?.unmarked).toBe(priya ? priya.unmarked - 1 : -1);
		// The days to come wait for their day; the lock still needs every one of them answered.
		const here = grid.lockBlockers.find((b) => b.locationId === 'loc_gariahat');
		expect(here).toEqual({
			locationId: 'loc_gariahat',
			name: 'Gariahat store',
			unmarked: (priya?.unmarked ?? 0) + (amit?.unmarked ?? 0),
			// Priya: the 26th, 27th, 28th and 30th; Amit: today as well.
			upcoming: 9,
			waiting: 0,
			incomplete: 1,
		});
		// In the stores list's order (the repository lists them by name).
		expect(grid.lockBlockers.map((b) => [b.locationId, b.name])).toEqual([
			['loc_gariahat', 'Gariahat store'],
			['loc_far', 'Far store'],
		]);
	});

	it('names only the stores in the user’s charge, counts changes waiting, and holds nothing once locked', async () => {
		const { service } = build();
		await service.change(manager, 'amit', '2026-11-04', present);
		const grid = await service.grid(manager, '2026-11', 'loc_gariahat', at('12:00'));
		expect(grid.lockBlockers.map((b) => [b.locationId, b.name, b.waiting])).toEqual([
			['loc_gariahat', 'Gariahat store', 1],
			['loc_far', '', 0],
		]);
		const locked = build({ month: NOV() });
		expect((await locked.service.grid(manager, '2026-11', 'loc_gariahat', at('12:00'))).lockBlockers).toEqual([]);
		// With every day answered and nothing waiting, no location holds the lock.
		const unknown = build({ access: { maySeeAll: true } });
		PEOPLE.push(person('lost', { locationId: 'loc_lost', joinedOn: '2026-11-30' }));
		try {
			const lost = await unknown.service.grid(
				accountant,
				'2026-11',
				'loc_lost',
				new Date('2026-12-05T06:00:00Z'),
			);
			// A location the stores list no longer has comes after the listed ones.
			expect(lost.lockBlockers.at(-1)?.locationId).toBe('loc_lost');
			expect(lost.lockBlockers.find((b) => b.locationId === 'loc_lost')).toMatchObject({
				name: 'loc_lost',
				unmarked: 1,
				upcoming: 0,
			});
		} finally {
			PEOPLE.pop();
		}
	});
});

describe('someone’s leave left, for applying leave for them (payfix, REQUEST-23)', () => {
	it('lists each type’s days left and what already waits, for a person at a store in the user’s charge', async () => {
		const { service } = build();
		await service.askLeave(
			staff('priya'),
			{
				leaveKey: 'CL',
				from: '2026-12-01',
				to: '2026-12-02',
				half: false,
				reason: '',
			},
			at('12:00'),
		);
		const leave = await service.personLeave(manager, 'priya', at('12:00'));
		expect(leave.employeeId).toBe('priya');
		expect(leave.leave.find((l) => l.key === 'CL')).toMatchObject({ left: 8 + 2, waiting: 2, halfDays: true });
		expect((await service.summary(staff('priya'), at('12:00'))).leave.find((l) => l.key === 'CL')?.waiting).toBe(2);
		await expect(service.personLeave(manager, 'far', at('12:00'))).rejects.toSatisfy((e) => status(e) === 403);
		await expect(service.personLeave(manager, 'gone', at('12:00'))).rejects.toSatisfy((e) => status(e) === 404);
		await expect(service.personLeave(manager, 'nobody')).rejects.toSatisfy((e) => status(e) === 404);
	});

	it('hands the route to the service with the signed-in person', () => {
		const service = { personLeave: vi.fn() };
		new AttendanceDaysController(service as never).personLeave('amit', manager);
		expect(service.personLeave).toHaveBeenCalledWith(manager, 'amit');
	});
});
