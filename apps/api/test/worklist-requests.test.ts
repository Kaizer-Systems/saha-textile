import { describe, expect, it, vi } from 'vitest';

import { WorklistService, asksOf } from '../src/payroll/worklist';
import { inSteps } from './steps';

/**
 * Payfix (T A, bug 7): one leave request is one worklist row, answered for every day it asked for, and the Asked by
 * column names the person who asked.
 */
const day = (employeeId: string, date: string, pending: Record<string, unknown>) =>
	({
		id: `${employeeId}_${date}`,
		employeeId,
		day: date,
		locationId: 'loc_gariahat',
		status: 'absent',
		pending: {
			status: 'leave',
			leaveKey: 'CL',
			inAt: null,
			outAt: null,
			reason: 'Wedding',
			askedBy: 'adm_rina',
			askedAt: '2026-12-02T05:00:00.000Z',
			...pending,
		},
	}) as never;
// Rina asked for 18-19 Dec at once and for the 9th as a half day later; the manager asked a change to Moumita's day.
const WAITING = [
	day('rina', '2026-12-19', {}),
	day('rina', '2026-12-18', {}),
	day('rina', '2026-12-09', { status: 'half', askedAt: '2026-12-02T06:00:00.000Z' }),
	// Moumita's 19th was marked in (incomplete); her 20th nobody marked.
	{
		...(day('moumita', '2026-11-19', { status: 'present', leaveKey: null, askedBy: 'adm_manager' }) as object),
		status: 'incomplete',
		inAt: '2026-11-19T04:58:00.000Z',
	} as never,
	day('moumita', '2026-11-20', { status: 'present', leaveKey: null, askedBy: 'adm_manager' }),
];

function build(admins: unknown = undefined) {
	const attendance = {
		pending: vi.fn(async () => WAITING),
		myRequests: vi.fn(async () => WAITING.slice(0, 3)),
		decide: vi.fn(async () => ({})),
		waitingPenalties: vi.fn(async () => []),
		myPenaltyRequests: vi.fn(async () => []),
	};
	const people = [
		{ id: 'rina', name: 'Rina Das', userId: 'adm_rina', leftOn: null },
		{ id: 'moumita', name: 'Moumita Ghosh', leftOn: null },
	];
	const service = new WorklistService(
		attendance as never,
		{ list: async () => [] } as never,
		{ list: async () => people } as never,
		{ list: async () => [] } as never,
		{ forMonth: async () => ({ states: [] }) } as never,
		{ list: async () => ({ items: [] }) } as never,
		{ append: vi.fn() } as never,
		inSteps,
		null,
		null,
		null,
		null,
		null,
		null,
		null,
		...(admins === undefined ? [] : [admins as never]),
	);
	return { service, attendance };
}
const owner = { userId: 'adm_owner', permissions: ['attendance.approve'] } as never;
const rina = { userId: 'adm_rina', permissions: ['attendance.use'] } as never;

describe('leave asked over several days (payfix bug 7)', () => {
	it('groups the days one request asked for, and keeps each change to a day on its own', () => {
		expect(asksOf(WAITING).map((a) => [a.first.day, a.last.day, a.days.length, a.leave])).toEqual([
			['2026-11-19', '2026-11-19', 1, false],
			['2026-11-20', '2026-11-20', 1, false],
			['2026-12-09', '2026-12-09', 1, true],
			['2026-12-18', '2026-12-19', 2, true],
		]);
	});

	it('keeps one request of whole days and halves as one row, its days added day by day (L A)', async () => {
		const mixed = [
			day('rina', '2026-12-18', {}),
			day('rina', '2026-12-19', { status: 'half', halfOf: 'second' }),
			day('rina', '2026-12-21', { status: 'half', halfOf: 'first' }),
		];
		expect(asksOf(mixed).map((a) => [a.first.day, a.last.day, a.days.length])).toEqual([
			['2026-12-18', '2026-12-21', 3],
		]);
		const { service, attendance } = build();
		attendance.pending.mockResolvedValueOnce(mixed);
		const rows = await service.rows(owner);
		expect(rows.map((r) => [r.params['day'], r.params['last'], r.params['days']])).toEqual([
			['2026-12-18', '2026-12-21', 2],
		]);
	});

	it('shows one row per request with its first and last day and how many days, the asker by name', async () => {
		const admins = {
			findById: vi.fn(async (id: string) =>
				id === 'adm_rina'
					? { displayName: 'Rina Das' }
					: id === 'adm_manager'
						? { displayName: '', email: 'subhajit@example.test' }
						: null,
			),
		};
		const rows = await build(admins).service.rows(owner);
		const leave = rows.filter((r) => r.kind === 'leave_asked');
		expect(leave.map((r) => [r.id, r.params['day'], r.params['last'], r.params['days'], r.params['to']])).toEqual([
			['leave_asked:rina_2026-12-09', '2026-12-09', '2026-12-09', 0.5, 'half'],
			['leave_asked:rina_2026-12-18', '2026-12-18', '2026-12-19', 2, 'leave'],
		]);
		expect(leave.map((r) => [r.askedBy, r.askedByName])).toEqual([
			['adm_rina', 'Rina Das'],
			['adm_rina', 'Rina Das'],
		]);
		expect(rows.find((r) => r.kind === 'attendance_change')).toMatchObject({
			params: { name: 'Moumita Ghosh', day: '2026-11-19', days: 1, from: 'incomplete', to: 'present' },
			askedByName: 'subhajit@example.test',
		});
		// A day nobody marked has no status of its own: it reads "Not marked" (FC-ATTENDANCE).
		expect(rows.find((r) => r.id === 'attendance_change:moumita_2026-11-20')?.params['from']).toBe('unmarked');
		// Each asker is looked up once.
		expect(admins.findById).toHaveBeenCalledTimes(2);
	});

	it('names an asker by username, else keeps the id when the login is gone or cannot be read', async () => {
		const byUsername = build({ findById: async () => ({ displayName: '', email: '', username: 'rina.das' }) });
		expect((await byUsername.service.rows(owner))[0]?.askedByName).toBe('rina.das');
		const failing = build({ findById: async () => Promise.reject(new Error('down')) });
		expect((await failing.service.rows(owner)).map((r) => r.askedByName)).toContain('adm_rina');
		const gone = build({ findById: async () => null });
		expect((await gone.service.rows(owner)).map((r) => r.askedByName)).toContain('adm_manager');
	});

	it('leaves out what is asked about the reader’s own days, except for an Administrator', async () => {
		const ids = async (who: object) => (await build().service.rows(who as never)).map((r) => r.id).sort();
		const reader = { userId: 'adm_rina', permissions: ['attendance.approve'] };
		const moumita = ['attendance_change:moumita_2026-11-19', 'attendance_change:moumita_2026-11-20'];
		expect(await ids(reader)).toEqual(moumita);
		expect(await ids({ ...reader, administrator: true })).toEqual([
			...moumita,
			'leave_asked:rina_2026-12-09',
			'leave_asked:rina_2026-12-18',
		]);
	});

	it('lists the person’s own requests the same way under Asked by me', async () => {
		const mine = await build().service.mine(rina);
		expect(mine.map((r) => [r.id, r.params['days'], r.askedByName])).toEqual([
			['leave_asked:rina_2026-12-09', 0.5, 'adm_rina'],
			['leave_asked:rina_2026-12-18', 2, 'adm_rina'],
		]);
	});

	it('answers a leave request for every day it asked for, and a change for its own day', async () => {
		const { service, attendance } = build();
		await service.answer(owner, 'leave_asked:rina_2026-12-18', true);
		expect(attendance.decide.mock.calls).toEqual([
			[owner, 'rina', '2026-12-18', true],
			[owner, 'rina', '2026-12-19', true],
		]);
		attendance.decide.mockClear();
		await service.answer(owner, 'attendance_change:moumita_2026-11-20', false);
		expect(attendance.decide.mock.calls).toEqual([[owner, 'moumita', '2026-11-20', false]]);
		// A request answered meanwhile is answered for the day named, which says nothing waits any more.
		attendance.decide.mockClear();
		await service.answer(owner, 'leave_asked:rina_2026-12-25', true);
		expect(attendance.decide.mock.calls).toEqual([[owner, 'rina', '2026-12-25', true]]);
	});
});
