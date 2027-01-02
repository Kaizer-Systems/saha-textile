import { Reflector } from '@nestjs/core';
import { LeaveRequestWrite, type AttendanceDay, type Employee } from '@saha-textile/contracts';
import { WEST_BENGAL_LEAVE, type LeaveType } from '@saha-textile/core-domain';
import { describe, expect, it, vi } from 'vitest';

import { PERMISSIONS_KEY } from '../src/auth/session.guard';
import { AttendanceDaysService } from '../src/payroll/attendance-days';
import { LeaveRequestsController, LeaveRequestsService, givenOf, requestsOf } from '../src/payroll/leave-requests';
import { inSteps } from './steps';

/**
 * The leave forms (Portal Animation Brief section 15, L A): the form's reads for yourself and for someone, a request
 * of days apart or together (each whole or a half) checked by every rule the form shows, and a request withdrawn.
 */

const status = (error: unknown) => (error as { status?: number }).status;
const code = (error: unknown) => (error as { response?: { message?: string } }).response?.message;
/** Wed 2 Dec 2026, 11:05 in India. */
const NOW = new Date('2026-12-02T05:35:00.000Z');
const ASKED = '2026-12-01T06:00:00.000Z';

const CO: LeaveType = {
	key: 'CO',
	name: 'Compensatory off',
	paid: 'full',
	active: true,
	rules: [
		{ ...(WEST_BENGAL_LEAVE[1] as LeaveType).rules[0], credit: { kind: 'none' } } as LeaveType['rules'][number],
	],
};
/** The pictures' rules: earned leave in whole days with 7 days' notice; maternity in whole days, offs counted. */
const taking = (type: LeaveType, over: Partial<LeaveType['rules'][number]['taking']>): LeaveType => ({
	...type,
	rules: type.rules.map((r) => ({ ...r, taking: { ...r.taking, ...over } })),
});
const [EL, CL, SL, ML, LOP] = WEST_BENGAL_LEAVE as [LeaveType, LeaveType, LeaveType, LeaveType, LeaveType];
const TYPES: readonly LeaveType[] = [
	taking(EL, { halfDays: false, noticeDays: 7 }),
	CL,
	SL,
	CO,
	taking(ML, { halfDays: false, countOffsBetween: true }),
	LOP,
];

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
		openingLeave: [
			{ typeKey: 'CL', asOf: '2026-10-01', carried: 0, credited: 10, creditedWorkedOut: 10, taken: 3 },
		],
		...over,
	}) as Employee;
const PEOPLE = [
	person('rina'),
	person('moumita', { userId: null }),
	person('pradip', { locationId: 'loc_siliguri' }),
	person('gone', { leftOn: '2026-11-30' }),
	person('far', { locationId: 'loc_far' }),
];
const LOCATIONS = [
	{ id: 'loc_gariahat', stateCode: '19', name: 'Gariahat store', active: true },
	{ id: 'loc_siliguri', stateCode: '19', name: 'Siliguri store', active: true },
];
const HOLIDAYS = [{ day: '2026-12-25', name: 'Christmas Day', locationId: null }];

const waiting = (employeeId: string, day: string, over: Partial<NonNullable<AttendanceDay['pending']>> = {}) =>
	({
		id: `${employeeId}_${day}`,
		employeeId,
		day,
		locationId: 'loc_gariahat',
		status: 'absent',
		leaveKey: null,
		inAt: null,
		outAt: null,
		lateMinutes: 0,
		markedBy: null,
		changedBy: null,
		reason: null,
		version: 0,
		pending: {
			status: 'leave',
			leaveKey: 'CL',
			inAt: null,
			outAt: null,
			reason: 'Wedding in the family',
			askedBy: 'adm_rina',
			askedAt: ASKED,
			...over,
		},
	}) as AttendanceDay;

interface Options {
	records?: AttendanceDay[];
	scope?: { worksAt: string[]; maySeeAll?: boolean };
	approvers?: boolean;
	/** People who hold Approve attendance as an extra permission, with no role that gives it. */
	byExtra?: string[];
	locked?: string[];
	/** What was saved for the person between this request's sending and its turn. */
	meanwhile?: AttendanceDay[];
}

function build(options: Options = {}) {
	const store = new Map((options.records ?? []).map((d) => [d.id, d]));
	const days = {
		get: vi.fn(async (employeeId: string, day: string) => store.get(`${employeeId}_${day}`) ?? null),
		month: vi.fn(async () => []),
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
		forMonth: async () => ({ states: [{ stateCode: '19', leaveTypes: TYPES, holidays: HOLIDAYS }], shifts: [] }),
	};
	const locations = {
		adminUserLocations: async () => options.scope ?? { worksAt: ['loc_gariahat'] },
		allAdminUserLocations: async () => [
			{ userId: 'adm_manager', worksAt: ['loc_gariahat'], maySeeAll: false },
			// An administrator sees every location without a row saying so.
			{ userId: 'adm_owner', worksAt: ['loc_gariahat'], maySeeAll: false },
			{ userId: 'adm_pradip', worksAt: ['loc_siliguri'], maySeeAll: false },
			{ userId: 'adm_deputy', worksAt: ['loc_gariahat'], maySeeAll: false },
			{ userId: 'adm_gone', worksAt: [], maySeeAll: true },
			{ userId: 'adm_blank', worksAt: [], maySeeAll: true },
			{ userId: 'adm_nowhere', worksAt: [], maySeeAll: true },
			{ userId: 'adm_extra', worksAt: ['loc_gariahat'], maySeeAll: false },
			{ userId: 'adm_all', worksAt: ['loc_siliguri'], everyPlace: 'work' },
			{ userId: 'adm_rina', worksAt: ['loc_gariahat'], maySeeAll: false },
		],
		list: async () => LOCATIONS,
	};
	const locked = new Set(options.locked ?? ['2026-11']);
	const months = {
		get: async (month: string) => (locked.has(month) ? { month, lockedAt: '2026-12-01T06:00:00.000Z' } : null),
	};
	const audit = { append: vi.fn(async (..._entry: unknown[]) => undefined) };
	const employees = { list: async () => PEOPLE };
	const calendarStore = {
		month: async (month: string) =>
			month === '2026-12'
				? [
						{
							id: 'loc_gariahat_2026-12-26',
							locationId: 'loc_gariahat',
							day: '2026-12-26',
							kind: 'closed',
							reason: 'Stock-taking',
							paid: true,
							at: ASKED,
							version: 0,
						},
					]
				: [],
	};
	const turns = {
		takeTurns: vi.fn(async (..._turn: unknown[]) => {
			for (const day of options.meanwhile ?? []) store.set(day.id, day);
		}),
	};
	const attendance = new AttendanceDaysService(
		days as never,
		employees as never,
		locations as never,
		rules as never,
		months as never,
		{ get: async () => null } as never,
		inSteps,
		audit as never,
		null,
		calendarStore as never,
		undefined,
		undefined,
		turns,
	);
	const roles = {
		listAll: async () => [
			{ id: 'role_manager', label: 'Store manager', permissions: ['attendance.index', 'attendance.approve'] },
			{
				id: 'role_admin',
				key: 'administrator',
				label: 'Administrator',
				permissions: ['attendance.approve', 'attendance.edit'],
			},
			{ id: 'role_staff', label: 'Staff', permissions: ['attendance.use'] },
			{ id: 'role_cover', key: 'cover', label: 'Cover', permissions: ['attendance.approve'] },
		],
	};
	const holders: Record<string, { userId: string }[]> = {
		role_manager: [{ userId: 'adm_manager' }, { userId: 'adm_pradip' }, { userId: 'adm_deputy' }],
		// The manager also covers for others: named by the first role that lets them.
		role_cover: [{ userId: 'adm_manager' }],
		role_admin: [
			{ userId: 'adm_owner' },
			{ userId: 'adm_gone' },
			{ userId: 'adm_blank' },
			{ userId: 'adm_nowhere' },
		],
	};
	const assignments = { listActiveForRole: async (roleId: string) => holders[roleId] ?? [] };
	// Who holds Approve attendance in effect, as `AccessService` answers: each person once, by the first role that lets
	// them; the last one by an extra permission alone.
	const holdersOf = vi.fn(async (_code: string) => {
		const named = new Map<string, { userId: string; administrator: boolean; roleLabel: string | null }>();
		for (const role of (await roles.listAll()).filter((r) => r.permissions.includes('attendance.approve')))
			for (const { userId } of holders[role.id] ?? [])
				if (!named.has(userId))
					named.set(userId, { userId, administrator: role.key === 'administrator', roleLabel: role.label });
		for (const userId of options.byExtra ?? [])
			named.set(userId, { userId, administrator: false, roleLabel: null });
		return [...named.values()];
	});
	const USERS: Record<string, unknown> = {
		adm_manager: { status: 'active', displayName: 'Subhajit Mondal' },
		adm_pradip: { status: 'active', displayName: 'Pradip Roy' },
		adm_owner: { status: 'active', displayName: 'Arindam Basu' },
		adm_gone: { status: 'disabled', displayName: 'Old manager' },
		adm_blank: { status: 'active', displayName: '' },
		adm_deputy: { status: 'active', displayName: 'Ananya Chatterjee' },
		adm_extra: { status: 'active', displayName: 'Ishita Pal' },
		adm_all: { status: 'active', displayName: 'Koushik Sen' },
		adm_rina: { status: 'active', displayName: 'Rina Das' },
	};
	const users = { findById: async (id: string) => USERS[id] ?? null };
	const off = options.approvers === false;
	const service = new LeaveRequestsService(
		attendance,
		employees as never,
		days as never,
		locations as never,
		off ? null : (roles as never),
		off ? null : (assignments as never),
		off ? null : (users as never),
		options.approvers === false ? null : ({ holdersOf } as never),
	);
	return { service, store, audit, attendance, holdersOf, turns };
}
const rina = { userId: 'adm_rina', permissions: ['attendance.use'] } as never;
const manager = { userId: 'adm_manager', permissions: ['attendance.index'] } as never;
const owner = { userId: 'adm_owner', permissions: ['attendance.index', 'attendance.edit'] } as never;
const write = (leaveKey: string, days: [string, 'full' | 'first' | 'second'][], reason = '') =>
	LeaveRequestWrite.parse({ leaveKey, days: days.map(([day, part]) => ({ day, part })), reason });
const refused = (problem: string) => (e: unknown) => status(e) === 400 && code(e) === problem;

describe('how a type is given, and the requests waiting (L A)', () => {
	const rule = (TYPES[1] as LeaveType).rules[0] as LeaveType['rules'][number];
	it('names a kept balance, leave on request, leave only earned on extra days, and leave without pay', () => {
		expect(givenOf({ paid: 'full' }, rule)).toBe('kept');
		expect(givenOf({ paid: 'full' }, { ...rule, credit: { kind: 'on_request', days: 182 } })).toBe('on_request');
		expect(givenOf({ paid: 'full' }, { ...rule, credit: { kind: 'none' } })).toBe('earned');
		expect(givenOf({ paid: 'unpaid' }, rule)).toBe('unpaid');
	});

	it('groups one request’s days, whole and half, and leaves changes asked out', () => {
		const list = requestsOf(
			[
				waiting('rina', '2026-12-19', { status: 'half', halfOf: 'second' }),
				waiting('rina', '2026-12-18'),
				waiting('rina', '2026-12-09', { status: 'half', askedAt: '2026-11-30T06:00:00.000Z' }),
				waiting('rina', '2026-12-21', { leaveKey: 'EL', askedBy: 'adm_manager' }),
				waiting('rina', '2026-12-01', { status: 'present', leaveKey: null }),
				{ ...waiting('rina', '2026-12-03'), pending: null },
			],
			'adm_rina',
		);
		expect(list).toEqual([
			{
				id: 'rina_2026-12-09',
				leaveKey: 'CL',
				askedAt: '2026-11-30T06:00:00.000Z',
				mine: true,
				days: [{ day: '2026-12-09', part: 'first' }],
			},
			{
				id: 'rina_2026-12-18',
				leaveKey: 'CL',
				askedAt: ASKED,
				mine: true,
				days: [
					{ day: '2026-12-18', part: 'full' },
					{ day: '2026-12-19', part: 'second' },
				],
			},
			{
				id: 'rina_2026-12-21',
				leaveKey: 'EL',
				askedAt: ASKED,
				mine: false,
				days: [{ day: '2026-12-21', part: 'full' }],
			},
		]);
	});
});

describe('the leave form (L A)', () => {
	it('for yourself: your types with their rules and balance, your manager, your requests', async () => {
		const { service } = build({ records: [waiting('rina', '2026-12-18')] });
		const form = await service.form(rina, null, NOW);
		expect(form).toMatchObject({
			employee: { id: 'rina', name: 'rina', code: 'ST-rina', locationName: 'Gariahat store' },
			today: '2026-12-02',
			outcome: 'self',
			approvers: [
				{ name: 'Ananya Chatterjee', role: 'Store manager' },
				{ name: 'Subhajit Mondal', role: 'Store manager' },
			],
			requests: [{ id: 'rina_2026-12-18', mine: true }],
		});
		expect(form.types.map((t) => [t.key, t.given, t.halfDays, t.noticeDays, t.onRequestDays])).toEqual([
			['EL', 'kept', false, 7, null],
			['CL', 'kept', true, null, null],
			['SL', 'kept', true, null, null],
			['CO', 'earned', true, null, null],
			['ML', 'on_request', false, null, 182],
			['LOP', 'unpaid', true, null, null],
		]);
		expect(form.types.find((t) => t.key === 'CL')).toMatchObject({ taken: 3, waiting: 1, left: 7, paid: 'full' });
	});

	it('for someone: at once for those who may change days, else to the worklist, never answered by the asker', async () => {
		const { service } = build({ scope: { worksAt: [], maySeeAll: true } });
		const asked = await service.form(manager, 'moumita', NOW);
		expect(asked).toMatchObject({
			outcome: 'worklist',
			approvers: [{ name: 'Ananya Chatterjee', role: 'Store manager' }],
		});
		const direct = await service.form(owner, 'moumita', NOW);
		expect(direct.outcome).toBe('direct');
		expect(direct.approvers.map((a) => a.name)).toEqual(['Ananya Chatterjee', 'Subhajit Mondal']);
		expect((await service.form(owner, 'pradip', NOW)).employee.locationName).toBe('Siliguri store');
		// A location no longer listed is named by its id; nobody there answers but those who see every location.
		expect(await service.form(owner, 'far', NOW)).toMatchObject({
			employee: { locationName: 'loc_far' },
			approvers: [{ name: 'Arindam Basu', role: 'Administrator' }],
			types: [],
		});
	});

	it('for oneself by way of someone’s form: it waits all the same, and the person never answers their own leave', async () => {
		const editor = { userId: 'adm_rina', permissions: ['attendance.index', 'attendance.edit'] } as never;
		const { service } = build({ scope: { worksAt: [], maySeeAll: true }, byExtra: ['adm_rina'] });
		const names = (form: { approvers: { name: string }[] }) => form.approvers.map((a) => a.name);
		const own = await service.form(editor, 'rina', NOW);
		expect([own.outcome, names(own)]).toEqual(['self', ['Ananya Chatterjee', 'Subhajit Mondal']]);
		// Asked for by the manager: Rina may approve attendance, but not this.
		expect(names(await service.form(manager, 'rina', NOW))).toEqual(['Ananya Chatterjee']);
		expect(names(await service.form(manager, 'moumita', NOW))).toEqual(['Ananya Chatterjee', 'Rina Das']);
		const [asked] = await service.askFor(editor, 'rina', write('CL', [['2026-12-14', 'full']]), NOW);
		expect(asked).toMatchObject({ changedBy: null, pending: { status: 'leave', askedBy: 'adm_rina' } });
	});

	it('names someone who may answer by an extra permission alone, and one who works everywhere where nobody is local', async () => {
		const { service, holdersOf } = build({
			scope: { worksAt: [], maySeeAll: true },
			byExtra: ['adm_extra', 'adm_all'],
		});
		expect((await service.form(rina, null, NOW)).approvers).toEqual([
			{ name: 'Ananya Chatterjee', role: 'Store manager' },
			{ name: 'Ishita Pal', role: '' },
			{ name: 'Subhajit Mondal', role: 'Store manager' },
		]);
		expect(holdersOf).toHaveBeenCalledWith('attendance.approve');
		const far = await service.form(owner, 'far', NOW);
		expect(far.approvers.map((a) => a.name)).toEqual(['Arindam Basu', 'Koushik Sen']);
	});

	it('names nobody without the roles to read, and refuses someone gone, unknown or at another store', async () => {
		expect((await build({ approvers: false }).service.form(rina, null, NOW)).approvers).toEqual([]);
		const noNames = build();
		Object.assign(noNames.service, { users: null });
		expect((await noNames.service.form(rina, null, NOW)).approvers).toEqual([]);
		const { service } = build();
		for (const id of ['gone', 'nobody'])
			await expect(service.form(manager, id, NOW)).rejects.toSatisfy(
				(e: unknown) => status(e) === 404 && code(e) === 'employee_not_found',
			);
		await expect(service.form(manager, 'pradip', NOW)).rejects.toSatisfy(
			(e: unknown) => status(e) === 403 && code(e) === 'attendance_not_your_store',
		);
	});
});

describe('a leave request (L A)', () => {
	it('for yourself: days apart, whole and halves, each waiting; a holiday and a closure skipped', async () => {
		const { service, store, audit } = build();
		const done = await service.askMine(
			rina,
			write('CL', [
				['2026-12-16', 'first'],
				['2026-12-14', 'full'],
				['2026-12-25', 'full'],
				['2026-12-26', 'full'],
				['2026-12-28', 'second'],
			]),
			NOW,
		);
		expect(done.map((d) => [d.day, d.pending?.status, d.pending?.halfOf])).toEqual([
			['2026-12-14', 'leave', null],
			['2026-12-16', 'half', 'first'],
			['2026-12-28', 'half', 'second'],
		]);
		expect(
			done.every((d) => d.pending?.askedAt === NOW.toISOString() && d.pending.reason === 'Leave asked for'),
		).toBe(true);
		expect(store.has('rina_2026-12-25')).toBe(false);
		expect(audit.append.mock.calls[0]?.[0]).toMatchObject({
			action: 'attendance.leave.ask',
			metadata: {
				days: ['2026-12-14', '2026-12-16 first half', '2026-12-28 second half'],
				skipped: ['2026-12-25', '2026-12-26'],
				total: 2,
			},
		});
	});

	it('for someone: applied at once by those who may change days, over a day already set', async () => {
		const set = {
			...waiting('moumita', '2026-12-14'),
			pending: null,
			status: 'present' as const,
			markedBy: 'adm_x',
		};
		const { service, audit } = build({ records: [set], scope: { worksAt: [], maySeeAll: true } });
		const done = await service.askFor(owner, 'moumita', write('CL', [['2026-12-14', 'second']], 'Bank work'), NOW);
		expect(await service.requested(done)).toEqual(done);
		expect(done[0]).toMatchObject({
			status: 'half',
			halfOf: 'second',
			changedBy: 'adm_owner',
			pending: null,
			version: 1,
		});
		expect(audit.append.mock.calls[0]?.[0]).toMatchObject({ action: 'attendance.leave.apply' });
		const asked = await service.askFor(manager, 'moumita', write('CL', [['2026-12-15', 'full']]), NOW);
		expect(asked[0]?.pending).toMatchObject({ askedBy: 'adm_manager', status: 'leave' });
	});

	it('refuses what the form stops: an unknown type, notice, overlap, a locked month, too many days', async () => {
		const { service } = build({ records: [waiting('rina', '2026-12-18')] });
		await expect(service.askMine(rina, write('XX', [['2026-12-14', 'full']]), NOW)).rejects.toSatisfy(
			refused('leave_type_unknown'),
		);
		await expect(service.askMine(rina, write('CL', [['2026-12-18', 'full']]), NOW)).rejects.toSatisfy(
			refused('leave_overlap'),
		);
		await expect(service.askMine(rina, write('CL', [['2026-11-30', 'full']]), NOW)).rejects.toSatisfy(
			refused('attendance_locked'),
		);
		await expect(service.askMine(rina, write('CL', [['2026-12-27', 'full']]), NOW)).rejects.toSatisfy(
			refused('leave_no_working_days'),
		);
		await expect(service.askMine(rina, write('EL', [['2026-12-04', 'full']]), NOW)).rejects.toSatisfy(
			refused('leave_notice'),
		);
		await expect(service.askMine(rina, write('EL', [['2026-12-14', 'first']]), NOW)).rejects.toSatisfy(
			refused('leave_no_half_days'),
		);
		const many = write(
			'CL',
			['07', '08', '09', '10', '11', '12', '14', '15'].map((d) => [`2026-12-${d}`, 'full'] as [string, 'full']),
		);
		await expect(service.askMine(rina, many, NOW)).rejects.toSatisfy(refused('leave_not_enough'));
	});

	it('counts what another request took before its turn came: the balance, a day asked for twice', async () => {
		const first = ['2026-12-14', '2026-12-15', '2026-12-16', '2026-12-17'].map((day) => waiting('rina', day));
		const asks = (from: number) =>
			write(
				'CL',
				[0, 1, 2, 3].map((n) => [`2026-12-${String(from + n).padStart(2, '0')}`, 'full'] as [string, 'full']),
			);
		// Seven days are left: four and four are one too many, and either alone would do.
		expect(await build().service.askMine(rina, asks(7), NOW)).toHaveLength(4);
		const { service, store, turns, attendance } = build({ meanwhile: first });
		await expect(service.askMine(rina, asks(7), NOW)).rejects.toSatisfy(refused('leave_not_enough'));
		await expect(service.askMine(rina, asks(14), NOW)).rejects.toSatisfy(refused('leave_overlap'));
		const fromTo = { leaveKey: 'CL', from: '2026-12-07', to: '2026-12-10', half: false, reason: '' };
		await expect(attendance.askLeave(rina, fromTo, NOW)).rejects.toSatisfy(refused('leave_not_enough'));
		expect([...store.keys()]).toEqual(first.map(({ id }) => id));
		// Each waits for the person's other requests and for the month, whose lock counts these days too.
		expect(turns.takeTurns.mock.calls.map(([names]) => names)).toEqual(
			Array(3)
				.fill([['leave:rina'], ['attendance:2026-12']])
				.flat(),
		);
	});

	it('asks for leave on request, and leave without pay, with no balance to stop them', async () => {
		const { service } = build();
		// Maternity leave counts the holiday and the closure between its days.
		const ml = await service.askMine(
			rina,
			write('ML', [
				['2026-12-24', 'full'],
				['2026-12-25', 'full'],
				['2026-12-26', 'full'],
			]),
			NOW,
		);
		expect(ml.map((d) => d.day)).toEqual(['2026-12-24', '2026-12-25', '2026-12-26']);
		expect(await service.askMine(rina, write('LOP', [['2026-12-15', 'full']]), NOW)).toHaveLength(1);
	});
});

describe('withdrawing a request (L A)', () => {
	it('clears every day of my request, and refuses a request I did not ask, a change, or nothing', async () => {
		const { service, store, audit } = build({
			records: [
				waiting('rina', '2026-12-18'),
				waiting('rina', '2026-12-19', { status: 'half', halfOf: 'second' }),
				waiting('rina', '2026-12-21', { leaveKey: 'EL' }),
				waiting('rina', '2026-12-22', { askedBy: 'adm_manager' }),
				waiting('rina', '2026-12-01', { status: 'present', leaveKey: null }),
			],
		});
		expect(await service.withdrawMine(rina, '2026-12-19', NOW)).toEqual({ withdrawn: 2 });
		expect([store.get('rina_2026-12-18')?.pending, store.get('rina_2026-12-21')?.pending?.leaveKey]).toEqual([
			null,
			'EL',
		]);
		expect(audit.append.mock.calls[0]?.[0]).toMatchObject({
			action: 'attendance.leave.withdraw',
			metadata: { leaveKey: 'CL', days: ['2026-12-18', '2026-12-19'] },
		});
		for (const day of ['2026-12-22', '2026-12-01', '2026-12-30'])
			await expect(service.withdrawMine(rina, day, NOW)).rejects.toSatisfy(
				(e: unknown) => status(e) === 404 && code(e) === 'attendance_nothing_waiting',
			);
	});

	it('lets a manager withdraw what they asked for someone', async () => {
		const { service } = build({ records: [waiting('moumita', '2026-12-10', { askedBy: 'adm_manager' })] });
		expect(await service.withdrawFor(manager, 'moumita', '2026-12-10', NOW)).toEqual({ withdrawn: 1 });
	});
});

describe('the leave forms’ routes (L A)', () => {
	const calls = {
		form: vi.fn(async () => 'form'),
		askMine: vi.fn(async () => 'asked'),
		askFor: vi.fn(async () => 'asked for'),
		withdrawMine: vi.fn(async () => 'withdrawn'),
		withdrawFor: vi.fn(async () => 'withdrawn for'),
	};
	const controller = new LeaveRequestsController(calls as never);
	const body = write('CL', [['2026-12-14', 'full']]);

	it('hands each read, request and withdrawal to the service', async () => {
		expect(await controller.myForm(rina)).toBe('form');
		expect(calls.form).toHaveBeenLastCalledWith(rina, null);
		expect(await controller.form('moumita', manager)).toBe('form');
		expect(calls.form).toHaveBeenLastCalledWith(manager, 'moumita');
		expect(await controller.askMine(body, rina)).toBe('asked');
		expect(await controller.askFor('moumita', body, manager)).toBe('asked for');
		expect(await controller.withdrawMine('2026-12-14', rina)).toBe('withdrawn');
		expect(await controller.withdrawFor('moumita', '2026-12-14', manager)).toBe('withdrawn for');
	});

	it('opens your own form to the person, and someone’s to those in charge of their store (never read-only)', () => {
		const reflector = new Reflector();
		const of = (name: keyof LeaveRequestsController) =>
			reflector.get(PERMISSIONS_KEY, LeaveRequestsController.prototype[name] as never);
		for (const name of ['myForm', 'askMine', 'withdrawMine'] as const) expect(of(name)).toEqual(['attendance.use']);
		for (const name of ['form', 'askFor', 'withdrawFor'] as const) expect(of(name)).toEqual(['attendance.index']);
	});
});
