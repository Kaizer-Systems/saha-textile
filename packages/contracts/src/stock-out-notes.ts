import { z } from 'zod';

import { Id, IsoDateTime } from './common';

/**
 * The stock-out note (Order to Invoice brief, pictures 1, 7 and 21; owner 21 Dec 2026, approved 22 Dec): before an
 * order's tax invoice, each place it goes from takes its pieces off the shelf on a note, checks every piece, and marks
 * it Good or "Can't go" with a reason. The note is then turned into that place's one tax invoice, for the good pieces
 * only. One open note per order and place; numbered SN/26-27/000001 (its own series, not a GST document).
 */

/** How one piece checked out. */
export const StockOutCheck = z.enum(['unchecked', 'good', 'cant_go']);
export type StockOutCheck = z.infer<typeof StockOutCheck>;

/** Why a piece can't go (picture 1's list). "Other" needs a note. */
export const StockOutReason = z.enum(['damaged', 'stained', 'missing', 'wrong_item', 'other']);
export type StockOutReason = z.infer<typeof StockOutReason>;

/** What happens to a piece that can't go: left out of the invoice, or another one of the same sent instead. */
export const StockOutOutcome = z.enum(['leave_out', 'swap']);
export type StockOutOutcome = z.infer<typeof StockOutOutcome>;

/** One piece on the note (a metre line is one row: its whole cut). */
export const StockOutRow = z.object({
	rowId: Id,
	lineId: Id,
	/** The variant the piece is (copied from the line when the note is made; a line's variant never changes). */
	variantId: Id,
	/** Pieces in this row: 1 for a saree; a metre line's whole cut, in its tenths of a metre. */
	quantity: z.number().int().positive(),
	check: StockOutCheck.default('unchecked'),
	reason: StockOutReason.nullable().default(null),
	comment: z.string().trim().max(300).default(''),
	photoAssetIds: z.array(Id).max(6).default([]),
	outcome: StockOutOutcome.nullable().default(null),
	checkedBy: Id.nullable().default(null),
	checkedAt: IsoDateTime.nullable().default(null),
});
export type StockOutRow = z.infer<typeof StockOutRow>;

/**
 * `closed` (OS-06, audit verdict 23 Dec 2026): every piece at the place failed its check, so the note is closed with
 * nothing to invoice; its pieces are left out on the order's lines and the order goes on with its other places.
 */
export const StockOutNoteStatus = z.enum(['open', 'invoiced', 'closed', 'cancelled']);
export type StockOutNoteStatus = z.infer<typeof StockOutNoteStatus>;

export const StockOutNote = z.object({
	id: Id,
	number: z.string().min(1),
	orderId: Id,
	orderNumber: z.string().min(1),
	locationId: Id,
	status: StockOutNoteStatus.default('open'),
	rows: z.array(StockOutRow).min(1),
	printedAt: IsoDateTime.nullable().default(null),
	printedBy: Id.nullable().default(null),
	/** The tax invoice it became. */
	invoiceId: Id.nullable().default(null),
	createdAt: IsoDateTime,
	createdBy: Id.nullable(),
	updatedAt: IsoDateTime,
	revision: z.number().int().nonnegative().default(0),
});
export type StockOutNote = z.infer<typeof StockOutNote>;

/** Marking one piece. A can't-go piece needs a reason, and "Other" a comment. */
export const StockOutRowWrite = z
	.object({
		check: z.enum(['good', 'cant_go', 'unchecked']),
		reason: StockOutReason.nullable().default(null),
		comment: z.string().trim().max(300).default(''),
		photoAssetIds: z.array(Id).max(6).default([]),
		outcome: StockOutOutcome.nullable().default(null),
		revision: z.number().int().nonnegative(),
	})
	.refine((w) => w.check !== 'cant_go' || !!w.reason, { message: 'stock_out_reason_needed', path: ['reason'] })
	.refine((w) => w.reason !== 'other' || w.comment.length > 0, {
		message: 'stock_out_comment_needed',
		path: ['comment'],
	});
export type StockOutRowWrite = z.infer<typeof StockOutRowWrite>;

/** "Close the note: nothing can go" (OS-06): over the note as read, when every piece is marked Can't go and left out. */
export const StockOutCloseWrite = z.object({ revision: z.number().int().nonnegative() });
export type StockOutCloseWrite = z.infer<typeof StockOutCloseWrite>;

/** "Make the tax invoice" (picture 2): over the note as read, with what happens to money left over. */
export const StockOutInvoiceWrite = z.object({
	revision: z.number().int().nonnegative(),
	moneyLeft: z.enum(['hold', 'refund_own', 'wallet', 'bank_transfer', 'different_item']).default('hold'),
});
export type StockOutInvoiceWrite = z.infer<typeof StockOutInvoiceWrite>;

/** A note as the order page shows it: each row with its item and what the place still holds for a swap. */
export const StockOutNoteView = StockOutNote.extend({
	locationName: z.string(),
	/**
	 * The reader works at this note's location, so they may mark its pieces, print it, make its invoice or close it;
	 * false: they can only look (Users and Roles round 3). Worked out for the reader at each request, never stored;
	 * always sent by the API (absent, from an older copy, reads as theirs and the server still decides).
	 */
	mine: z.boolean().optional(),
	rows: z.array(
		StockOutRow.extend({
			title: z.string(),
			sku: z.string(),
			/**
			 * How the row's quantity is counted: pieces, or tenths of a metre for cloth sold by the metre (its whole cut
			 * is one row). Read from the product at each request, never stored; absent reads as pieces.
			 */
			unit: z.enum(['piece', 'metre']).optional(),
			imageUrl: z.string().nullable(),
			unitPriceINR: z.number().nonnegative(),
			/** This row's share of its line after coupons, to the paisa ("₹2,100 will be left"). */
			amountINR: z.number().nonnegative(),
			/** Free pieces of the same item at this place, for "Send another one of the same". */
			spare: z.number().int().nonnegative(),
			/**
			 * OS-02: a made-to-order or stitched piece. Unchecked, it is "being made"; it is marked Good when it is ready
			 * (it moves no stock and has no spare for a swap). Read from the order's line at each request, never stored;
			 * always sent by the API (absent reads as false).
			 */
			madeToOrder: z.boolean().optional(),
		}),
	),
	/** Every row is Good or Can't go: the note may become the invoice. */
	ready: z.boolean(),
	/** OS-06: every row is checked and none can go (no swap either): the note can only be closed with nothing to invoice. */
	nothingToInvoice: z.boolean().optional(),
	/** Who marked its latest piece, and when ("Checked by Shop Owner on 22 Dec 2026 at 12:40 am", picture 3). */
	lastCheck: z.object({ byName: z.string().nullable(), at: IsoDateTime }).nullable(),
	/**
	 * What its invoice would say (picture 2): the good pieces' money, delivery on the order's first invoice, the total in
	 * whole rupees, what the buyer paid, and the money left once this is the last place to invoice (null before then).
	 */
	preview: z.object({
		piecesINR: z.number().nonnegative(),
		deliveryINR: z.number().nonnegative(),
		totalINR: z.number().nonnegative(),
		paidINR: z.number().nonnegative(),
		leftINR: z.number().nullable(),
		invoiceNumber: z.string().nullable(),
		/**
		 * The pieces that can't go, by what happens to their stock (core `cantGoStock`): held as damaged, held to be
		 * checked, or taken off stock as missing. Counted from the rows at each request; the pop-up's Stock line reads it.
		 */
		heldAs: z
			.object({
				damaged: z.number().int().nonnegative(),
				check: z.number().int().nonnegative(),
				missing: z.number().int().nonnegative(),
			})
			.optional(),
	}),
	counts: z.object({
		checked: z.number().int(),
		good: z.number().int(),
		cantGo: z.number().int(),
		of: z.number().int(),
	}),
});
export type StockOutNoteView = z.infer<typeof StockOutNoteView>;
