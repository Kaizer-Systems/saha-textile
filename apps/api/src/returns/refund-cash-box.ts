import type { ChartOfAccounts } from '@saha-textile/contracts';
import { ledgerClass } from '@saha-textile/core-domain';

import type { AuthenticatedPrincipal } from '../auth/session.guard';
import type { CashPayments } from '../cash/cash-payments';
import { cashPaymentsOf } from '../payroll/money-ledger';

/** Whether money moved through this ledger is cash in hand: it goes by the ledger, not by what the payment is called. */
export function isCashBox(chart: ChartOfAccounts, ledgerId: string): boolean {
	const ledger = chart.ledgers.find((one) => one.id === ledgerId);
	return !!ledger && ledgerClass(ledger, chart.groups) === 'cash';
}

/**
 * R4-18: money given back to a customer out of cash leaves a cash box only at a location the person works at, the rule
 * every other payment in cash keeps (`CashPayments.leaves`). Money that comes in keeps it too, since a box is counted
 * by the people beside it: a refund the buyer gave back, what a courier or a carrier paid for lost pieces, what a
 * customer pays back after a lost dispute, the price of an asset sold. So does an asset bought out of a box. It goes by
 * the ledger, not by what the payment is called: a refund "by bank transfer" may name a cash ledger too. What the
 * system does by itself has no person (`actorId` null) and is not checked; a person whose rights were not handed on has
 * no location, so a box is refused. The timed round leaves a refund out of a box alone
 * (`RefundVouchersService.leavesCashBox`).
 */
export async function refuseOthersCashBox(
	cash: Pick<CashPayments, 'leaves'> | null,
	chart: ChartOfAccounts,
	ledgerId: string,
	actorId: string | null,
	principal: AuthenticatedPrincipal | undefined,
): Promise<void> {
	if (!actorId) return;
	if (isCashBox(chart, ledgerId)) await cashPaymentsOf(cash).leaves(ledgerId, principal);
}
