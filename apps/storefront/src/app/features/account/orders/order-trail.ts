import type { ShopOrderLine } from '@saha-textile/contracts';

/**
 * One row of an order line on the buyer's order page (Order to Invoice brief, picture 6, "The same order, as the buyer
 * sees it"). A line whose pieces all go is one row, as before. A line with pieces that couldn't be sent is two: the
 * pieces being sent, and the pieces that couldn't be (crossed out, with why). The server sends the rows
 * (`ShopOrderLine.trail`, from the rule the admin's order page reads); nothing is worked out here.
 */
export interface LinePart {
	/** One key per row: a line's two rows share its id. */
	key: string;
	/** The pieces on this row couldn't be sent. */
	left: boolean;
	quantity: number;
	/** The row's share of the line total, in the currency paid. */
	total: number;
	/** The line's ordered quantity on a line shown in two rows; null otherwise. */
	ofOrdered: number | null;
	/** Why, as the buyer is told; null when no plain reason applies. */
	reason: 'damaged' | 'stained' | 'unavailable' | null;
}

/** A line's rows: the server's when some pieces couldn't be sent, else the line whole. */
export function lineParts(line: ShopOrderLine): LinePart[] {
	if (!line.trail?.length)
		return [
			{
				key: line.lineId,
				left: false,
				quantity: line.quantity,
				total: line.lineTotal,
				ofOrdered: null,
				reason: null,
			},
		];
	return line.trail.map((row) => ({
		key: `${line.lineId}:${row.part}`,
		left: row.part === 'left_out',
		quantity: row.quantity,
		total: row.total,
		ofOrdered: row.ofOrdered,
		reason: row.reasons[0] ?? null,
	}));
}

/**
 * The words under a row that couldn't be sent: "1 of 3 couldn’t be sent: damaged", by what is known of it; a length of
 * cloth in metres, "1.5 m of 4.0 m couldn’t be sent".
 */
export function notSentKey(part: Pick<LinePart, 'ofOrdered' | 'reason'>, soldBy?: 'metre'): string {
	if (part.ofOrdered) return `my_order_not_sent_of${soldBy === 'metre' ? '_length' : ''}${part.reason ? '_why' : ''}`;
	return part.reason ? 'my_order_not_sent_why' : 'my_order_not_sent';
}

/**
 * Pieces of the order that couldn't be sent, over every line. A cut of cloth is one piece, as the order's own count has
 * it: one that goes shorter still goes, so only a cut left out whole counts.
 */
export function piecesNotSent(lines: readonly ShopOrderLine[]): number {
	return lines
		.flatMap((line) => (line.trail ?? []).map((row) => ({ ...row, soldBy: line.soldBy })))
		.filter((row) => row.part === 'left_out')
		.reduce((sum, row) => sum + (row.soldBy !== 'metre' ? row.quantity : row.ofOrdered ? 0 : 1), 0);
}
