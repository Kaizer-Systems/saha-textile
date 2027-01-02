import { type Model, Schema, model, models } from 'mongoose';

import { COLLECTION_NAMES } from '../collection-names';
import { IS_TEXT } from './is-text';
import { photoKey } from './photo-key';

/**
 * Orders and checkout build (brief v2.1, approved 2026-11-20): payments, payment requests,
 * shipments, the businesses' two accounts, zones, coupons and their uses.
 *
 * Each record is stored in the shape of its contract (`@saha-textile/contracts`) with `_id` for
 * `id`, parsed with zod on read. The schemas name only the fields that queries and indexes use;
 * the rest of the shape is the contract's (`strict: false`, as the purchases module does). Every
 * field a filter uses is declared: the connection sets `strictQuery`, which drops undeclared ones.
 */

const loose = { strict: false, versionKey: false, timestamps: false } as const;

export interface OrdersBuildDoc {
	_id: string;
	[key: string]: unknown;
}

/* ------------------------------------------------------------------ payments */

const PaymentSchema = new Schema<OrdersBuildDoc>(
	{
		_id: { type: String, required: true },
		orderId: { type: String, required: true },
		method: { type: String, required: true },
		state: { type: String, required: true },
		recordedAt: { type: String, required: true },
		/** Gateway payments: `${gateway}:${reference}`, so a capture reported twice is recorded once. */
		gatewayKey: { type: String, default: null },
		/** Lower-case reference, for the orders list search. */
		referenceKey: { type: String, default: null },
		/** A-31: declared so a receipt's shares can be found by its number (an undeclared path is dropped from a filter). */
		receiptNumber: { type: String },
		/** Money of this payment that has gone back; declared so the refund check finds payments refunded in part. */
		refundedINR: { type: Number },
		/** The proof picture of a manual payment; declared so a photo's "used by" count asks only for its own id. */
		proofMediaId: { type: String },
		/** The day the money came in and, for cash on delivery, who collected it: the cash taken from one buyer in a day. */
		receivedOn: { type: String },
		collector: { type: String },
		/** Counted up by whatever takes its turn on it, a payout import or "Post them" (`claimForPayout`). */
		payoutsRevision: { type: Number },
	},
	{ ...loose, collection: COLLECTION_NAMES.Payment },
);
PaymentSchema.index({ orderId: 1, recordedAt: 1 });
PaymentSchema.index({ receivedOn: 1 });
PaymentSchema.index({ gatewayKey: 1 }, { unique: true, partialFilterExpression: { gatewayKey: IS_TEXT } });
PaymentSchema.index({ referenceKey: 1 });
// A-31: a business receipt's shares are found by its number when the receipt is taken back.
PaymentSchema.index({ receiptNumber: 1 }, { partialFilterExpression: { receiptNumber: IS_TEXT } });

photoKey(PaymentSchema, 'proofMediaId');
export const PaymentModel: Model<OrdersBuildDoc> =
	(models.Payment as Model<OrdersBuildDoc>) ?? model<OrdersBuildDoc>('Payment', PaymentSchema);

/* ------------------------------------------------------------------ payment requests */

const PaymentRequestSchema = new Schema<OrdersBuildDoc>(
	{
		_id: { type: String, required: true },
		orderId: { type: String, required: true },
		status: { type: String, required: true },
		expiresAt: { type: String, required: true },
		/** The hash of our link's token: looked up by, and the guard of `rekeyToken`. The token is never stored. */
		tokenHash: { type: String, required: true },
		/**
		 * Always blank: our link is worked out from the request's id with a server key, never stored. Declared so release
		 * step 0073 can find the rows written before that, which still hold a link.
		 */
		ourUrl: { type: String, default: null },
		gatewayKey: { type: String, default: null },
		/** The expiry job's queue order (£/$ links, owner 1 Dec): declared, as every field a read sorts or filters by. */
		lastCheckedAt: { type: String, default: null },
		/** When the round asks the gateway about a request that is no longer active here, or is still being made. */
		askAgainAt: { type: String, default: null },
		/** What the gateway reported, each payment once by its `gatewayReference` (the guard of `addAttempts`). */
		attempts: { type: [Schema.Types.Mixed], default: [] },
		/** Who is cancelling the request at its gateway, and until when on the database's clock (`claimCancel`). */
		cancelClaimBy: { type: String, default: null },
		cancelClaimUntil: { type: Date, default: null },
		createdAt: { type: String, required: true },
	},
	{ ...loose, collection: COLLECTION_NAMES.PaymentRequest },
);
PaymentRequestSchema.index({ orderId: 1, createdAt: 1 });
PaymentRequestSchema.index({ tokenHash: 1 }, { unique: true });
PaymentRequestSchema.index({ gatewayKey: 1 }, { unique: true, partialFilterExpression: { gatewayKey: IS_TEXT } });
PaymentRequestSchema.index({ status: 1, expiresAt: 1 });
PaymentRequestSchema.index({ askAgainAt: 1 }, { partialFilterExpression: { askAgainAt: { $type: 'string' } } });

export const PaymentRequestModel: Model<OrdersBuildDoc> =
	(models.PaymentRequest as Model<OrdersBuildDoc>) ?? model<OrdersBuildDoc>('PaymentRequest', PaymentRequestSchema);

/* ------------------------------------------------------------------ shop payment attempts */

const PaymentAttemptSchema = new Schema<OrdersBuildDoc>(
	{
		_id: { type: String, required: true },
		orderId: { type: String, required: true },
		state: { type: String, required: true },
		/** When the status enquiry runs again while the attempt is pending. */
		nextCheckAt: { type: String, default: null },
		createdAt: { type: String, required: true },
	},
	{ ...loose, collection: COLLECTION_NAMES.PaymentAttempt },
);
PaymentAttemptSchema.index({ orderId: 1, createdAt: 1 });
PaymentAttemptSchema.index(
	{ state: 1, nextCheckAt: 1 },
	{ partialFilterExpression: { nextCheckAt: { $type: 'string' } } },
);

export const PaymentAttemptModel: Model<OrdersBuildDoc> =
	(models.PaymentAttempt as Model<OrdersBuildDoc>) ?? model<OrdersBuildDoc>('PaymentAttempt', PaymentAttemptSchema);

/* ------------------------------------------------------------------ shipments */

const ShipmentSchema = new Schema<OrdersBuildDoc>(
	{
		_id: { type: String, required: true },
		orderId: { type: String, required: true },
		courierName: { type: String, required: true },
		/** Lower-case tracking number, for the orders list search. */
		trackingKey: { type: String, required: true },
		/** Declared so the month-end shipping read (MS1) can filter on it: a loose schema drops undeclared filters. */
		shippedOn: { type: String },
		/**
		 * Declared for the same reason, for Insights' delivery times: undeclared, its date filter was dropped and every
		 * shipped parcel came back, a not-yet-delivered one (null) breaking the Deep dive's delivery card.
		 */
		deliveredOn: { type: String },
		/**
		 * Declared so a parcel's end (come back, lost) and its correction can save only while the parcel is still at the
		 * status that was read: an undeclared filter field is dropped, and the guard with it.
		 */
		status: { type: String },
		createdAt: { type: String, required: true },
	},
	{ ...loose, collection: COLLECTION_NAMES.Shipment },
);
ShipmentSchema.index({ orderId: 1, createdAt: 1 });
ShipmentSchema.index({ shippedOn: 1 });
ShipmentSchema.index({ deliveredOn: 1 });
ShipmentSchema.index({ trackingKey: 1 });
ShipmentSchema.index({ courierName: 1 });
// A delivery challan's order, from the register of issued numbers.
ShipmentSchema.index({ 'challans.id': 1 });

export const ShipmentModel: Model<OrdersBuildDoc> =
	(models.Shipment as Model<OrdersBuildDoc>) ?? model<OrdersBuildDoc>('Shipment', ShipmentSchema);

/* ------------------------------------------------------------------ the two accounts */

const LedgerEntrySchema = new Schema<OrdersBuildDoc>(
	{
		_id: { type: String, required: true },
		businessId: { type: String, required: true },
		side: { type: String, required: true },
		amountINR: { type: Number, required: true },
		at: { type: String, required: true },
		documentId: { type: String, required: true },
		/** What the row is (`invoice`, `receipt`, `tdsDeducted`…); declared so a filter on it stays under strictQuery. */
		kind: { type: String },
		/** Its paper: a business's own receipt (`receipt`), or a payment typed on one order (`payment`). */
		documentType: { type: String },
		/** How a receipt's money came, and the note that begins with it on receipts saved before it was kept. */
		method: { type: String },
		note: { type: String },
		/** A one-off set-off's signed agreement; declared so a photo's "used by" count asks only for its own id. */
		agreement: { type: Schema.Types.Mixed },
		/** A set-off entered in the books: its own record. Declared so the one recorded before that can be asked for. */
		setOff: { type: Schema.Types.Mixed },
		/** Account money put on orders and opening bills: its own record. */
		used: { type: Schema.Types.Mixed },
		/** The row this one turns round; declared so "was this row reversed" asks about that row alone. */
		reversalOf: { type: String },
	},
	{ ...loose, collection: COLLECTION_NAMES.LedgerEntry },
);
LedgerEntrySchema.index({ businessId: 1, side: 1, at: 1, _id: 1 });
LedgerEntrySchema.index({ documentId: 1 });
// The receipts of a day, for the limit on cash from one person.
LedgerEntrySchema.index({ kind: 1, at: 1 });

photoKey(LedgerEntrySchema, 'agreement.mediaId');
export const LedgerEntryModel: Model<OrdersBuildDoc> =
	(models.LedgerEntry as Model<OrdersBuildDoc>) ?? model<OrdersBuildDoc>('LedgerEntry', LedgerEntrySchema);

/* ------------------------------------------------------------------ zones */

const PriceZoneSchema = new Schema<OrdersBuildDoc>(
	{
		_id: { type: String, required: true },
		code: { type: String, required: true },
		status: { type: String, required: true },
		/** RETAIL: never deleted (declared because `strictQuery` drops undeclared filter fields). */
		system: { type: Boolean, default: false },
		revision: { type: Number, required: true },
	},
	{ ...loose, collection: COLLECTION_NAMES.PriceZone },
);
PriceZoneSchema.index({ code: 1 }, { unique: true });

export const PriceZoneModel: Model<OrdersBuildDoc> =
	(models.PriceZone as Model<OrdersBuildDoc>) ?? model<OrdersBuildDoc>('PriceZone', PriceZoneSchema);

/* ------------------------------------------------------------------ coupons */

const CouponSchema = new Schema<OrdersBuildDoc>(
	{
		_id: { type: String, required: true },
		code: { type: String, required: true },
		title: { type: String, default: '' },
		enabled: { type: Boolean, required: true },
		/** `{ shop, admin }`: where the coupon can be used. */
		channels: { type: Schema.Types.Mixed, default: { shop: true, admin: true } },
		usedCount: { type: Number, default: 0 },
		totalUses: { type: Number, default: null },
		revision: { type: Number, required: true },
		validFrom: { type: String, default: null },
		validUntil: { type: String, default: null },
		deletedAt: { type: String, default: null },
		/** The welcome coupon for newsletter guests: at most one live coupon holds it (consent brief, 23 Dec 2026). */
		newsletterWelcome: { type: Boolean, default: false },
	},
	{ ...loose, collection: COLLECTION_NAMES.Coupon },
);
CouponSchema.index({ code: 1 }, { unique: true, partialFilterExpression: { deletedAt: null } });
/** Once per: at most one welcome coupon among the coupons not deleted (`once-per.ts`). */
export const WELCOME_COUPON_KEY = {
	key: { newsletterWelcome: 1 },
	partialFilterExpression: { newsletterWelcome: true, deletedAt: null },
} as const;
CouponSchema.index(WELCOME_COUPON_KEY.key, {
	unique: true,
	partialFilterExpression: WELCOME_COUPON_KEY.partialFilterExpression,
});
CouponSchema.index({ deletedAt: 1, enabled: 1, validUntil: 1 });

export const CouponModel: Model<OrdersBuildDoc> =
	(models.Coupon as Model<OrdersBuildDoc>) ?? model<OrdersBuildDoc>('Coupon', CouponSchema);

/** One use of a coupon on one order, by one buyer (per-customer limits). */
const CouponUseSchema = new Schema<OrdersBuildDoc>(
	{
		_id: { type: String, required: true },
		couponId: { type: String, required: true },
		buyerKey: { type: String, required: true },
		orderId: { type: String, required: true },
		at: { type: String, required: true },
		/**
		 * The order still waits for payment, so the use is held and not spent (core `couponUseWaits`). A copy of what the
		 * order's status says, changed in the same transaction as that status: set when the order is made, off when it
		 * is placed; the row itself goes when the use comes back. Absent on a row from before it was kept: spent.
		 */
		held: { type: Boolean, default: false },
	},
	{ ...loose, collection: COLLECTION_NAMES.CouponUse },
);
CouponUseSchema.index({ couponId: 1, orderId: 1 }, { unique: true });
CouponUseSchema.index({ couponId: 1, buyerKey: 1 });

export const CouponUseModel: Model<OrdersBuildDoc> =
	(models.CouponUse as Model<OrdersBuildDoc>) ?? model<OrdersBuildDoc>('CouponUse', CouponUseSchema);
