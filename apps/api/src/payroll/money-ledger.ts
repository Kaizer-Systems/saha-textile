import type { ChartOfAccounts } from '@saha-textile/contracts';

import { isBank, ledgersUnder } from '../cash/cash-books';

/**
 * Whether money can leave from, or come back into, a ledger: a bank or overdraft account, or cash in hand, each found
 * by the role its group plays. Net pay, a bonus, an advance and money received back are paid from or into one of
 * these and nothing else: a payment credited to any other ledger would take money out of an account that holds none.
 */
export function isCashOrBank(chart: ChartOfAccounts, ledgerId: string): boolean {
	return isBank(chart, ledgerId) || ledgersUnder(chart, 'cash_in_hand').some((l) => l.id === ledgerId);
}
