import { z } from 'zod';

import { PostalAddressInput } from './address-book';
import { BuyerSearchQuery } from './business';
import { CartAddonValue, CartViewChild } from './cart';
import { FreePick } from './free-with';
import { BundleChoice } from './product-bundle';
import { EnteredINR, Id, IsoDateTime, PriceINR } from './common';
import { CheckoutWallet } from './checkout';
import { AppliedCoupon } from './coupon';
import { Order, OrderChannel, OrderLineTrailRow, OrderPaymentStatus, OrderStatus, PaymentGateway } from './order';
import { EWayBillNumber } from './edocs';
import { GiftCardRefundLot } from './gift-cards';
import {
	ManualPaymentWrite,
	OrderPayment,
	ParcelPiece,
	PaymentMethod,
	PaymentRequest,
	Shipment,
	ShipmentExport,
	ShipmentStatus,
} from './order-payment';
import { ZoneLinePrice } from './price-zone';
import { IsoDate } from './purchasing';
import { PriceSale } from './shop-event';

/**
 * Admin ordering (brief ol02–ol04, oc01–oc03, ck01–ck08, od05–od08, st01–st05, oo01–oo08; owner
 * 2026-11-16 to 2026-11-20). Shapes for the orders list, the admin cart, creating an order, moving
 * it along the status machine, and the order page's own actions.
 */

/* ---------------------------------------------------------------------------------------------- */
/* Orders list                                                                                    */
/* ---------------------------------------------------------------------------------------------- */

export const OrderListFilter = z.enum([
	'all',
	'needsAttention',
	'open',
	'awaitingPayment',
	'placed',
	'processing',
	'packed',
	'shipped',
	// OD11 version 5 (approved 29 Nov 2026): narrower views of Shipped, worked out from the parcels, no new status.
	'partShipped',
	'partDelivered',
	'delivered',
	/** Every parcel came back or was lost: the order's `not_delivered` status. */
	'notDelivered',
	'cancelled',
]);
export type OrderListFilter = z.infer<typeof OrderListFilter>;

export const OrderListQuery = z.object({
	/** Order number with or without separators, name, email, phone, tracking number, payment reference. */
	q: z.string().trim().max(100).optional(),
	filter: OrderListFilter.default('all'),
	payment: OrderPaymentStatus.optional(),
	channel: OrderChannel.optional(),
	buyerKind: z.enum(['person', 'business']).optional(),
	currency: z.string().length(3).optional(),
	/** Date range on the order date (India days, inclusive). Owner, 2026-11-20. */
	from: IsoDate.optional(),
	to: IsoDate.optional(),
	/** Only orders with a line of this product (Insights › Show these orders). */
	productId: z.string().trim().min(1).max(64).optional(),
	/** Only orders delivered to this State, by the code the address holds (Insights › Show these orders). */
	state: z.string().trim().min(1).max(64).optional(),
	/** Only orders with a line of this kind of saree: the kind's category or one under it (Insights › Show these orders). */
	kindId: z.string().trim().min(1).max(64).optional(),
	/**
	 * Insights › the order globe › Open all in Orders: only orders delivered to these countries (ISO codes, comma
	 * separated), and in them to this city and postal code, as the delivery address holds them.
	 */
	country: z
		.string()
		.trim()
		.regex(/^[A-Za-z]{2}(,[A-Za-z]{2})*$/)
		.max(800)
		.transform((value) => value.toUpperCase())
		.optional(),
	city: z.string().trim().min(1).max(120).optional(),
	postalCode: z.string().trim().min(1).max(16).optional(),
	page: z.coerce.number().int().min(1).default(1),
	pageSize: z.coerce.number().int().min(1).max(100).default(15),
});
export type OrderListQuery = z.infer<typeof OrderListQuery>;

/**
 * Why an order needs staff (ol03). `paymentReview`: a shop payment core sent to an operator, or a
 * refund the gateway refused or didn't confirm.
 */
export const AttentionReason = z.enum([
	'invoiceAddressNeeded',
	'requestExpiredUnpaid',
	'pendingAtBank',
	'openTooLong',
	'paymentReview',
]);
export type AttentionReason = z.infer<typeof AttentionReason>;

export const OrderListRow = z.object({
	id: Id,
	orderNumber: z.string(),
	createdAt: IsoDateTime,
	/** The day of an order keyed later (`Order.orderedOn`): shown without a time. */
	orderedOn: IsoDate.optional(),
	channel: OrderChannel,
	buyerName: z.string(),
	buyerKind: z.enum(['person', 'business']),
	currency: z.string().length(3),
	total: z.number().nonnegative(),
	totalINR: PriceINR,
	status: OrderStatus,
	paymentStatus: OrderPaymentStatus,
	/**
	 * What the line under the payment chip says, as data the admin words in the page's language:
	 * the live payment request ("Link sent · PayPal · until 27 Nov"), or the last payment received
	 * ("UPI · 4321…").
	 */
	paymentDetail: z
		.discriminatedUnion('kind', [
			z.object({ kind: z.literal('request'), gateway: PaymentGateway, until: IsoDateTime }),
			z.object({
				kind: z.literal('payment'),
				method: PaymentMethod,
				referenceStart: z.string().nullable(),
				/** ol02: "UPI · ref 432198765012" shows the whole reference; a gateway payment names its gateway. */
				reference: z.string().nullable().default(null),
				gateway: PaymentGateway.nullable().default(null),
			}),
			/** ol02: "Due on delivery · Cash on delivery". */
			z.object({ kind: z.literal('cashOnDelivery') }),
			/** ol02: "On account · Due 20 Dec" (the order date plus the business's credit days). */
			z.object({ kind: z.literal('onAccount'), dueOn: IsoDate.nullable() }),
		])
		.nullable(),
	/** The delivery country (ISO code), for the list's "Delivers to" column. */
	deliveryCountry: z.string().nullable().default(null),
	attention: z.array(AttentionReason),
	/**
	 * ol03: when each reason started, for the sentence ("Payment link expired on 17 Nov…", "The bank
	 * said “pending” at 18:44…"). A reason without a known time has no entry.
	 */
	attentionAt: z.partialRecord(AttentionReason, IsoDateTime).default({}),
	/**
	 * OD11 A9: an order in more than one parcel, or with pieces still waiting for one ("1 of 2 parcels shipped · 2 of
	 * 21 items"); null for an order in one parcel or not shipped.
	 */
	parcels: z
		.object({
			sent: z.number().int().nonnegative(),
			waiting: z.boolean(),
			orderItems: z.number().int().nonnegative(),
			shippedItems: z.number().int().nonnegative(),
			deliveredItems: z.number().int().nonnegative(),
		})
		.nullable()
		.default(null),
	/** Open orders: pieces held, goods so far, paid, balance. */
	open: z
		.object({
			openedAt: IsoDateTime,
			piecesHeld: z.number().int().nonnegative(),
			goodsINR: PriceINR,
			paidINR: PriceINR,
			dueINR: PriceINR,
			paidAheadINR: PriceINR,
		})
		.nullable(),
});
export type OrderListRow = z.infer<typeof OrderListRow>;

export const OrderListResponse = z.object({
	items: z.array(OrderListRow),
	total: z.number().int().nonnegative(),
	counts: z.record(OrderListFilter, z.number().int().nonnegative()),
	/** The four tiles: needs attention, awaiting payment, to pack, shipped not delivered. */
	tiles: z.object({
		needsAttention: z.number().int().nonnegative(),
		awaitingPayment: z.number().int().nonnegative(),
		toPack: z.number().int().nonnegative(),
		shippedNotDelivered: z.number().int().nonnegative(),
		/** ol02: the Needs attention tile's line, "1 invoice address · 1 link expired · 1 payment to check". */
		attentionBy: z.partialRecord(AttentionReason, z.number().int().nonnegative()).default({}),
	}),
});
export type OrderListResponse = z.infer<typeof OrderListResponse>;

/* ---------------------------------------------------------------------------------------------- */
/* Admin cart and create order                                                                     */
/* ---------------------------------------------------------------------------------------------- */

export const AdminOrderBuyerRef = z.discriminatedUnion('kind', [
	z.object({ kind: z.literal('person'), customerId: Id }),
	z.object({ kind: z.literal('business'), businessId: Id }),
]);
export type AdminOrderBuyerRef = z.infer<typeof AdminOrderBuyerRef>;

export const AdminCartLineWrite = z.object({
	productId: Id,
	variationId: Id.nullable().default(null),
	quantity: z.number().int().positive().max(9999),
	addons: z.array(CartAddonValue).max(40).default([]),
	/** A set's choices, made in the Configure pop-up (bundle builder brief E09); absent for other products. */
	bundle: BundleChoice.optional(),
	/** A product's own free items picked (P8). */
	free: z.array(FreePick).max(10).optional(),
});
export type AdminCartLineWrite = z.infer<typeof AdminCartLineWrite>;

/** The create-order screen's cart, priced by the server (the same engine as the shop's cart). */
export const AdminCartWrite = z.object({
	buyer: AdminOrderBuyerRef.nullable(),
	/** The currency can be switched at any time; the cart is priced again. */
	currency: z.string().length(3),
	lines: z.array(AdminCartLineWrite).max(500),
});
export type AdminCartWrite = z.infer<typeof AdminCartWrite>;

export const AdminCartLine = z.object({
	lineId: Id,
	productId: Id,
	variationId: Id.nullable(),
	title: z.string(),
	sku: z.string(),
	quantity: z.number().int().positive(),
	/** Fabric by the metre counts its quantity in tenths of a metre (P11). */
	soldBy: z.enum(['piece', 'metre']).default('piece'),
	/** The photo `imageUrl` shows; the order's line keeps its id, so its picture follows a replaced photo. */
	imageAssetId: Id.nullable().optional(),
	imageUrl: z.string().nullable(),
	unitPriceINR: PriceINR,
	/**
	 * The running sale that set the line's price, before any add-on; left out when none did, and when a business's
	 * zone rule priced the line in its place.
	 */
	sale: PriceSale.optional(),
	unitPrice: z.number().nonnegative(),
	lineTotal: z.number().nonnegative(),
	/**
	 * The line's rupee total. Not unit × quantity for fabric sold by the metre: the quantity is in tenths
	 * of a metre and the price is per metre (core `cartLineTotalINR`).
	 */
	lineTotalINR: PriceINR.default(0),
	/** Business orders: how the zone priced the line. */
	zonePrice: ZoneLinePrice.nullable(),
	problem: z.enum(['out_of_stock', 'limited', 'unavailable', 'noZonePrice']).nullable(),
	/** The piece's MRP, so checkout can say "MRP ₹9,800 · discounted" and word the shipping reason (ck01). */
	mrpINR: PriceINR.nullable().default(null),
	/** The line's options and add-ons (stitching), each at the price charged and its listed price. */
	options: z
		.array(
			z.object({
				code: z.string(),
				group: z.string(),
				value: z.string(),
				priceINR: z.number().nonnegative(),
				listedPriceINR: z.number().nonnegative(),
			}),
		)
		.default([]),
	/** Measurements taken for stitching, as typed. */
	measurements: z.array(z.object({ code: z.string(), label: z.string(), value: z.string() })).default([]),
	/** The zone rule's % off or ₹ off also priced the add-ons (its "Also apply to stitching" switch). */
	addOnsZonePriced: z.boolean().default(false),
	/** A set's pieces, their free items and its extras, or a product's free items, as in the shop cart (E09). */
	children: z.array(CartViewChild).default([]),
	setHeading: z.enum(['components', 'choose']).nullable().default(null),
	/** A set lowered by a running sale event: coupons treat it as a piece already on sale. */
	setOnSale: z.boolean().default(false),
});
export type AdminCartLine = z.infer<typeof AdminCartLine>;

export const AdminCartView = z.object({
	currency: z.string().length(3),
	/** US$ prices include the PayPal markup; manual payments are always ₹ at ₹ prices (K3). */
	markupPercent: z.number().nonnegative(),
	lines: z.array(AdminCartLine),
	subtotal: z.number().nonnegative(),
	subtotalINR: PriceINR,
});
export type AdminCartView = z.infer<typeof AdminCartView>;

/**
 * Order to Invoice brief, picture 11: where the pieces of a Create order cart would go from if the order were made
 * now, by Settings › Order routing over the free stock of every place that ships online orders. Read-only and never
 * stored: the order's own plan is made again when it is placed, with its delivery address (which this read doesn't
 * have yet) and the stock of that moment.
 */
export const AdminCartPlaces = z.object({
	/** One row per cart line, in the order sent; `locationId` null when routing leaves the order to a manager. */
	lines: z.array(z.object({ lineId: Id, locationId: Id.nullable(), locationName: z.string().nullable() })),
	/** The places the order would go from, the first parcel's first: none (it waits), one, or two. */
	places: z.array(z.object({ id: Id, name: z.string() })),
});
export type AdminCartPlaces = z.infer<typeof AdminCartPlaces>;

/** One product card on the create-order screen, priced for the chosen buyer (zone cards). */
export const AdminProductCard = z.object({
	productId: Id,
	title: z.string(),
	imageUrl: z.string().nullable(),
	categoryIds: z.array(Id),
	hasVariants: z.boolean(),
	/** Fabric by the metre: stock, quantities and the shortest cut are in tenths of a metre. */
	soldBy: z.enum(['piece', 'metre']).default('piece'),
	shortestCutTenths: z.number().int().positive().nullable().default(null),
	stock: z.number().int().nonnegative().nullable(),
	/** Retail price in rupees (what a shop customer pays now, sale included). */
	retailINR: PriceINR,
	/** The buyer's price in the chosen currency; null when the zone has no price for it. */
	price: z.number().nonnegative().nullable(),
	/** `noPrice` greys the card: "Price not set for this zone" in red, no click, no quantity. */
	zonePrice: ZoneLinePrice.nullable(),
	/** A set (bundle builder brief E09): Configure instead of Add, and how many full sets can be made now. */
	isBundle: z.boolean().default(false),
	setsPossible: z.number().int().nonnegative().nullable().default(null),
	/**
	 * Part 7 (locations brief §8, approved 7 Dec 2026): the variant the card's stock is (a product without variants);
	 * null for a product with variants and for a set. The stock view and a request read it.
	 */
	variantId: Id.nullable().default(null),
	/** §8: the stock the card counts is at or below the item's low-stock level (its hover panel opens then too). */
	low: z.boolean().default(false),
	/**
	 * §8: free pieces the card does not count. At a counter (`at`), every other location's; on an online order, the
	 * locations that don't ship online (listed, never counted: "Request to move it first").
	 */
	elsewhere: z.number().int().nonnegative().default(0),
	/** §8, at a counter: pieces asked for or on their way to this store in open transfers ("2 on the way"). */
	onTheWay: z.number().int().nonnegative().default(0),
	/** §8, on an online order: the shipping location the piece would go from (the default stock location first). */
	shipsFrom: z.string().nullable().default(null),
});
export type AdminProductCard = z.infer<typeof AdminProductCard>;

export const AdminProductCardQuery = z.object({
	q: z.string().trim().max(100).optional(),
	categoryId: Id.optional(),
	businessId: Id.optional(),
	currency: z.string().length(3).default('INR'),
	page: z.coerce.number().int().min(1).default(1),
	pageSize: z.coerce.number().int().min(1).max(60).default(24),
	/**
	 * §8 (approved 7 Dec 2026): a counter sale at this store counts only its own stock. Left out, the cards are an
	 * online order's: the free stock at the locations that ship online orders, as the website sells it (8.3).
	 */
	at: Id.optional(),
});
export type AdminProductCardQuery = z.infer<typeof AdminProductCardQuery>;

/** A product's variants on Create order (its colours, designs or sizes), priced for the chosen buyer. */
export const AdminVariantChoiceQuery = z.object({
	businessId: Id.optional(),
	currency: z.string().length(3).default('INR'),
	/** §8: a counter sale at this store: each variant's stock there. */
	at: Id.optional(),
});
export type AdminVariantChoiceQuery = z.infer<typeof AdminVariantChoiceQuery>;

export const AdminVariantChoice = z.object({
	variationId: Id,
	sku: z.string(),
	/** The variant's options in the page language, e.g. "Red · Design 2". */
	label: z.string(),
	imageUrl: z.string().nullable(),
	stock: z.number().int().nonnegative().nullable(),
	retailINR: PriceINR,
	/** In the chosen currency; null when the buyer's zone has no price for it. */
	price: z.number().nonnegative().nullable(),
	zonePrice: ZoneLinePrice.nullable(),
});
export type AdminVariantChoice = z.infer<typeof AdminVariantChoice>;

export const AdminVariantChoices = z.object({
	productId: Id,
	title: z.string(),
	soldBy: z.enum(['piece', 'metre']),
	items: z.array(AdminVariantChoice),
});
export type AdminVariantChoices = z.infer<typeof AdminVariantChoices>;

/** §8: a card's stock in every location; `at` is the counter's store (left out: an online order). */
export const AdminCardStockQuery = z.object({
	at: Id.optional(),
});
export type AdminCardStockQuery = z.infer<typeof AdminCardStockQuery>;

/**
 * §8 (approved 7 Dec 2026): "Stock in every location", read-only. Each active location that holds stock, with each
 * variant's free, held and in-order pieces there; the card's hover panel and the Stock in every location popup read
 * it, and a request from it goes through Transfers › Request stock.
 */
export const AdminCardStock = z.object({
	productId: Id,
	title: z.string(),
	soldBy: z.enum(['piece', 'metre']),
	/** The counter's store; null on an online order. */
	at: Id.nullable(),
	/**
	 * Where a request from here asks stock for: the counter's store; on an online order (Order to Invoice brief, picture
	 * 11) a location that ships online orders and that the reader works at, the default stock location first; null: none.
	 */
	requestFor: Id.nullable(),
	variants: z.array(z.object({ variantId: Id, sku: z.string(), label: z.string() })),
	locations: z.array(
		z.object({
			id: Id,
			name: z.string(),
			store: z.boolean(),
			shipsOnline: z.boolean(),
			/** Another State than `requestFor` (or the counter's store): a move goes on a branch invoice. */
			otherState: z.string().nullable(),
			/** The reader works there: All Stock shows it with its actions. */
			inReach: z.boolean(),
		}),
	),
	/** One row per variant and location that holds anything. */
	stock: z.array(
		z.object({
			variantId: Id,
			locationId: Id,
			free: z.number().int(),
			held: z.number().int().nonnegative(),
			inOrders: z.number().int().nonnegative(),
		}),
	),
	/**
	 * Pieces (tenths of a metre for fabric) still to come on purchase orders sent to suppliers, per variant (brief
	 * "Dropdowns, alerts and screen polish", co-hover, 19 Dec 2026); a variant with none is left out.
	 */
	onOrder: z.array(z.object({ variantId: Id, quantity: z.number().int().positive() })).default([]),
});
export type AdminCardStock = z.infer<typeof AdminCardStock>;

/** Whose saved addresses the checkout lists. */
export const AdminOrderBuyerQuery = z.object({
	kind: z.enum(['person', 'business']),
	id: Id,
});
export type AdminOrderBuyerQuery = z.infer<typeof AdminOrderBuyerQuery>;

/** The shop-customer picker on Create order: found by name, phone or email (owner, 2026-11-20), or named by `ids`. */
export const CustomerBuyerQuery = BuyerSearchQuery;
export type CustomerBuyerQuery = z.infer<typeof CustomerBuyerQuery>;

/** How the admin checkout takes the money (ck01–ck08). */
export const AdminCheckoutPayment = z.discriminatedUnion('method', [
	/** A payment request through the gateway the currency picks; the order waits for payment. */
	z.object({ method: z.literal('paymentLink'), validDays: z.number().int().min(1).max(30).optional() }),
	z.object({ method: z.literal('manual'), payment: ManualPaymentWrite.omit({ revision: true }) }),
	z.object({ method: z.literal('cashOnDelivery'), collector: z.enum(['staff', 'courier']).default('staff') }),
	z.object({
		method: z.literal('onAccount'),
		creditOverrideReason: z.string().trim().min(3).max(500).nullable().default(null),
	}),
	/** An open order: no payment yet; pieces held, payments any time. */
	z.object({ method: z.literal('keepOpen') }),
]);
export type AdminCheckoutPayment = z.infer<typeof AdminCheckoutPayment>;

export const AdminOrderAddressChoice = z.discriminatedUnion('kind', [
	z.object({ kind: z.literal('saved'), savedAddressId: Id }),
	z.object({
		kind: z.literal('new'),
		address: PostalAddressInput,
		/** "Save to the customer's addresses", with its name. */
		saveAs: z.string().trim().min(1).max(80).nullable().default(null),
	}),
]);
export type AdminOrderAddressChoice = z.infer<typeof AdminOrderAddressChoice>;

export const AdminOrderCreate = z
	.object({
		cart: AdminCartWrite.extend({ buyer: AdminOrderBuyerRef }),
		delivery: AdminOrderAddressChoice,
		/** Null when "Same as delivery address" stays ticked. */
		billing: AdminOrderAddressChoice.nullable(),
		/** Export-off path only: the optional Indian invoice address (ck02). */
		indianInvoiceAddress: PostalAddressInput.nullable().default(null),
		couponCodes: z.array(z.string().trim().min(1).max(24)).max(5).default([]),
		payment: AdminCheckoutPayment,
		comment: z.string().trim().max(1000).nullable().default(null),
		/** Date rules (Part 9): the day the order was taken, when it is keyed later. Left out, or today: now. */
		orderedOn: IsoDate.optional(),
		/** Sent by the screen so a double click can't create two orders. */
		idempotencyKey: z.string().min(16).max(80),
		/** Owner, 29 Nov: take the customer's wallet balance off this order (ticked; staff may untick). */
		useWallet: z.boolean().default(false),
		/**
		 * Order to Invoice brief, picture 4 ("Use it for another item"): money held on another order of the same buyer is
		 * used first, and the new order goes in that order's parcel unless staff untick it.
		 */
		heldFrom: z
			.object({ orderId: Id, sameParcel: z.boolean().default(true) })
			.nullable()
			.optional(),
		/** What the screen showed at Place order (wallet brief Q7); a different answer stops it with the new figures. */
		expected: z
			.object({
				total: z.number(),
				walletTakes: z.number().nonnegative(),
				heldTakes: z.number().nonnegative().optional(),
			})
			.nullable()
			.default(null),
	})
	.refine((create) => (!create.useWallet && !create.heldFrom) || create.expected !== null, {
		// Paying with the wallet or held money needs the figures the screen showed, so Place order can check them again
		// (review B11).
		message: 'checkout_expected_needed',
		path: ['expected'],
	});
export type AdminOrderCreate = z.infer<typeof AdminOrderCreate>;

/** The checkout summary the admin sees before placing (totals in both currencies, shipping with its reason). */
export const AdminCheckoutQuote = z.object({
	currency: z.string().length(3),
	lines: z.array(AdminCartLine),
	coupons: z.array(AppliedCoupon),
	couponRefusals: z.array(z.object({ code: z.string(), refusal: z.string() })),
	shipping: z.object({
		chargeINR: PriceINR,
		charge: z.number().nonnegative(),
		zone: z.enum(['domestic', 'international']),
		trace: z.array(z.string()),
		ruleSets: z.array(z.object({ id: Id, version: z.number().int(), name: z.string() })),
		cannotShip: z.array(z.object({ lineId: Id, reason: z.string() })),
		/** The rule engine's lines (ids as in `trace`): units and whether each is discounted, for the reason line. */
		pieces: z
			.array(z.object({ lineId: z.string(), units: z.number().int().nonnegative(), discounted: z.boolean() }))
			.default([]),
	}),
	totals: z.object({
		goodsINR: PriceINR,
		couponINR: PriceINR,
		shippingINR: PriceINR,
		totalINR: PriceINR,
		total: z.number(),
		/** The whole-rupee rule (picture 28): the paise added (+) or taken off (−); the "Round off" row when not 0. */
		roundOffINR: z.number().optional(),
	}),
	/** ₹ → INR gateway; anything else → PayPal. Null when the routing setting has no gateway for it. */
	gateway: z.enum(['ccavenue', 'razorpay', 'paypal']).nullable(),
	/**
	 * K2: billing in India with a foreign currency. `smsNotIndianMobile` is no longer given since our SMS goes to any
	 * country (owner, 24 Dec 2026); it waits on the end-of-project clean-up list.
	 */
	warnings: z.array(z.enum(['indiaBillingForeignCurrency', 'inrGatewayForeignCards', 'smsNotIndianMobile'])),
	invoiceAddress: z.object({ source: z.string(), needed: z.boolean() }),
	credit: z
		.object({
			limitINR: PriceINR,
			usedINR: PriceINR,
			thisOrderINR: PriceINR,
			availableINR: z.number(),
			dueOn: IsoDate.nullable(),
		})
		.nullable(),
	/** Methods that can't be used for this order, with the reason. */
	methodsOff: z.array(z.object({ method: z.string(), reason: z.string() })),
	/** How long a payment request made at checkout lasts (Settings › Orders), for "Valid until" (ck01). */
	linkValidDays: z.number().int().min(1).max(30).default(7),
	/** A £ or $ order's link: one price for this many hours (owner, 1 Dec); null for rupees. */
	linkValidHours: z.number().int().min(1).max(72).nullable().default(null),
	/** The customer's wallet, when it holds a balance (owner, 29 Nov); null otherwise. */
	wallet: CheckoutWallet.nullable().default(null),
	/**
	 * Picture 4: money held on another order, used first (rupees only); null without `heldFrom`. `toPayINR` is what is
	 * left after it and the wallet.
	 */
	held: z
		.object({
			orderId: Id,
			orderNumber: z.string(),
			availableINR: PriceINR,
			takesINR: PriceINR,
			toPayINR: PriceINR,
			sameParcel: z.boolean(),
			/**
			 * OS-22: whether the new order can still go in the first order's parcel: that order has pieces in no parcel
			 * yet and goes to the same delivery address. When false the tick is not offered and delivery is charged.
			 */
			sameParcelPossible: z.boolean().optional(),
		})
		.nullable()
		.default(null),
});
export type AdminCheckoutQuote = z.infer<typeof AdminCheckoutQuote>;

/* ---------------------------------------------------------------------------------------------- */
/* Status machine                                                                                  */
/* ---------------------------------------------------------------------------------------------- */

/** Fields a status needs (st01–st05). */
export const StatusNeed = z.enum([
	'courier',
	'trackingNumber',
	'deliveredOn',
	'cancelReason',
	'invoiceAddress',
	'eDocuments',
]);
export type StatusNeed = z.infer<typeof StatusNeed>;

export const StatusBlockReason = z.enum([
	'packFirst',
	'shipFirst',
	'addInvoiceAddressFirst',
	'madeToOrderPastProcessing',
	'readyPastPacked',
	'alreadyShipped',
	'notPaid',
	'onlyFromCourier',
	'closeOpenOrderFirst',
	'eDocumentsMissing',
	/** A set or a free item is on the order and the Pack list has pieces still unticked (brief E08). */
	'packListIncomplete',
	/** OD11: Delivered waits while pieces of the order are in no parcel yet. */
	'piecesNotShipped',
	/** OD11: Delivered as a whole waits while more than one parcel is still on its way (mark each parcel). */
	'parcelsNotDelivered',
	/**
	 * OS-05 (audit verdict, 23 Dec 2026): while tax invoices are on, an order is Packed only by its stock-out notes'
	 * invoices; the menu's own Packed step waits while a piece is neither on a tax invoice nor left out.
	 */
	'invoiceFirst',
	/**
	 * Owner, 23 Dec 2026 ("Tax invoices are obviously required"): Settings › Features › Tax invoices is off, so the
	 * order's pieces can be checked on their stock-out note but no tax invoice can be made, and Packed waits for the
	 * switch. A goods order reaches Packed one way only: stock-out note, tax invoice, Packed.
	 */
	'taxInvoicesOff',
	/** OS-04: a Packed order with its tax invoice is cancelled only with a credit note (Cancel and refund). */
	'cancelNeedsCreditNote',
	/** NA-21: the order holds only gift cards: nothing to pack, and it is delivered when its last card has gone. */
	'giftCardsOnly',
	/** A-46: a payment dispute or chargeback is open on the order: nothing is packed or sent until it ends. */
	'disputeOpen',
	/** A-46: a dispute was lost and the order is not paid again: packed and sent once it is, or when staff let it go. */
	'disputeLost',
]);
export type StatusBlockReason = z.infer<typeof StatusBlockReason>;

export const AllowedNextStatus = z.object({
	to: OrderStatus,
	allowed: z.boolean(),
	reason: StatusBlockReason.nullable(),
	needs: z.array(StatusNeed),
	/** Shown when allowed with a warning (e-documents set to `warn`). */
	warning: StatusBlockReason.nullable().default(null),
	/** What the customer will be told (template names). */
	tells: z.array(z.string()),
	/**
	 * The permission the step asks of the person (the status route checks it by the step chosen): the order page sends
	 * it with each step, so the pop-up greys a step the person may not make instead of holding its own copy of the rule.
	 */
	permission: z.enum(['order.update', 'order.ship', 'order.cancel']).optional(),
});
export type AllowedNextStatus = z.infer<typeof AllowedNextStatus>;

/** A parcel leaving: who carries it, and (OD11) which pieces go in it and any extra delivery charge for splitting. */
export const ShippedWrite = z.object({
	mode: z.enum(['manual', 'provider']).default('manual'),
	courierName: z.string().trim().min(1).max(80),
	trackingNumber: z.string().trim().min(1).max(60),
	trackingUrl: z.string().trim().url().max(500).nullable().default(null),
	shippedOn: IsoDate,
	/** The lines in this parcel, each with every piece still waiting; left out = all of them (one parcel, the default). */
	lineIds: z.array(Id).optional(),
	/** OD11: how many of each line's pieces go in this parcel; given, it wins over `lineIds`. */
	pieces: z.array(ParcelPiece).optional(),
	/** OD11: an extra delivery charge for splitting the order, prefilled ₹0 and changeable by staff. */
	extraDeliveryINR: EnteredINR.max(100_000).default(0),
	/** Decision 7: the shipping bill and port, required for a parcel sent abroad while export is on; ignored otherwise. */
	export: ShipmentExport.nullable().optional(),
});
export type ShippedWrite = z.infer<typeof ShippedWrite>;

export const StatusChangeWrite = z.object({
	to: OrderStatus,
	/**
	 * The status the Update status pop-up was opened on (owner, 23 Dec 2026): the step is refused as
	 * `order_status_changed`, naming the status reached, once the order has moved on in another tab or by another
	 * person. Left out by callers that ask no step from a page.
	 */
	from: OrderStatus.optional(),
	comment: z.string().trim().max(1000).nullable().default(null),
	shipped: ShippedWrite.nullable().default(null),
	delivered: z
		.object({
			deliveredOn: IsoDate,
			receivedBy: z.string().trim().max(120).nullable().default(null),
			podReference: z.string().trim().max(120).nullable().default(null),
		})
		.nullable()
		.default(null),
	cancel: z
		.object({
			reason: z.enum(['customerAsked', 'outOfStock', 'paymentNotReceived', 'fraudSuspected', 'other']),
			note: z.string().trim().max(500).nullable().default(null),
		})
		.nullable()
		.default(null),
	/** Per-line Processing: the lines it covers; empty = the whole order. */
	lineIds: z.array(Id).default([]),
	revision: z.number().int().nonnegative(),
});
export type StatusChangeWrite = z.infer<typeof StatusChangeWrite>;

/**
 * "Switch to ₹" on an order in another currency (owner, 25 Dec 2026): it is cancelled and made again in rupees with the
 * same pieces. `revision`: the order as staff saw it.
 */
export const RupeeOrderWrite = z.object({ revision: z.number().int().nonnegative() });
export type RupeeOrderWrite = z.infer<typeof RupeeOrderWrite>;

/** OD11: one more parcel for pieces still at the shop, once the order has shipped. */
export const ParcelWrite = z.object({
	shipped: ShippedWrite.refine((shipped) => !!shipped.lineIds?.length || !!shipped.pieces?.length, {
		message: 'parcel_pieces_needed',
		path: ['pieces'],
	}),
	comment: z.string().trim().max(1000).nullable().default(null),
	revision: z.number().int().nonnegative(),
});
export type ParcelWrite = z.infer<typeof ParcelWrite>;

/** OD11: a parcel's courier, tracking number and link, corrected on a parcel not yet delivered. */
export const ParcelCourierWrite = z.object({
	courierName: z.string().trim().min(1).max(80),
	trackingNumber: z.string().trim().min(1).max(60),
	trackingUrl: z.string().trim().url().max(500).nullable().default(null),
});
export type ParcelCourierWrite = z.infer<typeof ParcelCourierWrite>;

/**
 * OD11: one parcel moves on (staff, or a connected courier through the same rule), and/or its courier details are
 * corrected. `to` null = the status stays.
 */
export const ParcelStatusWrite = z
	.object({
		to: z.enum(['out_for_delivery', 'delivered']).nullable().default(null),
		/** The parcel's status when its pop-up was opened: refused as `parcel_status_changed` once it has moved on. */
		from: ShipmentStatus.optional(),
		courier: ParcelCourierWrite.nullable().default(null),
		deliveredOn: IsoDate.nullable().default(null),
		receivedBy: z.string().trim().max(120).nullable().default(null),
		podReference: z.string().trim().max(120).nullable().default(null),
		comment: z.string().trim().max(1000).nullable().default(null),
		revision: z.number().int().nonnegative(),
	})
	.refine((write) => write.to !== null || write.courier !== null, {
		message: 'parcel_change_needed',
		path: ['to'],
	});
export type ParcelStatusWrite = z.infer<typeof ParcelStatusWrite>;

/**
 * A parcel set back to "on the way": it was marked delivered, come back or lost by mistake (a courier's wrong scan).
 * The reason is kept on the parcel with what it was marked as. `from` is the parcel's status when the pop-up was
 * opened, refused as `parcel_status_changed` once it has changed.
 */
export const ParcelBackOnWayWrite = z.object({
	reason: z.string().trim().min(3).max(500),
	from: ShipmentStatus.optional(),
	revision: z.number().int().nonnegative(),
});
export type ParcelBackOnWayWrite = z.infer<typeof ParcelBackOnWayWrite>;

/** OD11: how far the parcels have gone ("2 of 5 items shipped"), worked out on the server. */
export const ParcelProgress = z.object({
	orderItems: z.number().int().nonnegative(),
	shippedItems: z.number().int().nonnegative(),
	deliveredItems: z.number().int().nonnegative(),
	/** Lines with pieces no parcel holds yet. */
	unshippedLineIds: z.array(z.string()),
	/** Pieces of each line still waiting for a parcel, by line id. */
	leftByLine: z.record(z.string(), z.number().int().nonnegative()).default({}),
	/** Items in each parcel, by shipment id. */
	itemsByShipment: z.record(z.string(), z.number().int().nonnegative()),
	/** Each parcel's pieces, by shipment id (parcels saved before OD11 read as their lines whole). */
	piecesByShipment: z.record(z.string(), z.array(ParcelPiece)).default({}),
	/**
	 * Order to Invoice brief, picture 9: the name of the place each parcel left from, by shipment id (two when its pieces
	 * are of two places). Read when the order is opened and never stored, so a renamed place shows today's name. Absent
	 * while the parcels left from one place; a parcel whose place isn't known is not in it.
	 */
	fromByShipment: z.record(z.string(), z.array(z.string())).optional(),
	/** Another parcel can leave now (the order has shipped and pieces are left). */
	canAddParcel: z.boolean(),
});
export type ParcelProgress = z.infer<typeof ParcelProgress>;

export const InvoiceAddressWrite = z.object({
	address: PostalAddressInput,
	confirmedHow: z.string().trim().min(2).max(200),
	revision: z.number().int().nonnegative(),
});
export type InvoiceAddressWrite = z.infer<typeof InvoiceAddressWrite>;

export const OrderCommentWrite = z.object({
	comment: z.string().trim().min(1).max(1000),
	revision: z.number().int().nonnegative(),
});
export type OrderCommentWrite = z.infer<typeof OrderCommentWrite>;

/** The day to ship the order on or after, as the customer asked; null clears it. */
export const ShipOnOrAfterWrite = z.object({ day: IsoDate.nullable(), revision: z.number().int().nonnegative() });
export type ShipOnOrAfterWrite = z.infer<typeof ShipOnOrAfterWrite>;

/* ---------------------------------------------------------------------------------------------- */
/* Open orders                                                                                     */
/* ---------------------------------------------------------------------------------------------- */

export const OpenOrderAddLines = z.object({
	lines: z.array(AdminCartLineWrite).min(1).max(100),
	revision: z.number().int().nonnegative(),
});
export type OpenOrderAddLines = z.infer<typeof OpenOrderAddLines>;

export const OpenOrderRemoveLine = z.object({
	lineId: Id,
	reason: z.string().trim().max(300).nullable().default(null),
	revision: z.number().int().nonnegative(),
});
export type OpenOrderRemoveLine = z.infer<typeof OpenOrderRemoveLine>;

/** Close (oo08): stop adding, price shipping for one parcel, then request the rest or record later. */
export const OpenOrderClose = z.object({
	then: z.enum(['requestOnline', 'recordLater', 'toAccount']),
	currency: z.string().length(3).default('INR'),
	revision: z.number().int().nonnegative(),
});
export type OpenOrderClose = z.infer<typeof OpenOrderClose>;

/** What closing would do (oo08), worked out before anything is saved. */
export const OpenOrderClosePreview = z.object({
	pieces: z.number().nonnegative(),
	goodsINR: z.number().nonnegative(),
	/** Shipping for one parcel; null when it can't be worked out (`problem` says why). */
	shippingINR: z.number().nonnegative().nullable(),
	zone: z.enum(['domestic', 'international']).nullable(),
	/** The engine's explanation and each line's units, for "first ₹2,000, then 23 × ₹900" (oo08). */
	shippingTrace: z.array(z.string()).default([]),
	shippingPieces: z
		.array(z.object({ lineId: z.string(), units: z.number().int().nonnegative(), discounted: z.boolean() }))
		.default([]),
	totalINR: z.number().nonnegative(),
	/** The whole-rupee rule: the paise added (+) or taken off (−) to make the total whole; absent when none. */
	roundOffINR: z.number().optional(),
	paidINR: z.number().nonnegative(),
	dueINR: z.number().nonnegative(),
	paidAheadINR: z.number().nonnegative(),
	/** "To its account" is offered only to a business that can take it on credit now. */
	toAccount: z.object({ allowed: z.boolean(), reason: z.string().nullable() }).nullable(),
	problem: z.enum(['nothing_to_close', 'no_addresses', 'cannot_ship']).nullable(),
});
export type OpenOrderClosePreview = z.infer<typeof OpenOrderClosePreview>;

/* ---------------------------------------------------------------------------------------------- */
/* E-invoice and e-way bill                                                                        */
/* ---------------------------------------------------------------------------------------------- */

export const EInvoiceWrite = z.object({
	irn: z
		.string()
		.trim()
		.regex(/^[0-9a-fA-F]{64}$/, { message: 'irn_shape' }),
	ackNo: z.string().trim().min(1).max(20),
	ackDate: IsoDateTime,
	signedQr: z.string().trim().max(4000).nullable().default(null),
	revision: z.number().int().nonnegative(),
});
export type EInvoiceWrite = z.infer<typeof EInvoiceWrite>;

export const EWayBillWrite = z.object({
	/** 12 digits, 14 from 23 Nov 2026 (NIC); spaces are ignored. */
	number: EWayBillNumber,
	generatedOn: IsoDateTime,
	validUntil: IsoDateTime,
	transporterName: z.string().trim().max(120).nullable().default(null),
	transporterId: z.string().trim().max(20).nullable().default(null),
	vehicleOrDocumentNo: z.string().trim().max(40).nullable().default(null),
	distanceKm: z.number().int().nonnegative().max(4_000).nullable().default(null),
	revision: z.number().int().nonnegative(),
});
export type EWayBillWrite = z.infer<typeof EWayBillWrite>;

/**
 * Why a connected e-invoice or e-way bill path is done by hand this time, as the activity log records it: the system
 * did not answer; it has the invoice already and its IRN could not be fetched; an e-way bill's Part B comes from the
 * courier; the order has no tax invoice yet, so there was nothing to send.
 */
export const EDocumentByHandReason = z.enum([
	'unreachable',
	'duplicate_not_found',
	'part_b_needed',
	'invoice_not_issued',
]);
export type EDocumentByHandReason = z.infer<typeof EDocumentByHandReason>;

/**
 * Raise e-invoice / Raise e-way bill: the integration's answer, or "not connected" → manual popup. Not connected
 * names the tax invoice the details typed by hand will be recorded against (OS-11: the order's first issued invoice
 * with no IRN yet; for an e-way bill, the invoice waiting for its parcel), so the pop-up shows that number and no
 * screen picks one itself; null when the order has no issued invoice. Refused names it too, since the details can still
 * be typed by hand; its message is the portal's own (`2150: Duplicate IRN`), or the codes of what our own check found
 * before anything was sent (`einvoice_buyer_needs_gstin, doc_date_too_old`).
 */
export const RaiseEDocumentResult = z.discriminatedUnion('outcome', [
	z.object({
		outcome: z.literal('notConnected'),
		/** Set when there is a connection and it could not be used this time (AE7); absent when there is none. */
		why: EDocumentByHandReason.optional(),
		invoice: z.object({ id: Id, number: z.string() }).nullable().optional(),
	}),
	z.object({ outcome: z.literal('raised'), order: Order }),
	z.object({
		outcome: z.literal('refused'),
		message: z.string(),
		invoice: z.object({ id: Id, number: z.string() }).nullable().optional(),
	}),
]);
export type RaiseEDocumentResult = z.infer<typeof RaiseEDocumentResult>;

/* ---------------------------------------------------------------------------------------------- */
/* Order page                                                                                      */
/* ---------------------------------------------------------------------------------------------- */

/** Everything the order page shows, in one read. */
export const AdminOrderDetail = z.object({
	order: Order,
	/**
	 * True while Settings › Features › Tax invoices is off: the order's stock-out notes can be checked but not turned
	 * into a tax invoice, so the page says where to switch it on instead of leaving a dead end. Read from the switch at
	 * each request, never stored; absent while it is on.
	 */
	taxInvoicesOff: z.boolean().optional(),
	/**
	 * A-46: a payment dispute keeps the order's pieces here (`disputeOpen`: it is open; `disputeLost`: it was lost and the
	 * order is not paid again). Absent when none does, and once nothing is left to pack or send.
	 */
	disputeHold: z.enum(['disputeOpen', 'disputeLost']).optional(),
	/**
	 * Ship on or after (`Order.shipOnOrAfter`), while a piece is still here: `day` as it is set, and whether it is still
	 * `ahead` of today in India, which is when checking, packing or shipping warns. Worked out at each request; absent once
	 * everything has left or the order is cancelled.
	 */
	shipAfter: z.object({ day: IsoDate.nullable(), ahead: z.boolean() }).optional(),
	payments: z.array(OrderPayment),
	requests: z.array(PaymentRequest),
	shipments: z.array(Shipment),
	/** OD11: the parcels' progress; older clients may ignore it. */
	parcels: ParcelProgress.optional(),
	/**
	 * Brief 26 revision 8 (E3): the payout that paid each gateway payment, by payment id, and the day of the bank line
	 * it was matched to (null until then); older clients may ignore it.
	 */
	payouts: z
		.record(
			Id,
			z.object({
				payoutReference: z.string(),
				date: IsoDate,
				bankName: z.string(),
				matchedOn: IsoDate.nullable(),
			}),
		)
		.optional(),
	allowedNext: z.array(AllowedNextStatus),
	attention: z.array(AttentionReason),
	/**
	 * Wallet brief W9: the share kept when a PayPal payment is cancelled (Settings › Orders, set by a super admin), so the
	 * cancel popups can show it to staff who may not open the settings; older clients may ignore it.
	 */
	paypalCancelChargePercent: z.number().min(0).max(25).optional(),
	/**
	 * Brief "Gift cards" A3 (7 Dec 2026): where each received gift card payment's money would come back if refunded in
	 * full today, by payment id: new lots on the cards it was drawn from, the latest expiry first, each with its date and
	 * why, so Cancel and refund can show the gift card share's date before it is made; older clients may ignore it.
	 */
	giftCardRefunds: z.record(Id, z.array(GiftCardRefundLot)).optional(),
	/** Business orders: the credit picture and standing at a glance. */
	credit: z
		.object({
			limitINR: PriceINR,
			usedINR: PriceINR,
			availableINR: z.number(),
			standing: z.string(),
			creditDays: z.number().int(),
			/**
			 * Order to Invoice brief, picture 18: the order's tax invoice on credit that is not paid yet (the earliest
			 * due, when an order from two places has two): the day its money is due, what is still due on it, the
			 * day it was first sent to the buyer, the days its next email reminders go, and whether the reminder
			 * message is switched on. Read at each request, never stored; absent when no invoice of the order is on
			 * credit and unpaid.
			 */
			/**
			 * Every issued tax invoice of the order that is on credit, with what is still due on it now (0 once paid):
			 * the Tax invoice card's "Not paid yet". Worked out at each request by the order money rule (money received
			 * settles the order's invoices oldest first); never stored.
			 */
			invoices: z.array(z.object({ invoiceId: Id, dueOn: IsoDate, dueINR: z.number().nonnegative() })).optional(),
			unpaid: z
				.object({
					invoiceId: Id,
					invoiceNumber: z.string(),
					dueOn: IsoDate,
					dueINR: z.number().nonnegative(),
					reminders: z.object({
						/**
						 * The day the tax invoice was first sent to the buyer; null while nobody has sent it, and then no
						 * reminder goes: they start with that first send.
						 */
						firstSentOn: IsoDate.nullable(),
						/** The next days a reminder goes by itself, soonest first; none before the first send. */
						next: z.array(IsoDate),
						/** Past the due day a reminder goes every this many days until nothing is due. */
						overdueEveryDays: z.number().int().positive(),
						/** False while "Payment reminder" is off in Settings › Communications: none go by themselves. */
						on: z.boolean(),
						lastSentAt: IsoDateTime.nullable(),
					}),
				})
				.optional(),
		})
		.nullable(),
	/**
	 * The e-invoice / e-way bill block (`DEC-EDOCS-GATE`, owner 2026-11-20: block when required). Shown
	 * when either is required; Shipped stays off while a required one is missing. `connected` is false
	 * until an integration exists, so Raise opens the manual entry popup.
	 */
	eDocuments: z.object({
		shown: z.boolean(),
		eInvoice: z.object({ required: z.boolean(), present: z.boolean(), connected: z.boolean() }),
		eWayBill: z.object({ required: z.boolean(), present: z.boolean(), connected: z.boolean() }),
	}),
	/** st03: couriers used before, suggested in the Shipped popup (any name can still be typed). */
	courierNames: z.array(z.string()).default([]),
	/** Staff names by id, for "by Moulik", "Recorded by" and "Created by" (pl01, od05). */
	staff: z.record(z.string(), z.string()).default({}),
	/**
	 * Decision 7: true only while Settings › Shipping › Orders abroad is set to export, which shows Record payment's From
	 * abroad tab and the Shipped popup's Export block; absent while export is off.
	 */
	exportOn: z.boolean().optional(),
	/** Decision 7: true while export is on and the order goes abroad, so Shipped asks for the shipping bill and port. */
	exportShipment: z.boolean().optional(),
	/**
	 * Copy check 10 (owner, 19 Dec 2026; brief round 4 G4b): the order's first issued tax invoice, once there is one, so the
	 * Buyer card locks the invoice address and names the invoice it was issued with; absent before. Older clients may
	 * ignore it.
	 */
	invoiceIssued: z.object({ id: Id, number: z.string() }).optional(),
	/**
	 * Brief "Refunds, fees and draft entries" B7-RF3 (owner, 22 Dec 2026): the order's refund vouchers whose money has not
	 * gone back yet (the gateway refused it, or has not answered), so the Payments table shows "Refund refused" with the
	 * gateway's words and the Summary its "Refund still due". Read from the vouchers with each request, never stored;
	 * older clients may ignore it.
	 */
	refundsDue: z
		.array(
			z.object({
				id: Id,
				number: z.string(),
				paymentId: Id,
				status: z.enum(['to_send', 'waiting_for_gateway', 'failed']),
				amountINR: z.number().nonnegative(),
				refusal: z.string().nullable(),
				/** What may be done to it now (send, ask the gateway again, pay by bank); older clients may ignore it. */
				actions: z.array(z.enum(['send', 'ask_gateway', 'pay_by_bank'])).default([]),
			}),
		)
		.optional(),
	/**
	 * Order to Invoice brief, picture 5 ("Nothing is lost from an order"): every line's rows, in line order, from
	 * core-domain `lineTrail` (a line with pieces left out is two rows). Worked out at each read from the lines and the
	 * issued tax invoices, never stored; older clients may ignore it and draw the lines whole.
	 */
	lineTrail: z.array(OrderLineTrailRow).optional(),
	/**
	 * Picture 5, "Replaced by ST-…": the buyer's other orders this order's held money was used on, each once, in the
	 * order the money went (core-domain `replacedByOrders`, read from `moneyLeft.usedOn`); shown on each left-out row.
	 */
	replacedBy: z
		.array(
			z.object({
				orderId: Id,
				orderNumber: z.string(),
				/** True when the reader may not see that order (its location is not one of theirs): named, not linked. */
				outOfReach: z.boolean().optional(),
			}),
		)
		.optional(),
	/**
	 * Picture 5, "Money left over": where held money of this order went when the buyer chose another item, one entry
	 * per use, oldest first. The amount and day are this order's own record (`moneyLeft.usedOn`); the other order's
	 * items, total and what else was paid on it are read from that order at each request, never copied here, and are
	 * sent only to a reader who may see that order: for anyone else the entry is this order's own record alone
	 * (number, amount, day), marked `outOfReach`.
	 */
	moneyUsed: z
		.array(
			z.object({
				orderId: Id,
				orderNumber: z.string(),
				amountINR: PriceINR,
				at: IsoDateTime,
				/** True when the reader may not see the other order: nothing of that order is in this entry. */
				outOfReach: z.boolean().optional(),
				/** The other order's own lines by name (a set by its own name, not its pieces). */
				items: z.array(z.string()),
				totalINR: PriceINR,
				/** What came in on the other order beyond the held money, and those payments (for "paid by UPI"). */
				morePaidINR: PriceINR,
				morePaid: z.array(OrderPayment.pick({ state: true, method: true, gateway: true })),
			}),
		)
		.optional(),
});
export type AdminOrderDetail = z.infer<typeof AdminOrderDetail>;

/** One Pack list tick (bundle builder brief E08): a line goes in the parcel, or comes back out. */
export const PackTickWrite = z.object({
	lineId: z.string().min(1).max(200),
	ticked: z.boolean(),
	revision: z.number().int().nonnegative(),
});
export type PackTickWrite = z.infer<typeof PackTickWrite>;
