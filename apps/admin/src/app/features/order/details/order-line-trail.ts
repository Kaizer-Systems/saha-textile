import type { OrderLine, OrderLinePieceOutcome, OrderLineTrailRow } from '@saha-textile/contracts';

type Translate = (key: string, params?: Record<string, unknown>) => string;

/**
 * One row of the order page's items (Order to Invoice brief, picture 5, "Nothing is lost from an order"): an order
 * line, and the part of it the row shows. The server sends each line's rows (`AdminOrderDetail.lineTrail`, core-domain
 * `lineTrail`): a line with pieces left out is two rows, the pieces that go and the pieces left out. `row` is null
 * only for an answer without a trail (an older server), where the line is drawn whole as before.
 */
export interface ItemRow {
	line: OrderLine;
	row: OrderLineTrailRow | null;
	/** One key per row: a line's two rows share its id. */
	key: string;
}

/** The items table's rows, in the order's own line order, each line's "going" row before its "left out" row. */
export function itemRows(lines: readonly OrderLine[], trail: readonly OrderLineTrailRow[] | undefined): ItemRow[] {
	return lines.flatMap((line) => {
		const id = line.lineId ?? line.sku;
		const rows = (trail ?? []).filter((row) => row.lineId === id);
		return rows.length
			? rows.map((row) => ({ line, row, key: `${id}:${row.part}` }))
			: [{ line, row: null, key: id }];
	});
}

/** Each different reason once, in the order the checks were made. */
function reasons(pieces: readonly OrderLinePieceOutcome[]): OrderLinePieceOutcome[] {
	const seen = new Set<string>();
	return pieces.filter((piece) => {
		const key = piece.reason === 'other' ? `other:${piece.comment}` : piece.reason;
		if (seen.has(key)) return false;
		seen.add(key);
		return true;
	});
}

/**
 * Why a left-out row's pieces couldn't go, in the stock-out note's own words ("Damaged or torn"); "Other" says what
 * staff wrote instead, since the reason's own word says nothing.
 */
export function leftOutWhy(row: OrderLineTrailRow, t: Translate): string {
	return reasons(row.leftOut)
		.map((piece) => (piece.reason === 'other' && piece.comment ? piece.comment : t(`sn_reason_${piece.reason}`)))
		.join(' · ');
}

/** "Piece swapped: the first was stained", for a row with pieces sent in place of ones that couldn't go; else null. */
export function swappedWords(row: OrderLineTrailRow, t: Translate): string | null {
	if (!row.swapped.length) return null;
	const why = reasons(row.swapped)
		.map((piece) => (piece.reason === 'other' && piece.comment ? piece.comment : t(`mi_why_${piece.reason}`)))
		.join(', ');
	return t('ord_line_swapped', { why });
}
