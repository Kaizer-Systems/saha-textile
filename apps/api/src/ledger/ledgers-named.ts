import type { AccountGroup, Ledger } from '@saha-textile/contracts';
import type { GeneralLedgerRepository, TransactionContext } from '@saha-textile/core-domain';

import type { LedgerService } from './ledger.service';

/** What two ledgers of a group may not share: the name, as an import matches it (case and outer spaces don't count). */
export const nameInGroup = ({ groupId, name }: { groupId: string | undefined; name: string }): string =>
	`${groupId}\n${name.trim().toLowerCase()}`;

/** The active ledgers of a group that carry a name. */
function ledgersNamed(ledgers: readonly Ledger[], groupId: string | undefined, name: string): Ledger[] {
	const wanted = nameInGroup({ groupId, name });
	return ledgers.filter((ledger) => ledger.active && nameInGroup(ledger) === wanted);
}

/** The id of the ledger the system makes for a role the first time something posts to it: one, so it is made once. */
export const roleLedgerId = (role: string): string => `led_role_${role}`;

/**
 * The ledger of a new bank account or cash box: one of its name that stands there with nothing on it, else a new one.
 * `taken` are the ledgers others of the kind have. It is read and made in the step that saves the account or the box
 * (`context`), so a save that is refused leaves no ledger behind. The chart doesn't show a new one before that step is
 * saved: an entry the step posts on it is given it (`post`'s `made`).
 */
export async function ledgerOfItsOwn(
	ledger: Pick<LedgerService, 'addLedgerIn'>,
	books: Pick<GeneralLedgerRepository, 'ledgersIn' | 'ledgerInUse'>,
	write: { name: string; group: Pick<AccountGroup, 'id' | 'nature'>; active: boolean },
	taken: ReadonlySet<string>,
	by: string | null,
	context: TransactionContext,
): Promise<Ledger> {
	const { name, group, active } = write;
	if (active)
		for (const standing of ledgersNamed(await books.ledgersIn([group.id], context), group.id, name))
			if (!standing.systemKey && !taken.has(standing.id) && !(await books.ledgerInUse(standing.id, context)))
				return standing;
	return ledger.addLedgerIn(context, write, by);
}
