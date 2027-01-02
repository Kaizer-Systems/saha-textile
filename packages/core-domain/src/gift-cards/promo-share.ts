import type { CreditNote, GiftCardPromoBack, Order } from '@saha-textile/contracts';

import { creditNoteStands, notePromoBack, samePieces, takesPiecesOffOrder } from '../invoicing/credit-note-rules';
import { leftOutPieces, promoLeftPaise, promoMeasure, promoShareOf } from './gift-card-rules';

/**
 * Which part of an order's promotional gift card money goes back with some of its pieces (B10-PROMO; the last paisa, 2 Jan
 * 2027). One pool for the whole order: each piece takes its part of what is out, and the last pieces it paid anything of
 * take all of it, whatever was given back, undone or cancelled before them and in whatever order.
 */

const paise = (rupees: number): number => Math.round(rupees * 100);
const sumPaise = (amounts: readonly number[]): number => amounts.reduce((sum, amountINR) => sum + paise(amountINR), 0);

type Pieces = readonly { lineId: string; quantity: number }[];
type PromoOrder = Pick<Order, 'lines' | 'promoBacks'>;
type PromoNote = Pick<
	CreditNote,
	'id' | 'kind' | 'reason' | 'status' | 'debitNoteId' | 'returnId' | 'shipmentId' | 'totalINR' | 'refund' | 'lines'
>;

/** What is settled of an order's promotional money before the next pieces take their part. */
export interface PromoBefore {
	/** Pieces still on the order's lines whose part went back already: returned, or left out by a stock-out note. */
	pieces: Pieces;
	/** Parts a holder had spent when their credit note was undone; no other note has given for those pieces since. */
	kept: readonly GiftCardPromoBack[];
}

/** What a credit note gave back of its pieces that still stands. */
const standingOf = (order: PromoOrder, note: Pick<CreditNote, 'id'>): GiftCardPromoBack[] =>
	(order.promoBacks ?? []).filter(
		(back) => !back.undoneAt && back.reason === 'credit_note' && back.document?.id === note.id,
	);

/**
 * What stayed with the holder of this note's pieces: parts an earlier note for the same pieces had given, spent by the time
 * that note was undone. It counts towards the pieces' part, so only the rest goes back with this note. Pieces cancelled
 * before they left are off the order for good: no other note is for the same ones, though it may name their line.
 */
export function promoKept(order: PromoOrder, note: PromoNote, notes: readonly PromoNote[]): GiftCardPromoBack[] {
	if (takesPiecesOffOrder(note)) return [];
	return notes
		.filter((other) => !creditNoteStands(other) && samePieces(other, note))
		.flatMap((other) => standingOf(order, other));
}

/**
 * Whether the money for a note's pieces went back already with an earlier note for them, undone by a debit note since:
 * that money stands, so no refund of their own may follow.
 */
export function creditedAgain(note: PromoNote, notes: readonly PromoNote[]): boolean {
	return (
		!takesPiecesOffOrder(note) &&
		notes.some((other) => !creditNoteStands(other) && samePieces(other, note) && other.refund?.status === 'paid')
	);
}

/**
 * What the order's other credit notes (`but` the one being refunded) and its stock-out notes settled. A note's pieces
 * have had their turn once it is refunded, or with the note itself when no refund follows: a note of ₹0, and one for
 * pieces credited again. A part too small to show as a paisa leaves no record on the order, so the notes are asked.
 */
export function promoBefore(order: PromoOrder, notes: readonly PromoNote[], but: string | null = null): PromoBefore {
	const settled = notes.filter(
		(note) =>
			note.id !== but &&
			note.status === 'issued' &&
			creditNoteStands(note) &&
			notePromoBack(note) &&
			!takesPiecesOffOrder(note) &&
			(note.totalINR === 0 ||
				note.refund?.status === 'paid' ||
				standingOf(order, note).length > 0 ||
				creditedAgain(note, notes)),
	);
	const again = new Set(settled.flatMap((note) => promoKept(order, note, notes)));
	return {
		pieces: [
			...leftOutPieces(order.lines),
			...settled.flatMap((note) =>
				note.lines.filter((line) => !line.delivery).map(({ lineId, quantity }) => ({ lineId, quantity })),
			),
		],
		kept: notes
			.filter((note) => !creditNoteStands(note))
			.flatMap((note) => standingOf(order, note))
			.filter((back) => !again.has(back)),
	};
}

/** Cancelled pieces left the lines with their part. Once their credit note is undone it is out again, for no piece there. */
const offTheLines = (order: PromoOrder): GiftCardPromoBack[] =>
	(order.promoBacks ?? []).filter((back) => !!back.undoneAt && back.reason === 'pieces_cancelled');

/** What the pieces that still wait for their part carry, by `promoMeasure`, in paise. */
export function promoCarryingPaise(order: PromoOrder, before: PromoBefore): number {
	const values = (backs: readonly GiftCardPromoBack[]) => sumPaise(backs.map((back) => back.valueINR));
	const { carryingPaise } = promoMeasure(order.lines, [], before.pieces);
	return Math.max(0, carryingPaise + values(offTheLines(order)) - values(before.kept));
}

/**
 * The part of an order's promotional money that goes back with `pieces` now, and what of the lines it stands for. `own`:
 * what an earlier note for the same pieces had given and was spent (`promoKept`).
 */
export function promoSharePaise(
	order: PromoOrder & Pick<Order, 'giftCardDiscounts'>,
	pieces: Pieces,
	before: PromoBefore,
	own: readonly GiftCardPromoBack[] = [],
): { sharePaise: number; valuePaise: number } {
	const had = sumPaise(own.map((back) => back.amountINR));
	const hadValue = sumPaise(own.map((back) => back.valueINR));
	const leftPaise = promoLeftPaise(order.giftCardDiscounts) + had;
	const { valuePaise, last } = promoMeasure(order.lines, pieces, before.pieces);
	const all = last
		? leftPaise - sumPaise(offTheLines(order).map((back) => back.amountINR))
		: promoShareOf({ leftPaise, carryingPaise: promoCarryingPaise(order, before) + hadValue, valuePaise });
	return { sharePaise: Math.max(0, all - had), valuePaise: Math.max(0, valuePaise - hadValue) };
}
