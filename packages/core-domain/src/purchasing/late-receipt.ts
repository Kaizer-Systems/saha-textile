import type { StockCountLine } from '@saha-textile/contracts';

import { roundMoney } from '../pricing/money';

/**
 * Goods that came before a stock count and whose bill is entered after it (developer, 25 and 26 Dec 2026). The counter
 * may have had them in hand already, as pieces the books didn't know: "over". The bill then takes the place of those
 * pieces, so they are counted once, at the bill's cost, and what the count had booked as a gain is turned back. Only
 * what the count found over is set against the bill. The rest comes into stock and the item is counted again: nothing is
 * written off unless a person approves a loss.
 */

/**
 * A bill's goods and a count's differences going into stock take this turn, so neither goes by figures the other is
 * changing: a count that finds nothing wrong writes no stock, and would never meet the bill otherwise.
 */
export const STOCK_COUNT_TURN = 'stockCount';

/** An item as a posted count left it, when a bill meets it. */
export interface CountedItem {
	/** The day the item was counted: goods of an earlier day were there, goods of a later one were not. */
	day: string;
	/** What the count still has over on it (`foundLeft`); 0 when it found none, or bills took it all. */
	over: number;
}

export interface CountShare<C> {
	count: C;
	units: number;
}

export interface ReceiptAgainstCounts<C> {
	/** The count of the goods' own day that has some over: a day can't say which was first, so a person does. */
	asks: C | null;
	/** What each count gives up to the bill, the earliest count first. */
	takes: CountShare<C>[];
	/** What the latest count after the goods' day didn't see: it comes into stock and the item is counted again. */
	unseen: CountShare<C> | null;
}

/**
 * One item of a bill against the posted counts of its place. `counted`: the person's answer for goods of a count's own
 * day; null while nobody has answered.
 */
export function receiptAgainstCounts<C extends CountedItem>(input: {
	units: number;
	receivedOn: string;
	counts: readonly C[];
	counted: boolean | null;
}): ReceiptAgainstCounts<C> {
	const { receivedOn, counted } = input;
	const sameDay = input.counts.filter((count) => count.day === receivedOn && count.over > 0);
	const counts = [...(counted ? sameDay : []), ...input.counts.filter((count) => count.day > receivedOn)].sort(
		(a, b) => a.day.localeCompare(b.day),
	);
	const takes: CountShare<C>[] = [];
	let left = input.units;
	for (const count of counts) {
		const units = Math.min(left, count.over);
		if (units > 0) takes.push({ count, units });
		left -= units;
	}
	const last = counts.at(-1);
	return {
		asks: counted === null ? (sameDay[0] ?? null) : null,
		takes,
		unseen: last && left > 0 ? { count: last, units: left } : null,
	};
}

type FoundLine = Pick<StockCountLine, 'difference' | 'valueINR' | 'cameWith'>;

/** The key the books keep under which a bill turned a count's gain back (`<key>:cost`: the pieces sold since). */
export const countGainKey = (entryId: string, countId: string): string => `purchaseEntry:${entryId}:count:${countId}`;

/** What bills entered later took of the pieces a count's line found over, and the gain they turned back. */
export function takenByBills(line: Pick<StockCountLine, 'cameWith'>): { units: number; gainINR: number } {
	const taken = { units: 0, gainINR: 0 };
	for (const bill of line.cameWith ?? []) {
		taken.units += bill.units;
		taken.gainINR += bill.gainINR ?? 0;
	}
	return taken;
}

/** What is left of the pieces a count's line found over, once bills entered later took theirs. */
export function foundLeft(line: FoundLine): number {
	return Math.max(0, line.difference ?? 0) - takenByBills(line).units;
}

/** The gain the count booked on what is left, as it was booked: its value less what later bills turned back. */
export function gainLeftINR(line: FoundLine): number {
	return roundMoney(Math.abs(line.valueINR ?? 0) - takenByBills(line).gainINR);
}

/** The part of that gain on some of the pieces left; the last of them take what is left, so the paise add up. */
export function gainOnINR(line: FoundLine, units: number): number {
	if (!units) return 0;
	const left = foundLeft(line);
	return units >= left ? gainLeftINR(line) : roundMoney((gainLeftINR(line) * units) / left);
}
