import type { Ledger } from '@saha-textile/contracts';
import type { GeneralLedgerRepository } from '@saha-textile/core-domain';

import type { LedgerService } from './ledger.service';

/** What two ledgers of a group may not share: the name, as an import matches it (case and outer spaces don't count). */
export const nameInGroup = ({ groupId, name }: { groupId: string | undefined; name: string }): string =>
	`${groupId}\n${name.trim().toLowerCase()}`;

/** The active ledgers of a group that carry a name. */
export function ledgersNamed(ledgers: readonly Ledger[], groupId: string | undefined, name: string): Ledger[] {
	const wanted = nameInGroup({ groupId, name });
	return ledgers.filter((ledger) => ledger.active && nameInGroup(ledger) === wanted);
}

/** The id of the ledger the system makes for a role the first time something posts to it: one, so it is made once. */
export const roleLedgerId = (role: string): string => `led_role_${role}`;

/**
 * The ledger of a new bank account or cash box: one of its name that a refused save left with nothing on it, else a new
 * one. `taken` are the ledgers others of the kind have. Asked for before the step that saves the account or the box: a
 * ledger is saved on its own, and the step runs again when somebody else saves at that moment.
 */
export async function ledgerOfItsOwn(
	ledger: Pick<LedgerService, 'chart' | 'addLedger'>,
	books: Pick<GeneralLedgerRepository, 'ledgerInUse'>,
	write: { name: string; groupId: string; active: boolean },
	taken: ReadonlySet<string>,
	by: string | null,
): Promise<string> {
	if (write.active)
		for (const { id, systemKey } of ledgersNamed((await ledger.chart()).ledgers, write.groupId, write.name))
			if (!systemKey && !taken.has(id) && !(await books.ledgerInUse(id))) return id;
	return (await ledger.addLedger({ ...write, expectedUpdatedAt: null }, by)).id;
}
