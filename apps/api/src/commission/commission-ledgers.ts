import { BadRequestException } from '@nestjs/common';
import { COMMISSION_LEDGERS, rolesOf } from '@saha-textile/core-domain';

import { accountsRefusal } from '../ledger/accounts-refusal';
import type { LedgerService } from '../ledger/ledger.service';

/** The two ledgers Sales commission posts to (decision S9): the expense, and what is owed until payroll pays it. */
export interface CommissionLedgerIds {
	expense: string;
	onHold: string;
}

/**
 * A commission ledger by its role, else by name in its group, made (with its role) when the chart doesn't have it, as
 * the payroll ledgers are (`payrollLedger`): the expense is found by role, so a ledger renamed on Accounts › Ledgers is
 * still the same one.
 */
export async function commissionLedger(
	ledger: Pick<LedgerService, 'chart' | 'addLedger'>,
	which: keyof typeof COMMISSION_LEDGERS,
	by: string | null,
): Promise<string> {
	const { role, name, group } = COMMISSION_LEDGERS[which];
	const chart = await ledger.chart();
	const playing = chart.ledgers.find((l) => l.active !== false && rolesOf(l).includes(role));
	if (playing) return playing.id;
	const holder = chart.groups.find((g) => g.systemKey === group);
	if (!holder) throw new BadRequestException(accountsRefusal('books_not_set_up'));
	const found = chart.ledgers.find((l) => l.groupId === holder.id && l.name === name);
	if (found) return found.id;
	return (await ledger.addLedger({ name, groupId: holder.id, active: true, expectedUpdatedAt: null }, by, [role])).id;
}

/** Both ledgers, the expense first. */
export async function commissionLedgers(
	ledger: Pick<LedgerService, 'chart' | 'addLedger'>,
	by: string | null,
): Promise<CommissionLedgerIds> {
	const expense = await commissionLedger(ledger, 'expense', by);
	return { expense, onHold: await commissionLedger(ledger, 'onHold', by) };
}
