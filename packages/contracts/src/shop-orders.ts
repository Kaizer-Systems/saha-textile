import { z } from 'zod';

import { Id, IsoDateTime } from './common';
import { OrderStatus } from './order';
import { ParcelPiece, ShipmentStatus } from './order-payment';

/**
 * A shopper's own orders (bundle builder brief E05–E06, approved 2026-11-22): only what the shopper may see, in the
 * currency they paid; never staff notes, history or payment internals. A set's line comes first with its pieces,
 * their free items and its extras beneath it; a product's free items sit under the product.
 */
export const ShopOrderLine = z.object({
	lineId: z.string(),
	parentLineId: z.string().nullable(),
	role: z.enum(['product', 'bundle', 'piece', 'free', 'extra']),
	title: z.string(),
	/** Size, colour, add-ons and measurements, as the order kept them. */
	details: z.array(z.string()),
	quantity: z.number().int().positive(),
	/** Cloth: every quantity of the line is in tenths of a metre, and `unitPrice` and `mrp` are for one metre. */
	soldBy: z.literal('metre').optional(),
	/** In the order's currency: a set's price from its pieces, a piece's share, 0 for a free item. */
	unitPrice: z.number().nonnegative(),
	lineTotal: z.number().nonnegative(),
	/** The printed MRP of a free item (₹ orders only), shown struck beside "Free". */
	mrp: z.number().nonnegative().nullable(),
	imageUrl: z.string().nullable(),
	/** A set's line: its heading on the shop and what it saved against its pieces bought separately. */
	set: z.object({ heading: z.enum(['components', 'choose']), saved: z.number().nonnegative().nullable() }).nullable(),
	/**
	 * Order to Invoice brief, picture 6 ("The same order, as the buyer sees it"): the line's rows when some of its pieces
	 * couldn't be sent, from the rule the admin's order page reads (core-domain `lineTrail`): the pieces being sent,
	 * then the pieces that couldn't be, each with its share of the line total in the currency paid. Absent when every
	 * piece goes: the line is then drawn whole, as before. The buyer is told why in three plain words at most; staff's
	 * own comment, photos and the stock-out note's number never leave the admin.
	 */
	trail: z
		.array(
			z.object({
				part: z.enum(['going', 'left_out']),
				quantity: z.number().int().positive(),
				/** The line's ordered quantity when it is shown in two rows; null for a line left out whole. */
				ofOrdered: z.number().int().positive().nullable(),
				total: z.number().nonnegative(),
				/** A left-out row: why, as the buyer is told (several checks may give several). */
				reasons: z.array(z.enum(['damaged', 'stained', 'unavailable'])),
			}),
		)
		.optional(),
});
export type ShopOrderLine = z.infer<typeof ShopOrderLine>;

export const ShopOrderSummary = z.object({
	orderNumber: z.string(),
	placedAt: IsoDateTime.nullable(),
	status: OrderStatus,
	currency: z.string(),
	total: z.number().nonnegative(),
	/** What the order holds: sets, products of their own, every physical piece (a cut of cloth is one), and free items. */
	sets: z.number().int().nonnegative(),
	products: z.number().int().nonnegative(),
	pieces: z.number().int().nonnegative(),
	freeItems: z.number().int().nonnegative(),
	/** The first line's title and picture, for the list. */
	firstTitle: z.string(),
	firstImageUrl: z.string().nullable(),
	/** Up to four pictures of what the order holds, one per line of its own (a set's, else its first piece's). */
	thumbs: z.array(z.string()).max(4).default([]),
	/** When the order reached the status it is in now; null when its timeline holds no such step. */
	statusAt: IsoDateTime.nullable().default(null),
	/** OD11: a split order's "2 of 5 items shipped" under its status; null for an order in one parcel. */
	split: z
		.object({ shipped: z.number().int().nonnegative(), total: z.number().int().nonnegative() })
		.nullable()
		.default(null),
	/**
	 * The number of the shopper's newer order that took this unpaid one's place, when they changed the checkout and paid
	 * for the same pieces again (owner, 2026-12-24); null for every other order.
	 */
	replacedByOrder: z.string().nullable().default(null),
	/** That newer order was made by our staff, who switched this one to rupees (owner, 2026-12-25). */
	remadeInRupees: z.boolean().default(false),
});
export type ShopOrderSummary = z.infer<typeof ShopOrderSummary>;

/** OD11: one parcel of the order as the shopper sees it. */
export const ShopOrderParcel = z.object({
	number: z.string(),
	status: ShipmentStatus,
	courierName: z.string(),
	trackingNumber: z.string(),
	trackingUrl: z.string().nullable(),
	shippedOn: z.string(),
	deliveredOn: z.string().nullable(),
	/** The day a parcel came back to us or was lost by the courier; null on every other parcel. */
	endedOn: z.string().nullable().default(null),
	/** Items in this parcel. */
	items: z.number().int().nonnegative(),
	/** How many of each line's pieces it holds ("1 in parcel 1 · 1 waiting to ship"). */
	pieces: z.array(ParcelPiece).default([]),
});
export type ShopOrderParcel = z.infer<typeof ShopOrderParcel>;

export const ShopOrderView = ShopOrderSummary.extend({
	lines: z.array(ShopOrderLine),
	goods: z.number().nonnegative(),
	coupon: z.number().nonnegative(),
	shipping: z.number().nonnegative(),
	steps: z.array(z.object({ status: OrderStatus, at: IsoDateTime })),
	delivery: z.object({ name: z.string(), address: z.string(), phone: z.string().nullable() }).nullable(),
	/** OD7 B5: bought as a business: its name and the number its bill prints (GSTIN in India, a tax ID abroad). */
	business: z
		.object({ name: z.string(), gstin: z.string().nullable(), taxId: z.string().nullable() })
		.nullable()
		.default(null),
	/**
	 * Why the shop cancelled the order itself (owner, 2026-11-27): not paid in time, or a payment that came in after the
	 * pieces had sold and went back in full. Null for an order that isn't cancelled, that a person cancelled, or that a
	 * newer order replaced (`replacedByOrder`).
	 */
	cancelReason: z.enum(['notPaid', 'soldOutBeforePayment']).nullable().default(null),
	/** The titles of the lines that sold before the payment came in, named beside the refund. */
	soldTitles: z.array(z.string()).default([]),
	/** OD11: the order's parcels, first first; empty until one leaves. */
	parcels: z.array(ShopOrderParcel).default([]),
	/** OD11: items on the order and items shipped so far ("2 of 5 items shipped"). */
	orderItems: z.number().int().nonnegative().default(0),
	shippedItems: z.number().int().nonnegative().default(0),
	deliveredItems: z.number().int().nonnegative().default(0),
	/**
	 * SC4 (delivery charges brief, approved 2026-11-30): the extra delivery staff charged when they split the order, one
	 * line per parcel it pays for ("Extra delivery, parcel 2"), in the currency paid. Not counted in `total`.
	 */
	extraDelivery: z
		.array(z.object({ parcel: z.number().int().positive(), amount: z.number().nonnegative() }))
		.default([]),
	/** What has been paid so far, in the currency paid; null on orders kept before they had a balance. */
	paid: z.number().nonnegative().nullable().default(null),
	/** What is still to pay (0 when paid up), in the currency paid. */
	stillToPay: z.number().nonnegative().default(0),
	/**
	 * Gift cards (brief "Gift cards", 7 Dec 2026): the cards bought on the order (in the currency paid), what the gift card
	 * balance paid ("Gift card balance ₹3,000 · cards ending 7Q4R") and what refunds gave back to it, each with its
	 * last usable day ("₹1,200 back to your gift card balance, usable until 5 Apr 2027").
	 */
	giftCards: z
		.array(
			z.object({
				designName: z.string(),
				amount: z.number().positive(),
				recipientName: z.string(),
				delivery: z.enum(['send', 'self']),
				sendAt: IsoDateTime.nullable(),
				refunded: z.boolean(),
			}),
		)
		.optional(),
	giftCardPaid: z.array(z.object({ amountINR: z.number().positive(), last4s: z.array(z.string()) })).optional(),
	giftCardBack: z.array(z.object({ amountINR: z.number().positive(), until: z.string() })).optional(),
	/** Q2: the payment request open now: the pay page its email and SMS link to, and what it asks for. */
	payRequest: z
		.object({ url: z.string(), amount: z.number().positive(), currency: z.string().length(3) })
		.nullable()
		.default(null),
	/**
	 * Order to Invoice brief, pictures 6 and 10: the order's tax invoices in force, oldest first, each with what it
	 * bills and what it comes to in rupees (a tax invoice is always in rupees), for the buyer to download; and how
	 * many of our shops they come from ("Your order comes from two of our shops, so it has two invoices"). Read from
	 * the invoices at each request, never stored; absent until one is issued.
	 */
	invoices: z
		.array(
			z.object({
				id: Id,
				number: z.string(),
				items: z.array(z.string()),
				totalINR: z.number().nonnegative(),
			}),
		)
		.optional(),
	invoiceShops: z.number().int().nonnegative().optional(),
	/** What those invoices come to together, each total as its invoice states it ("On your invoice"), in rupees. */
	invoicedINR: z.number().nonnegative().optional(),
	/**
	 * The whole-rupee rule (picture 26): the paise added (+) or taken off (−) to make a rupee order's total whole,
	 * for the Summary's "Round off" row. The order money rule's figure, kept on the order; absent when nothing was
	 * rounded, on an order from before the rule, and on an order paid in another currency.
	 */
	roundOff: z.number().optional(),
	/**
	 * Picture 6, when pieces couldn't be sent: what they came to, in the currency paid (the order money rule's figure),
	 * and where the money for them went, so every rupee the buyer paid is accounted for: used on another of their
	 * orders (its number, how much, when), given back (to their wallet, or refunded), or still held for them. The
	 * other orders also take the place of the left-out pieces ("Replaced by order ST-… at your choice").
	 */
	notSent: z
		.object({
			amount: z.number().nonnegative(),
			held: z.number().nonnegative(),
			/** The buyer's other orders the money went to, each once: they took the place of the left-out pieces. */
			replacedBy: z.array(z.string()),
			usedOn: z.array(z.object({ orderNumber: z.string(), amount: z.number().nonnegative(), at: IsoDateTime })),
			givenBack: z.array(
				z.object({
					how: z.enum(['wallet', 'refund']),
					amount: z.number().nonnegative(),
					at: IsoDateTime,
				}),
			),
		})
		.optional(),
});
export type ShopOrderView = z.infer<typeof ShopOrderView>;

export const ShopOrderPage = z.object({
	items: z.array(ShopOrderSummary),
	total: z.number().int().nonnegative(),
	page: z.number().int().positive(),
	pageSize: z.number().int().positive(),
});
export type ShopOrderPage = z.infer<typeof ShopOrderPage>;
