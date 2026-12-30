import { z } from 'zod';

import { Id, IsoDateTime } from './common';
import { IsoDate } from './purchasing';

/**
 * The customer wallet (owner, 29 Nov 2026): refunds of an order paid through PayPal go here, never back through PayPal, at
 * the order's own rupee value. It is closed: spent only on our own orders, never cashed out, topped up or transferred.
 * It holds rupees; a foreign-currency order shows what it takes off at our rate of the day. Every rupee in it has a
 * document behind it: the refund voucher or credit note that put it in, the payment that took it out.
 */

/**
 * What moved the balance: a refund in, a spend on an order out, either of them undone, or a refund staff later paid
 * inside PayPal instead (W11: the wallet gives that money up, so it is never refunded twice).
 */
export const WalletEntryKind = z.enum([
	'refund',
	'spent',
	'spend_returned',
	'refund_undone',
	'paid_in_paypal',
	// A lost dispute: the buyer had the money back from the gateway, so the wallet gives up what it still holds of it.
	'taken_back_dispute',
]);
export type WalletEntryKind = z.infer<typeof WalletEntryKind>;

/**
 * Owner, 7 Dec 2026 (brief "Locations, refunds and money from abroad" §4, decision 6): a rupee payment goes back the way
 * it came unless the buyer asks for their shop wallet. The shop has no Cancel or Return button, so the buyer asks by
 * WhatsApp, email, phone or at a store, and staff record how and the buyer's own words; both stay with the refund.
 */
export const BuyerAskedHow = z.enum(['whatsapp', 'email', 'phone', 'in_store']);
export type BuyerAskedHow = z.infer<typeof BuyerAskedHow>;

/** What staff type: how the buyer asked, and their words copied from the message or said on the call. */
export const BuyerAskedWrite = z.object({
	how: BuyerAskedHow,
	words: z.string().trim().min(1).max(500),
});
export type BuyerAskedWrite = z.infer<typeof BuyerAskedWrite>;

/** The request as kept with the refund: what staff typed, who recorded it and when. */
export const BuyerAsked = BuyerAskedWrite.extend({ recordedBy: Id.nullable(), recordedAt: IsoDateTime });
export type BuyerAsked = z.infer<typeof BuyerAsked>;

/** The document behind an entry. */
export const WalletDocumentType = z.enum(['refundVoucher', 'creditNote', 'payment', 'paypalRefund', 'paymentDispute']);
export type WalletDocumentType = z.infer<typeof WalletDocumentType>;

/** The part of a wallet entry that is one payment's money, in rupees. */
export const WalletEntryPart = z.object({ paymentId: Id, amountINR: z.number().positive() });
export type WalletEntryPart = z.infer<typeof WalletEntryPart>;

export const WalletEntry = z.object({
	id: Id,
	customerId: Id,
	kind: WalletEntryKind,
	/** Rupees in (positive) or out (negative); never zero. */
	amountINR: z.number().refine((n) => n !== 0, { message: 'wallet_entry_zero' }),
	/** The balance just after this entry. */
	balanceAfterINR: z.number().nonnegative(),
	orderId: Id,
	orderNumber: z.string().min(1),
	document: z.object({ type: WalletDocumentType, id: Id, number: z.string().nullable() }),
	/**
	 * The payments whose money a refund put into the wallet, or an entry took out of it again, each with its part; the
	 * parts add up to the entry. An open dispute of one of them holds its part (30 Nov 2026). Copied value: kept as issued
	 * on purpose, as the entry itself is; a refund that is undone is an entry of its own. Not on a spend, whose document
	 * is the payment, nor on an entry from before 31 Dec 2026.
	 */
	from: z.array(WalletEntryPart).optional(),
	note: z.string().trim().max(300).default(''),
	/** One entry per document and kind, so a retry never moves the balance twice. */
	key: z.string().min(1).max(200),
	at: IsoDateTime,
	by: Id.nullable().default(null),
});
export type WalletEntry = z.infer<typeof WalletEntry>;

/**
 * Wallet brief W12: an entry as the order's Payments card shows it, with the PayPal share kept when the refund voucher
 * behind it was a cancel (₹0 otherwise).
 */
export const OrderWalletEntry = WalletEntry.extend({ keptINR: z.number().nonnegative().default(0) });
export type OrderWalletEntry = z.infer<typeof OrderWalletEntry>;

/** A move asked of the wallet: everything but the balance, which the store works out as it applies the move. */
export const WalletMove = WalletEntry.omit({ balanceAfterINR: true });
export type WalletMove = z.infer<typeof WalletMove>;

export const WalletListQuery = z.object({
	page: z.coerce.number().int().min(1).default(1),
	pageSize: z.coerce.number().int().min(1).max(100).default(20),
	/** Wallet brief W21: a statement for a period, in Indian days, both included; the shop's own page sends neither. */
	from: IsoDate.optional(),
	to: IsoDate.optional(),
});
export type WalletListQuery = z.infer<typeof WalletListQuery>;

/**
 * Why a refund came into the wallet, in words the shopper reads (wallet brief W7): an order or some of its pieces
 * cancelled, pieces returned, or a parcel the courier lost. Null when the document says nothing the shopper needs.
 */
export const WalletEntryReason = z.enum(['cancelled', 'pieces_cancelled', 'returned', 'parcel_lost']);
export type WalletEntryReason = z.infer<typeof WalletEntryReason>;

/**
 * An entry as a wallet view lists it: with the refund's reason, read from the voucher or credit note behind it, and
 * whether a rupee refund came in at the buyer's own request (owner, 7 Dec 2026), which the shop says in words.
 */
export const WalletViewEntry = WalletEntry.extend({
	reason: WalletEntryReason.nullable().default(null),
	atRequest: z.boolean().default(false),
});
export type WalletViewEntry = z.infer<typeof WalletViewEntry>;

/** Wallet brief W23: money an open PayPal dispute holds, by order, and since when. */
export const WalletHold = z.object({
	orderNumber: z.string().min(1),
	amountINR: z.number().positive(),
	since: IsoDateTime,
});
export type WalletHold = z.infer<typeof WalletHold>;

/** A customer's wallet: the balance and the newest entries first. */
export const WalletView = z.object({
	customerId: Id,
	balanceINR: z.number().nonnegative(),
	/** Held while a payment dispute on money from the wallet is open (30 Nov 2026): it can't be spent meanwhile. */
	heldINR: z.number().nonnegative().default(0),
	/** Each open dispute that holds part of it (W23); their amounts add up to heldINR. */
	holds: z.array(WalletHold).default([]),
	entries: z.array(WalletViewEntry),
	/** W21: the balance as the period opened (after the last entry before `from`); 0 without a period. */
	openingINR: z.number().nonnegative().default(0),
	total: z.number().int().nonnegative(),
	page: z.number().int().min(1),
	pageSize: z.number().int().min(1),
});
export type WalletView = z.infer<typeof WalletView>;
