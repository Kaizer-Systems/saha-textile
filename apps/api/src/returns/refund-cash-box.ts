import type { ChartOfAccounts } from '@saha-textile/contracts';
import { ledgerClass } from '@saha-textile/core-domain';

import type { AuthenticatedPrincipal } from '../auth/session.guard';
import type { CashPayments } from '../cash/cash-payments';
import { cashPaymentsOf } from '../payroll/money-ledger';

/**
 * R4-18: money given back to a customer out of cash leaves a cash box only at a location the person works at, the rule
 * every other payment in cash keeps (`CashPayments.leaves`). It goes by the ledger, not by what the refund is called: a
 * refund "by bank transfer" may name a cash ledger too. A refund the system makes by itself has no person (`actorId`
 * null) and is not checked; a person whose rights were not handed on has no location, so a box is refused.
 */
export async function refuseOthersCashBox(
	cash: Pick<CashPayments, 'leaves'> | null,
	chart: ChartOfAccounts,
	ledgerId: string,
	actorId: string | null,
	principal: AuthenticatedPrincipal | undefined,
): Promise<void> {
	if (!actorId) return;
	const ledger = chart.ledgers.find((one) => one.id === ledgerId);
	if (ledger && ledgerClass(ledger, chart.groups) === 'cash') await cashPaymentsOf(cash).leaves(ledgerId, principal);
}
