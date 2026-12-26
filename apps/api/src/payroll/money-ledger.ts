import { BadRequestException } from '@nestjs/common';
import type { ChartOfAccounts } from '@saha-textile/contracts';

import type { AuthenticatedPrincipal } from '../auth/session.guard';
import { groupPlays, isBank, ledgersUnder } from '../cash/cash-books';
import type { CashPayments } from '../cash/cash-payments';
import { accountsRefusal } from '../ledger/accounts-refusal';

const isCash = (chart: ChartOfAccounts, ledgerId: string): boolean =>
	ledgersUnder(chart, 'cash_in_hand').some((l) => l.id === ledgerId);

/**
 * Whether money can leave from, or come back into, a ledger: a bank or overdraft account, or cash in hand, each found
 * by the role its group plays. Net pay, a bonus, an advance and money received back are paid from or into one of
 * these and nothing else: a payment credited to any other ledger would take money out of an account that holds none.
 */
export function isCashOrBank(chart: ChartOfAccounts, ledgerId: string): boolean {
	return isBank(chart, ledgerId) || isCash(chart, ledgerId);
}

/** Whether a ledger is a bank, overdraft or cash ledger, also one switched off since: what an entry of before paid from. */
export function holdsMoney(chart: ChartOfAccounts, ledgerId: string): boolean {
	const ledger = chart.ledgers.find((l) => l.id === ledgerId);
	return (
		!!ledger &&
		['cash_in_hand', 'bank_accounts', 'bank_od'].some((role) => groupPlays(chart.groups, ledger.groupId, role))
	);
}

/** `CashPayments`, for a payment in cash: a service built by hand without it refuses cash, never skips its checks. */
export function cashPaymentsOf<T extends Partial<CashPayments>>(cash: T | null): T {
	if (!cash) throw new BadRequestException(accountsRefusal('cash_payments_unavailable'));
	return cash;
}

/**
 * Whether money paid to staff, or received back from them, through a cash or bank ledger moves as cash. Through a cash
 * box, only one at a location the person works at (`CashPayments.leaves`).
 */
export async function movesAsCash(
	cash: Pick<CashPayments, 'leaves'> | null,
	chart: ChartOfAccounts,
	ledgerId: string,
	principal: AuthenticatedPrincipal | undefined,
): Promise<boolean> {
	if (!isCash(chart, ledgerId)) return false;
	await cashPaymentsOf(cash).leaves(ledgerId, principal);
	return true;
}
