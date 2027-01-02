import type {
	Attendance,
	AttendanceDay,
	CalendarDay,
	DayChange,
	Employee,
	PenaltyCorrectionWrite,
	PenaltyMonth,
} from '@saha-textile/contracts';
import { LeaveRequestWrite, PersonCalendarQuery } from '@saha-textile/contracts';
import { WEST_BENGAL_LEAVE } from '@saha-textile/core-domain';
import { describe, expect, it, vi } from 'vitest';

import { AttendanceCalendarsService } from '../src/payroll/attendance-calendars';
import { AttendanceDaysService } from '../src/payroll/attendance-days';
import { LeaveRequestsService } from '../src/payroll/leave-requests';
import { dateRulesOver, refusedDay } from './date-rules-memory';
import { inSteps } from './steps';

/**
 * Which days of attendance and leave may be entered, whoever sends them (Settings › Date rules): staff go 7 days back,
 * managers 30, an accountant as far as the person was employed; ahead goes leave only, up to 12 months. A penalty is
 * added to a month that has come.
 */

/** Wed 2 Dec 2026, 11:05 in India. */
const NOW = new Date('2026-12-02T05:35:00.000Z');
const at = (day: string, ist: string) => new Date(Date.parse(`${day}T${ist}:00+05:30`)).toISOString();
const code = async (work: Promise<unknown>) =>
	work.then(
		() => 'taken',
		(error: { response?: { message?: string } }) => error.response?.message,
	);

const person = (id: string, over: Partial<Employee> = {}) =>
	({
		id,
		name: id,
		code: `ST-${id}`,
		userId: `adm_${id}`,
		locationId: 'loc_gariahat',
		joinedOn: '2019-03-11',
		leftOn: null,
		structure: { basic: 8500, da: 0, hra: 3400, special: 2600, conveyance: 0, other: 0 },
		...over,
	}) as Employee;
/** Rina of old, Gopal who joined on 28 November, and Mita who leaves on 10 December. */
const PEOPLE = [person('rina'), person('gopal', { joinedOn: '2026-11-28' }), person('mita', { leftOn: '2026-12-10' })];

function build(penalties: unknown = null, people = PEOPLE) {
	const store = new Map<string, AttendanceDay>();
	const days = {
		get: async (employeeId: string, day: string) => store.get(`${employeeId}_${day}`) ?? null,
		month: async () => [...store.values()],
		range: async (employeeId: string) => [...store.values()].filter((d) => d.employeeId === employeeId),
		pending: async () => [],
		save: vi.fn(async (d: AttendanceDay, expected: number | null) => {
			const saved = { ...d, version: expected === null ? 0 : expected + 1 };
			store.set(d.id, saved);
			return saved;
		}),
	};
	const employees = { list: async () => people };
	const locations = {
		adminUserLocations: async () => ({ worksAt: ['loc_gariahat'] }),
		allAdminUserLocations: async () => [],
		list: async () => [{ id: 'loc_gariahat', stateCode: '19', name: 'Gariahat store', active: true }],
	};
	const rules = {
		forMonth: async () => ({
			states: [{ stateCode: '19', leaveTypes: WEST_BENGAL_LEAVE, holidays: [] }],
			shifts: [],
		}),
	};
	const locked = vi.fn(async (month: Attendance) => month);
	const months = { get: async () => null, save: locked };
	const runs = { get: async () => null };
	const marked = {
		month: async () => [],
		get: async () => null,
		save: vi.fn(async (d: CalendarDay) => d),
	};
	const attendance = new AttendanceDaysService(
		days as never,
		employees as never,
		locations as never,
		rules as never,
		months as never,
		runs as never,
		inSteps,
		null,
		penalties as never,
		marked as never,
		null,
		dateRulesOver(),
	);
	const calendars = new AttendanceCalendarsService(
		attendance,
		employees as never,
		days as never,
		months as never,
		runs as never,
		locations as never,
		null,
		null,
		null,
		null,
	);
	const leave = new LeaveRequestsService(
		attendance,
		employees as never,
		days as never,
		months as never,
		locations as never,
		null,
		null,
		null,
	);
	return { attendance, calendars, leave, days, marked, locked };
}
const self = (id: string, more: string[] = []) =>
	({ userId: `adm_${id}`, permissions: ['attendance.use', ...more] }) as never;
const manager = { userId: 'adm_manager', permissions: ['attendance.index'] } as never;
/** May change days at once, but isn't an accountant. */
const deputy = { userId: 'adm_deputy', permissions: ['attendance.index', 'attendance.edit'] } as never;
const accountant = {
	userId: 'adm_accountant',
	permissions: ['attendance.index', 'attendance.edit', 'accounts.post'],
} as never;
const present = (over: Partial<DayChange> = {}): DayChange => ({
	status: 'present',
	leaveKey: null,
	inAt: null,
	outAt: null,
	reason: 'Checked on the camera',
	...over,
});
/** The change over a day not kept yet. */
const first = (sent: DayChange) => ({ ...sent, version: null });
const off = present({ status: 'leave', leaveKey: 'CL', reason: 'Wedding' });

describe('a change to a day (date rules)', () => {
	it('asked for oneself: a week back, never before joining', async () => {
		const { calendars, days } = build();
		expect(await refusedDay(calendars.askMine(self('rina'), '2026-11-24', present(), NOW))).toEqual({
			code: 'date_past_role_limit',
			path: 'day',
			field: 'attendance.askedDay',
			sent: '2026-11-24',
			first: '2026-11-25',
			last: '2026-12-02',
		});
		expect(days.save).not.toHaveBeenCalled();
		expect(await refusedDay(calendars.askMine(self('rina'), '2026-11-25', present(), NOW))).toBe('taken');
		const from = async (id: string, more?: string[]) =>
			(
				await calendars.mine(
					self(id, more),
					PersonCalendarQuery.parse({ from: '2026-11-01', to: '2026-12-31' }),
					NOW,
				)
			).askFrom;
		expect([await from('rina'), await from('gopal'), await from('rina', ['accounts.post'])]).toEqual([
			'2026-11-25',
			'2026-11-28',
			'2019-03-11',
		]);
	});

	it('for someone else: 30 days back for a manager, as far as they were employed for an accountant', async () => {
		const { attendance } = build();
		const change = (who: never, id: string, day: string, sent = present()) =>
			refusedDay(attendance.change(who, id, day, first(sent), NOW));
		for (const who of [manager, deputy])
			expect(await change(who, 'rina', '2026-11-01')).toMatchObject({
				code: 'date_past_role_limit',
				field: 'attendance.changedDay',
				first: '2026-11-02',
				last: '2026-12-02',
			});
		expect(await change(manager, 'rina', '2026-11-02')).toBe('taken');
		expect(await change(accountant, 'rina', '2019-03-11')).toBe('taken');
		expect(await change(accountant, 'rina', '2019-03-10')).toMatchObject({ code: 'date_before_event' });
		expect(await change(accountant, 'gopal', '2026-11-27')).toMatchObject({ first: '2026-11-28' });
	});

	it('ahead goes a day off only, up to a year and to the last working day', async () => {
		/** Each on a day nobody has saved yet. */
		const change = (id: string, day: string, sent: DayChange) =>
			refusedDay(build().attendance.change(accountant, id, day, first(sent), NOW));
		expect(await change('rina', '2026-12-03', present())).toMatchObject({ code: 'date_after_today' });
		expect(await change('rina', '2026-12-03', present({ status: 'absent' }))).toMatchObject({
			code: 'date_after_today',
		});
		for (const planned of [off, present({ status: 'weekly_off' }), present({ status: 'holiday' })])
			expect(await change('rina', '2027-12-02', planned)).toBe('taken');
		expect(await change('rina', '2027-12-03', off)).toMatchObject({
			code: 'date_beyond_horizon',
			field: 'attendance.leaveDayFor',
			last: '2027-12-02',
		});
		expect(await change('mita', '2026-12-10', off)).toBe('taken');
		expect(await change('mita', '2026-12-11', off)).toMatchObject({
			code: 'date_after_event',
			last: '2026-12-10',
		});
	});

	it('the times are of that day and not to come; an out before the in is the next morning’s', async () => {
		const { attendance, calendars } = build();
		const times = (inAt: string, outAt: string | null) => present({ inAt, outAt });
		const night = await attendance.change(
			accountant,
			'rina',
			'2026-12-01',
			first(times(at('2026-12-01', '22:00'), at('2026-12-01', '06:00'))),
			NOW,
		);
		expect(night).toMatchObject({ inAt: at('2026-12-01', '22:00'), outAt: at('2026-12-02', '06:00') });
		expect(
			await code(
				attendance.change(accountant, 'rina', '2026-12-01', first(times(at('2026-11-30', '10:00'), null)), NOW),
			),
		).toBe('attendance_times_other_day');
		expect(
			await code(
				attendance.change(
					accountant,
					'rina',
					'2026-12-02',
					first(times(at('2026-12-02', '10:00'), at('2026-12-02', '19:00'))),
					NOW,
				),
			),
		).toBe('attendance_time_to_come');
		const asked = await calendars.askMine(
			self('gopal'),
			'2026-12-01',
			times(at('2026-12-01', '22:00'), at('2026-12-01', '05:00')),
			NOW,
		);
		expect(asked.pending).toMatchObject({ outAt: at('2026-12-02', '05:00') });
	});

	it('the store’s month says from which day on its reader may change days', async () => {
		const { attendance } = build();
		const from = async (who: never) => (await attendance.grid(who, '2026-11', 'loc_gariahat', NOW)).changeFrom;
		expect([await from(manager), await from(deputy), await from(accountant)]).toEqual([
			'2026-11-02',
			'2026-11-02',
			null,
		]);
	});
});

describe('days of a whole location (date rules)', () => {
	it('everyone is marked for a day that has come, no further back than its reader may go', async () => {
		const { attendance } = build();
		const everyone = (day: string) =>
			refusedDay(
				attendance.markEveryone(
					deputy,
					'loc_gariahat',
					day,
					{ status: 'present', reason: 'Machine down' },
					NOW,
				),
			);
		expect(await everyone('2026-12-03')).toMatchObject({ code: 'date_after_today', path: 'day' });
		expect(await everyone('2026-11-01')).toMatchObject({ code: 'date_past_role_limit', first: '2026-11-02' });
		expect(await everyone('2026-12-01')).toBe('taken');
	});

	it('a closed day is a plan: up to a year ahead, and any day back', async () => {
		const { attendance, marked } = build();
		const close = (day: string) =>
			refusedDay(
				attendance.markDay(
					deputy,
					day,
					{ kind: 'closed', locationIds: ['loc_gariahat'], reason: 'Flooded street', paid: true },
					NOW,
				),
			);
		expect(await close('2027-12-03')).toMatchObject({
			code: 'date_beyond_horizon',
			field: 'attendance.calendarDay',
			last: '2027-12-02',
		});
		expect(marked.save).not.toHaveBeenCalled();
		expect([await close('2027-12-02'), await close('2026-08-14')]).toEqual(['taken', 'taken']);
	});
});

describe('the month a penalty is added to (date rules)', () => {
	const given = { id: 'late_2026-10-20', on: '2026-10-20', action: { kind: 'without_pay', days: 1 } };
	const penalties = () => {
		const kept = new Map<string, PenaltyMonth>();
		return {
			fired: async () => ({ set: null, fired: [given] }),
			taken: async () => ({ record: null, leaveByType: {}, withoutPay: 0 }),
			store: {
				get: async (employeeId: string, month: string) => kept.get(`${employeeId}_${month}`) ?? null,
				range: async () => [],
				save: vi.fn(async (m: PenaltyMonth) => {
					kept.set(m.id, m);
					return m;
				}),
			},
		};
	};
	const add: PenaltyCorrectionWrite = { kind: 'add', leaveKey: null, days: 1, reason: 'Left the till open' };

	it('is this month at the latest and never before the person joined, whoever adds it', async () => {
		const rules = penalties();
		const { attendance } = build(rules);
		const into = (who: never, employeeId: string, month: string, write = add, now = NOW) =>
			refusedDay(attendance.correctPenalty(who, employeeId, month, write, now));
		for (const who of [manager, accountant])
			expect(await into(who, 'rina', '2027-01')).toEqual({
				code: 'date_after_today',
				path: 'month',
				field: 'attendance.month',
				sent: '2027-01',
				first: '2019-03',
				last: '2026-12',
			});
		expect(await into(manager, 'gopal', '2026-10')).toMatchObject({
			code: 'date_before_event',
			first: '2026-11',
			last: '2026-12',
		});
		expect(await into(manager, 'mita', '2027-01', add, new Date('2027-01-20T05:35:00.000Z'))).toMatchObject({
			code: 'date_after_event',
			last: '2026-12',
		});
		expect(rules.store.save).not.toHaveBeenCalled();
		// 00:10 on 1 January in India, still December in UTC: January has begun.
		expect(await into(manager, 'rina', '2027-01', add, new Date('2026-12-31T18:40:00.000Z'))).toBe('taken');
		expect([await into(manager, 'rina', '2026-12'), await into(manager, 'gopal', '2026-11')]).toEqual([
			'taken',
			'taken',
		]);
	});

	it('one the rules gave is taken back in any month: a joining day put right later doesn’t keep it', async () => {
		const { attendance } = build(penalties());
		const cancel = { kind: 'cancel', penaltyId: given.id, reason: 'Joined in November' } as const;
		expect(await refusedDay(attendance.correctPenalty(manager, 'gopal', '2026-10', cancel, NOW))).toBe('taken');
	});

	it('the month’s view says how far a penalty may be added', async () => {
		const { attendance } = build(penalties());
		const until = async (now: Date) =>
			(await attendance.penaltyView(manager, '2027-01', 'loc_gariahat', now)).addUntil;
		expect(await until(NOW)).toBe('2026-12');
		expect(await until(new Date('2026-12-31T18:40:00.000Z'))).toBe('2027-01');
	});
});

describe('a whole month of attendance (date rules)', () => {
	const COMING = {
		code: 'date_after_today',
		path: 'month',
		field: 'attendance.month',
		sent: '2027-01',
		first: undefined,
		last: '2026-12',
	};

	it('is locked once it has begun: a month still to come is refused before anything is counted', async () => {
		// Nobody on the roll: such a month has no day without an answer, which is all that held the lock.
		const { attendance, locked } = build(null, []);
		const lock = (month: string, now = NOW) => refusedDay(attendance.lock(accountant, month, now));
		expect(await lock('2027-01')).toEqual(COMING);
		expect(await lock('2031-05')).toMatchObject({ code: 'date_after_today', last: '2026-12' });
		expect(locked).not.toHaveBeenCalled();
		// The running month may be locked before its last day; 00:10 on 1 January in India is still December in UTC.
		expect(await lock('2026-12')).toBe('taken');
		expect(await lock('2027-01', new Date('2026-12-31T18:40:00.000Z'))).toBe('taken');
		expect(locked.mock.calls.map(([month]) => month.month)).toEqual(['2026-12', '2027-01']);
	});

	it('is read from the biometric machine’s report once it has begun, the first look at the file too', async () => {
		const { attendance } = build();
		const upload = (month: string) =>
			attendance.biometric(
				accountant,
				{
					locationId: 'loc_gariahat',
					month,
					fileName: 'Machine.csv',
					fileBase64: Buffer.from('ID,Date,In,Out').toString('base64'),
					columns: null,
					replaceHand: false,
					confirm: false,
				},
				NOW,
			);
		expect(await refusedDay(upload('2027-01'))).toEqual(COMING);
		expect(await upload('2026-12')).toMatchObject({ headings: ['ID', 'Date', 'In', 'Out'], columns: null });
	});
});

describe('days of leave (date rules)', () => {
	it('asked for from one day to another: each end says what is wrong with it', async () => {
		const { attendance } = build();
		const ask = (from: string, to: string) => ({ leaveKey: 'LOP', from, to, half: false, reason: '' });
		expect(await refusedDay(attendance.askLeave(self('rina'), ask('2026-11-24', '2026-11-26'), NOW))).toMatchObject(
			{
				code: 'date_past_role_limit',
				path: 'from',
				field: 'attendance.leaveDay',
				first: '2026-11-25',
				last: '2027-12-02',
			},
		);
		expect(
			await refusedDay(attendance.leaveForOther(manager, 'rina', ask('2026-11-01', '2026-11-03'), NOW)),
		).toMatchObject({ path: 'from', field: 'attendance.leaveDayFor', first: '2026-11-02' });
		expect(
			await refusedDay(attendance.leaveForOther(manager, 'mita', ask('2026-12-09', '2026-12-11'), NOW)),
		).toMatchObject({ code: 'date_after_event', path: 'to', last: '2026-12-10' });
		expect(await refusedDay(attendance.askLeave(self('rina'), ask('2026-11-25', '2026-11-26'), NOW))).toBe('taken');
	});

	it('the form gets the first and the last day it may offer, and a request outside them is refused', async () => {
		const { leave } = build();
		expect((await leave.form(self('rina'), null, NOW)).open).toEqual({ first: '2026-11-25', last: '2027-12-02' });
		expect((await leave.form(manager, 'mita', NOW)).open).toEqual({ first: '2026-11-02', last: '2026-12-10' });
		const write = (day: string) => LeaveRequestWrite.parse({ leaveKey: 'LOP', days: [{ day, part: 'full' }] });
		expect(await code(leave.askMine(self('rina'), write('2026-11-24'), NOW))).toBe('leave_too_far_back');
		expect(await code(leave.askMine(self('rina'), write('2026-11-25'), NOW))).toBe('taken');
		expect(await code(leave.askFor(manager, 'rina', write('2026-11-24'), NOW))).toBe('taken');
		expect(await code(leave.askFor(manager, 'rina', write('2027-12-03'), NOW))).toBe('leave_too_far_ahead');
	});
});
