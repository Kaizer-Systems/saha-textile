import type { BusinessKind, CapitalAccountColumn } from '@saha-textile/contracts';

import { rolesOf } from './roles';

/**
 * Revision 6, C3 (approved 2026-11-29): the owners' funds on the balance sheet as a capital account. Pure: which
 * ledgers make each column, and each column's year from the balances and entries. A proprietor's capital account is
 * one column over the whole owner's capital group (capital, drawings, the profit and loss account) with the year's
 * profit or loss; a firm's or an LLP's has a column for each partner's capital and current account, the year's share
 * coming from the year close's sharing voucher. Companies show share capital as it is, so they have none.
 */

interface Holder {
	id: string;
	systemKey?: string | null;
	roles?: readonly string[];
}

export interface CapitalBooks {
	groups: readonly (Holder & { parentId: string | null; nature: string })[];
	ledgers: readonly (Holder & { groupId: string; name: string })[];
}

export interface CapitalPlanColumn {
	name: string;
	ledgerIds: string[];
	/** A proprietor's drawings ledgers: what is taken out of the capital account. */
	drawingsIds: string[];
}

export interface CapitalPlan {
	style: 'rows' | 'columns';
	columns: CapitalPlanColumn[];
}

/** The ledgers under groups playing a role, deeper groups included. */
function ledgersUnder(books: CapitalBooks, role: string): CapitalBooks['ledgers'] {
	const ids = new Set(books.groups.filter((g) => rolesOf(g).includes(role)).map((g) => g.id));
	for (let grown = true; grown;) {
		grown = false;
		for (const g of books.groups)
			if (g.parentId !== null && ids.has(g.parentId) && !ids.has(g.id)) {
				ids.add(g.id);
				grown = true;
			}
	}
	return books.ledgers.filter((l) => ids.has(l.groupId));
}

/** Which ledgers make each column for the kind of business; null for a company. */
export function capitalAccountPlan(kind: BusinessKind, books: CapitalBooks): CapitalPlan | null {
	if (kind === 'proprietorship') {
		const ledgers = ledgersUnder(books, 'capital_account');
		return {
			style: 'rows',
			columns: [
				{
					name: '',
					ledgerIds: ledgers.map((l) => l.id),
					drawingsIds: ledgers.filter((l) => rolesOf(l).includes('drawings')).map((l) => l.id),
				},
			],
		};
	}
	if (kind === 'partnership' || kind === 'llp')
		return {
			style: 'columns',
			columns: [...ledgersUnder(books, 'capital_account'), ...ledgersUnder(books, 'partners_current')].map(
				(l) => ({
					name: l.name,
					ledgerIds: [l.id],
					drawingsIds: [],
				}),
			),
		};
	return null;
}

export interface CapitalEntry {
	voucherId: string;
	debitPaise: number;
	creditPaise: number;
}

export interface CapitalYear {
	/** Debit positive: on the day before the year began, and on the day read. */
	opening: Readonly<Record<string, number>>;
	closing: Readonly<Record<string, number>>;
	/** Each ledger's entries in the year so far. */
	entries: Readonly<Record<string, readonly CapitalEntry[]>>;
	/** The year close's sharing voucher, whose lines are the year's share; its closing entries never count. */
	profitVoucherId: string | null;
	closingVoucherId: string | null;
	/** A proprietor's: the year's profit (credit positive), and earlier years' profit carried at the opening. */
	yearProfitPaise: number;
	carriedPaise: number;
}

const sum = (rows: readonly number[]): number => rows.reduce((total, n) => total + n, 0);

/**
 * Each column's opening, what was brought in, the year's profit or share, drawings and closing (credit positive); a
 * firm's accounts with nothing in them are left out.
 */
export function capitalAccountColumns(plan: CapitalPlan, year: CapitalYear): CapitalAccountColumn[] {
	const left = new Set([year.profitVoucherId, year.closingVoucherId].filter((id): id is string => id !== null));
	const of = (ledgerId: string, keep: (entry: CapitalEntry) => boolean) =>
		(year.entries[ledgerId] ?? []).filter(keep);
	const credit = (rows: readonly CapitalEntry[]) => sum(rows.map((e) => e.creditPaise - e.debitPaise));
	const columns = plan.columns.map((column) => {
		const ids = column.ledgerIds;
		const openingPaise = 0 - sum(ids.map((id) => year.opening[id] ?? 0));
		const closingPaise = 0 - sum(ids.map((id) => year.closing[id] ?? 0));
		const usual = (entry: CapitalEntry) => !left.has(entry.voucherId);
		let broughtInPaise: number;
		let drawingsPaise: number;
		let profitPaise: number;
		let opening = openingPaise;
		let closing = closingPaise;
		if (plan.style === 'rows') {
			const drawings = new Set(column.drawingsIds);
			broughtInPaise = sum(ids.filter((id) => !drawings.has(id)).map((id) => credit(of(id, usual))));
			drawingsPaise = 0 - sum(column.drawingsIds.map((id) => credit(of(id, usual))));
			profitPaise = year.yearProfitPaise;
			// The owner's funds hold earlier years' profit, and this year's, beside the capital group's own balances.
			opening += year.carriedPaise;
			closing += year.carriedPaise + year.yearProfitPaise;
		} else {
			const id = ids[0] as string;
			const others = of(id, usual);
			broughtInPaise = sum(others.map((e) => e.creditPaise));
			drawingsPaise = sum(others.map((e) => e.debitPaise));
			profitPaise = credit(of(id, (e) => e.voucherId === year.profitVoucherId));
		}
		return {
			name: column.name,
			openingPaise: opening,
			broughtInPaise,
			profitPaise,
			drawingsPaise,
			otherPaise: closing - (opening + broughtInPaise + profitPaise - drawingsPaise),
			closingPaise: closing,
		};
	});
	// A firm's account that holds nothing and moved nothing this year (an unused drawings ledger) has no column.
	return plan.style === 'rows'
		? columns
		: columns.filter(
				(c) => c.openingPaise || c.broughtInPaise || c.profitPaise || c.drawingsPaise || c.closingPaise,
			);
}
