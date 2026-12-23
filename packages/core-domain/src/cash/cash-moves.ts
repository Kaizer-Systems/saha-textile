import type { CashMoveRequest } from '@saha-textile/contracts';

import type { CashLedgerRef, CashPostingLine } from './cash-rules';

/**
 * Brief 26 B4, B5: a location's cash limit, and deposits and moves made by one person and approved by another. The
 * approver is never the person who made it and never junior to them: staff, then manager (`cash.manage`), then
 * accountant (`accounts.edit`), then the super admin.
 */

export function cashRank(person: { superAdmin: boolean; permissions?: readonly string[] }): number {
	const permissions = person.permissions ?? [];
	if (person.superAdmin) return 3;
	if (permissions.includes('accounts.edit')) return 2;
	return permissions.includes('cash.manage') ? 1 : 0;
}

/** Why this person may not approve the request; null when they may. */
export function moveApprovalProblem(
	request: Pick<CashMoveRequest, 'madeBy' | 'makerRank' | 'status'>,
	checker: { userId: string | null; rank: number; manager: boolean },
): string | null {
	if (request.status !== 'waiting') return 'cash_move_not_waiting';
	if (!checker.manager) return 'cash_move_needs_manager';
	if (checker.userId === request.madeBy) return 'cash_move_self_approval';
	return checker.rank < request.makerRank ? 'cash_move_approver_junior' : null;
}

/**
 * A move confirmed at the other end: the receiving box takes what arrived, the sending box gives what was sent, and a
 * shortfall goes to cash short and over. More than was sent can't arrive.
 */
export function moveArrivalPosting(
	sentPaise: number,
	receivedPaise: number,
	fromBox: CashLedgerRef,
	toBox: CashLedgerRef,
): CashPostingLine[] | 'cash_move_more_than_sent' {
	if (receivedPaise > sentPaise) return 'cash_move_more_than_sent';
	const short = sentPaise - receivedPaise;
	return [
		...(receivedPaise ? [{ ledger: toBox, debitPaise: receivedPaise, creditPaise: 0 }] : []),
		...(short ? [{ ledger: { role: 'cash_short_over' }, debitPaise: short, creditPaise: 0 }] : []),
		{ ledger: fromBox, debitPaise: 0, creditPaise: sentPaise },
	];
}

/** B4: the cash in a location's boxes is above its limit (none set: never). */
export function overCashLimit(heldPaise: number, limitINR: number | null): boolean {
	return limitINR !== null && heldPaise > Math.round(limitINR * 100);
}
