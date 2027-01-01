import { describe, expect, it, vi } from 'vitest';

import { WorklistService } from '../src/payroll/worklist';
import { inSteps } from './steps';

/**
 * Order to Invoice round 4 (approved 23 Dec 2026) on the worklist: money held for a buyer and orders waiting for a
 * manager (the Orders tab), from the held-money service; a failed read leaves only its rows out.
 */

const NOW = new Date('2026-12-23T06:00:00.000Z');

const build = (withOrders = true) => {
	const moneyHeld = {
		worklistRows: vi.fn(async () => [
			{ id: 'order_waiting:ord_1', since: '2026-12-22T00:20:00.000Z' },
			{ id: 'money_held:ord_2', since: '2026-12-22T00:52:00.000Z' },
		]),
	};
	const service = new WorklistService(
		{ myRequests: vi.fn(async () => []), myPenaltyRequests: vi.fn(async () => []) } as never,
		{} as never,
		{ list: async () => [] } as never,
		{} as never,
		{} as never,
		{ list: async () => ({ items: [] }) } as never,
		{} as never,
		inSteps,
		null,
		null,
		null,
		null,
		null,
		null,
		null,
		null,
		null,
		withOrders ? (moneyHeld as never) : null,
	);
	return { service, moneyHeld };
};
const principal = { userId: 'adm_1', permissions: ['order.edit', 'refund.action'] } as never;

describe('order rows on the worklist (round 4)', () => {
	it('adds the Orders rows, newest first, and none when they are not part of this composition', async () => {
		const h = build();
		expect((await h.service.rows(principal, NOW)).map((row) => row.id)).toEqual([
			'money_held:ord_2',
			'order_waiting:ord_1',
		]);
		expect(h.moneyHeld.worklistRows).toHaveBeenCalledWith(principal);
		expect(await build(false).service.rows(principal, NOW)).toEqual([]);
	});

	it('leaves the Orders rows out when their read fails, so the worklist and the bell still answer', async () => {
		const h = build();
		h.moneyHeld.worklistRows.mockRejectedValueOnce(new Error('orders unreadable'));
		await expect(h.service.rows(principal, NOW)).resolves.toEqual([]);
	});
});
