import type { AccountGroup, CashBox, ChartOfAccounts, Ledger } from '@saha-textile/contracts';
import { rolesOf } from '@saha-textile/core-domain';

/**
 * Where cash meets the chart of accounts: the group a box's ledger lives under, the bank ledgers money moves to and
 * from, and the petty expense heads (accounts brief O). Each is found by the role its group plays, never by name.
 */

/** Whether a group, or any group above it, plays a role. */
export function groupPlays(groups: readonly AccountGroup[], groupId: string, role: string): boolean {
	const byId = new Map(groups.map((g) => [g.id, g]));
	const seen = new Set<string>();
	for (let at = byId.get(groupId); at && !seen.has(at.id); at = at.parentId ? byId.get(at.parentId) : undefined) {
		seen.add(at.id);
		if (rolesOf(at).includes(role)) return true;
	}
	return false;
}

/** The active ledgers under groups playing a role. */
export function ledgersUnder(chart: ChartOfAccounts, role: string): Ledger[] {
	return chart.ledgers.filter((l) => l.active && groupPlays(chart.groups, l.groupId, role));
}

/** A bank or overdraft ledger. */
export function isBank(chart: ChartOfAccounts, ledgerId: string): boolean {
	return [...ledgersUnder(chart, 'bank_accounts'), ...ledgersUnder(chart, 'bank_od')].some((l) => l.id === ledgerId);
}

/**
 * The one rule for whose cash a person may pay out (audit R4-18): out of a cash box, only at a location they work at.
 * These are the ledgers of the boxes they may not pay out of. A cash ledger that is no box belongs to no location, so it
 * is open to everybody; so is every box to somebody who works at every location. Whatever pays in cash asks here:
 * `CashPayments.leaves` for the payments of a document, `LedgerService` for a voucher typed by hand.
 */
export function othersBoxLedgers(
	boxes: readonly Pick<CashBox, 'ledgerId' | 'locationId'>[],
	works: { all: boolean; ids: readonly string[] },
): string[] {
	return works.all ? [] : boxes.filter((box) => !works.ids.includes(box.locationId)).map((box) => box.ledgerId);
}

/**
 * The part of the chart money is paid from: the cash, bank and overdraft groups with their active ledgers. It is what
 * a pay form lists for a person who pays (salaries, an expense bill) without seeing the books: every other ledger and
 * group (capital, loans, parties, income, expenses, tax) is left out.
 */
export function payingChart(chart: ChartOfAccounts): ChartOfAccounts {
	const pays = (groupId: string): boolean =>
		['cash_in_hand', 'bank_accounts', 'bank_od'].some((role) => groupPlays(chart.groups, groupId, role));
	return {
		groups: chart.groups.filter((group) => pays(group.id)),
		ledgers: chart.ledgers.filter((ledger) => ledger.active && pays(ledger.groupId)),
	};
}

/** The group a new box's ledger goes under: the one playing "cash in hand". */
export function cashGroup(chart: ChartOfAccounts): AccountGroup | null {
	return chart.groups.find((g) => rolesOf(g).includes('cash_in_hand')) ?? null;
}

/** A person's name as the admin shows it, or null for someone it no longer knows. */
export function personName(
	user: { displayName?: string | null; email?: string | null; username?: string | null } | null,
): string | null {
	return user?.displayName || user?.email || user?.username || null;
}

/** The two-digit State code of a GSTIN. */
export const stateOf = (gstin: string): string => gstin.slice(0, 2);
