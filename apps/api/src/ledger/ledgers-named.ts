import type { Ledger } from '@saha-textile/contracts';

/** The active ledgers of a group that carry a name, matched as an import matches them: case and outer spaces don't count. */
export function ledgersNamed(ledgers: readonly Ledger[], groupId: string | undefined, name: string): Ledger[] {
	const wanted = name.trim().toLowerCase();
	return ledgers.filter(
		(ledger) => ledger.active && ledger.groupId === groupId && ledger.name.trim().toLowerCase() === wanted,
	);
}
