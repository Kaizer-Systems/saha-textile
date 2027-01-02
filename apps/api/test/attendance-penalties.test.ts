import { Reflector } from '@nestjs/core';
import {
	PenaltyMonth as PenaltyMonthSchema,
	type Attendance,
	type AttendanceDay,
	type Employee,
	type PenaltyCorrection,
	type PenaltyMonth,
} from '@saha-textile/contracts';
import { DEFAULT_SHIFT, WEST_BENGAL_LEAVE, type PenaltySet } from '@saha-textile/core-domain';
import { describe, expect, it, vi } from 'vitest';

import { PERMISSIONS_KEY } from '../src/auth/session.guard';
import { AttendanceDaysController, AttendanceDaysService } from '../src/payroll/attendance-days';
import { PenaltiesService, penaltyDay, yearStartOf } from '../src/payroll/penalties';
import { WorklistService } from '../src/payroll/worklist';
import { inSteps } from './steps';

/**
 * Penalty leave and each person's own shift (brief 26 PN1-PN4): what a person's rules give over their working days,
 * taken at the lock against the leave left (then without pay), kept for later months' balances, corrected at once by
 * someone who may change days or asked for and approved by someone else, and listed on the worklist.
 */

const status = (error: unknown) => (error as { status?: number }).status;
const code = (error: unknown) => (error as { response?: { message?: string } }).response?.message;
const refusal = (message: string) => ({ response: { message } });
const now = new Date('2026-11-25T04:30:00.000Z');

/** Late by more than 15 minutes: a warning the first time in a month, half a day's CL the third; absent: a day's pay. */
const LATE_SET: PenaltySet = {
	key: 'std',
	name: 'Standard',
	isDefault: true,
	rules: [
		{
			key: 'late',
			name: 'Late marks',
			active: true,
			counts: { events: ['late'], minutes: 15 },
			when: [],
			steps: [
				{ count: 1, window: { kind: 'month' }, action: { kind: 'warning' } },
				{
					count: 3,
					window: { kind: 'month' },
					action: { kind: 'leave', leaveKey: 'CL', days: 0.5, thenWithoutPay: true },
				},
			],
			restart: true,
		},
		{
			key: 'absent',
			name: 'Absent without leave',
			active: true,
			counts: { events: ['absent'], minutes: 0 },
			when: [],
			steps: [{ count: 1, window: { kind: 'month' }, action: { kind: 'without_pay', days: 1 } }],
			restart: true,
		},
	],
};
const STRICT: PenaltySet = { key: 'strict', name: 'Strict', isDefault: false, rules: [] };
const STORE_SHIFT = {
	locationId: 'loc_gariahat',
	start: '10:00',
	end: '19:00',
	fullDayHours: 8,
	graceMinutes: 0,
	weeklyOff: [0],
};
/** Priya works her own early shift. */
const PRIYA_SHIFT = { start: '09:00', end: '18:00', fullDayHours: 8, graceMinutes: 0, weeklyOff: [0] };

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
/** Amit has no penalty set; Rina follows the strict one; the far store's State has none; one left in January. */
const PEOPLE = [
	person('priya', { shift: PRIYA_SHIFT }),
	person('amit', { penaltySet: null }),
	person('rina', { penaltySet: 'strict' }),
	person('far', { locationId: 'loc_far' }),
	person('gone', { leftOn: '2026-01-01' }),
];
const at = (day: string, ist: string) => new Date(Date.parse(`${day}T${ist}:00+05:30`)).toISOString();
const record = (employeeId: string, day: string, over: Partial<AttendanceDay> = {}): AttendanceDay => ({
	id: `${employeeId}_${day}`,
	employeeId,
	day,
	locationId: 'loc_gariahat',
	status: 'present',
	leaveKey: null,
	inAt: at(day, '09:20'),
	outAt: at(day, '18:00'),
	lateMinutes: 20,
	markedBy: `adm_${employeeId}`,
	changedBy: null,
	reason: null,
	pending: null,
	version: 0,
	...over,
});
/** Priya was late three days running and absent on the fourth, without leave. */
const PRIYA_NOV = [
	record('priya', '2026-11-02'),
	record('priya', '2026-11-03'),
	record('priya', '2026-11-04'),
	record('priya', '2026-11-05', {
		status: 'absent',
		inAt: null,
		outAt: null,
		lateMinutes: 0,
		markedBy: null,
		changedBy: 'adm_manager',
	}),
];
/** November's working days (Sundays off): everyone on the roll marked on time, besides Priya's four days above. */
const NOV_DAYS = Array.from({ length: 30 }, (_, i) => `2026-11-${String(i + 1).padStart(2, '0')}`).filter(
	(day) => new Date(`${day}T00:00:00Z`).getUTCDay() !== 0,
);
const onTime = (employeeId: string, day: string, locationId = 'loc_gariahat') =>
	record(employeeId, day, { locationId, lateMinutes: 0, inAt: at(day, '09:00'), outAt: at(day, '19:00') });
const OTHERS_NOV = [
	...['amit', 'rina'].flatMap((id) => NOV_DAYS.map((day) => onTime(id, day))),
	...NOV_DAYS.map((day) => onTime('far', day, 'loc_far')),
];
const MARKED_NOV = [
	...PRIYA_NOV,
	...NOV_DAYS.filter((day) => !PRIYA_NOV.some((r) => r.day === day)).map((day) => onTime('priya', day)),
	...OTHERS_NOV,
];
/** A person's month as the store keeps it, read through the contract so its defaults are filled. */
const penaltyMonth = (employeeId: string, month: string, over: Partial<PenaltyMonth> = {}): PenaltyMonth =>
	PenaltyMonthSchema.parse({
		id: `${employeeId}_${month}`,
		employeeId,
		month,
		locationId: 'loc_gariahat',
		corrections: [],
		taken: null,
		version: 3,
		...over,
	});

interface Options {
	penalties?: boolean;
	records?: AttendanceDay[];
	kept?: PenaltyMonth[];
	month?: Attendance;
	penaltySaveFails?: unknown;
}

function build(options: Options = {}) {
	const store = new Map((options.records ?? MARKED_NOV).map((d) => [d.id, d]));
	const days = {
		get: vi.fn(async (employeeId: string, day: string) => store.get(`${employeeId}_${day}`) ?? null),
		month: vi.fn(async (_month: string, f: { employeeIds?: readonly string[] }) =>
			[...store.values()].filter((d) => !f.employeeIds || f.employeeIds.includes(d.employeeId)),
		),
		range: vi.fn(async (employeeId: string, from: string, to: string) =>
			[...store.values()]
				.filter((d) => d.employeeId === employeeId && d.day >= from && d.day <= to)
				.sort((a, b) => a.day.localeCompare(b.day)),
		),
		pending: vi.fn(async () => []),
		save: vi.fn(async (d: AttendanceDay) => d),
	};
	const rules = {
		forMonth: async () => ({
			states: [
				{ stateCode: '19', leaveTypes: WEST_BENGAL_LEAVE, holidays: [], penaltySets: [LATE_SET, STRICT] },
				{ stateCode: '27' },
			],
			shifts: [STORE_SHIFT],
		}),
	};
	const locations = {
		adminUserLocations: async () => ({ worksAt: ['loc_gariahat'] }),
		list: async () => [
			{ id: 'loc_gariahat', stateCode: '19', name: 'Gariahat store', active: true },
			{ id: 'loc_far', stateCode: '27', name: 'Far store', active: true },
		],
	};
	const kept = new Map((options.kept ?? []).map((m) => [m.id, m]));
	const penaltyStore = {
		get: vi.fn(async (employeeId: string, month: string) => kept.get(`${employeeId}_${month}`) ?? null),
		month: vi.fn(async () => []),
		waiting: vi.fn(async (stores: readonly string[] | null) =>
			[...kept.values()].filter(
				(m) => m.corrections.some((c) => c.status === 'waiting') && (!stores || stores.includes(m.locationId)),
			),
		),
		range: vi.fn(async (employeeId: string, from: string, to: string) =>
			[...kept.values()].filter((m) => m.employeeId === employeeId && m.month >= from && m.month <= to),
		),
		save: vi.fn(async (m: PenaltyMonth, expected: number | null) => {
			if (options.penaltySaveFails !== undefined) throw options.penaltySaveFails;
			const saved = { ...m, version: expected === null ? 0 : expected + 1 };
			kept.set(m.id, saved);
			return saved;
		}),
	};
	const penalties = new PenaltiesService(days as never, locations as never, rules as never, penaltyStore as never);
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
		{ list: async () => PEOPLE } as never,
		locations as never,
		rules as never,
		monthStore as never,
		{ get: async () => null } as never,
		inSteps,
		audit as never,
		options.penalties === false ? null : penalties,
	);
	return { service, penalties, penaltyStore, kept, days, months, monthStore, audit };
}
const manager = { userId: 'adm_manager', permissions: ['attendance.index'] } as never;
const accountant = {
	userId: 'adm_accountant',
	permissions: ['attendance.index', 'attendance.edit', 'attendance.approve'],
} as never;
const approver = { userId: 'adm_approver', permissions: ['attendance.index', 'attendance.approve'] } as never;
const auditOf = (audit: ReturnType<typeof build>['audit'], i = 0) =>
	audit.append.mock.calls[i]?.[0] as { action: string; metadata: Record<string, unknown> };

describe('the year a rule counts from, and a day as the rules read it (PN1)', () => {
	it('starts the year on the April before the month', () => {
		expect([yearStartOf('2027-03'), yearStartOf('2026-04'), yearStartOf('2026-11')]).toEqual([
			'2026-04-01',
			'2026-04-01',
			'2026-04-01',
		]);
	});

	it('reads present, half, incomplete and absent days, never leave, days off or holidays', () => {
		const shift = { start: '10:00', end: '19:00', fullDayHours: 8, graceMinutes: 0 };
		// In at 10:20, out at 17:00: twenty minutes late, two hours early and 80 minutes short of eight hours.
		const worked = record('priya', '2026-11-02', {
			inAt: at('2026-11-02', '10:20'),
			outAt: at('2026-11-02', '17:00'),
		});
		expect(penaltyDay(worked, shift)).toEqual({
			day: '2026-11-02',
			lateMinutes: 20,
			earlyMinutes: 120,
			shortMinutes: 80,
			incomplete: false,
			absent: false,
		});
		expect(penaltyDay({ ...worked, status: 'half' }, shift)).toMatchObject({ lateMinutes: 20 });
		// Not marked in or out: no lateness or early leaving, whatever the record says.
		expect(penaltyDay({ ...worked, status: 'incomplete', outAt: null }, shift)).toMatchObject({
			earlyMinutes: 0,
			incomplete: true,
		});
		expect(penaltyDay({ ...worked, inAt: null }, shift)).toMatchObject({ lateMinutes: 0 });
		const absent = { ...worked, status: 'absent' as const, inAt: null, outAt: null };
		expect(penaltyDay(absent, shift)).toMatchObject({ absent: true, shortMinutes: 0 });
		// Absent on a day with leave named: not absent without leave.
		expect(penaltyDay({ ...absent, leaveKey: 'CL' }, shift)).toMatchObject({ absent: false });
		for (const off of ['leave', 'weekly_off', 'holiday'] as const)
			expect(penaltyDay({ ...worked, status: off }, shift)).toBeNull();
	});
});

describe('a person’s penalty rules (PN1, PN2)', () => {
	it('follows their own shift, else their store’s, else the usual; and their set, none, or the State’s default', async () => {
		const { penalties } = build();
		const rule = (e: Employee) => penalties.ruleOf(e, '2026-11');
		expect(await rule(PEOPLE[0] as Employee)).toEqual({ shift: PRIYA_SHIFT, set: LATE_SET });
		expect(await rule(PEOPLE[2] as Employee)).toEqual({ shift: STORE_SHIFT, set: STRICT });
		expect((await rule(PEOPLE[1] as Employee)).set).toBeNull();
		// A store with no shift of its own, in no State with penalty sets.
		expect(await rule(person('roaming', { locationId: 'loc_nowhere' }))).toEqual({
			shift: DEFAULT_SHIFT,
			set: null,
		});
		expect((await rule(PEOPLE[3] as Employee)).set).toBeNull();
	});

	it('works out the month from the days since 1 April, or since joining when later; nothing without a set', async () => {
		const { penalties, days } = build();
		const { set, fired } = await penalties.fired(PEOPLE[0] as Employee, '2026-11');
		expect(set?.name).toBe('Standard');
		expect(days.range).toHaveBeenCalledWith('priya', '2026-04-01', '2026-11-30');
		expect(fired.map((f) => [f.id, f.action.kind])).toEqual([
			['late_2026-11-02', 'warning'],
			['late_2026-11-04', 'leave'],
			['absent_2026-11-05', 'without_pay'],
		]);
		// A day of leave and a weekly off in the range: not working days, so nothing changes.
		const withDaysOff = build({
			records: [
				...MARKED_NOV,
				record('priya', '2026-11-01', { status: 'weekly_off', inAt: null, outAt: null, lateMinutes: 0 }),
				record('priya', '2026-10-30', { status: 'leave', leaveKey: 'CL', inAt: null, outAt: null }),
			],
		});
		expect((await withDaysOff.penalties.fired(PEOPLE[0] as Employee, '2026-11')).fired).toEqual(fired);
		await penalties.fired(person('priya', { joinedOn: '2026-06-15' }), '2026-11');
		expect(days.range).toHaveBeenLastCalledWith('priya', '2026-06-15', '2026-11-30');
		days.range.mockClear();
		expect(await penalties.fired(PEOPLE[1] as Employee, '2026-11')).toEqual({ set: null, fired: [] });
		expect(days.range).not.toHaveBeenCalled();
	});

	it('takes the month’s penalties after the corrections applied, settled against the leave left', async () => {
		const correction = (
			id: string,
			status: PenaltyCorrection['status'],
			change: PenaltyCorrection['change'],
		): PenaltyCorrection => ({
			id,
			change,
			askedBy: 'adm_manager',
			askedAt: '2026-11-20T06:00:00.000Z',
			status,
			decidedBy: null,
			decidedAt: null,
		});
		const { penalties } = build({
			kept: [
				penaltyMonth('priya', '2026-11', {
					corrections: [
						correction('pc_1', 'applied', {
							kind: 'cancel',
							penaltyId: 'absent_2026-11-05',
							reason: 'Was ill',
						}),
						correction('pc_2', 'waiting', {
							kind: 'cancel',
							penaltyId: 'late_2026-11-04',
							reason: 'Bus late',
						}),
						correction('pc_3', 'turned_down', { kind: 'add', leaveKey: null, days: 2, reason: 'Fight' }),
					],
				}) as PenaltyMonth,
			],
		});
		const taken = await penalties.taken(PEOPLE[0] as Employee, '2026-11', () => 5);
		expect(taken).toMatchObject({ leaveByType: { CL: 0.5 }, withoutPay: 0 });
		expect(taken.record?.id).toBe('priya_2026-11');
		// No CL left: the half day goes without pay, as the rule says.
		expect(await penalties.taken(PEOPLE[0] as Employee, '2026-11', () => 0)).toMatchObject({
			leaveByType: {},
			withoutPay: 0.5,
		});
	});
});

const NOV_LOCKED = (over: Partial<Attendance> = {}): Attendance => ({
	month: '2026-11',
	daysInMonth: 30,
	rows: [{ employeeId: 'priya', paidDays: 1, leaveTaken: 0, note: 'stale' }],
	lockedAt: '2026-12-01T06:00:00.000Z',
	lockedBy: 'adm_accountant',
	version: 2,
	...over,
});

describe('penalties at the month’s lock (PN3)', () => {
	it('takes leave for penalties and pay where the rules say, noted on the row, and keeps what was taken', async () => {
		const plain = build({ penalties: false });
		const without = await plain.service.lock(accountant, '2026-11', now);
		const { service, penaltyStore, kept } = build({
			kept: [penaltyMonth('rina', '2026-11', { taken: null })],
		});
		const locked = await service.lock(accountant, '2026-11', now);
		const rowOf = (a: Attendance, id: string) => a.rows.find((r) => r.employeeId === id);
		const before = rowOf(without, 'priya');
		const after = rowOf(locked, 'priya');
		// A day's pay less, half a day's CL more, both noted.
		expect(after?.paidDays).toBe((before?.paidDays as number) - 1);
		expect(after?.leaveTaken).toBe((before?.leaveTaken as number) + 0.5);
		expect(after?.note).toBe('CL 0.5 penalty · penalty without pay 1');
		expect(before?.note).toBe('');
		// Priya's first record, Rina's over its version; Amit has neither a record nor anything taken.
		expect(penaltyStore.save.mock.calls.map(([m, v]) => [m.employeeId, m.taken, v])).toEqual([
			['priya', { leaveByType: { CL: 0.5 }, withoutPay: 1 }, null],
			['rina', { leaveByType: {}, withoutPay: 0 }, 3],
		]);
		expect(kept.get('priya_2026-11')?.locationId).toBe('loc_gariahat');
	});

	it('never pays less than nothing', async () => {
		// Absent every working day the rules count: still never below 0 paid days.
		const absentAll = Array.from({ length: 30 }, (_, i) =>
			record('priya', `2026-11-${String(i + 1).padStart(2, '0')}`, {
				status: 'absent',
				inAt: null,
				outAt: null,
				lateMinutes: 0,
				markedBy: null,
				changedBy: 'adm_manager',
			}),
		);
		const locked = await build({ records: [...absentAll, ...OTHERS_NOV] }).service.lock(accountant, '2026-11', now);
		expect(locked.rows.find((r) => r.employeeId === 'priya')?.paidDays).toBe(0);
	});

	it('counts penalty leave kept in earlier months in the leave left, leaving out the month counted again', async () => {
		const priya = { userId: 'adm_priya', permissions: ['attendance.use'] } as never;
		const plain = await build().service.summary(priya, now);
		const { service } = build({
			kept: [
				penaltyMonth('priya', '2026-10', { taken: { leaveByType: { CL: 2 }, withoutPay: 0 } }),
				// What November's lock kept: never counted against November itself.
				penaltyMonth('priya', '2026-11', { taken: { leaveByType: { CL: 100 }, withoutPay: 0 } }),
				penaltyMonth('priya', '2026-09', { taken: null }),
			],
		});
		const leftOf = (s: Awaited<ReturnType<AttendanceDaysService['summary']>>) =>
			s.leave.find((l) => l.key === 'CL')?.left as number;
		const summary = await service.summary(priya, now);
		expect(leftOf(plain) - leftOf(summary)).toBe(102);
		// Her own shift, and what the rules gave this month.
		expect(summary.shift).toEqual({ start: '09:00', end: '18:00' });
		expect(summary.penalties?.map((p) => [p.ruleName, p.on, p.action.kind])).toEqual([
			['Late marks', '2026-11-02', 'warning'],
			['Late marks', '2026-11-04', 'leave'],
			['Absent without leave', '2026-11-05', 'without_pay'],
		]);
		// November's own 100 days are left out when its penalties are worked again: the half day still comes from CL.
		const view = await service.penaltyView(accountant, '2026-11', 'loc_gariahat');
		expect(view.people.find((p) => p.employeeId === 'priya')?.taken).toEqual({
			leaveByType: { CL: 0.5 },
			withoutPay: 1,
		});
		expect(leftOf(await build({ penalties: false }).service.summary(priya, now))).toBe(leftOf(plain));
		expect((await build({ penalties: false }).service.summary(priya, now)).penalties).toEqual([]);
	});

	it('counts a month’s penalty leave in one leave year, though the next begins within that month', async () => {
		const CL = WEST_BENGAL_LEAVE.find((t) => t.key === 'CL')!;
		const type = {
			...CL,
			rules: [
				{
					...CL.rules[0]!,
					year: { fromJoining: true as const },
					credit: { kind: 'year_start' as const, days: 10 },
					carryMax: null,
				},
			],
		};
		// Ten days on 12 August 2025 and ten on 12 August 2026, less the two August 2026's penalties took.
		const { service } = build({
			records: [],
			kept: [penaltyMonth('asha', '2026-08', { taken: { leaveByType: { CL: 2 }, withoutPay: 0 } })],
		});
		const asha = person('asha', { joinedOn: '2025-08-12' });
		const on = async (today: string) => (await service.leaveOf(asha, today, [type])).map((l) => [l.left, l.taken]);
		expect([await on('2026-08-11'), await on('2026-08-12')]).toEqual([[[10, 0]], [[18, 2]]]);
	});
});

describe('the Penalties tab (PN3)', () => {
	it('shows each person on the roll at the store: their set, what fired, the corrections and what is taken', async () => {
		const correction = {
			id: 'pc_1',
			change: { kind: 'add' as const, leaveKey: null, days: 1, reason: 'Left the till open' },
			askedBy: 'adm_manager',
			askedAt: '2026-11-20T06:00:00.000Z',
			status: 'waiting' as const,
			decidedBy: null,
			decidedAt: null,
		};
		// Amit has a day of leave without pay added: a type with no balance kept, so taken in full.
		const lop = {
			...correction,
			id: 'pc_2',
			change: { kind: 'add' as const, leaveKey: 'LOP', days: 1, reason: 'Left the till open' },
			status: 'applied' as const,
		};
		const { service } = build({
			kept: [penaltyMonth('amit', '2026-11', { corrections: [correction, lop] })],
			month: NOV_LOCKED(),
		});
		const view = await service.penaltyView(manager, '2026-11', 'loc_gariahat');
		expect(view).toMatchObject({
			month: '2026-11',
			locationId: 'loc_gariahat',
			lockedAt: '2026-12-01T06:00:00.000Z',
		});
		expect(view.leaveTypes.map((t) => t.key)).toEqual(['EL', 'CL', 'SL', 'ML', 'LOP']);
		expect(view.people.map((p) => [p.employeeId, p.setName, p.fired.length, p.corrections.length])).toEqual([
			['priya', 'Standard', 3, 0],
			['amit', null, 0, 2],
			['rina', 'Strict', 0, 0],
		]);
		expect(view.people[1]?.taken).toEqual({ leaveByType: { LOP: 1 }, withoutPay: 0 });
		const unlocked = await build().service.penaltyView(manager, '2026-11', 'loc_gariahat');
		expect(unlocked.lockedAt).toBeNull();
	});

	it('is only for the stores in your charge, and only where penalty rules are set up', async () => {
		const outside = await build()
			.service.penaltyView(manager, '2026-11', 'loc_far')
			.catch((e: unknown) => e);
		expect([status(outside), code(outside)]).toEqual([403, 'attendance_not_your_store']);
		const off = build({ penalties: false }).service;
		for (const attempt of [
			off.penaltyView(manager, '2026-11', 'loc_gariahat'),
			off.correctPenalty(accountant, 'priya', '2026-11', { kind: 'add', leaveKey: 'CL', days: 1, reason: 'x' }),
			off.decidePenalty(approver, 'priya', '2026-11', 'pc_1', true),
		]) {
			const error = await attempt.catch((e: unknown) => e);
			expect([status(error), code(error)]).toEqual([404, 'penalties_not_set_up']);
		}
		expect(await off.waitingPenalties(approver)).toEqual([]);
	});
});

const reason = 'Checked the CCTV';

describe('correcting a month’s penalties (PN3, PN-D2)', () => {
	it('applies a correction at once for someone who may change days, and logs it', async () => {
		const { service, penaltyStore, audit } = build();
		const saved = await service.correctPenalty(
			accountant,
			'priya',
			'2026-11',
			{ kind: 'reduce', penaltyId: 'late_2026-11-04', days: 0, reason },
			now,
		);
		expect(saved.corrections).toEqual([
			expect.objectContaining({
				change: { kind: 'reduce', penaltyId: 'late_2026-11-04', days: 0, reason },
				askedBy: 'adm_accountant',
				askedAt: now.toISOString(),
				status: 'applied',
				decidedBy: 'adm_accountant',
				decidedAt: now.toISOString(),
			}),
		]);
		expect(saved.corrections[0]?.id).toMatch(/^pc_[0-9a-f-]{36}$/);
		// The second answer to the same correction.
		expect(await service.penaltyMonth('priya', '2026-11')).toEqual(saved);
		await expect(service.penaltyMonth('priya', '2026-10')).rejects.toMatchObject({ status: 404 });
		expect(penaltyStore.save.mock.calls[0]?.[1]).toBeNull();
		expect(auditOf(audit)).toMatchObject({
			action: 'attendance.penalty.correct',
			entityType: 'penaltyMonth',
			entityId: 'priya_2026-11',
			metadata: { employeeId: 'priya', month: '2026-11', kind: 'reduce', afterLock: false },
		});
	});

	it('lets a correction wait for approval when asked by someone who may not change days', async () => {
		const { service, penaltyStore, audit } = build({ kept: [penaltyMonth('priya', '2026-11')] });
		const saved = await service.correctPenalty(manager, 'priya', '2026-11', {
			kind: 'add',
			leaveKey: 'CL',
			days: 1,
			reason,
		});
		expect(saved.corrections[0]).toMatchObject({ status: 'waiting', decidedBy: null, decidedAt: null });
		expect(penaltyStore.save.mock.calls[0]?.[1]).toBe(3);
		expect(auditOf(audit).action).toBe('attendance.penalty.ask');
	});

	it('refuses an unknown person, or a reduction or cancellation of no penalty or of a warning', async () => {
		const { service } = build();
		const cancel = (penaltyId: string) =>
			service.correctPenalty(accountant, 'priya', '2026-11', { kind: 'cancel', penaltyId, reason });
		for (const attempt of [
			service.correctPenalty(accountant, 'nobody', '2026-11', { kind: 'cancel', penaltyId: 'x', reason }),
			cancel('late_2026-11-09'),
			cancel('late_2026-11-02'),
		]) {
			const error = await attempt.catch((e: unknown) => e);
			expect(status(error)).toBe(404);
		}
		expect(code(await cancel('late_2026-11-02').catch((e: unknown) => e))).toBe('penalty_not_found');
	});

	it('waits when it is one’s own month, though they may change days, and is refused there once locked', async () => {
		const priya = { userId: 'adm_priya', permissions: ['attendance.index', 'attendance.edit'] } as never;
		const write = { kind: 'cancel' as const, penaltyId: 'absent_2026-11-05', reason };
		const { service, audit } = build();
		const asked = await service.correctPenalty(priya, 'priya', '2026-11', write, now);
		expect(asked.corrections).toMatchObject([{ status: 'waiting', askedBy: 'adm_priya', decidedBy: null }]);
		expect(auditOf(audit).action).toBe('attendance.penalty.ask');
		const own = async (who: never) =>
			(await service.penaltyView(who, '2026-11', 'loc_gariahat', now)).people.map((p) => p.own);
		expect([await own(priya), await own(accountant)]).toEqual([
			[true, false, false],
			[false, false, false],
		]);
		const locked = await build({ month: NOV_LOCKED() })
			.service.correctPenalty(priya, 'priya', '2026-11', write, now)
			.catch((e: unknown) => e);
		expect([status(locked), code(locked)]).toEqual([400, 'attendance_locked']);
	});

	it('in a locked month: refused without the right to change days; applied at once and the row counted again with it', async () => {
		const locked = await build({ month: NOV_LOCKED() })
			.service.correctPenalty(manager, 'priya', '2026-11', {
				kind: 'cancel',
				penaltyId: 'absent_2026-11-05',
				reason,
			})
			.catch((e: unknown) => e);
		expect(code(locked)).toBe('attendance_locked');
		const { service, months, penaltyStore, audit } = build({ month: NOV_LOCKED() });
		await service.correctPenalty(
			accountant,
			'priya',
			'2026-11',
			{ kind: 'cancel', penaltyId: 'absent_2026-11-05', reason },
			now,
		);
		// Counted again: the absent day's penalty gone, the CL half day kept with the correction.
		const row = months.get('2026-11')?.rows.find((r) => r.employeeId === 'priya');
		expect(row?.note).toBe('CL 0.5 penalty');
		expect(penaltyStore.save.mock.calls.at(-1)?.[0]).toMatchObject({
			taken: { leaveByType: { CL: 0.5 }, withoutPay: 0 },
		});
		expect(auditOf(audit).metadata).toMatchObject({ afterLock: true });
	});

	it('turns a store that changed meanwhile into a conflict, and passes any other failure on', async () => {
		const correct = (fails: unknown) =>
			build({ penaltySaveFails: fails })
				.service.correctPenalty(accountant, 'priya', '2026-11', {
					kind: 'add',
					leaveKey: null,
					days: 1,
					reason,
				})
				.catch((e: unknown) => e);
		const changed = await correct(new Error('penalty_month_changed'));
		expect([status(changed), code(changed)]).toEqual([409, 'penalty_month_changed']);
		const diskFull = new Error('disk full');
		expect(await correct(diskFull)).toBe(diskFull);
		expect(await correct('odd')).toBe('odd');
	});
});

const waitingCorrection = (id: string, askedBy = 'adm_manager') => ({
	id,
	change: { kind: 'cancel' as const, penaltyId: 'absent_2026-11-05', reason },
	askedBy,
	askedAt: '2026-11-20T06:00:00.000Z',
	status: 'waiting' as const,
	decidedBy: null,
	decidedAt: null,
});

describe('approving a penalty correction (PN3, PN-D2)', () => {
	it('lists only the corrections waiting, in the stores in your charge', async () => {
		const { service, penaltyStore } = build({
			kept: [
				penaltyMonth('priya', '2026-11', {
					corrections: [waitingCorrection('pc_1'), { ...waitingCorrection('pc_2'), status: 'applied' }],
				}),
				penaltyMonth('far', '2026-11', { locationId: 'loc_far', corrections: [waitingCorrection('pc_3')] }),
			],
		});
		const waiting = await service.waitingPenalties(approver);
		expect(penaltyStore.waiting).toHaveBeenCalledWith(['loc_gariahat']);
		expect(waiting.map((w) => [w.record.employeeId, w.correction.id])).toEqual([['priya', 'pc_1']]);
	});

	it('applies an approved one and turns down a rejected one, each logged; never your own', async () => {
		const kept = () => [penaltyMonth('priya', '2026-11', { corrections: [waitingCorrection('pc_1')] })];
		const yes = build({ kept: kept() });
		const approved = await yes.service.decidePenalty(approver, 'priya', '2026-11', 'pc_1', true, now);
		expect(approved.corrections[0]).toMatchObject({
			status: 'applied',
			decidedBy: 'adm_approver',
			decidedAt: now.toISOString(),
		});
		expect(auditOf(yes.audit)).toMatchObject({
			action: 'attendance.penalty.approve',
			metadata: { askedBy: 'adm_manager', kind: 'cancel', penaltyId: 'absent_2026-11-05', afterLock: false },
		});
		// Another correction on the record, decided before: left as it was.
		const earlier = { ...waitingCorrection('pc_0'), status: 'applied' as const, decidedBy: 'adm_accountant' };
		const both = build({
			kept: [penaltyMonth('priya', '2026-11', { corrections: [earlier, waitingCorrection('pc_1')] })],
		});
		const decided = await both.service.decidePenalty(approver, 'priya', '2026-11', 'pc_1', true, now);
		expect(decided.corrections.map((c) => [c.id, c.status, c.decidedBy])).toEqual([
			['pc_0', 'applied', 'adm_accountant'],
			['pc_1', 'applied', 'adm_approver'],
		]);
		const no = build({ kept: kept() });
		const rejected = await no.service.decidePenalty(approver, 'priya', '2026-11', 'pc_1', false);
		expect(rejected.corrections[0]?.status).toBe('turned_down');
		expect(auditOf(no.audit).action).toBe('attendance.penalty.reject');
		const own = await build({
			kept: [penaltyMonth('priya', '2026-11', { corrections: [waitingCorrection('pc_1', 'adm_approver')] })],
		})
			.service.decidePenalty(approver, 'priya', '2026-11', 'pc_1', true)
			.catch((e: unknown) => e);
		expect([status(own), code(own)]).toEqual([403, 'attendance_own_request']);
		// Asked for by the manager about the approver's own month.
		const theirs = { userId: 'adm_priya', permissions: ['attendance.index', 'attendance.approve'] } as never;
		const about = await build({ kept: kept() })
			.service.decidePenalty(theirs, 'priya', '2026-11', 'pc_1', false)
			.catch((e: unknown) => e);
		expect([status(about), code(about)]).toEqual([403, 'attendance_own_record']);
	});

	it('finds nothing to decide without a record, a correction by that id, or one still waiting', async () => {
		const decide = (kept: PenaltyMonth[], id: string) =>
			build({ kept })
				.service.decidePenalty(approver, 'priya', '2026-11', id, true)
				.catch((e: unknown) => e);
		const applied = penaltyMonth('priya', '2026-11', {
			corrections: [{ ...waitingCorrection('pc_1'), status: 'applied' }],
		});
		for (const error of [
			await decide([], 'pc_1'),
			await decide([applied], 'pc_2'),
			await decide([applied], 'pc_1'),
		])
			expect([status(error), code(error)]).toEqual([404, 'penalty_nothing_waiting']);
	});

	it('counts the row again in a locked month when one is approved, not when it is turned down', async () => {
		const decide = async (approve: boolean, employees?: string) => {
			const built = build({
				month: NOV_LOCKED(),
				kept: [penaltyMonth(employees ?? 'priya', '2026-11', { corrections: [waitingCorrection('pc_1')] })],
			});
			await built.service.decidePenalty(accountant, employees ?? 'priya', '2026-11', 'pc_1', approve);
			return built;
		};
		const approved = await decide(true);
		expect(approved.monthStore.save).toHaveBeenCalledOnce();
		expect(approved.months.get('2026-11')?.rows.find((r) => r.employeeId === 'priya')?.note).toBe('CL 0.5 penalty');
		expect(auditOf(approved.audit).metadata).toMatchObject({ afterLock: true });
		expect((await decide(false)).monthStore.save).not.toHaveBeenCalled();
		// Someone no longer on the books: nothing to count again.
		expect((await decide(true, 'ghost')).monthStore.save).not.toHaveBeenCalled();
	});
});

describe('the store’s month with requests (AT2)', () => {
	it('shows a day only asked for, and leaves out one whose request was turned down', async () => {
		const asked = record('amit', '2026-11-29', {
			status: 'absent',
			inAt: null,
			outAt: null,
			lateMinutes: 0,
			markedBy: null,
			pending: {
				status: 'leave',
				leaveKey: 'CL',
				inAt: null,
				outAt: null,
				reason: 'A wedding',
				askedBy: 'adm_amit',
				askedAt: '2026-11-20T06:00:00.000Z',
			},
		});
		const turnedDown = { ...asked, id: 'amit_2026-11-22', day: '2026-11-22', pending: null };
		const { service } = build({ records: [...MARKED_NOV, asked, turnedDown] });
		const grid = await service.grid(manager, '2026-11', 'loc_gariahat');
		const amit = grid.people.find((p) => p.employeeId === 'amit')?.days.map((d) => d.day);
		expect(amit).toContain('2026-11-29');
		expect(amit).not.toContain('2026-11-22');
	});
});

describe('the penalty routes (PN3)', () => {
	it('hand each call on; corrections need attendance.index, decisions attendance.approve', () => {
		const attendance = new Proxy(
			{},
			{
				get:
					(_target, name: string) =>
					(...args: unknown[]) => [name, ...args],
			},
		);
		const c = new AttendanceDaysController(attendance as never);
		const write = { kind: 'add' as const, leaveKey: 'CL', days: 1, reason };
		const decision = { employeeId: 'priya', month: '2026-11', correctionId: 'pc_1' };
		expect([
			c.penalties({ month: '2026-11', locationId: 'loc_gariahat' }, manager),
			c.correctPenalty({ employeeId: 'priya', month: '2026-11' }, write, manager),
			c.approvePenalty(decision, approver),
			c.rejectPenalty(decision),
		]).toEqual([
			['penaltyView', manager, '2026-11', 'loc_gariahat'],
			['correctPenalty', manager, 'priya', '2026-11', write],
			['decidePenalty', approver, 'priya', '2026-11', 'pc_1', true],
			['decidePenalty', undefined, 'priya', '2026-11', 'pc_1', false],
		]);
		const perm = (m: 'penalties' | 'correctPenalty' | 'approvePenalty' | 'rejectPenalty') =>
			new Reflector().get(PERMISSIONS_KEY, AttendanceDaysController.prototype[m]);
		expect([perm('penalties'), perm('correctPenalty'), perm('approvePenalty'), perm('rejectPenalty')]).toEqual([
			// AC A: the penalties are read read-only too; correcting them stays with those in charge of the store.
			[['attendance.index', 'attendance.export']],
			['attendance.index'],
			['attendance.approve'],
			['attendance.approve'],
		]);
		expect(
			(['penalties', 'correctPenalty', 'approvePenalty', 'rejectPenalty'] as const).map((m) =>
				Reflect.getMetadata('path', AttendanceDaysController.prototype[m]),
			),
		).toEqual([
			'penalties',
			'penalties/:employeeId/:month',
			'penalties/:employeeId/:month/:correctionId/approve',
			'penalties/:employeeId/:month/:correctionId/reject',
		]);
	});
});

describe('penalty corrections on the worklist (PN3, WL)', () => {
	function worklist() {
		const add = {
			...waitingCorrection('pc_add'),
			change: { kind: 'add' as const, leaveKey: 'CL', days: 1, reason },
		};
		const unpaid = {
			...waitingCorrection('pc_unpaid'),
			change: { kind: 'add' as const, leaveKey: null, days: 2, reason },
		};
		const reduce = {
			...waitingCorrection('pc_reduce'),
			change: { kind: 'reduce' as const, penaltyId: 'late_2026-11-04', days: 0, reason },
		};
		const record = penaltyMonth('priya', '2026-11');
		const attendance = {
			pending: vi.fn(async () => []),
			decide: vi.fn(),
			waitingPenalties: vi.fn(async () =>
				[waitingCorrection('pc_cancel'), add, unpaid, reduce].map((correction) => ({ record, correction })),
			),
			decidePenalty: vi.fn(async () => ({})),
		};
		const service = new WorklistService(
			attendance as never,
			{ list: async () => [] } as never,
			{ list: async () => PEOPLE, get: vi.fn(), save: vi.fn() } as never,
			{ list: async () => [] } as never,
			{ forMonth: async () => ({ states: [] }) } as never,
			{ list: vi.fn() } as never,
			{ append: vi.fn() } as never,
			inSteps,
		);
		return { service, attendance };
	}

	it('lists each waiting correction for those who approve attendance, with what it changes', async () => {
		const { service, attendance } = worklist();
		const rows = await service.rows(approver, now);
		expect(attendance.waitingPenalties).toHaveBeenCalledWith(approver);
		expect(rows.map((r) => [r.id, r.params])).toEqual([
			[
				'penalty_correction:priya.2026-11.pc_cancel',
				{ name: 'priya', month: '2026-11', change: 'cancel', days: 0, leave: '', reason },
			],
			[
				'penalty_correction:priya.2026-11.pc_add',
				{ name: 'priya', month: '2026-11', change: 'add', days: 1, leave: 'CL', reason },
			],
			[
				'penalty_correction:priya.2026-11.pc_unpaid',
				{ name: 'priya', month: '2026-11', change: 'add', days: 2, leave: '', reason },
			],
			[
				'penalty_correction:priya.2026-11.pc_reduce',
				{ name: 'priya', month: '2026-11', change: 'reduce', days: 0, leave: '', reason },
			],
		]);
		expect(rows[0]).toMatchObject({
			kind: 'penalty_correction',
			needs: 'approve',
			area: 'attendance',
			askedBy: 'adm_manager',
			since: '2026-11-20T06:00:00.000Z',
			answerable: true,
			open: {
				path: ['/payroll/attendance'],
				query: { month: '2026-11', locationId: 'loc_gariahat', employeeId: 'priya', tab: 'penalties' },
			},
		});
		// About Priya's own month: somebody else's to answer, so it isn't on Priya's list.
		const priya = { userId: 'adm_priya', permissions: ['attendance.approve'] } as never;
		expect(await worklist().service.rows(priya, now)).toEqual([]);
		const { service: other, attendance: none } = worklist();
		await other.rows(manager, now);
		expect(none.waitingPenalties).not.toHaveBeenCalled();
	});

	it('approves or turns one down from the row, and refuses a row that names no month or correction', async () => {
		const { service, attendance } = worklist();
		expect(await service.answer(approver, 'penalty_correction:priya.2026-11.pc_add', true)).toEqual({ done: true });
		await service.answer(approver, 'penalty_correction:priya.2026-11.pc_add', false);
		expect(attendance.decidePenalty.mock.calls).toEqual([
			[approver, 'priya', '2026-11', 'pc_add', true],
			[approver, 'priya', '2026-11', 'pc_add', false],
		]);
		for (const id of ['penalty_correction:priya', 'penalty_correction:priya.2026-11'])
			await expect(service.answer(approver, id, true)).rejects.toMatchObject(refusal('worklist_not_answerable'));
	});
});
