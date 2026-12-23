import { z } from 'zod';

import { Id, IsoDateTime, PriceINR } from './common';
import { StockOutReason } from './stock-out-notes';

/**
 * Where held money waits (Order to Invoice brief, round 4, pictures 29-32, approved 23 Dec 2026): an order whose money
 * left over from pieces that couldn't go is above ₹0, not settled and not cancelled, as the customer's page, a business
 * account's page and the Worklist list it. Worked out from the order at each read; nothing here is stored.
 */
export const MoneyHeldPiece = z.object({
	/** The line's title, in English letters as the order keeps it. */
	title: z.string(),
	quantity: z.number().int().positive(),
	reason: StockOutReason,
	comment: z.string(),
});
export type MoneyHeldPiece = z.infer<typeof MoneyHeldPiece>;

export const MoneyHeldRow = z.object({
	orderId: Id,
	orderNumber: z.string(),
	/** The order's own buyer name, kept as it was on the day of the order. */
	buyerName: z.string(),
	/** What is still held. */
	amountINR: PriceINR,
	/** When the invoice left the money over. */
	since: IsoDateTime,
	/** New orders of the same buyer that used some of it (picture 4). */
	usedOn: z.array(z.object({ orderId: Id, orderNumber: z.string(), amountINR: PriceINR, at: IsoDateTime })),
	/** Why: the pieces that couldn't go. */
	pieces: z.array(MoneyHeldPiece),
	/**
	 * How the buyer paid last, for the refund icon's name ("Refund to their UPI"): `paypal`, `inr_gateway` or the payment
	 * method; null when no payment was received.
	 */
	via: z.string().nullable(),
});
export type MoneyHeldRow = z.infer<typeof MoneyHeldRow>;
