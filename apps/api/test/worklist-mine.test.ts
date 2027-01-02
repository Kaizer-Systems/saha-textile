import { describe, expect, it, vi } from 'vitest';

import { WorklistController, WorklistService } from '../src/payroll/worklist';
import { inSteps } from './steps';

/**
 * The worklist's tabs and "Asked by me" (brief 26 N1, N2): transfers to approve and expense claims to decide on the
 * worklist of those who may, each person's own requests still waiting on someone else, and a transfer answered from
 * its row.
 */

const refusal = (code: string) => ({ response: { message: code } });
const now = new Date('2026-11-25T06:00:00.000Z');
const me = { userId: 'adm_rina', permissions: [] } as never;
const approver = {
	userId: 'adm_boss',
	permissions: ['attendance.approve', 'transfer.manage', 'cash.manage'],
} as never;

const TRANSFERS = [
	{
		id: 'tr_1',
		number: 'TR/26-27/000004',
		fromName: 'Barasat',
		toName: 'Gariahat',
		version: 3,
		requestedBy: 'adm_rina',
		createdAt: '2026-11-21T06:00:00.000Z',
	},
	{
		id: 'tr_2',
		number: 'TR/26-27/000005',
		fromName: 'Gariahat',
		toName: 'Barasat',
		version: 0,
		requestedBy: 'adm_amit',
		createdAt: '2026-11-22T06:00:00.000Z',
	},
];
const CLAIMS = [
	{
		id: 'ec_1',
		number: 'EC/26-27/000002',
		staffName: 'Rina',
		amountPaise: 450_50,
		whatFor: 'Courier',
		staffUserId: 'adm_rina',
		spentOn: '2026-11-20',
	},
	{
		id: 'ec_2',
		number: 'EC/26-27/000003',
		staffName: 'Amit',
		amountPaise: 120_00,
		whatFor: 'Tea',
		staffUserId: 'adm_amit',
		spentOn: '2026-11-23',
	},
];
const pendingDay = (employeeId: string, day: string, pending: Record<string, unknown>) => ({
	id: `${employeeId}_${day}`,
	employeeId,
	day,
	locationId: 'loc_gariahat',
	status: 'absent',
	pending: {
		status: 'present',
		leaveKey: null,
		inAt: null,
		outAt: null,
		reason: 'Forgot to mark',
		askedBy: 'adm_rina',
		askedAt: '2026-11-18T06:00:00.000Z',
		...pending,
	},
});
const correction = (id: string, change: Record<string, unknown>, askedAt: string) => ({
	record: { employeeId: 'rina', month: '2026-11', locationId: 'loc_gariahat' },
	correction: { id, change: { reason: 'Bus late', ...change }, askedBy: 'adm_rina', askedAt, status: 'waiting' },
});

function worklist(options: { services?: boolean } = {}) {
	const attendance = {
		pending: vi.fn(async () => [pendingDay('amit', '2026-11-19', { askedBy: 'adm_amit' })]),
		decide: vi.fn(),
		waitingPenalties: vi.fn(async () => []),
		decidePenalty: vi.fn(),
		myRequests: vi.fn(async () => [
			pendingDay('rina', '2026-11-18', {}),
			pendingDay('rina', '2026-11-30', { status: 'leave', leaveKey: 'CL', askedAt: '2026-11-24T06:00:00.000Z' }),
			// Half a day's SL asked for someone no longer on the register: named by their id.
			pendingDay('ghost', '2026-11-29', { status: 'half', leaveKey: 'SL', askedAt: '2026-11-23T06:00:00.000Z' }),
		]),
		myPenaltyRequests: vi.fn(async () => [
			correction('pc_add', { kind: 'add', leaveKey: 'CL', days: 1 }, '2026-11-10T06:00:00.000Z'),
			correction('pc_unpaid', { kind: 'add', leaveKey: null, days: 2 }, '2026-11-11T06:00:00.000Z'),
			correction(
				'pc_reduce',
				{ kind: 'reduce', penaltyId: 'late_2026-11-04', days: 0 },
				'2026-11-12T06:00:00.000Z',
			),
			correction('pc_cancel', { kind: 'cancel', penaltyId: 'late_2026-11-05' }, '2026-11-13T06:00:00.000Z'),
		]),
	};
	const stock = {
		list: vi.fn(async () => ({
			items: [
				{
					id: 'adj_1',
					title: 'Baluchari saree',
					quantity: 2,
					kind: 'write_off',
					requestedBy: 'adm_rina',
					requestedAt: '2026-11-15T06:00:00.000Z',
				},
				{
					id: 'adj_2',
					title: 'Tant saree',
					quantity: 1,
					kind: 'write_off',
					requestedBy: 'adm_amit',
					requestedAt: '2026-11-16T06:00:00.000Z',
				},
			],
		})),
	};
	const transfers = {
		list: vi.fn(async () => ({ items: TRANSFERS })),
		decide: vi.fn(async () => ({})),
	};
	const claims = { list: vi.fn(async () => ({ items: CLAIMS })) };
	const services = options.services === false ? [] : [transfers as never, claims as never];
	const service = new WorklistService(
		attendance as never,
		{ list: async () => [] } as never,
		{
			list: async () => [
				{ id: 'rina', name: 'Rina Das' },
				{ id: 'amit', name: 'Amit Sen' },
			],
			get: vi.fn(),
			save: vi.fn(),
		} as never,
		{ list: async () => [] } as never,
		{ forMonth: async () => ({ states: [] }) } as never,
		stock as never,
		{ append: vi.fn() } as never,
		inSteps,
		...services,
	);
	return { service, attendance, stock, transfers, claims };
}

describe('transfers and expense claims on the worklist (N2)', () => {
	it('lists transfers asked for to those who approve them, and claims waiting to those who manage cash', async () => {
		const { service, transfers, claims } = worklist();
		const rows = await service.rows(approver, now);
		const query = { from: '2020-01-01', to: '2026-11-25', search: '', page: 1, pageSize: 200 };
		expect(transfers.list).toHaveBeenCalledWith({ ...query, chip: 'requested' }, approver);
		expect(claims.list).toHaveBeenCalledWith({ ...query, chip: 'waiting' }, approver);
		expect(rows.find((r) => r.id === 'transfer_request:tr_1')).toEqual({
			id: 'transfer_request:tr_1',
			kind: 'transfer_request',
			needs: 'approve',
			area: 'stock',
			params: { number: 'TR/26-27/000004', from: 'Barasat', to: 'Gariahat', version: 3 },
			askedBy: 'adm_rina',
			// No user store in this composition: the id stands for the name (payfix bug 7).
			askedByName: 'adm_rina',
			since: '2026-11-21T06:00:00.000Z',
			open: { path: ['/transfers'], query: { id: 'tr_1' } },
			answerable: true,
		});
		expect(rows.find((r) => r.id === 'expense_claim:ec_1')).toEqual({
			id: 'expense_claim:ec_1',
			kind: 'expense_claim',
			needs: 'approve',
			area: 'purchases',
			params: { number: 'EC/26-27/000002', name: 'Rina', amount: 450.5, what: 'Courier' },
			askedBy: 'adm_rina',
			askedByName: 'adm_rina',
			since: '2026-11-20',
			open: { path: ['/cash/claims'], query: { id: 'ec_1' } },
			answerable: false,
		});
		// A day's change waits under the attendance tab.
		expect(rows.find((r) => r.kind === 'attendance_change')?.area).toBe('attendance');
	});

	it('lists neither without the permission, or without the transfers and claims services', async () => {
		const { service, transfers, claims } = worklist();
		const attendanceOnly = { userId: 'adm_boss', permissions: ['attendance.approve'] } as never;
		expect((await service.rows(attendanceOnly, now)).map((r) => r.kind)).toEqual(['attendance_change']);
		expect([transfers.list, claims.list].map((f) => f.mock.calls.length)).toEqual([0, 0]);
		const without = await worklist({ services: false }).service.rows(approver, now);
		expect(without.map((r) => r.kind)).toEqual(['attendance_change']);
	});
});

describe('asked by me (N1)', () => {
	it('lists what I asked for that still waits, newest first, none of it answerable by me', async () => {
		const { service, attendance, stock } = worklist();
		const rows = await service.mine(me, now);
		expect(attendance.myRequests).toHaveBeenCalledWith(me);
		expect(stock.list).toHaveBeenCalledWith({ status: 'pending', page: 1, pageSize: 200 });
		expect(rows.map((r) => [r.id, r.needs, r.answerable])).toEqual([
			['leave_asked:rina_2026-11-30', 'waiting', false],
			['leave_asked:ghost_2026-11-29', 'waiting', false],
			['transfer_request:tr_1', 'waiting', false],
			['expense_claim:ec_1', 'waiting', false],
			['attendance_change:rina_2026-11-18', 'waiting', false],
			['stock_approval:adj_1', 'waiting', false],
			['penalty_correction:rina.2026-11.pc_cancel', 'waiting', false],
			['penalty_correction:rina.2026-11.pc_reduce', 'waiting', false],
			['penalty_correction:rina.2026-11.pc_unpaid', 'waiting', false],
			['penalty_correction:rina.2026-11.pc_add', 'waiting', false],
		]);
		const of = (id: string) => rows.find((r) => r.id === id);
		expect(of('leave_asked:rina_2026-11-30')).toMatchObject({
			kind: 'leave_asked',
			area: 'attendance',
			askedBy: 'adm_rina',
			params: { name: 'Rina Das', day: '2026-11-30', from: 'unmarked', to: 'leave', leave: 'CL' },
			open: { path: ['/payroll/attendance'], query: { month: '2026-11', locationId: 'loc_gariahat' } },
		});
		expect(of('attendance_change:rina_2026-11-18')?.params).toMatchObject({ to: 'present', leave: '' });
		expect(of('leave_asked:ghost_2026-11-29')?.params).toMatchObject({ name: 'ghost', to: 'half', leave: 'SL' });
		expect(
			rows
				.filter((r) => r.kind === 'penalty_correction')
				.map((r) => [r.params['change'], r.params['days'], r.params['leave']]),
		).toEqual([
			['cancel', 0, ''],
			['reduce', 0, ''],
			['add', 2, ''],
			['add', 1, 'CL'],
		]);
		expect(of('penalty_correction:rina.2026-11.pc_add')).toMatchObject({
			area: 'attendance',
			params: { name: 'Rina Das', month: '2026-11', reason: 'Bus late' },
			open: {
				path: ['/payroll/attendance'],
				query: { month: '2026-11', locationId: 'loc_gariahat', tab: 'penalties' },
			},
		});
		expect(of('stock_approval:adj_1')).toMatchObject({
			area: 'stock',
			params: { title: 'Baluchari saree', quantity: 2, kind: 'write_off' },
			open: { path: ['/stock/approvals'], query: { id: 'adj_1' } },
		});
	});

	it('lists nothing without a signed-in person, and only my own transfers and claims', async () => {
		expect(await worklist().service.mine(undefined, now)).toEqual([]);
		const amit = { userId: 'adm_amit', permissions: [] } as never;
		const { service, attendance } = worklist({ services: true });
		attendance.myRequests.mockResolvedValueOnce([]);
		attendance.myPenaltyRequests.mockResolvedValueOnce([]);
		expect((await service.mine(amit, now)).map((r) => r.id)).toEqual([
			'expense_claim:ec_2',
			'transfer_request:tr_2',
			'stock_approval:adj_2',
		]);
		const plain = worklist({ services: false });
		plain.attendance.myRequests.mockResolvedValueOnce([]);
		plain.attendance.myPenaltyRequests.mockResolvedValueOnce([]);
		expect((await plain.service.mine(amit, now)).map((r) => r.id)).toEqual(['stock_approval:adj_2']);
	});
});

describe('answering a transfer from its row (N2)', () => {
	it('approves or turns it down at the version shown, with the reason given', async () => {
		const { service, transfers } = worklist();
		expect(await service.answer(approver, 'transfer_request:tr_1', true)).toEqual({ done: true });
		await service.answer(approver, 'transfer_request:tr_2', false, 'Stock needed here');
		expect(transfers.decide.mock.calls).toEqual([
			['tr_1', { approve: true, reason: '', version: 3 }, approver],
			['tr_2', { approve: false, reason: 'Stock needed here', version: 0 }, approver],
		]);
	});

	it('finds a transfer gone from the worklist gone, and answers none without the transfers service', async () => {
		await expect(worklist().service.answer(approver, 'transfer_request:tr_9', true)).rejects.toMatchObject(
			refusal('worklist_item_gone'),
		);
		await expect(
			worklist({ services: false }).service.answer(approver, 'transfer_request:tr_1', true),
		).rejects.toMatchObject(refusal('worklist_not_answerable'));
	});

	it('passes the reason of a ✕ on, and serves what I asked for', () => {
		const worklistService = { answer: vi.fn(() => 'answered'), mine: vi.fn(() => 'mine') };
		const c = new WorklistController(worklistService as never);
		expect(c.reject('transfer_request:tr_1', { reason: 'Not now' }, approver)).toBe('answered');
		expect(worklistService.answer).toHaveBeenCalledWith(approver, 'transfer_request:tr_1', false, 'Not now');
		expect(c.mine(me)).toBe('mine');
		expect(worklistService.mine).toHaveBeenCalledWith(me);
		expect(Reflect.getMetadata('path', WorklistController.prototype.mine)).toBe('mine');
	});
});
