import { BadRequestException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';

import { CashController } from '../src/cash/cash.controller';
import { WorklistService } from '../src/payroll/worklist';
import { inSteps } from './steps';

/**
 * Brief 26 B4, B5 on the worklist: cash above a location's limit, deposits and moves to approve, cash arriving, for
 * people who count or manage cash; answered in the row; and what a person made still waiting on "Asked by me".
 */

const NOW = new Date('2026-11-28T06:00:00.000Z');
const row = (id: string, since: string) => ({ id, since });

const build = (withMoves = true) => {
	const cashMoves = {
		rows: vi.fn(async () => [
			row('cash_deposit:cmr_1', '2026-11-28T05:00:00.000Z'),
			row('cash_over_limit:loc_1', '2026-11-28T06:00:00.000Z'),
		]),
		mine: vi.fn(async () => [row('cash_move:cmr_2', '2026-11-27T05:00:00.000Z')]),
		decide: vi.fn(async () => ({})),
	};
	const attendance = {
		myRequests: vi.fn(async () => []),
		myPenaltyRequests: vi.fn(async () => []),
		decide: vi.fn(async () => ({})),
	};
	const service = new WorklistService(
		attendance as never,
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
		withMoves ? (cashMoves as never) : null,
	);
	return { service, cashMoves, attendance };
};
const principal = (permissions: string[]) => ({ userId: 'usr_cashier', permissions }) as never;

describe('cash rows on the worklist', () => {
	it('shows cash to approve or arriving to someone who counts cash or manages it, newest first', async () => {
		for (const permissions of [['cash.count'], ['cash.manage']]) {
			const h = build();
			const who = principal(permissions);
			expect((await h.service.rows(who, NOW)).map((r) => r.id)).toEqual([
				'cash_over_limit:loc_1',
				'cash_deposit:cmr_1',
			]);
			expect(h.cashMoves.rows).toHaveBeenCalledWith(who, NOW);
		}
	});

	it('shows none to anyone else, or when cash moves are not part of the books', async () => {
		const h = build();
		expect(await h.service.rows(principal(['attendance.view']), NOW)).toEqual([]);
		expect(h.cashMoves.rows).not.toHaveBeenCalled();
		expect(await build(false).service.rows(principal(['cash.count', 'cash.manage']), NOW)).toEqual([]);
	});
});

describe('answering a cash row', () => {
	it('approves or rejects a deposit or a move made by someone else, with the reason', async () => {
		const h = build();
		const who = principal(['cash.manage']);
		await expect(h.service.answer(who, 'cash_deposit:cmr_1', true)).resolves.toEqual({ done: true });
		await expect(h.service.answer(who, 'cash_move:cmr_2', false, 'Count is short')).resolves.toEqual({
			done: true,
		});
		expect(h.cashMoves.decide.mock.calls).toEqual([
			['cmr_1', true, '', who],
			['cmr_2', false, 'Count is short', who],
		]);
	});

	it('refuses a cash row with no request named, or when cash moves are not part of the books', async () => {
		const who = principal(['cash.manage']);
		await expect(build().service.answer(who, 'cash_deposit', true)).rejects.toBeInstanceOf(BadRequestException);
		await expect(build(false).service.answer(who, 'cash_move:cmr_2', true)).rejects.toBeInstanceOf(
			BadRequestException,
		);
	});
});

describe('cash this person made, still waiting', () => {
	it('lists the deposits and moves they made on "Asked by me"', async () => {
		const h = build();
		const who = principal([]);
		expect((await h.service.mine(who, NOW)).map((r) => r.id)).toEqual(['cash_move:cmr_2']);
		expect(h.cashMoves.mine).toHaveBeenCalledWith(who);
	});

	it('lists none when cash moves are not part of the books', async () => {
		expect(await build(false).service.mine(principal([]), NOW)).toEqual([]);
	});
});

describe('receiving a cash move (B5)', () => {
	it('passes what arrived to the cash moves', async () => {
		const receive = vi.fn(async () => 'received');
		const controller = new CashController({} as never, {} as never, {} as never, { receive } as never, {} as never);
		const body = { receivedPaise: 49_500_00, note: 'One note torn' } as never;
		const who = principal(['cash.count']);
		expect(await controller.receive('cmr_2', body, who)).toBe('received');
		await controller.receive('cmr_3', body);
		expect(receive.mock.calls).toEqual([
			['cmr_2', body, who],
			['cmr_3', body, undefined],
		]);
	});
});
