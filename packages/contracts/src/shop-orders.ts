import { z } from 'zod';

import { IsoDateTime } from './common';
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
	/** In the order's currency: a set's price from its pieces, a piece's share, 0 for a free item. */
	unitPrice: z.number().nonnegative(),
	lineTotal: z.number().nonnegative(),
	/** The printed MRP of a free item (₹ orders only), shown struck beside "Free". */
	mrp: z.number().nonnegative().nullable(),
	imageUrl: z.string().nullable(),
	/** A set's line: its heading on the shop and what it saved against its pieces bought separately. */
	set: z.object({ heading: z.enum(['components', 'choose']), saved: z.number().nonnegative().nullable() }).nullable(),
});
export type ShopOrderLine = z.infer<typeof ShopOrderLine>;

export const ShopOrderSummary = z.object({
	orderNumber: z.string(),
	placedAt: IsoDateTime.nullable(),
	status: OrderStatus,
	currency: z.string(),
	total: z.number().nonnegative(),
	/** What the order holds: sets, products of their own, every physical piece, and free items among them. */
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
	 * pieces had sold and went back in full. Null for an order that isn't cancelled, or that a person cancelled.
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
});
export type ShopOrderView = z.infer<typeof ShopOrderView>;

export const ShopOrderPage = z.object({
	items: z.array(ShopOrderSummary),
	total: z.number().int().nonnegative(),
	page: z.number().int().positive(),
	pageSize: z.number().int().positive(),
});
export type ShopOrderPage = z.infer<typeof ShopOrderPage>;
