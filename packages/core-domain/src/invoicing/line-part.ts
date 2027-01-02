import type { TaxInvoiceLine } from '@saha-textile/contracts';

import { toPaise } from '../purchasing/money';

/**
 * What a credit note may take of a tax invoice's line, column by column. One rule for a piece that came back, a price
 * agreed lower and pieces cancelled: the part's taxable value and GST always add up to what it gives back; what stays on
 * the line is the line's own share of the money still on it; and the part that takes the last of the line takes exactly
 * what is left in every column. So the notes of a line end at the line, to the paisa, in whatever order they are issued.
 */

/** Money of an invoice line, tax head by tax head. */
export type LineMoney = Pick<TaxInvoiceLine, 'taxableINR' | 'cgstINR' | 'sgstINR' | 'igstINR' | 'totalINR'>;

const HEADS = ['cgstINR', 'sgstINR', 'igstINR'] as const;
type Head = (typeof HEADS)[number];

const rupees = (paise: number): number => paise / 100;
const between = (least: number, value: number, most: number): number => Math.min(most, Math.max(least, value));
const sumOf = (amounts: readonly number[]): number => amounts.reduce((sum, amount) => sum + amount, 0);

/** What is left on an invoice line once `taken` is off it: in every column, and never less than nothing. */
export function lineLeft(line: LineMoney, taken?: LineMoney): LineMoney {
	const left = (field: keyof LineMoney) => rupees(Math.max(0, toPaise(line[field]) - toPaise(taken?.[field] ?? 0)));
	return {
		taxableINR: left('taxableINR'),
		cgstINR: left('cgstINR'),
		sgstINR: left('sgstINR'),
		igstINR: left('igstINR'),
		totalINR: left('totalINR'),
	};
}

/**
 * `askedINR` of an invoice line, tax included, after `taken` was given back on it; all that is left when as much or more
 * is asked. Each tax head keeps its share of the line for the money that stays, so a rounding is never carried from one
 * note to the next. An amount too small to hold its tax (a paisa or two) carries none, and what the taxable value has no
 * room for is taken from the tax that is left: no column ever gives back more than it holds.
 */
export function partOfLineLeft(line: LineMoney, taken: LineMoney | undefined, askedINR: number): LineMoney {
	const left = lineLeft(line, taken);
	const asked = toPaise(askedINR);
	const stays = toPaise(left.totalINR) - asked;
	if (stays <= 0) return left;
	const value = toPaise(left.taxableINR);
	const heads = HEADS.map((head) => {
		const room = toPaise(left[head]);
		const keeps = Math.round((toPaise(line[head]) * stays) / toPaise(line.totalINR));
		return { head, room, share: between(0, room - keeps, room) };
	});
	const holdsItsTax = sumOf(heads.map(({ share }) => share)) <= asked;
	const tax = heads.map(({ head, room, share }) => ({ head, room, paise: holdsItsTax ? share : 0 }));
	let over = asked - sumOf(tax.map(({ paise }) => paise)) - value;
	for (const row of tax) {
		const more = between(0, over, row.room - row.paise);
		row.paise += more;
		over -= more;
	}
	const given = Object.fromEntries(tax.map(({ head, paise }) => [head, rupees(paise)])) as Pick<LineMoney, Head>;
	return {
		taxableINR: rupees(Math.min(value, asked - sumOf(tax.map(({ paise }) => paise)))),
		...given,
		totalINR: rupees(asked),
	};
}
