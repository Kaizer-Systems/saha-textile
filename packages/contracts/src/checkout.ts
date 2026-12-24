import { z } from 'zod';

import { PostalAddressInput } from './address-book';
import { Id, PriceINR } from './common';
import { CartLineProblem } from './cart';
import { AppliedCoupon, CouponRefusal } from './coupon';
import { CartGiftCard, CheckoutGiftCards } from './gift-cards';
import { Gstin } from './gst';
import { WalletHold } from './wallet';

/**
 * The shop checkout (shipping brief shop01–shop06, approved 19 Nov; orders brief shop07–shop17,
 * approved 20 Nov).
 *
 * Steps: delivery address · billing (same as delivery unless unticked) · "Address in India
 * (optional)" only when both addresses are abroad on the export-off path · the shipping line with
 * its reason · coupons · Pay. The currency decides which gateway takes the payment: rupees go to the INR gateway
 * that Settings › Payment method has switched on, any other currency to the gateway for foreign currencies when it
 * is switched on. Shoppers never see a gateway name. Shop words never mention invoices or GST.
 */

export const CheckoutAddressChoice = z.discriminatedUnion('kind', [
	z.object({ kind: z.literal('saved'), savedAddressId: Id }),
	z.object({
		kind: z.literal('new'),
		address: PostalAddressInput,
		/** "Save to my addresses" ticked, with "Name this address". */
		saveAs: z.string().trim().min(1).max(80).nullable().default(null),
	}),
]);
export type CheckoutAddressChoice = z.infer<typeof CheckoutAddressChoice>;

/** "Address in India (optional)": any part may be left empty; only a complete one is used. */
export const AddressInIndiaInput = z.object({
	fullName: z.string().trim().max(120).default(''),
	line1: z.string().trim().max(200).default(''),
	line2: z.string().trim().max(200).default(''),
	city: z.string().trim().max(80).default(''),
	state: z.string().trim().max(80).default(''),
	postalCode: z.string().trim().max(12).default(''),
});
export type AddressInIndiaInput = z.infer<typeof AddressInIndiaInput>;

/**
 * Personal or Business (owner OD7, 27 Nov). A business gives its name as typed; billed in India it may give its GSTIN
 * (shape, State and check digit checked here; the API checks it matches the billing address's State); billed abroad
 * it may give its own tax ID for the invoice instead. Old clients send nothing and buy as a person.
 */
export const CheckoutBuyer = z.discriminatedUnion('kind', [
	z.object({ kind: z.literal('personal') }),
	z.object({
		kind: z.literal('business'),
		businessName: z.string().trim().min(1).max(120),
		gstin: Gstin.nullable().default(null),
		taxId: z.string().trim().min(3).max(40).nullable().default(null),
	}),
]);
export type CheckoutBuyer = z.infer<typeof CheckoutBuyer>;

export const CheckoutRequest = z.object({
	buyer: CheckoutBuyer.default({ kind: 'personal' }),
	delivery: CheckoutAddressChoice,
	/** Null when "Same as delivery address" stays ticked. */
	billing: CheckoutAddressChoice.nullable(),
	addressInIndia: AddressInIndiaInput.nullable().default(null),
	currency: z.string().length(3),
	couponCodes: z.array(z.string().trim().min(1).max(24)).max(5).default([]),
	/** Owner, 29 Nov: take the wallet's balance off this order (the step starts ticked; the shopper may untick). */
	useWallet: z.boolean().default(false),
	/**
	 * Gift cards brief (7 Dec 2026): take the gift card balance off first, the lots that expire soonest first (ticked
	 * by default). Refused with a gift card in the bag: gift card balance never pays for a gift card.
	 */
	useGiftCards: z.boolean().optional(),
	/**
	 * The figures the screen showed when Pay was pressed, for the words of the "changed" popup (the total and what the
	 * wallet and the gift card balance took). Null on a quote; Pay always sends them.
	 */
	expected: z
		.object({
			total: z.number(),
			walletTakes: z.number().nonnegative(),
			giftCardTakes: z.number().nonnegative().optional(),
		})
		.nullable()
		.default(null),
});
export type CheckoutRequest = z.infer<typeof CheckoutRequest>;

/** The customer wallet at checkout: its balance, what it takes off this order (in rupees and the order's currency). */
export const CheckoutWallet = z.object({
	balanceINR: z.number().nonnegative(),
	takesINR: z.number().nonnegative(),
	takes: z.number().nonnegative(),
	/** Our rate today, ₹ per one unit of the order's currency (the shop's own prices' rate); null in rupees. */
	inrPerUnit: z.number().positive().nullable(),
	/** What is left to pay after the wallet. */
	toPay: z.number().nonnegative(),
	/** Wallet brief W23: rupees an open PayPal dispute holds; `balanceINR` is only what can be spent. */
	heldINR: z.number().nonnegative().default(0),
	/** Which disputes hold them, so the step can name the order. */
	holds: z.array(WalletHold).default([]),
});
export type CheckoutWallet = z.infer<typeof CheckoutWallet>;

/** The quote's "what the shopper saw" value, as the server made it (a hash; the shop never reads into it). */
export const CheckoutSeen = z.string().regex(/^[A-Za-z0-9_-]{32,64}$/, { message: 'checkout_seen_shape' });
export type CheckoutSeen = z.infer<typeof CheckoutSeen>;

/** Why Pay stays off. */
export const PayBlockedReason = z.enum([
	'pieceCannotShip',
	'deliveryAbroadNotOffered',
	'cartEmpty',
	'lineProblem',
	'noGateway',
]);
export type PayBlockedReason = z.infer<typeof PayBlockedReason>;

export const CheckoutQuote = z.object({
	currency: z.string().length(3),
	lines: z.array(
		z.object({
			lineId: Id,
			title: z.string(),
			quantity: z.number().int().positive(),
			unitPrice: z.number().nonnegative(),
			lineTotal: z.number().nonnegative(),
			couponAmount: z.number().nonnegative(),
			/** What is wrong with the line at this moment, in the bag's own words; `limited` alone does not stop Pay. */
			problem: CartLineProblem.nullable().optional(),
			/** How many there are for this shopper; null when it is made to order. */
			available: z.number().nullable().optional(),
			/** Shown under the line with a Remove button when the piece can't go to the delivery country. */
			cannotShipReason: z.string().nullable(),
			/** A gift card line: "Gift card · ₹5,000 for Riya, sends 21 Oct" and its design. */
			giftCard: CartGiftCard.nullable().optional(),
		}),
	),
	shipping: z.object({
		charge: z.number().nonnegative(),
		chargeINR: PriceINR,
		/** The reason line under the charge, in the shopper's words. */
		reason: z.array(z.string()),
		zone: z.enum(['domestic', 'international']),
	}),
	coupons: z.array(AppliedCoupon),
	couponRefusals: z.array(z.object({ code: z.string(), refusal: CouponRefusal })),
	totals: z.object({
		goods: z.number(),
		coupon: z.number(),
		shipping: z.number(),
		total: z.number(),
		totalINR: PriceINR,
		/**
		 * The whole-rupee rule (picture 25): the paise added (+) or taken off (−) to make the rupee total whole. A
		 * rupee checkout shows it as its "Round off" row when it is not 0; a buyer paying in another currency sees no
		 * such row (their amount is converted from the whole-rupee total, to the cent).
		 */
		roundOffINR: z.number().optional(),
	}),
	/** The optional "Address in India" step shows (both addresses abroad, export-off path). */
	showAddressInIndia: z.boolean(),
	/** "Paying from India? Pay in ₹ instead": a quiet, non-blocking note (K2). */
	notes: z.array(z.enum(['payFromIndiaInRupees', 'importDutyBuyerPays'])),
	/** S5/S7 before HDFC takes cards issued abroad: the currency picker opens with this currency first. */
	currencyPicker: z.object({ first: z.string().length(3) }).nullable(),
	payBlocked: PayBlockedReason.nullable(),
	/**
	 * What the shopper saw: one value for everything this quote was priced from (the bag's lines, both addresses, the
	 * currency, coupons, the delivery charge, what the wallet and the gift card balance take, the total). Pay sends it
	 * back unchanged; the server works it out again from the live bag and charges nothing when it differs.
	 */
	seen: CheckoutSeen,
	/** The shopper's wallet, when it holds a balance (owner, 29 Nov); null otherwise. */
	wallet: CheckoutWallet.nullable().default(null),
	/** The shopper's gift card balance, when they have one (brief "Gift cards", 7 Dec 2026); null otherwise. */
	giftCards: CheckoutGiftCards.nullable().optional(),
});
export type CheckoutQuote = z.infer<typeof CheckoutQuote>;

/**
 * Pay. Every Pay carries what the shopper saw (`seen`, from the quote on screen) and the figures the screen showed
 * (`expected`): the order is made only when the server, pricing the live bag again, comes to the same `seen`. When it
 * does not, nothing is charged and Pay answers `checkout_amount_changed` with the figures as they are now.
 *
 * `idempotencyKey` names this one request, so the same request sent twice answers with the same order. Two different
 * requests for the same checkout (another tab, Back and Pay again) also end with one order: `seen` and the buyer's
 * details are the order's own key while it waits for payment.
 */
export const CheckoutPlace = CheckoutRequest.extend({
	idempotencyKey: z.string().min(16).max(80),
	seen: CheckoutSeen,
}).refine((place) => place.expected !== null, { message: 'checkout_expected_needed', path: ['expected'] });
export type CheckoutPlace = z.infer<typeof CheckoutPlace>;

/** What the browser does next: post or go to the gateway's page. */
export const CheckoutHandoff = z.object({
	orderId: Id,
	orderNumber: z.string(),
	handoff: z.discriminatedUnion('kind', [
		z.object({ kind: z.literal('redirect'), url: z.string() }),
		z.object({ kind: z.literal('form-post'), url: z.string(), fields: z.record(z.string(), z.string()) }),
		/** PayPal JS SDK v6 on the page: the server-made PayPal order id. */
		z.object({ kind: z.literal('paypal-sdk'), paypalOrderId: z.string() }),
		/** The customer wallet paid the whole order: it is placed, with nothing to pay at a gateway. */
		z.object({ kind: z.literal('none') }),
	]),
});
export type CheckoutHandoff = z.infer<typeof CheckoutHandoff>;

/**
 * After the gateway: what the shop shows. `paid` → the order is placed. `pending` → "We're confirming
 * your payment" (the bank hasn't answered; the pieces stay held until the 15 minutes run out). `failed`
 * or `cancelled` → back to checkout with the approved popup when one applies (shop04 PayPal, shop05
 * INR card refused). `refunded` → the payment came after the hold ended and a piece had sold meanwhile
 * (OD1): refunded in full, the sold lines named for the cart popup (drawn in a brief before it is built).
 */
export const CheckoutPaymentOutcome = z.object({
	orderId: Id,
	orderNumber: z.string(),
	result: z.enum(['paid', 'pending', 'failed', 'cancelled', 'refunded']),
	popup: z.enum(['chooseCurrency', 'switchToRegionCurrency']).nullable(),
	/** The currency the popup lists first. */
	firstCurrency: z.string().length(3).nullable(),
	/** `refunded`: the cart lines whose pieces sold before the payment arrived. */
	soldOutLineIds: z.array(Id).default([]),
});
export type CheckoutPaymentOutcome = z.infer<typeof CheckoutPaymentOutcome>;

/** The shop's return page: `token` is PayPal's order id; a claim only, checked by a status enquiry. */
export const CheckoutConfirm = z.object({
	token: z
		.string()
		.regex(/^[A-Z0-9]{5,40}$/)
		.optional(),
	/** The shopper came back from the gateway's Cancel: the hold is let go at once (OD1). */
	cancelled: z.boolean().default(false),
});
export type CheckoutConfirm = z.infer<typeof CheckoutConfirm>;

/**
 * Delivery charges brief Q7 (approved 2026-11-30): the pay page offers the customer's wallet with the same step as
 * checkout (wallet brief W1–W3), priced against the payment request open now; null when the order has no wallet to use.
 */
export const PayPageWallet = z.object({ wallet: CheckoutWallet.nullable() });
export type PayPageWallet = z.infer<typeof PayPageWallet>;

/** Pay on the pay page with the wallet ticked: what the screen showed, checked again on the server (W5). */
export const PayPageWalletPay = z.object({
	expected: z.object({ amount: z.number().nonnegative(), walletTakes: z.number().nonnegative() }),
});
export type PayPageWalletPay = z.infer<typeof PayPageWalletPay>;

/** The wallet paid the request in full, or the gateway's new request for the rest opens now. */
export const PayPageWalletResult = z.discriminatedUnion('state', [
	z.object({ state: z.literal('paid') }),
	z.object({ state: z.literal('redirect'), url: z.string() }),
]);
export type PayPageWalletResult = z.infer<typeof PayPageWalletResult>;
