import { PaymentGateway } from '@saha-textile/contracts';
import { type Model, Schema, model, models } from 'mongoose';

import { IS_TEXT } from './is-text';
import { photoKey } from './photo-key';

export interface OrderDoc {
	_id: string;
	orderNumber: string;
	userId: string | null;
	currency: string;
	locale?: string;
	lines: unknown[];
	subtotalINR: number;
	subtotalPaid: number;
	shipping?: Record<string, unknown>;
	promotionsApplied: unknown[];
	totalINR: number;
	totalPaid: number;
	gateway?: string;
	status: string;
	statusTimeline: unknown[];
	channel?: string;
	paymentStatus?: string;
	revision?: number;
	orderNumberKey?: string;
	searchKeys?: string[];
	idempotencyKey?: string;
	/** Shop checkout: the key of what the order was made from (never part of the record). */
	checkoutKey?: string;
	attention?: string[];
	holdUntil?: string | null;
	lastPayAt?: string | null;
	buyer?: Record<string, unknown>;
	balance?: Record<string, unknown>;
	addresses?: Record<string, unknown>;
	parcelState?: { waiting: number; delivered: number } | null;
	/** Gift cards bought on the order (7 Dec 2026). */
	giftCards?: unknown[];
	shipsFromLocationId?: string | null;
	/** MC-12: when the after-placing steps were claimed (never part of the record). */
	placedEffectsAt?: string | null;
	/** MC-11: the gift card round's claim, until then. */
	giftCardIssueClaimUntil?: string | null;
	/** Order to Invoice brief: money left from pieces a stock-out note left out. */
	moneyLeft?: Record<string, unknown> | null;
	disputeHolds?: Record<string, unknown>[];
	/** How the order was placed (the contract's `Order.placedWith`). */
	placedWith?: string | null;
	createdAt?: Date;
	updatedAt?: Date;
}

const OrderSchema = new Schema<OrderDoc>(
	{
		_id: { type: String, required: true },
		orderNumber: { type: String, required: true },
		userId: { type: String, default: null },
		currency: { type: String, required: true },
		locale: { type: String, default: 'en' },
		lines: { type: [Schema.Types.Mixed], default: [] },
		subtotalINR: { type: Number, required: true },
		subtotalPaid: { type: Number, required: true },
		shipping: { type: Schema.Types.Mixed },
		promotionsApplied: { type: [Schema.Types.Mixed], default: [] },
		totalINR: { type: Number, required: true },
		totalPaid: { type: Number, required: true },
		gateway: { type: String, enum: PaymentGateway.options },
		status: { type: String, default: 'pending' },
		statusTimeline: { type: [Schema.Types.Mixed], default: [] },
		/* Orders and checkout build (2026-11-20). The rest of the order record (buyer, addresses, the
		   rate record, zone, coupons, balance, e-documents, history) is stored in the contract's shape
		   without a schema of its own (`strict: false`); these are the fields queries use. */
		channel: { type: String, default: 'shop' },
		paymentStatus: { type: String, default: 'unpaid' },
		revision: { type: Number, default: 0 },
		/** The order number with separators stripped, upper case: unique, and what search compares. */
		orderNumberKey: { type: String },
		/** Normalised search words: number forms, buyer name words, email, phone digits, tracking and payment references. */
		searchKeys: { type: [String], default: [] },
		/** The create-order screen's key, so a double click can't create two orders. */
		idempotencyKey: { type: String },
		/**
		 * Shop checkout: the key of what the order was made from (bag, addresses, currency, figures, buyer). Kept beside
		 * the record and written once, when the order is created; declared so the lookup's filter stays under
		 * strictQuery. One order per key until that order is cancelled (`CHECKOUT_ORDER_KEY`, a guarded key).
		 */
		checkoutKey: { type: String },
		/** Staff attention reasons (invoice address needed, a request expired unpaid…), kept in step with the order. */
		attention: { type: [String], default: [] },
		/** Who the order is for (kind, customer or business id…); declared so filters on its parts stay. */
		buyer: { type: Schema.Types.Mixed },
		/** Delivery, billing and invoice addresses; declared so the list's State filter stays. */
		addresses: { type: Schema.Types.Mixed },
		/** Running money in rupees (due, paid ahead…); declared so filters on its parts stay. */
		balance: { type: Schema.Types.Mixed },
		/**
		 * The location the order ships from (a store's counter sale, a routed order); declared so a filter on it stays
		 * under strictQuery (brief 26 B7: a location's open orders were counted across every location).
		 */
		shipsFromLocationId: { type: String, default: null },
		/** Shop orders: the 15-minute hold from Pay (OD1); the hold sweep looks for ones that ran out. */
		holdUntil: { type: String, default: null },
		/** Shop orders: when Pay was last pressed; the sweep cancels one still unpaid a day later (owner, 2026-11-27). */
		lastPayAt: { type: String, default: null },
		/** OD11 version 5: pieces waiting for a parcel and pieces delivered; declared so the list's filters on it stay. */
		parcelState: { type: Schema.Types.Mixed, default: null },
		/** Gift cards bought on the order (brief "Gift cards", 7 Dec 2026); declared so the issuing sweep's filter stays. */
		giftCards: { type: [Schema.Types.Mixed], default: undefined },
		/**
		 * MC-12 (owner, 12 Dec 2026): when the after-placing steps were claimed, by one conditional write, so they run
		 * once. Kept beside the record, never part of it; declared so the claim's filter stays under strictQuery.
		 */
		placedEffectsAt: { type: String },
		/** MC-11: the gift card round's claim on the order until then, so two API copies never issue its cards at once. */
		giftCardIssueClaimUntil: { type: String },
		/**
		 * Order to Invoice brief: money left from pieces a stock-out note left out (amount, since, choice, settled);
		 * declared so "Customer money we hold" (picture 20) can filter on it.
		 */
		moneyLeft: { type: Schema.Types.Mixed, default: undefined },
		// A-46: the payment disputes that hold the order, written in each dispute step's own transaction.
		disputeHolds: { type: Schema.Types.Mixed, default: undefined },
		/**
		 * How the order was placed (`onAccount`, `manual`, `keepOpen`, a payment link, cash on delivery; null for a shop
		 * order): declared so a filter on it stays under strictQuery. Undeclared, "orders on account" read every order.
		 */
		placedWith: { type: String },
	},
	{ collection: 'orders', timestamps: true, strict: false },
);

OrderSchema.index({ orderNumber: 1 }, { unique: true });
/**
 * The lists of orders, newest first. Each holds the list's own order to its end, the order's id for orders of one moment
 * included, so no page of one is sorted in memory.
 */
OrderSchema.index({ userId: 1, createdAt: -1, _id: -1 });
OrderSchema.index({ status: 1 });
OrderSchema.index({ shipsFromLocationId: 1, status: 1 });
OrderSchema.index({ status: 1, createdAt: -1, _id: -1 });
/** The admin home page's newest orders, in any status. */
OrderSchema.index({ createdAt: -1, _id: -1 });
OrderSchema.index({ orderNumberKey: 1 }, { unique: true, partialFilterExpression: { orderNumberKey: IS_TEXT } });
OrderSchema.index({ idempotencyKey: 1 }, { unique: true, partialFilterExpression: { idempotencyKey: IS_TEXT } });
OrderSchema.index({ searchKeys: 1, createdAt: -1, _id: -1 });
OrderSchema.index({ channel: 1, createdAt: -1, _id: -1 });
OrderSchema.index({ paymentStatus: 1, createdAt: -1, _id: -1 });
OrderSchema.index({ attention: 1, createdAt: -1, _id: -1 });
OrderSchema.index({ status: 1, holdUntil: 1 }, { partialFilterExpression: { holdUntil: { $type: 'string' } } });
/** What a sale event sold, read at its end (and at each retry). Partial: only orders with a line sold in a sale. */
OrderSchema.index(
	{ 'lines.pricing.saleEventId': 1 },
	{ partialFilterExpression: { 'lines.pricing.saleEventId': { $type: 'string' } } },
);
/** The unpaid-order sweep: shop orders still awaiting payment, by when Pay was last pressed. */
OrderSchema.index({ status: 1, channel: 1, lastPayAt: 1 });
OrderSchema.index({ 'buyer.businessId': 1, createdAt: -1, _id: -1 });
OrderSchema.index({ 'buyer.customerId': 1, createdAt: -1, _id: -1 });
/**
 * Where held money waits (Order to Invoice round 4): orders holding money for their buyer, for the customer and business
 * pages and the Worklist (the bell counts them at each read). Partial: only orders with money left over.
 */
OrderSchema.index(
	{ 'moneyLeft.settledAt': 1, 'moneyLeft.since': 1 },
	{ partialFilterExpression: { 'moneyLeft.amountINR': { $gt: 0 } } },
);

photoKey(OrderSchema, 'lines.leftOut.photoAssetIds', 'lines.swapped.photoAssetIds');
export const OrderModel: Model<OrderDoc> = (models.Order as Model<OrderDoc>) ?? model<OrderDoc>('Order', OrderSchema);
