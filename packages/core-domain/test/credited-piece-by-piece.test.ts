import type { CreditNoteLine, TaxInvoiceLine } from '@saha-textile/contracts';
import { describe, expect, it } from 'vitest';

import {
	creditedByLines,
	creditLinesFor,
	creditNoteProblems,
	invoiceLeft,
	moneyTakenBefore,
	type NoteTotals,
	noteTotals,
	piecesGoneBefore,
} from '../src/invoicing/credit-note-rules';
import { splitTax } from '../src/invoicing/tax-invoice-rules';
import { wholeRupees } from '../src/orders/whole-rupees';

/**
 * The pieces of a tax invoice's line credited one by one, as they come back. For some prices half of a line's taxable
 * value and GST, each rounded, come to a paisa more than half of the line: what is left is measured by the lines' totals,
 * so the last piece is never refused for that paisa. At the end every column of the notes is the invoice's.
 */
interface Sold {
	lineId: string;
	quantity: number;
	priceINR: number;
}
type Note = NoteTotals & { kind: 'goods_returned'; lines: CreditNoteLine[] };
const COLUMNS = ['taxableINR', 'cgstINR', 'sgstINR', 'igstINR', 'totalINR'] as const;
const inPaise = (inr: number) => Math.round(inr * 100);
const added = (rows: readonly number[]) => rows.reduce((sum, inr) => sum + inPaise(inr), 0) / 100;

/** A tax invoice of these lines, and the credit notes in force on it. */
function invoiced(sold: readonly Sold[], ratePercent: number, interState: boolean) {
	const lines = sold.map(({ lineId, quantity, priceINR }) => ({
		...splitTax(priceINR * quantity, ratePercent, interState),
		lineId,
		quantity,
		ratePercent,
	})) as TaxInvoiceLine[];
	const invoice = { lines, ...wholeRupees(added(lines.map((line) => line.totalINR))) };
	let notes: Note[] = [];
	/** What the service asks before a note is saved, and the note if nothing is in its way. */
	const credit = (...picks: { lineId: string; quantity: number }[]) => {
		const goneBefore = piecesGoneBefore(notes);
		const credited = creditLinesFor(lines, picks, goneBefore, moneyTakenBefore(notes));
		const problems = (of: readonly CreditNoteLine[]) =>
			creditNoteProblems({
				lines: of,
				invoice,
				creditedINR: added(notes.map((note) => note.totalINR)),
				creditedExactINR: creditedByLines(notes),
				creditedPieces: goneBefore,
				kind: 'goods_returned',
			});
		const found = problems(credited);
		const note: Note = {
			kind: 'goods_returned',
			lines: credited,
			...noteTotals(credited, invoiceLeft(invoice, notes)),
		};
		if (!found.length) notes = [...notes, note];
		return { note, found, problems };
	};
	return {
		credit,
		cancel: (note: Note) => void (notes = notes.filter((one) => one !== note)),
		/** Each line's columns over all its notes, and the same on the invoice. */
		columns: () =>
			lines.map((line) => [
				COLUMNS.map((column) =>
					added(
						notes.flatMap((note) =>
							note.lines.filter((row) => row.lineId === line.lineId).map((row) => row[column]),
						),
					),
				),
				COLUMNS.map((column) => line[column]),
			]),
		/** What the notes state together, and what the invoice states. */
		stated: () => [added(notes.map((note) => note.totalINR)), invoice.totalINR],
	};
}

/** Every order the pieces can come back in: `a` twice and `b` once come back as aab, aba and baa. */
function orders(pieces: readonly string[]): string[][] {
	if (!pieces.length) return [[]];
	return [...new Set(pieces)].flatMap((first) => {
		const rest = [...pieces];
		rest.splice(rest.indexOf(first), 1);
		return orders(rest).map((order) => [first, ...order]);
	});
}

// The first four were refused: two pieces of one at 5%, one credited after the other.
const PRICES = [999, 1_650, 2_500, 3_300, 1_000, 1_499, 2_100, 2_625, 5_250, 333.33, 1_299.5];
const RATES = [0, 3, 5, 12, 18];
const WAYS: readonly (readonly number[])[] = [[1, 1], [2], [1, 1, 1], [1, 2], [2, 1], [3]];
const cases = [false, true].flatMap((interState) => RATES.map((rate) => ({ rate, interState })));

describe.each(cases)('pieces credited at $rate%, to another State: $interState', ({ rate, interState }) => {
	it.each(PRICES)(
		'₹%d a piece: one by one, some together and all at once, each way to the last paisa',
		(priceINR) => {
			for (const way of WAYS) {
				const quantity = way.reduce((sum, count) => sum + count, 0);
				const invoice = invoiced([{ lineId: 'l1', quantity, priceINR }], rate, interState);
				for (const count of way) expect(invoice.credit({ lineId: 'l1', quantity: count }).found).toEqual([]);
				for (const [notes, line] of invoice.columns()) expect(notes).toEqual(line);
				const [notes, total] = invoice.stated();
				expect(notes).toBe(total);
				// Nothing is left: one more piece is refused, by its pieces and as worth nothing.
				expect(invoice.credit({ lineId: 'l1', quantity: 1 }).found.sort()).toEqual([
					'nothing_to_credit',
					'too_many_pieces',
				]);
			}
		},
	);

	it.each(PRICES)(
		'₹%d a piece: with one of the notes cancelled on the way and its pieces credited again',
		(priceINR) => {
			for (const way of WAYS)
				for (const undone of way.keys())
					// Cancelled at once, before the next one, or after all of them.
					for (const after of way.keys()) {
						if (after < undone) continue;
						const quantity = way.reduce((sum, count) => sum + count, 0);
						const invoice = invoiced([{ lineId: 'l1', quantity, priceINR }], rate, interState);
						const made = new Map<number, Note>();
						for (const [index, count] of way.entries()) {
							const { note, found } = invoice.credit({ lineId: 'l1', quantity: count });
							expect(found).toEqual([]);
							made.set(index, note);
							if (index !== after) continue;
							invoice.cancel(made.get(undone) as Note);
							expect(invoice.credit({ lineId: 'l1', quantity: way[undone] as number }).found).toEqual([]);
						}
						for (const [notes, line] of invoice.columns()) expect(notes).toEqual(line);
						const [notes, total] = invoice.stated();
						expect(notes).toBe(total);
					}
		},
	);

	it('two sarees and three shawls of one invoice, piece by piece in every order', () => {
		for (const [saree, shawl] of [
			[2_500, 999],
			[1_650, 3_300],
			[333.33, 1_299.5],
		] as const)
			for (const order of orders(['saree', 'saree', 'shawl', 'shawl', 'shawl'])) {
				const invoice = invoiced(
					[
						{ lineId: 'saree', quantity: 2, priceINR: saree },
						{ lineId: 'shawl', quantity: 3, priceINR: shawl },
					],
					rate,
					interState,
				);
				for (const lineId of order) expect(invoice.credit({ lineId, quantity: 1 }).found).toEqual([]);
				for (const [notes, line] of invoice.columns()) expect(notes).toEqual(line);
				const [notes, total] = invoice.stated();
				expect(notes).toBe(total);
			}
	});

	it('a paisa more than the line has left is still refused', () => {
		for (const priceINR of PRICES) {
			const invoice = invoiced([{ lineId: 'l1', quantity: 2, priceINR }], rate, interState);
			invoice.credit({ lineId: 'l1', quantity: 1 });
			const { note, problems } = invoice.credit({ lineId: 'l1', quantity: 1 });
			invoice.cancel(note);
			const [last] = note.lines as [CreditNoteLine];
			expect(problems([last])).toEqual([]);
			expect(problems([{ ...last, totalINR: added([last.totalINR, 0.01]) }])).toEqual(['more_than_invoiced']);
		}
	});
});
