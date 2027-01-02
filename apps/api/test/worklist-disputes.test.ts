import { BadRequestException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';

import { WorklistService } from '../src/payroll/worklist';
import { inSteps } from './steps';

/**
 * Wallet brief W20 on the worklist: PayPal disputes to confirm and write-offs to approve, under Accounts, each row
 * checking its own permission in the disputes service; ✓ approves a write-off and ✕ declines it with the reason.
 */

const NOW = new Date('2026-11-30T06:00:00.000Z');

const build = (withDisputes = true) => {
	const disputes = {
		worklistRows: vi.fn(async () => [
			{ id: 'dispute_to_confirm:pdp_1', since: '2026-11-30T05:00:00.000Z' },
			{ id: 'write_off_to_approve:pdp_2', since: '2026-11-30T06:00:00.000Z' },
		]),
		answerWriteOff: vi.fn(async () => ({})),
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
		withDisputes ? (disputes as never) : null,
	);
	return { service, disputes };
};
const principal = { userId: 'adm_owner', permissions: ['accounts.post'] } as never;

describe('dispute and write-off rows on the worklist (wallet brief W20)', () => {
	it('adds the disputes service’s rows, newest first, and none when disputes are not part of this composition', async () => {
		const h = build();
		expect((await h.service.rows(principal, NOW)).map((row) => row.id)).toEqual([
			'write_off_to_approve:pdp_2',
			'dispute_to_confirm:pdp_1',
		]);
		expect(h.disputes.worklistRows).toHaveBeenCalledWith(principal);
		expect(await build(false).service.rows(principal, NOW)).toEqual([]);
	});

	it('leaves the dispute rows out when their read fails, so the worklist and its count still answer', async () => {
		const h = build();
		h.disputes.worklistRows.mockRejectedValueOnce(new Error('listWaitingWriteOffs is not a function'));
		await expect(h.service.rows(principal, NOW)).resolves.toEqual([]);
		await expect(h.service.count(principal)).resolves.toEqual({ count: 2 });
	});

	it('approves or declines a write-off in the row, with the reason; without the service the row isn’t answerable', async () => {
		const h = build();
		await expect(h.service.answer(principal, 'write_off_to_approve:pdp_2', true)).resolves.toEqual({ done: true });
		await expect(
			h.service.answer(principal, 'write_off_to_approve:pdp_2', false, 'Try the buyer once more'),
		).resolves.toEqual({ done: true });
		expect(h.disputes.answerWriteOff.mock.calls).toEqual([
			['pdp_2', true, '', principal],
			['pdp_2', false, 'Try the buyer once more', principal],
		]);
		await expect(build(false).service.answer(principal, 'write_off_to_approve:pdp_2', true)).rejects.toBeInstanceOf(
			BadRequestException,
		);
		await expect(h.service.answer(principal, 'write_off_to_approve:', true)).rejects.toBeInstanceOf(
			BadRequestException,
		);
	});
});
