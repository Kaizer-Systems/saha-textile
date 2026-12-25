import type { CommissionEntry } from '@saha-textile/contracts';

import { roundMoney } from '../pricing/money';
import type { CommissionOutcome } from './engine';
import { sharePaise } from './pay';

/**
 * Returns, exchanges and a changed salesman (decision S7, owner 23 Dec 2026). A return takes back the commission of the
 * returned pieces: the bill is worked out again with what is left (so a slab on the bill's value or a cap per bill
 * gives what the smaller bill earns) and each line's difference is taken back. Still on hold or not yet paid: the entry
 * is cut down or cancelled, no money moves. Already paid: a minus line takes it from the next commission due, else a
 * payslip deduction within the limit on deductions; what doesn't fit waits a month.
 */

/** One piece of a take-back: an entry cut before payout, or a minus line for an entry already paid. */
export interface CommissionTakeBackItem {
	entry: CommissionEntry;
	amountINR: number;
	/** True when the entry was already paid: the take-back is a minus line; false: the entry is cut. */
	paid: boolean;
}

/** What a line earns now: its earned entries less what was taken back from them since. */
export function commissionNetByLine(entries: readonly CommissionEntry[]): Map<string, number> {
	const earned = entries.filter((e) => e.kind === 'earned' && e.status !== 'cancelled');
	const lineOf = new Map(earned.map((e) => [e.id, e.lineId] as const));
	const net = new Map<string, number>();
	for (const e of earned) net.set(e.lineId, (net.get(e.lineId) ?? 0) + e.amountINR);
	for (const e of entries) {
		const line =
			e.kind === 'takeBack' && e.status !== 'cancelled' && e.takesBack
				? lineOf.get(e.takesBack.entryId)
				: undefined;
		// The line came from an earned entry, so the line already has its sum.
		if (line !== undefined) net.set(line, (net.get(line) as number) + e.amountINR);
	}
	for (const [line, value] of net) net.set(line, roundMoney(value));
	return net;
}

/** A recomputed bill's amounts by line, for `planCommissionTakeBack`. */
export function commissionByLine(outcome: Pick<CommissionOutcome, 'lines'>): Map<string, number> {
	return new Map(outcome.lines.map((line) => [line.lineId, line.amountINR] as const));
}

/**
 * What to take back so each line earns no more than it does now (`nowByLine`; a line it doesn't name earns nothing,
 * as when every piece of it came back). A line's difference is shared over its entries by what each still earns.
 * A return never raises a line's commission.
 */
export function planCommissionTakeBack(
	entries: readonly CommissionEntry[],
	nowByLine: ReadonlyMap<string, number>,
): CommissionTakeBackItem[] {
	const net = commissionNetByLine(entries);
	const items: CommissionTakeBackItem[] = [];
	for (const [lineId, before] of net) {
		const difference = roundMoney(before - (nowByLine.get(lineId) ?? 0));
		if (difference <= 0) continue;
		const own = entries.filter((e) => e.kind === 'earned' && e.status === 'open' && e.lineId === lineId);
		items.push(...takeFromEntries(entries, own, difference));
	}
	return items;
}

/** The minus lines an entry has: what was taken back from it after it was paid, dropped ones left out. */
export function minusLinesOf(entries: readonly CommissionEntry[], entryId: string): CommissionEntry[] {
	return entries.filter((e) => e.kind === 'takeBack' && e.status !== 'cancelled' && e.takesBack?.entryId === entryId);
}

/** What an earned entry still earns: its amount less its own minus lines. */
export function entryStillEarnsINR(entries: readonly CommissionEntry[], entry: CommissionEntry): number {
	return roundMoney(
		minusLinesOf(entries, entry.id).reduce((total, minus) => total + minus.amountINR, entry.amountINR),
	);
}

/** Shares an amount to take back over some of the bill's earned entries, by what each still earns. */
export function takeFromEntries(
	entries: readonly CommissionEntry[],
	from: readonly CommissionEntry[],
	differenceINR: number,
): CommissionTakeBackItem[] {
	const shares = sharePaise(
		Math.round(differenceINR * 100),
		from.map((entry) => Math.max(0, Math.round(entryStillEarnsINR(entries, entry) * 100))),
	);
	return from.flatMap((entry, i) => {
		const amountINR = (shares[i] as number) / 100;
		return amountINR > 0 ? [{ entry, amountINR, paid: entry.paidMonth !== null }] : [];
	});
}
