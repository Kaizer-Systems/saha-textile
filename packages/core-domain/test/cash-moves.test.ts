import { describe, expect, it } from 'vitest';

import { cashRank, moveApprovalProblem, moveArrivalPosting, overCashLimit } from '../src';

/** Brief 26 B4, B5: who may approve a deposit or move, what a move posts when it arrives, and a cash limit. */

describe('two people for a deposit or a move (B5)', () => {
	it('ranks staff, manager, accountant and the super admin', () => {
		expect(
			[
				{ superAdmin: false, permissions: ['cash.count'] },
				{ superAdmin: false, permissions: ['cash.manage'] },
				{ superAdmin: false, permissions: ['cash.manage', 'accounts.edit'] },
				{ superAdmin: true, permissions: [] },
				{ superAdmin: false },
			].map(cashRank),
		).toEqual([0, 1, 2, 3, 0]);
	});

	it('lets a second person at least as senior approve, never the maker, and only while it waits', () => {
		const request = { madeBy: 'adm_rina', makerRank: 1, status: 'waiting' as const };
		const manager = { userId: 'adm_meera', rank: 1, manager: true };
		expect(moveApprovalProblem(request, manager)).toBeNull();
		expect(moveApprovalProblem(request, { ...manager, userId: 'adm_rina' })).toBe('cash_move_self_approval');
		expect(moveApprovalProblem({ ...request, makerRank: 2 }, manager)).toBe('cash_move_approver_junior');
		expect(moveApprovalProblem(request, { ...manager, manager: false })).toBe('cash_move_needs_manager');
		expect(moveApprovalProblem({ ...request, status: 'approved' }, manager)).toBe('cash_move_not_waiting');
	});

	it('posts what arrived to the receiving box, a shortfall to cash short and over, and never more than was sent', () => {
		const from = { id: 'led_till' };
		const to = { id: 'led_bar' };
		expect(moveArrivalPosting(100_000, 100_000, from, to)).toEqual([
			{ ledger: to, debitPaise: 100_000, creditPaise: 0 },
			{ ledger: from, debitPaise: 0, creditPaise: 100_000 },
		]);
		expect(moveArrivalPosting(100_000, 0, from, to)).toEqual([
			{ ledger: { role: 'cash_short_over' }, debitPaise: 100_000, creditPaise: 0 },
			{ ledger: from, debitPaise: 0, creditPaise: 100_000 },
		]);
		expect(moveArrivalPosting(100_000, 100_100, from, to)).toBe('cash_move_more_than_sent');
	});
});

describe('a location cash limit (B4)', () => {
	it('is passed only above it, and never without one', () => {
		expect([
			overCashLimit(5_000_001, 50_000),
			overCashLimit(5_000_000, 50_000),
			overCashLimit(9_999_999_999, null),
		]).toEqual([true, false, false]);
	});
});
