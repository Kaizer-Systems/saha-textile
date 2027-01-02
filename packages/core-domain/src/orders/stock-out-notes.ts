import type {
	Order,
	OrderLine,
	OrderPayment,
	StockOutNote,
	StockOutReason,
	StockOutRow,
	TaxInvoice,
} from '@saha-textile/contracts';

import { lineFrom } from './places';

/**
 * OS-05 (audit verdict, 23 Dec 2026): a line is invoiced once. The pieces of each order line on the order's issued tax
 * invoices; a line found here is closed for stock-out notes, for Assign location and for any second invoice.
 */
export function invoicedPieces(
	invoices: readonly {
		status: TaxInvoice['status'];
		lines: readonly Pick<TaxInvoice['lines'][number], 'lineId' | 'quantity'>[];
	}[],
): Map<string, number> {
	const pieces = new Map<string, number>();
	for (const invoice of invoices)
		if (invoice.status === 'issued')
			for (const line of invoice.lines) pieces.set(line.lineId, (pieces.get(line.lineId) ?? 0) + line.quantity);
	return pieces;
}

/**
 * What an order's issued tax invoices come to: each total as its invoice states it (whole rupees with its round
 * off), added in paise so two invoices never differ from their sum by a paisa. Null until one is issued: the order
 * page's "On the invoice" then stays off, and never shows a figure no invoice carries. A cancelled invoice counts for
 * nothing.
 */
export function invoicedTotalINR(
	invoices: readonly { status: TaxInvoice['status']; totalINR: number }[],
): number | null {
	const issued = invoices.filter((invoice) => invoice.status === 'issued');
	if (!issued.length) return null;
	return issued.reduce((paise, invoice) => paise + Math.round(invoice.totalINR * 100), 0) / 100;
}

/** A line's pieces a stock-out note left out. */
export const leftOutOf = (line: Pick<OrderLine, 'leftOut'>): number =>
	(line.leftOut ?? []).reduce((sum, piece) => sum + piece.quantity, 0);

/**
 * Whether a delivered order brought its buyer this product: one of its lines still had a piece after the stock-out notes.
 * Nothing is ever left out of a set's own line, so a set counts by its pieces.
 */
export const orderBrought = (
	lines: readonly Pick<OrderLine, 'productId' | 'lineId' | 'parentLineId' | 'role' | 'quantity' | 'leftOut'>[],
	productId: string,
): boolean =>
	lines
		.filter((line) => line.productId === productId)
		.flatMap((line) =>
			line.role === 'bundle'
				? lines.filter((row) => row.role === 'piece' && row.parentLineId === line.lineId)
				: [line],
		)
		.some((line) => leftOutOf(line) < line.quantity);

/**
 * A line whose pieces are all decided: on a tax invoice (its good pieces; the rest were left out on that same note), or
 * every one of them left out. Nothing more is checked, moved or invoiced for it.
 */
export function lineDecided(
	line: Pick<OrderLine, 'lineId' | 'quantity' | 'leftOut'>,
	invoiced: ReadonlyMap<string, number>,
): boolean {
	return (!!line.lineId && invoiced.has(line.lineId)) || leftOutOf(line) >= line.quantity;
}

/** A line that is a physical piece of the order: not a set's own line (its pieces are lines of their own). */
const physical = (line: Pick<OrderLine, 'lineId' | 'role'>): boolean => !!line.lineId && line.role !== 'bundle';

/**
 * The lines a place's note lists: every physical line that goes from that place and is not decided yet. OS-02 (lead's
 * decision, 23 Dec 2026): a made-to-order or stitched line is listed too; unchecked it is "being made", it is marked
 * Good when it is ready, and it is billed on this note's invoice with the ready pieces.
 */
export function noteLines(
	order: Pick<Order, 'shipsFromLocationId' | 'lines'>,
	locationId: string,
	invoiced: ReadonlyMap<string, number> = new Map(),
): OrderLine[] {
	return order.lines.filter(
		(line) => physical(line) && lineFrom(order, line) === locationId && !lineDecided(line, invoiced),
	);
}

/** The order's physical lines no note has decided yet (on no tax invoice, and not left out whole). */
export function undecidedLines(order: Pick<Order, 'lines'>, invoiced: ReadonlyMap<string, number>): OrderLine[] {
	return order.lines.filter((line) => physical(line) && !lineDecided(line, invoiced));
}

/**
 * OS-05: how a piece leaves in a parcel. `invoiced`: it was sold on its stock-out note's tax invoice, so dispatch
 * neither sells nor invoices it. `at_dispatch`: the older way, kept ONLY for a line that was never listed on any
 * stock-out note (an order packed before the Order to Invoice flow, or a made-to-order line of an order whose note was
 * invoiced before such lines joined notes): it is sold and invoiced as its parcel leaves. `refused`: the line is on a
 * note that has not become an invoice yet, so it cannot leave.
 */
export function dispatchWay(
	line: Pick<OrderLine, 'lineId'>,
	invoiced: ReadonlyMap<string, number>,
	notes: readonly Pick<StockOutNote, 'rows'>[],
): 'invoiced' | 'at_dispatch' | 'refused' {
	if (line.lineId && invoiced.has(line.lineId)) return 'invoiced';
	const listed = notes.some((note) => note.rows.some((row) => row.lineId === line.lineId));
	return listed ? 'refused' : 'at_dispatch';
}

/**
 * A new note's rows: one per piece, so each saree is checked on its own; a metre line is one row, its whole cut.
 * `rowId` makes each row's id (the line id and the piece's number keep it the same however often it is built).
 */
export function noteRows(
	lines: readonly OrderLine[],
	isMetre: (line: OrderLine) => boolean,
): Pick<StockOutRow, 'rowId' | 'lineId' | 'quantity'>[] {
	return lines.flatMap((line) => {
		const lineId = line.lineId as string;
		if (isMetre(line)) return [{ rowId: `${lineId}~1`, lineId, quantity: line.quantity }];
		return Array.from({ length: line.quantity }, (_, i) => ({ rowId: `${lineId}~${i + 1}`, lineId, quantity: 1 }));
	});
}

/** "3 of 3 checked: 2 good, 1 can't go" (counted in rows, as staff see them). */
export function noteCounts(rows: readonly Pick<StockOutRow, 'check'>[]) {
	const good = rows.filter((row) => row.check === 'good').length;
	const cantGo = rows.filter((row) => row.check === 'cant_go').length;
	return { checked: good + cantGo, good, cantGo, of: rows.length };
}

/**
 * OS-06: every row is checked and none goes (each is Can't go and left out; a swap still sends a piece): the note has
 * nothing to invoice and can only be closed.
 */
export function noteNothingToInvoice(
	rows: readonly Pick<StockOutRow, 'check' | 'reason' | 'comment' | 'outcome'>[],
): boolean {
	return noteReady(rows) && rows.every((row) => row.check === 'cant_go' && row.outcome !== 'swap');
}

/**
 * OS-12: "Send another one of the same" needs a free piece of the same item at the note's place for every piece
 * swapped; a made-to-order piece has none. The pieces short, by variant (empty: every swap can be met).
 */
export function swapsShort(
	rows: readonly Pick<StockOutRow, 'variantId' | 'quantity' | 'check' | 'outcome'>[],
	freeAt: (variantId: string) => number,
): { variantId: string; short: number }[] {
	const wanted = new Map<string, number>();
	for (const row of rows)
		if (row.check === 'cant_go' && row.outcome === 'swap')
			wanted.set(row.variantId, (wanted.get(row.variantId) ?? 0) + row.quantity);
	return [...wanted].flatMap(([variantId, quantity]) => {
		const short = quantity - Math.max(0, freeAt(variantId));
		return short > 0 ? [{ variantId, short }] : [];
	});
}

/** Every row checked, each can't-go piece with its reason (and "Other" its comment): the note may become the invoice. */
export function noteReady(rows: readonly Pick<StockOutRow, 'check' | 'reason' | 'comment'>[]): boolean {
	return (
		rows.length > 0 &&
		rows.every(
			(row) =>
				row.check === 'good' ||
				(row.check === 'cant_go' && !!row.reason && (row.reason !== 'other' || row.comment.trim().length > 0)),
		)
	);
}

/** What the stock does with a piece that can't go: held as damaged, held for a check, or held as missing. */
export function cantGoStock(reason: StockOutReason): 'hold_damaged' | 'hold_check' | 'remove_missing' {
	if (reason === 'missing' || reason === 'wrong_item') return 'remove_missing';
	if (reason === 'other') return 'hold_check';
	return 'hold_damaged';
}

/**
 * The pieces of a note that can't go, by what happens to their stock (`cantGoStock`): held as damaged, held to be
 * checked, or held as missing. A piece replaced by another of the same counts too: the bad one is still held. "Make
 * the tax invoice" says it in its Stock line.
 */
export function noteHeldAs(rows: readonly Pick<StockOutRow, 'check' | 'reason' | 'quantity'>[]): {
	damaged: number;
	check: number;
	missing: number;
} {
	const held = { damaged: 0, check: 0, missing: 0 };
	for (const row of rows) {
		if (row.check !== 'cant_go' || !row.reason) continue;
		const stock = cantGoStock(row.reason);
		held[stock === 'hold_damaged' ? 'damaged' : stock === 'hold_check' ? 'check' : 'missing'] += row.quantity;
	}
	return held;
}

/** One line's outcome once its place's note becomes the invoice. */
export interface LineOutcome {
	lineId: string;
	/** Pieces on the invoice (good ones, and swapped-in ones). */
	invoiced: number;
	/** Pieces left out, each with its reason and note. */
	leftOut: { quantity: number; reason: StockOutReason; comment: string; rowId: string }[];
	/** Bad pieces replaced by another one of the same (the line keeps its quantity). */
	swapped: { quantity: number; reason: StockOutReason; comment: string; rowId: string }[];
}

/** Each line's outcome from a checked note (rows in line order). */
export function noteOutcomes(rows: readonly StockOutRow[]): LineOutcome[] {
	const byLine = new Map<string, LineOutcome>();
	for (const row of rows) {
		const out = byLine.get(row.lineId) ?? { lineId: row.lineId, invoiced: 0, leftOut: [], swapped: [] };
		if (row.check === 'cant_go' && row.reason) {
			const what = { quantity: row.quantity, reason: row.reason, comment: row.comment, rowId: row.rowId };
			if (row.outcome === 'swap') {
				out.swapped.push(what);
				out.invoiced += row.quantity;
			} else out.leftOut.push(what);
		} else out.invoiced += row.quantity;
		byLine.set(row.lineId, out);
	}
	return [...byLine.values()];
}

/**
 * A line's money for part of its quantity: its total after coupons, shared by quantity to the paisa; the left-out part
 * takes what remains, so the two always add up to the line.
 */
export function partOfLine(line: Pick<OrderLine, 'lineTotalINR' | 'couponINR' | 'quantity'>, quantity: number): number {
	const total = Math.round((line.lineTotalINR - (line.couponINR ?? 0)) * 100);
	if (quantity >= line.quantity) return total / 100;
	return Math.round((total * quantity) / line.quantity) / 100;
}

type ParcelAddress = Partial<
	Record<'line1' | 'line2' | 'city' | 'postalCode' | 'country' | 'countryCode', string | null>
>;

/**
 * OS-22 (audit verdict, 23 Dec 2026): a new order made with money held on another order may go in that order's parcel,
 * with no delivery charge of its own, only while that order still has pieces in no parcel and both go to the same
 * delivery address (the same lines, town, PIN and country, however they are spaced or cased).
 */
export function sameParcelPossible(input: {
	/** Pieces of the first order no parcel holds yet. */
	waitingPieces: number;
	firstDelivery: ParcelAddress | null | undefined;
	newDelivery: ParcelAddress | null | undefined;
}): boolean {
	if (input.waitingPieces <= 0 || !input.firstDelivery || !input.newDelivery) return false;
	const words = (value: string | null | undefined) => (value ?? '').trim().replace(/\s+/g, ' ').toLowerCase();
	const key = (a: ParcelAddress) =>
		[a.line1, a.line2, a.city, a.postalCode, a.countryCode || a.country].map(words).join('|');
	return key(input.firstDelivery) === key(input.newDelivery);
}

/**
 * Order to Invoice brief, picture 4: money held on another order of the buyer, used first on a new order, as a payment of
 * its own there: received at once, in rupees, with its receipt and the order it came from. A tender, never a discount; it
 * stays in Customer advances (no refund voucher, owner 21 Dec), now counted for the new order.
 */
export function heldMoneyPayment(input: {
	id: string;
	order: Pick<Order, 'id'>;
	from: Pick<Order, 'id' | 'orderNumber'>;
	amountINR: number;
	receiptNumber: string;
	receivedOn: string;
	recordedBy: string | null;
	at: string;
}): OrderPayment {
	return {
		id: input.id,
		orderId: input.order.id,
		method: 'heldMoney',
		state: 'received',
		amountINR: input.amountINR,
		currency: 'INR',
		amount: input.amountINR,
		reference: input.from.orderNumber,
		gateway: null,
		paypal: null,
		collector: null,
		collectedBy: null,
		receivedOn: input.receivedOn,
		receiptNumber: input.receiptNumber,
		note: null,
		proofMediaId: null,
		from: { orderId: input.from.id, orderNumber: input.from.orderNumber },
		recordedBy: input.recordedBy,
		recordedAt: input.at,
	};
}
