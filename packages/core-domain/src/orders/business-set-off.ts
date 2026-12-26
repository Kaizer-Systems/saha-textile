import type { BusinessSetOffShare, LedgerEntry } from '@saha-textile/contracts';

import { fromPaise, toPaise } from '../purchasing/money';

/**
 * A set-off between a business's two accounts: what it owes us on its tax invoices against what we owe it on its bills.
 * No money moves. In the books Sundry creditors is debited and Sundry debtors credited; on the papers it is one more
 * payment of every bill and every order it settles, dated the set-off's day. Pure, worked in whole paise.
 */

/** A paper a set-off can settle: its id on its own side, its day, and what is left to pay on it. */
export interface SetOffPaper {
	id: string;
	date: string;
	leftINR: number;
}

export type SetOffSpreadRefusal =
	/** A paper picked is not one of the business's own unpaid papers of that day. */
	| 'paperUnknown'
	/** A paper is picked twice. */
	| 'paperTwice'
	/** More is put on a paper than is left to pay on it. */
	| 'moreThanLeft'
	/** What is put on the papers does not come to the set-off. */
	| 'papersDiffer';

/**
 * One side of a set-off put on its papers. `picked` as a person chose them, adding up to `totalINR` exactly; with none
 * picked, the oldest paper first (by its day, then in the order given), each to the last paisa before the next.
 */
export function spreadSetOff(
	papers: readonly SetOffPaper[],
	totalINR: number,
	picked: readonly { id: string; amountINR: number }[],
): { shares: { id: string; amountINR: number }[] } | { refusal: SetOffSpreadRefusal } {
	const total = toPaise(totalINR);
	if (!picked.length) {
		let left = total;
		const shares: { id: string; amountINR: number }[] = [];
		for (const paper of [...papers].sort((a, b) => a.date.localeCompare(b.date))) {
			const share = Math.min(left, toPaise(paper.leftINR));
			if (share <= 0) continue;
			shares.push({ id: paper.id, amountINR: fromPaise(share) });
			left -= share;
		}
		return left > 0 ? { refusal: 'papersDiffer' } : { shares };
	}
	const leftOf = new Map(papers.map((paper) => [paper.id, toPaise(paper.leftINR)]));
	const seen = new Set<string>();
	let put = 0;
	for (const share of picked) {
		const left = leftOf.get(share.id);
		if (left === undefined) return { refusal: 'paperUnknown' };
		if (seen.has(share.id)) return { refusal: 'paperTwice' };
		if (toPaise(share.amountINR) > left) return { refusal: 'moreThanLeft' };
		seen.add(share.id);
		put += toPaise(share.amountINR);
	}
	if (put !== total) return { refusal: 'papersDiffer' };
	return { shares: picked.map(({ id, amountINR }) => ({ id, amountINR })) };
}

/**
 * What each side can give to a set-off. The papers give at most what is left on them; and never more than the side
 * really owes once everything on it is netted:
 * - `accountINR`: the business's account (orders on account, invoices, receipts), and `notInvoicedINR` the part of it
 *   that is only a hold for goods not invoiced yet. Money of theirs lying on the account unspent lowers what they owe.
 * - `billsNetINR`: every bill of theirs, one we overpaid (a debit note after its payment) included as a minus, and
 *   `advanceINR` the money they hold of ours that is not set against a bill yet.
 */
export function setOffSides(input: {
	orders: readonly SetOffPaper[];
	accountINR: number;
	notInvoicedINR: number;
	bills: readonly SetOffPaper[];
	billsNetINR: number;
	advanceINR: number;
}): { owesUsINR: number; weOweINR: number; mostINR: number } {
	const sum = (papers: readonly SetOffPaper[]) => papers.reduce((all, paper) => all + toPaise(paper.leftINR), 0);
	const owesUs = Math.max(0, Math.min(sum(input.orders), toPaise(input.accountINR) - toPaise(input.notInvoicedINR)));
	const weOwe = Math.max(0, Math.min(sum(input.bills), toPaise(input.billsNetINR) - toPaise(input.advanceINR)));
	return { owesUsINR: fromPaise(owesUs), weOweINR: fromPaise(weOwe), mostINR: fromPaise(Math.min(owesUs, weOwe)) };
}

/**
 * The entry of a set-off, location by location: Sundry creditors debited with what its bills are settled by, Sundry
 * debtors credited with what the customer's orders are settled by, the TDS we deducted waiting in TDS payable and the
 * TDS they deducted (`theirTdsINR`) ours to claim in TDS receivable. Each location's lines balance by themselves, so a
 * location's own trial balance does too; both TDS are shared between them by what each settles.
 */
export function businessSetOffPosting(
	settled: readonly { locationId: string; amountINR: number }[],
	tdsINR: number,
	theirTdsINR = 0,
): { ledger: { role: string }; locationId: string; debitPaise?: number; creditPaise?: number }[] {
	const byPlace = new Map<string, number>();
	for (const { locationId, amountINR } of settled)
		byPlace.set(locationId, (byPlace.get(locationId) ?? 0) + toPaise(amountINR));
	const whole = [...byPlace.values()].reduce((sum, paise) => sum + paise, 0);
	// By what has been settled so far, so the shares always add up to the TDS to the paisa.
	const shared = (totalPaise: number) => {
		let given = 0;
		return (upTo: number): number => {
			const share = Math.round((totalPaise * upTo) / whole) - given;
			given += share;
			return share;
		};
	};
	const ourShare = shared(toPaise(tdsINR));
	const theirShare = shared(toPaise(theirTdsINR));
	let upTo = 0;
	return [...byPlace].flatMap(([locationId, paise]) => {
		upTo += paise;
		const ours = ourShare(upTo);
		const theirs = theirShare(upTo);
		const owed = paise - ours + theirs;
		return [
			{ ledger: { role: 'creditors_control' }, locationId, debitPaise: paise },
			...(theirs > 0 ? [{ ledger: { role: 'tds_receivable' }, locationId, debitPaise: theirs }] : []),
			...(owed > 0 ? [{ ledger: { role: 'debtors_control' }, locationId, creditPaise: owed }] : []),
			...(ours > 0 ? [{ ledger: { role: 'tds_payable' }, locationId, creditPaise: ours }] : []),
		];
	});
}

/** A paper's set-offs that stand, as payments: the day and the amount each settled (TDS included). */
export function standingSetOffs(rows: readonly BusinessSetOffShare[] | undefined): { on: string; amountINR: number }[] {
	return (rows ?? []).filter((row) => !row.undone).map(({ date, amountINR }) => ({ on: date, amountINR }));
}

/** A paper with one more set-off on it: its row, and `paidINR` raised by it. */
export function withSetOff<T extends { paidINR: number; businessSetOffs?: BusinessSetOffShare[] | undefined }>(
	paper: T,
	share: BusinessSetOffShare,
): T {
	return {
		...paper,
		paidINR: fromPaise(toPaise(paper.paidINR) + toPaise(share.amountINR)),
		businessSetOffs: [...(paper.businessSetOffs ?? []), share],
	};
}

/** The same paper with that set-off undone: its row marked, `paidINR` as before. Null when it holds none that stands. */
export function withoutSetOff<T extends { paidINR: number; businessSetOffs?: BusinessSetOffShare[] | undefined }>(
	paper: T,
	setOffId: string,
	undone: NonNullable<BusinessSetOffShare['undone']>,
): T | null {
	const rows = paper.businessSetOffs ?? [];
	const share = rows.find((row) => row.setOffId === setOffId && !row.undone);
	if (!share) return null;
	return {
		...paper,
		paidINR: fromPaise(toPaise(paper.paidINR) - toPaise(share.amountINR)),
		businessSetOffs: rows.map((row) => (row === share ? { ...row, undone } : row)),
	};
}

/** The number of a set-off that still settles part of a paper, for the refusal of its cancel; null when none does. */
export const setOffStanding = (rows: readonly BusinessSetOffShare[] | undefined): string | null =>
	(rows ?? []).find((row) => !row.undone)?.number ?? null;

/** The set-offs entered in the books among a business's rows, without the ones reversed since. */
export function standingSetOffRows(rows: readonly LedgerEntry[]): LedgerEntry[] {
	const reversed = new Set(rows.flatMap((row) => (row.reversalOf ? [row.reversalOf] : [])));
	return rows.filter((row) => row.kind === 'setOff' && !!row.setOff && !reversed.has(row.id));
}

/**
 * The supplier account's side of the set-offs entered in the books, for its statement: the customer account holds the
 * one row, and what the set-off (TDS included) took off our bills, or its undo put back on them, is read from it. Never
 * stored, so the two accounts cannot part. Each carries the set-off's record, its undo too, so a screen can tell it from
 * a row the account keeps itself.
 */
export function payableSetOffRows(rows: readonly LedgerEntry[]): LedgerEntry[] {
	const recorded = new Map(rows.flatMap((row) => (row.setOff ? [[row.id, row.setOff] as const] : [])));
	return rows.flatMap((row) => {
		const setOff = recorded.get(row.reversalOf ?? row.id);
		if (!setOff) return [];
		const paise = setOff.bills.reduce((sum, bill) => sum + toPaise(bill.amountINR), 0);
		const amountINR = fromPaise(row.reversalOf ? paise : -paise);
		return [{ ...row, id: `${row.id}_payable`, side: 'payable' as const, amountINR, setOff }];
	});
}
