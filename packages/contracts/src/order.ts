import { z } from 'zod';

import { PhoneNumber, PostalAddressFields } from './address-book';
import { AppliedCoupon } from './coupon';
import { I18nString, Id, isCalendarDate, IsoDateTime, LocaleCode, PriceINR } from './common';
import { GiftCardDraw, GiftCardPromoBack, OrderGiftCard } from './gift-cards';
import { MessageWent } from './notification';
import { OrderZoneSnapshot, ZoneRuleRef } from './price-zone';
import { StockOutReason } from './stock-out-notes';

/**
 * Orders (orders and checkout brief v2.1, approved 2026-11-20; `DEC-ORDER-SNAPSHOT` A, 2026-11-15).
 *
 * One record for shop orders and admin orders, B2C and B2B. The order keeps its own copy of what
 * was sold and how it was priced (rule set and version, the charge with its explanation, the
 * exchange rate and the PayPal markup, the zone and the rule that priced each line), so later
 * changes to products, rules or rates never change a placed order.
 *
 * Fulfilment status and payment status are separate. Payments, payment requests and shipments are
 * their own records pointing at the order. Refunds and returns will be separate records naming
 * lines (`DEC-RETURNS`, open).
 *
 * Older rows (before 2026-11-20) hold the first status list (`pending`, `paid`, `refunded`); they
 * read as `awaiting_payment`, `placed` and `cancelled` and are never rewritten.
 */

/**
 * Open → Awaiting payment → Placed → Processing → Packed → Shipped → (Out for delivery) → Delivered; or Cancelled.
 * `not_delivered`: every piece left in a parcel and no parcel reached the buyer (each came back or was lost). It is
 * never chosen: the order's parcels make it, as they make Delivered (`orderStatusFromParcels`).
 */
export const OrderStatus = z.enum([
	'open',
	'awaiting_payment',
	'placed',
	'processing',
	'packed',
	'shipped',
	'out_for_delivery',
	'delivered',
	'not_delivered',
	'cancelled',
]);
export type OrderStatus = z.infer<typeof OrderStatus>;

/** How rows written with the first status list read today. */
export const LEGACY_ORDER_STATUS: Readonly<Record<string, OrderStatus>> = {
	pending: 'awaiting_payment',
	paid: 'placed',
	refunded: 'cancelled',
};

/** A stored status, older values mapped. */
export const StoredOrderStatus = z.preprocess(
	(value) => (typeof value === 'string' && value in LEGACY_ORDER_STATUS ? LEGACY_ORDER_STATUS[value] : value),
	OrderStatus,
);

/**
 * Orders the shop was actually paid for (or placed on trust: cash on delivery, on account). An order whose parcels all
 * came back or were lost was bought all the same: its money goes back on its credit notes, not by leaving this list.
 */
export const PURCHASED_ORDER_STATUSES = [
	'placed',
	'processing',
	'packed',
	'shipped',
	'out_for_delivery',
	'delivered',
	'not_delivered',
] as const satisfies readonly OrderStatus[];

/** The same set as stored values, older rows included: for database filters only. */
export const PURCHASED_STORED_ORDER_STATUSES: readonly string[] = [...PURCHASED_ORDER_STATUSES, 'paid'];

export const PaymentGateway = z.enum(['ccavenue', 'paypal']);
export type PaymentGateway = z.infer<typeof PaymentGateway>;

/** Where the money stands, beside the fulfilment status. Worked out from the payment records. */
export const OrderPaymentStatus = z.enum([
	'unpaid',
	'request_sent',
	'pending_at_bank',
	'paid',
	'part_paid',
	'paid_ahead',
	'due_on_delivery',
	'on_account',
	'refunded',
	'part_refunded',
]);
export type OrderPaymentStatus = z.infer<typeof OrderPaymentStatus>;

/** `counter`: sold over a store's counter (accounts brief P). */
export const OrderChannel = z.enum(['shop', 'admin', 'counter']);
export type OrderChannel = z.infer<typeof OrderChannel>;

export const OrderLineAddon = z.object({
	code: z.string().min(1),
	label: z.string().optional(),
	value: z.union([z.string(), z.number()]),
	/** The add-on's own price on this line, in rupees, when it has one (stitching). */
	priceINR: PriceINR.optional(),
});
export type OrderLineAddon = z.infer<typeof OrderLineAddon>;

/** How the line's unit price was reached (kept on the line). */
export const OrderLinePricing = z.object({
	/** The regular price (MRP or the product's own price) before any sale. */
	regularUnitINR: PriceINR,
	/** The printed MRP when it is above the price charged (od05: "MRP ₹9,800 · ₹8,900"). */
	mrpUnitINR: PriceINR.nullable().default(null),
	/** The sale price when a sale event priced the line; null otherwise. */
	saleUnitINR: PriceINR.nullable().default(null),
	saleEventId: Id.nullable().default(null),
	/** Business orders: the zone rule that priced the line (tier, rule id and name). */
	zoneRule: ZoneRuleRef.nullable().default(null),
	/** Whether the line counts as discounted for shipping rules (selling price below MRP; coupons never count). */
	discounted: z.boolean().default(false),
	/** Business orders: the zone rule also priced the line's stitching and add-ons (DEC-B2B-ZONES). */
	addOnsZonePriced: z.boolean().default(false),
});
export type OrderLinePricing = z.infer<typeof OrderLinePricing>;

/** The tax snapshot of a line. HSN codes and rates wait on the CA (B2.4–B2.6): null until known. */
export const OrderLineTax = z.object({
	hsn: z.string().nullable().default(null),
	ratePercent: z.number().nonnegative().nullable().default(null),
	taxableINR: PriceINR.nullable().default(null),
	taxINR: PriceINR.nullable().default(null),
});
export type OrderLineTax = z.infer<typeof OrderLineTax>;

/**
 * A piece that couldn't go, from its place's stock-out note (Order to Invoice brief): left out of the invoice, or
 * swapped for another one of the same. The line keeps its row and quantity; these say what became of its pieces.
 */
export const OrderLinePieceOutcome = z.object({
	quantity: z.number().int().positive(),
	reason: StockOutReason,
	comment: z.string().max(300).default(''),
	photoAssetIds: z.array(Id).max(6).default([]),
	noteNumber: z.string(),
	at: IsoDateTime,
	by: Id.nullable(),
	/** A different item agreed instead, as a new order (owner 21 Dec): its number. */
	replacedByOrderNumber: z.string().nullable().default(null),
});
export type OrderLinePieceOutcome = z.infer<typeof OrderLinePieceOutcome>;

/**
 * "Nothing is lost from an order" (Order to Invoice brief, pictures 5 and 6, approved 22 Dec 2026): one row of an order
 * line as the order page shows it. A line with pieces left out is two rows, the pieces that go ("2 of 3 ordered") and
 * the pieces left out (crossed out, with why); the ordered quantity stays on both. Worked out by core-domain
 * `lineTrail` at each read and never stored: the line itself keeps its quantity and its `leftOut` and `swapped` records.
 */
export const OrderLineTrailRow = z.object({
	/** The order line's id (an older line without one: its SKU). */
	lineId: z.string(),
	part: z.enum(['going', 'left_out']),
	/** Pieces on this row. */
	quantity: z.number().int().positive(),
	/** The line's ordered quantity when it is shown in two rows; null for a whole line. */
	ofOrdered: z.number().int().positive().nullable(),
	/** The row's share of the line's totals before coupons; a line's two rows add up to the line's totals to the paisa. */
	totalINR: PriceINR,
	totalPaid: z.number().nonnegative(),
	/** A left-out row: each check that left pieces out. */
	leftOut: z.array(OrderLinePieceOutcome),
	/** A going row: pieces sent in place of ones that couldn't go. */
	swapped: z.array(OrderLinePieceOutcome),
	/** A going row: the line is on an issued tax invoice (sold; waiting to ship until a parcel takes its pieces). */
	invoiced: z.boolean(),
});
export type OrderLineTrailRow = z.infer<typeof OrderLineTrailRow>;

/** A snapshot of a sold line — prices in INR and in the order's currency. */
export const OrderLine = z.object({
	/** Stable id within the order (payments, coupons, shipments and returns name lines by it). */
	lineId: Id.optional(),
	productId: Id,
	variationId: Id.nullable().default(null),
	title: I18nString,
	sku: z.string().min(1),
	quantity: z.number().int().positive(),
	/**
	 * Cloth sold by the metre: `quantity` is in tenths of a metre and the unit prices are for one metre. Absent on
	 * pieces, and on lines sold before orders carried it. Copied value, kept as sold on purpose: what a product is sold
	 * by can't change once an order has it (P11).
	 */
	soldBy: z.literal('metre').optional(),
	attributes: z.record(z.string(), z.string()).default({}),
	addons: z.array(OrderLineAddon).default([]),
	/** Primary picture reference at the time of sale; the address is looked up by it whenever the order is shown. */
	imageAssetId: Id.nullable().optional(),
	/**
	 * The card picture's address at the time of sale (od05). Copied value, kept as issued on purpose: it is shown while
	 * it is one of the photo's files, for a line without a photo's id, and for a photo that is gone.
	 */
	imageUrl: z.string().nullable().optional(),
	unitPriceINR: PriceINR,
	unitPricePaid: z.number().nonnegative(),
	lineTotalINR: PriceINR,
	lineTotalPaid: z.number().nonnegative(),
	pricing: OrderLinePricing.optional(),
	/** Coupon money taken off this line, summed over every applied coupon. */
	couponINR: PriceINR.default(0),
	/**
	 * The part of `couponINR` that promotional gift card money paid, so what goes back of it with a piece is measured by
	 * what it paid of that piece (core `promoMeasure`). On every line of an order that used such money, 0 where it paid
	 * nothing; left out on other orders, and on those placed before lines carried it. Copied value: checkout writes it with
	 * the spread it comes from, in the order's own step, and a cancel shrinks it with the line as it does `couponINR`.
	 */
	promoINR: PriceINR.optional(),
	tax: OrderLineTax.optional(),
	categoryIds: z.array(Id).default([]),
	mainCategoryId: Id.nullable().optional(),
	/**
	 * Whether the buyer could return it when it was sold, by the product's own answer or its main category's (core
	 * `productReturnable`). Copied value, kept as sold on purpose. Lines sold before orders carried it have none, and
	 * read as returnable.
	 */
	returnable: z.boolean().optional(),
	/** Made to order or stitched: can't be cancelled once the line is Processing (OD12). */
	madeToOrder: z.boolean().optional(),
	returnWindowDays: z.number().int().nonnegative().nullable().optional(),
	/** Cost of goods when known (purchases module). */
	unitCostINR: PriceINR.nullable().optional(),
	/** The shipping rule set (and version) that priced this line's delivery. */
	shippingRuleSet: z.object({ id: Id, version: z.number().int().positive() }).nullable().optional(),
	/** Pieces on admin orders are held from save until removed or the order is cancelled (K7). */
	held: z.boolean().default(false),
	/**
	 * What the line is (bundle builder brief E05–E08, approved 2026-11-22): a product on its own; a set, which holds
	 * no money, stock or tax of its own; or, beneath its parent, a set's piece (at its share of the set price), a
	 * free item (₹0) or an extra. Lines saved before sets existed read as products.
	 */
	role: z.enum(['product', 'bundle', 'piece', 'free', 'extra']).default('product'),
	/** The line this one sits under: a piece's or an extra's set, a free item's piece or product. */
	parentLineId: Id.nullable().default(null),
	/**
	 * Order to Invoice brief (approved 2026-12-22): on an order that goes from more than one place, the place this line's
	 * pieces go from (each line goes from one place as a whole; a set's pieces from one place together). Null or absent:
	 * the order's own `shipsFromLocationId`. Kept as the order's own record, changed only by routing and Assign location,
	 * each change written to the order's history.
	 */
	fromLocationId: Id.nullable().optional(),
	/** Pieces left out of the invoice on the stock-out note; they don't ship (Order to Invoice brief). */
	leftOut: z.array(OrderLinePieceOutcome).optional(),
	/** Bad pieces sent as another one of the same (the line keeps its quantity). */
	swapped: z.array(OrderLinePieceOutcome).optional(),
	/** A set's line only: its heading on the shop, its price and what its pieces cost separately ("You save"). */
	set: z
		.object({
			heading: z.enum(['components', 'choose']),
			priceINR: PriceINR,
			separatelyINR: PriceINR.nullable(),
			/** The sale event that set `priceINR`; left out when none did. */
			saleEventId: Id.optional(),
		})
		.nullable()
		.default(null),
	addedAt: IsoDateTime.optional(),
	addedBy: z.string().nullable().optional(),
});
export type OrderLine = z.infer<typeof OrderLine>;
/** An order line as code builds it (defaults filled when the order is parsed). */
export type OrderLineInput = z.input<typeof OrderLine>;

/** An address kept on the order exactly as typed or picked. */
export const OrderAddress = PostalAddressFields.extend({
	/** The saved address it came from, when picked from the book. */
	savedAddressId: Id.nullable().default(null),
});
export type OrderAddress = z.infer<typeof OrderAddress>;

/**
 * Where the invoice goes (shipping brief od01–od04; export-off path only). `source` names which
 * address it is; `needed` is the staff-only "Invoice address needed" flag that keeps the order from
 * being packed.
 */
export const OrderInvoiceAddress = z.object({
	source: z.enum(['billing', 'delivery', 'addressInIndia', 'staff', 'none']),
	address: OrderAddress.nullable().default(null),
	needed: z.boolean().default(false),
	addedBy: z.string().nullable().default(null),
	/** How staff confirmed it (call, email, chat), when they added it. */
	confirmedHow: z.string().max(200).nullable().default(null),
	at: IsoDateTime.nullable().default(null),
});
export type OrderInvoiceAddress = z.infer<typeof OrderInvoiceAddress>;

export const OrderAddresses = z.object({
	billing: OrderAddress,
	delivery: OrderAddress,
	/** "Same as delivery address" was ticked (B1.2: always both, ticked by default). */
	billingSameAsDelivery: z.boolean().default(true),
	/** The optional "Address in India" given at checkout, as typed, complete or not. */
	addressInIndia: OrderAddress.nullable().default(null),
	invoice: OrderInvoiceAddress.default({
		source: 'none',
		address: null,
		needed: false,
		addedBy: null,
		confirmedHow: null,
		at: null,
	}),
});
export type OrderAddresses = z.infer<typeof OrderAddresses>;

/** Who the order is for. The contact is the billing contact (payment links go here, never to the India address). */
export const OrderBuyer = z.object({
	kind: z.enum(['person', 'business']),
	customerId: Id.nullable().default(null),
	businessId: Id.nullable().default(null),
	name: z.string().min(1),
	email: z.string().nullable().default(null),
	mobile: PhoneNumber.nullable().default(null),
	/**
	 * A phone that can't be read as a number, as it was typed; `mobile` is then null. Only on a counter bill of before
	 * the till checked its phone, or of a business whose own record holds such a phone. Staff see it as it stands; no
	 * message goes to it.
	 */
	mobileAsTyped: z.string().optional(),
	gstin: z.string().nullable().default(null),
	/** A shop order placed as a business (OD7): the name the invoice bills; null for a person. */
	businessName: z.string().nullable().default(null),
	/** A business billed abroad (OD7): its own tax ID for the invoice. */
	taxId: z.string().nullable().default(null),
});
export type OrderBuyer = z.infer<typeof OrderBuyer>;

/**
 * The business on an order as it stood until its new details were put on it. Kept as issued on purpose: a receipt made
 * before then prints these.
 */
export const OrderBuyerBefore = z.object({
	until: IsoDateTime,
	name: z.string(),
	gstin: z.string().nullable(),
	billing: OrderAddress.nullable(),
});
export type OrderBuyerBefore = z.infer<typeof OrderBuyerBefore>;

/** The rate an order was priced at, kept for the record (FX5: the active source; never learnt from payments). */
export const OrderCurrencyRecord = z.object({
	code: z.string().length(3),
	/** Multiplier from rupees (1 for INR). */
	rateFromINR: z.number().positive(),
	/** Rupees per unit as staff read it; null for INR. */
	inrPerUnit: z.number().positive().nullable(),
	source: z.enum(['home', 'staff', 'fetch', 'paypalFxaas']),
	rateSetAt: IsoDateTime.nullable(),
	/** The PayPal markup included in foreign prices (6% for Saha Textile); 0 for INR. */
	markupPercent: z.number().nonnegative(),
	pricedAt: IsoDateTime,
});
export type OrderCurrencyRecord = z.infer<typeof OrderCurrencyRecord>;

export const OrderShipping = z.object({
	value: z.number().nonnegative(),
	currency: z.string().length(3),
	provider: z.string().optional(),
	method: z.string().optional(),
	/** Rupee charge (the canonical figure). */
	chargeINR: PriceINR.optional(),
	zone: z.enum(['domestic', 'international']).optional(),
	deliveryCountry: z.string().length(2).optional(),
	/** The engine's explanation, step by step, as the order page shows it. */
	trace: z.array(z.string()).default([]),
	ruleSets: z
		.array(z.object({ id: Id, version: z.number().int().positive(), name: z.string().optional() }))
		.default([]),
	/** Open orders: worked out when the order is closed, for one parcel. */
	pending: z.boolean().default(false),
	/** Each line's units and whether it was discounted, so the order page can word the reason (od05). */
	pieces: z
		.array(z.object({ lineId: z.string(), units: z.number().int().nonnegative(), discounted: z.boolean() }))
		.default([]),
});
export type OrderShipping = z.infer<typeof OrderShipping>;

export const AppliedPromotion = z.object({
	promotionId: Id,
	code: z.string().nullable().default(null),
	amountINR: z.number().nonnegative(),
});
export type AppliedPromotion = z.infer<typeof AppliedPromotion>;

export const OrderStatusEvent = z.object({
	status: StoredOrderStatus,
	at: IsoDateTime,
	note: z.string().optional(),
});
export type OrderStatusEvent = z.infer<typeof OrderStatusEvent>;

/** One line of the order's history: every change, comment and message, with who and when. */
export const OrderHistoryEntry = z.object({
	at: IsoDateTime,
	by: z.string().nullable(),
	byName: z.string().nullable().default(null),
	kind: z.enum([
		'created',
		'status',
		'comment',
		'payment',
		'paymentRequest',
		'message',
		'lineAdded',
		'lineRemoved',
		'invoiceAddress',
		'eDocument',
		'shipment',
		'closed',
		'coupon',
		/** Wallet brief W15/W17: a payment dispute's stage (staff only). */
		'dispute',
		/** Order to Invoice brief: where the order or a line goes from was set or changed (from → to place names). */
		'shipsFrom',
		/** A piece on a stock-out note couldn't go: left out, or another one of the same sent. */
		'pieceCheck',
		/**
		 * A stock-out note was printed for the first time. Never stored on the order: the order page's answer reads it
		 * from the note itself (`printedAt`, `printedBy`), so it always says what the note says.
		 */
		'notePrinted',
		/** A place's stock-out note became its tax invoice. */
		'invoice',
		/** Money held for left-out pieces was given back or used on another order. */
		'moneyLeft',
		/** A counter bill's salesman was changed (from → to names), with the reason (Salesman and commission brief). */
		'salesman',
		/** Date rules: the day to ship on or after was set, changed (from → to days) or cleared (no `to`). */
		'shipOnOrAfter',
	]),
	from: z.string().nullable().default(null),
	to: z.string().nullable().default(null),
	comment: z.string().max(1000).nullable().default(null),
	/**
	 * Messages this change tells the customer (email / SMS template names). `place` is the last part of the key each is
	 * sent under. `went` is what became of it, read from the message outbox whenever the order is shown and never stored.
	 */
	messages: z
		.array(
			z.object({
				channel: z.enum(['email', 'sms']),
				template: z.string(),
				place: z.string().optional(),
				went: MessageWent.optional(),
				/** With `not_sent`: nobody held it back, it never went (given up, too old, or no longer true by then). */
				neverWent: z.boolean().optional(),
			}),
		)
		.default([]),
	detail: z.record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.null()])).default({}),
});
export type OrderHistoryEntry = z.infer<typeof OrderHistoryEntry>;

/** Running money on the order, in rupees (open orders keep their balance in ₹, concern K10). */
export const OrderBalance = z.object({
	goodsINR: PriceINR,
	couponINR: PriceINR,
	shippingINR: PriceINR,
	totalINR: PriceINR,
	paidINR: PriceINR,
	/** Due now (0 when paid up or paid ahead). */
	dueINR: PriceINR,
	/** Paid beyond the total; used first by pieces added later or by shipping at close. */
	paidAheadINR: PriceINR,
	refundedINR: PriceINR.default(0),
	/** Gift cards bought on the order (brief "Gift cards", 7 Dec 2026): counted in the total, never goods. */
	giftCardsINR: PriceINR.optional(),
	/**
	 * The order money rule's further figures (core-domain `orderMoney`, 23 Dec 2026), each left out when nothing:
	 * credit notes in force that lowered what the order is worth; pieces left out by stock-out notes; held money used on
	 * the buyer's other orders; money owed back and already on a refund voucher or credit note; money held for the buyer.
	 * `dueINR` and `paidAheadINR` above are worked out after them. Copied values: worked out again in the same
	 * transaction as every event that moves one of their sources.
	 */
	creditedINR: PriceINR.optional(),
	leftOutINR: PriceINR.optional(),
	usedElsewhereINR: PriceINR.optional(),
	onItsWayINR: PriceINR.optional(),
	heldINR: PriceINR.optional(),
	/**
	 * Of `onItsWayINR`, what the order's credit notes may give back now. Kept only while a credit note waits for its
	 * refund, 0 included: at 0 the notes only lowered what the buyer owes, so none of them reads "refund due".
	 */
	notesDueINR: PriceINR.optional(),
	/**
	 * The whole-rupee rule (owner, 19 Dec 2026; Order to Invoice brief, pictures 25 to 28): the paise the rule added
	 * (+) or took off (−) to bring what the order comes to now to a whole rupee: the Summary's "Round off" row. Left
	 * out when nothing was rounded, and always on an order from before the rule. A copied value like the figures above.
	 */
	roundOffINR: z.number().optional(),
	/**
	 * What the order's issued tax invoices come to, each total as its invoice states it (whole rupees with its round
	 * off): the order page's "On the invoice". Sent by the admin's order page read only, added from the invoices at
	 * that request and never stored on the order; absent until one is issued.
	 */
	invoicedINR: PriceINR.optional(),
});
export type OrderBalance = z.infer<typeof OrderBalance>;

/** E-invoice IRN (business orders; typed by hand until an integration exists). */
export const EInvoiceRecord = z.object({
	irn: z.string().regex(/^[0-9a-fA-F]{64}$/, { message: 'irn_shape' }),
	ackNo: z.string().trim().min(1).max(20),
	ackDate: IsoDateTime,
	signedQr: z.string().max(4000).nullable().default(null),
	source: z.enum(['manual', 'api']),
	by: z.string(),
	at: IsoDateTime,
});
export type EInvoiceRecord = z.infer<typeof EInvoiceRecord>;

/** E-way bill (business orders; typed by hand until an integration exists). */
export const EWayBillRecord = z.object({
	number: z.string().regex(/^(\d{12}|\d{14})$/, { message: 'ewb_shape' }),
	generatedOn: IsoDateTime,
	validUntil: IsoDateTime,
	transporterName: z.string().trim().max(120).nullable().default(null),
	transporterId: z.string().trim().max(20).nullable().default(null),
	vehicleOrDocumentNo: z.string().trim().max(40).nullable().default(null),
	distanceKm: z.number().int().nonnegative().max(4_000).nullable().default(null),
	source: z.enum(['manual', 'api']),
	by: z.string(),
	at: IsoDateTime,
});
export type EWayBillRecord = z.infer<typeof EWayBillRecord>;

/**
 * The salesman of a counter bill (Salesman and commission brief, owner 23 Dec 2026): required on every counter sale,
 * whether Sales commission is on or off, so reports always know who sold what. The name and employee code, and whether
 * Sales commission was on for the business and the shop when the bill was made, are copies kept as issued on purpose:
 * a later rename or switch never changes the bill (changing the salesman is order.edit with a reason). Bills not made at
 * a counter have none and their print leaves the Salesman line out (R3-4).
 */
export const OrderSalesman = z.object({
	employeeId: Id,
	name: z.string(),
	code: z.string().default(''),
	commissionOn: z.boolean().default(false),
});
export type OrderSalesman = z.infer<typeof OrderSalesman>;

/**
 * An exchange made on a counter bill, kept on that bill under the key its page sent, so a repeat of the same press is
 * answered with it. Copied values, kept as issued on purpose: the figures and numbers the first press answered with.
 */
export const OrderCounterExchange = z.object({
	key: z.string().min(1),
	at: IsoDateTime,
	by: z.string().nullable(),
	/** What came back, as the page sent it (line, how many, where it went). */
	back: z.array(z.object({ lineId: z.string().min(1), quantity: z.number().int().positive(), goes: z.string() })),
	creditNoteId: Id,
	creditNoteNumber: z.string(),
	backINR: z.number(),
	outINR: z.number(),
	differenceINR: z.number(),
	/** The new bill's order; null for a plain return. */
	saleOrderId: Id.nullable(),
});
export type OrderCounterExchange = z.infer<typeof OrderCounterExchange>;

export const Order = z.object({
	id: Id,
	orderNumber: z.string().min(1),
	/** Where the order ships from (accounts brief M1, M2); null = not assigned, the default stock location holds it. */
	shipsFromLocationId: Id.nullable().optional(),
	userId: Id.nullable().default(null),
	/** Order currency (INR canonical; non-INR resolved at checkout). */
	currency: z.string().length(3),
	/** The language of the page the order was placed from (BN-13); its emails and order page use it. */
	locale: LocaleCode.optional(),
	lines: z.array(OrderLine),
	subtotalINR: PriceINR,
	subtotalPaid: z.number().nonnegative(),
	shipping: OrderShipping.optional(),
	promotionsApplied: z.array(AppliedPromotion).default([]),
	totalINR: PriceINR,
	totalPaid: z.number().nonnegative(),
	gateway: PaymentGateway.optional(),
	status: StoredOrderStatus.default('awaiting_payment'),
	statusTimeline: z.array(OrderStatusEvent).default([]),

	/* Orders and checkout build (2026-11-20). Optional or defaulted so older rows still read. */
	channel: OrderChannel.default('shop'),
	createdBy: z.string().nullable().default(null),
	/** A counter bill's salesman (kept as issued on purpose; see `OrderSalesman`). */
	salesman: OrderSalesman.nullable().optional(),
	/** The exchanges made on a counter bill, oldest first (see `OrderCounterExchange`); none on any other order. */
	counterExchanges: z.array(OrderCounterExchange).optional(),
	buyer: OrderBuyer.optional(),
	/** The oldest first; absent while the buyer is the one the order was placed with. */
	buyerBefore: z.array(OrderBuyerBefore).optional(),
	addresses: OrderAddresses.optional(),
	currencyRecord: OrderCurrencyRecord.optional(),
	zone: OrderZoneSnapshot.nullable().optional(),
	coupons: z.array(AppliedCoupon).default([]),
	/**
	 * Gift cards bought on the order (brief "Gift cards", approved 7 Dec 2026): kept apart from the lines, so no stock,
	 * parcel, tax invoice or return ever touches them; the order's total counts them.
	 */
	giftCards: z.array(OrderGiftCard).optional(),
	/**
	 * Promotional gift card money spent on the order: a discount on its goods (spread over the lines' coupon share), never
	 * a payment; kept so an order never paid gives it back to the same lots.
	 */
	giftCardDiscounts: z.array(GiftCardDraw).optional(),
	/**
	 * B10-PROMO (owner, 22 Dec 2026): that promotional money given back on a cancel, each part with its card and the
	 * promotion's own date (or ended). Written in the same step as the draws' `refundedINR` above, which it adds up to.
	 */
	promoBacks: z.array(GiftCardPromoBack).optional(),
	balance: OrderBalance.optional(),
	/**
	 * The order was placed under the whole-rupee rule (owner, 19 Dec 2026): what the buyer is asked to pay is a whole
	 * rupee, half up, the paise shown as "Round off" (`balance.roundOffINR`) and posted to Rounding off by its tax
	 * invoice. Set once when the order is placed and never changed; an order from before the rule has none and keeps
	 * its paise, so nothing about it changes.
	 */
	wholeRupees: z.boolean().optional(),
	paymentStatus: OrderPaymentStatus.default('unpaid'),
	/** How the admin checkout chose to take the money (ck01–ck08); null for shop orders and older rows. */
	placedWith: z.enum(['paymentLink', 'manual', 'cashOnDelivery', 'onAccount', 'keepOpen']).nullable().optional(),
	/** On account: the day payment falls due (order day plus the business's credit days), for the list (ol02). */
	onAccountDueOn: z
		.string()
		.regex(/^\d{4}-\d{2}-\d{2}$/)
		.refine(isCalendarDate, 'must be a calendar date')
		.nullable()
		.optional(),
	/**
	 * Shop orders (OD1, `DEC-STOCK-RESERVE`): the pieces are held from Pay until this time, 15 minutes
	 * later. Null once the hold became a sale or was let go (payment failed, cancelled, or time ran out).
	 */
	holdUntil: IsoDateTime.nullable().optional(),
	/**
	 * Shop orders: when Pay was last pressed. Still awaiting payment `cancelUnpaidShopOrdersAfterHours` later, the
	 * order is cancelled as not paid (owner, 2026-11-27); rows from before then count from when they were made.
	 */
	lastPayAt: IsoDateTime.nullable().optional(),
	/**
	 * A shop payment staff must look at: a gateway answer that didn't add up (core `decidePaymentResult`
	 * review), or a refund the gateway refused. Shown under Needs attention until cleared.
	 */
	paymentReview: z.object({ attemptId: z.string(), reason: z.string(), at: IsoDateTime }).nullable().optional(),
	/** Open orders: when it was opened and closed. */
	openedAt: IsoDateTime.nullable().optional(),
	closedAt: IsoDateTime.nullable().optional(),
	eInvoice: EInvoiceRecord.nullable().optional(),
	eWayBill: EWayBillRecord.nullable().optional(),
	history: z.array(OrderHistoryEntry).default([]),
	/** The Pack list's ticks (bundle builder brief E08): the lines already in the parcel, by line id. */
	packTicks: z.array(z.string()).default([]),
	/**
	 * OD11 version 5 (approved 29 Nov 2026): pieces still waiting for a parcel and pieces delivered, kept on the order
	 * so the orders list can filter Part shipped and Part delivered. Null before the first parcel.
	 */
	parcelState: z
		.object({ waiting: z.number().int().nonnegative(), delivered: z.number().int().nonnegative() })
		.nullable()
		.default(null),
	/**
	 * Money paid for pieces left out, once every place's invoice is made (Order to Invoice brief): it stays the buyer's,
	 * held until someone gives it back the way they choose or uses it on a different item. Null: nothing left.
	 */
	moneyLeft: z
		.object({
			/**
			 * What is still held. Copied value: the order money rule's `heldINR`, worked out again in the same transaction
			 * as every event that moves the order's money; never "paid less invoiced".
			 */
			amountINR: PriceINR,
			since: IsoDateTime,
			/** What staff chose at the invoice; `hold` until the buyer decides. */
			choice: z.enum(['hold', 'refund_own', 'wallet', 'bank_transfer', 'different_item']),
			settledAt: IsoDateTime.nullable().default(null),
			/**
			 * Picture 4: what new orders of the same buyer used of it, each with its `heldMoney` payment there. The amount
			 * above is what is still held; it is settled only when nothing is left. Kept as issued on purpose.
			 */
			usedOn: z
				.array(
					z.object({
						orderId: Id,
						orderNumber: z.string().min(1).max(40),
						paymentId: Id,
						amountINR: PriceINR,
						at: IsoDateTime,
					}),
				)
				.optional(),
		})
		.nullable()
		.optional(),
	/**
	 * Picture 4: a new order made with money held on another order goes in that order's parcel, so no second delivery
	 * charge. Kept as issued on purpose (the order number of its day).
	 */
	sameParcelAs: z
		.object({ orderId: Id, orderNumber: z.string().min(1).max(40) })
		.nullable()
		.optional(),
	/**
	 * Audit A-46: the payment disputes and chargebacks that hold the order. While one is open here nothing of the order is
	 * checked on its stock-out note, invoiced, packed or sent; once one is lost the order waits until it is paid again.
	 * Staff let one go with a reason. Copied value: written in the same transaction as every step of its dispute, over the
	 * order's revision, so no copy of the API ships past it. Staff only: the buyer is never told of a dispute.
	 */
	disputeHolds: z
		.array(
			z.object({
				disputeId: Id,
				caseId: z.string().min(1).max(64),
				state: z.enum(['open', 'lost']),
				since: IsoDateTime,
			}),
		)
		.optional(),
	/** Raised on every change; a save with an older revision is refused. */
	revision: z.number().int().nonnegative().default(0),
	/**
	 * Date rules (Part 9): the day of an order keyed after it was taken, as staff chose it at the last step. `createdAt`
	 * is then that day's first moment in India, so everything that follows the order's day follows this one; its time is
	 * not known, so none is shown or counted. The moment it was keyed stays in its history and the audit log. Left out:
	 * the order was keyed as it was taken. Set once, never changed.
	 */
	orderedOn: z
		.string()
		.regex(/^\d{4}-\d{2}-\d{2}$/)
		.refine(isCalendarDate, 'must be a calendar date')
		.optional(),
	/**
	 * Date rules (Part 9, QD): the customer asked to have the pieces no sooner than this day in India. A plan: checking,
	 * packing or shipping before it warns and refuses nothing. Null or left out: any day. Who set it, and when, is in the
	 * history. Not `holdUntil`, the checkout's own hold of the stock.
	 */
	shipOnOrAfter: z
		.string()
		.regex(/^\d{4}-\d{2}-\d{2}$/)
		.refine(isCalendarDate, 'must be a calendar date')
		.nullable()
		.optional(),
	createdAt: IsoDateTime.optional(),
	updatedAt: IsoDateTime.optional(),
});
export type Order = z.infer<typeof Order>;

/**
 * Request shapes for the order routes. Previously declared inside
 * `apps/api/src/orders/orders.controller.ts`; see the note on the cart requests for why that
 * is a problem rather than a detail.
 */
export const CreateOrderRequest = z.object({
	cartId: z.string().min(1),
	currency: z.string().length(3).optional(),
	gateway: PaymentGateway.optional(),
	couponCode: z.string().min(1).optional(),
});
export type CreateOrderRequest = z.infer<typeof CreateOrderRequest>;

/** Staff-only transition. `status` is the shared enum, so the two cannot drift apart. */
export const UpdateOrderStatusRequest = z.object({
	status: OrderStatus,
	note: z.string().min(1).optional(),
});
export type UpdateOrderStatusRequest = z.infer<typeof UpdateOrderStatusRequest>;
