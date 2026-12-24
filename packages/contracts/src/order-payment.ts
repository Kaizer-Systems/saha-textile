import { z } from 'zod';

import { EnteredINR, hasAtMostTwoDecimals, Id, IsoDateTime, PriceINR } from './common';
import { GiftCardDraw } from './gift-cards';
import { PaymentGateway } from './order';
import { PaymentMethodName, PaymentPlaceWrite } from './payment-methods';
import { IsoDate } from './purchasing';

/**
 * Payments on an order (brief ck01–ck08, pl01–pl05, pr01–pr03, oo01–oo08; owner 2026-11-20).
 *
 * - An order can take several payments, each its own record with its own reference.
 * - Payments typed by staff (UPI, bank transfer, cash on delivery) are in rupees at the order's ₹
 *   total without the PayPal markup (concern K3); the dialog opens with the amount due filled in.
 *   Less leaves the rest due; more leaves the order paid ahead.
 * - A gateway payment fills its reference from the gateway, locked. PayPal payments keep PayPal's
 *   own rate, fee and the rupees received from its payment record, for the books only.
 * - Payment requests are the gateway's own (CCAvenue Quick Invoice, PayPal Invoicing v2). Our link
 *   `sahatextile.com/pay/<token>` forwards to the current request, so our SMS and email can carry it
 *   (DLT whitelist) and it survives a replaced request. A request is never for more than is due.
 */

/**
 * `cash` and `card` are taken at a store's counter (accounts brief P2). `wallet` is the wallet's share of an order
 * (owner, 29 Nov 2026): a payment, never a discount, so the invoice keeps its full value.
 */
export const PaymentMethod = z.enum([
	'gateway',
	'upi',
	'bankTransfer',
	'cashOnDelivery',
	'onAccount',
	'setOff',
	'cash',
	'card',
	'wallet',
	// The gift card balance's share of an order (brief "Gift cards", 7 Dec 2026): a payment, drawn from dated lots.
	'giftCard',
	/**
	 * Money held on another order of the same buyer, used on this one (Order to Invoice brief, picture 4; owner, 21 Dec:
	 * "paid first from the money left on the first order", no refund voucher). It is the buyer's real money, so a later
	 * refund pays it out like any rupee payment (unlike `setOff`, which never came in).
	 */
	'heldMoney',
]);
export type PaymentMethod = z.infer<typeof PaymentMethod>;

/**
 * Payment methods staff type in by hand (each needs a reference the customer gave). Revision 9 adds a card machine's
 * payment (F4: the machine is picked, then the approval code).
 */
export const ManualPaymentMethod = z.enum(['upi', 'bankTransfer', 'cashOnDelivery', 'card']);
export type ManualPaymentMethod = z.infer<typeof ManualPaymentMethod>;

export const PaymentRecordState = z.enum(['received', 'pending', 'failed', 'refunded', 'partRefunded', 'void']);
export type PaymentRecordState = z.infer<typeof PaymentRecordState>;

/** A-31: the two ways a recorded receipt is taken back. */
export const RECEIPT_UNDO_WAYS = ['bounced', 'entered_wrongly'] as const;
export const ReceiptUndoWay = z.enum(RECEIPT_UNDO_WAYS);
export type ReceiptUndoWay = z.infer<typeof ReceiptUndoWay>;

/** A-31: the mark a payment keeps once it was bounced or found entered wrongly. */
export const PaymentVoided = z.object({
	why: ReceiptUndoWay,
	/** The day it stopped counting: the bank's return day, or the day the wrong entry was taken back. */
	on: IsoDate,
	reason: z.string(),
	at: IsoDateTime,
	by: Id.nullable(),
	/** The entry that turned the payment's own round; null when the payment never reached the books. */
	voucherId: Id.nullable(),
});
export type PaymentVoided = z.infer<typeof PaymentVoided>;

/**
 * A-31 "Cheque bounced": the money came in and failed. `returnedOn` is the bank's return day (never after today,
 * never before the receipt). When that month is shut the refusal offers the first open day, sent back as `bookOn`.
 * `charge`: the bank's charge passed on to the customer, only when the person adds it: the amount they type and the
 * ledger they pick; nothing about it is fixed in code.
 */
export const ReceiptBounced = z.object({
	returnedOn: IsoDate,
	reason: z.string().trim().min(3).max(300),
	bookOn: IsoDate.nullable().default(null),
	charge: z
		.object({ amountINR: EnteredINR.positive().max(1_000_000), ledgerId: Id })
		.nullable()
		.default(null),
});
export type ReceiptBounced = z.infer<typeof ReceiptBounced>;

/** A-31 "Receipt entered wrongly": the receipt never happened; all of it is taken back, dated `on` (left out: today). */
export const ReceiptEnteredWrongly = z.object({
	reason: z.string().trim().min(3).max(300),
	on: IsoDate.optional(),
});
export type ReceiptEnteredWrongly = z.infer<typeof ReceiptEnteredWrongly>;

/** A-31: what either action answers: how it now stands and the orders whose money was worked out again. */
export const ReceiptUndone = z.object({
	way: ReceiptUndoWay,
	on: IsoDate,
	/** The day its entry in the books is dated (the first open day when `on`'s month was shut). */
	bookedOn: IsoDate,
	voucherId: Id.nullable(),
	orderIds: z.array(Id),
});
export type ReceiptUndone = z.infer<typeof ReceiptUndone>;

/** PayPal's own figures for one captured payment (seller_receivable_breakdown). */
export const PayPalReceivable = z.object({
	grossAmount: z.number().nonnegative(),
	grossCurrency: z.string().length(3),
	paypalFee: z.number().nonnegative().nullable(),
	netAmount: z.number().nonnegative().nullable(),
	/** Rupees PayPal credits us, when it converts at payment. */
	receivableINR: z.number().nonnegative().nullable(),
	exchangeRate: z
		.object({
			sourceCurrency: z.string().length(3),
			targetCurrency: z.string().length(3),
			value: z.number().positive(),
		})
		.nullable(),
	/** `capture`: from the payment record; `report`: attached later from PayPal's transaction report. */
	source: z.enum(['capture', 'report']),
});
export type PayPalReceivable = z.infer<typeof PayPalReceivable>;

/**
 * Brief 26 revision 8 (R8-D2): what a gateway payment should bring into a payout, worked out when it succeeded: the
 * gateway's own record (PayPal) or the agreed charge for its way of paying, with GST on the charge, in paise.
 *
 * `netPaise` = the payment's rupees − `chargesPaise` − `gstPaise` + `exchangePaise`, always (core `expectedSettlement`).
 */
export const PaymentExpected = z.object({
	/** The gateway's fee. For PayPal its own fee figure, in rupees at the rate PayPal credited the payment at. */
	chargesPaise: z.number().int().nonnegative(),
	gstPaise: z.number().int().nonnegative(),
	netPaise: z.number().int(),
	/**
	 * A gateway that converts the money itself (PayPal): what its exchange rate brought above (+, a gain) or below (−, a
	 * loss) the payment's rupee value, apart from its fee. 0 for a rupee gateway. Absent on a record made before the
	 * fee and the exchange result were kept apart; release step 0075 works those out again from the capture figures the
	 * payment keeps.
	 */
	exchangePaise: z.number().int().optional(),
	source: z.enum(['gateway', 'agreed']),
});
export type PaymentExpected = z.infer<typeof PaymentExpected>;

/**
 * Money from abroad (locations and money brief §5, decision 7, approved 7 Dec 2026): a transfer from a buyer abroad,
 * typed from the bank's credit advice on Record payment's From abroad tab. That tab shows only while Settings ›
 * Shipping › Orders abroad is set to export; while export is off PayPal stays the only way money comes from abroad.
 * The payment keeps its usual record, receipt number and proof: `currency` and `amount` are the buyer's, `amountINR`
 * the invoice's rupee value it settles, `reference` the bank reference, `receivedOn` the FIRA date, and these the
 * bank's own figures.
 */
export const ForeignRemittance = z.object({
	currency: z.string().length(3),
	/** What the buyer sent, as on their bank's advice. */
	amountSent: z.number().positive(),
	/** Rupees per 1 unit, as on our bank's credit advice. */
	bankRate: z.number().positive(),
	/** Kept by the banks abroad, in the buyer's currency. */
	foreignCharges: z.number().nonnegative(),
	/** Our bank's charge in rupees, GST included (the GST on it is input tax). */
	ourChargesINR: z.number().nonnegative(),
	/** (amount sent − foreign charges) × rate − our charge: what reached the bank, as on its statement. */
	rupeesCreditedINR: z.number().positive(),
	/** The bank's inward remittance certificate (FIRA or FIRC): its number and date. */
	firaNumber: z.string().max(40),
	firaDate: IsoDate,
});
export type ForeignRemittance = z.infer<typeof ForeignRemittance>;

/** What Record payment › From abroad sends; the server works out the rupees credited itself. */
export const ForeignRemittanceWrite = z
	.object({
		currency: z
			.string()
			.trim()
			.toUpperCase()
			.regex(/^[A-Z]{3}$/, 'abroad_currency_unknown')
			.refine((code) => code !== 'INR', 'abroad_currency_rupees'),
		amountSent: z.number().positive().max(10_000_000).refine(hasAtMostTwoDecimals, { message: 'two_decimals' }),
		bankRate: z.number().positive().max(900),
		foreignCharges: z.number().nonnegative().refine(hasAtMostTwoDecimals, { message: 'two_decimals' }).default(0),
		ourChargesINR: EnteredINR.max(1_000_000).default(0),
		firaNumber: z.string().trim().min(1).max(40),
		firaDate: IsoDate,
	})
	.refine((write) => write.foreignCharges < write.amountSent, {
		message: 'abroad_charges_too_high',
		path: ['foreignCharges'],
	});
export type ForeignRemittanceWrite = z.infer<typeof ForeignRemittanceWrite>;

export const OrderPayment = z.object({
	id: Id,
	orderId: Id,
	method: PaymentMethod,
	state: PaymentRecordState,
	/** Rupees this payment counts for on the order. */
	amountINR: PriceINR,
	/**
	 * Given back so far on a payment still received (part refunds, and a kept PayPal charge), so the order's balance
	 * stops counting it. A Refunded payment counts in full; absent reads as nothing given back.
	 */
	refundedINR: PriceINR.optional(),
	/**
	 * What refund intents have claimed of this payment so far: every refund voucher on it from the moment it is saved
	 * "to send", and every credit note refund that goes back to it. The database keeps it and raises it only by a guarded
	 * update (claimed + this refund never above the amount paid), in the transaction that saves the refund's intent; a
	 * save of the payment never writes it. `refundedINR` above is the part of it whose money has gone.
	 */
	refundClaimedINR: PriceINR.optional(),
	/** The currency the money moved in, and the amount in it. */
	currency: z.string().length(3),
	amount: z.number().nonnegative(),
	/** UPI UTR, bank UTR, receipt number: typed by staff. Gateway payments: the gateway's id (locked). */
	reference: z.string().max(120).nullable(),
	gateway: z
		.object({
			id: PaymentGateway,
			attemptId: z.string(),
			reference: z.string().nullable(),
			requestId: Id.nullable().default(null),
		})
		.nullable()
		.default(null),
	paypal: PayPalReceivable.nullable().default(null),
	/** Revision 8 (R8-D2): a gateway payment's expected charges and net, for checking its payout (older ones: none). */
	expected: PaymentExpected.nullable().optional(),
	/** Cash on delivery: who collects (our staff now; a courier's COD service later). */
	collector: z.enum(['staff', 'courier']).nullable().default(null),
	/** od08: the person who collected the cash ("Raju (delivery staff)"). */
	collectedBy: z.string().max(120).nullable().default(null),
	receivedOn: IsoDate.nullable(),
	/** RC series number, once issued (receipt). */
	receiptNumber: z.string().nullable().default(null),
	/** The ledger the money landed in, fixed when it was taken (a counter's cash box, the UPI and card clearing). */
	ledgerId: Id.nullable().optional(),
	note: z.string().max(500).nullable().default(null),
	proofMediaId: Id.nullable().default(null),
	/**
	 * Brief 26 revision 9: the Settings › Payment methods row it was taken by, the instrument picked (a machine, a QR
	 * code, a courier, or a bank account for a transfer) and the method's printed name then. Older payments: none.
	 */
	methodId: Id.nullable().optional(),
	instrumentId: Id.nullable().optional(),
	methodName: PaymentMethodName.nullable().optional(),
	/** The instrument's name then ("Pine Labs › Plutus 2"), shown in the admin only, never printed. */
	instrumentName: z.string().max(200).nullable().optional(),
	/**
	 * Revision 11: the store it was taken at and its name then; null for "Not at a store". The day-end (K7) and the
	 * payments report (K9) group by it. Older payments: none.
	 */
	placeLocationId: Id.nullable().optional(),
	placeName: z.string().max(120).nullable().optional(),
	/** Money from abroad: the bank's figures for a transfer from a buyer abroad. Absent on every other payment. */
	abroad: ForeignRemittance.nullable().optional(),
	/**
	 * A-31 (owner, 23 Dec 2026): why a received payment no longer counts. `bounced`: the money came and failed (a
	 * cheque returned), on `on`, the bank's return day. `entered_wrongly`: the receipt never happened. Set once, by a
	 * guarded write that also puts the payment to `void`; the order money rule then stops counting it. Kept as issued.
	 */
	voided: PaymentVoided.optional(),
	/** A gift card payment: the lots it drew from, soonest expiry first. Absent on every other payment. */
	giftCardDraws: z.array(GiftCardDraw).optional(),
	/**
	 * A `heldMoney` payment: the order its money was held on. Kept as issued on purpose (the order number of its day).
	 * Absent on every other payment.
	 */
	from: z
		.object({ orderId: Id, orderNumber: z.string().min(1).max(40) })
		.nullable()
		.optional(),
	recordedBy: z.string().nullable(),
	recordedAt: IsoDateTime,
});
export type OrderPayment = z.infer<typeof OrderPayment>;

/** Record payment (manual methods, rupees only). */
export const ManualPaymentWrite = z.object({
	method: ManualPaymentMethod,
	amountINR: EnteredINR.positive().max(100_000_000),
	reference: z.string().trim().min(1).max(120),
	receivedOn: IsoDate,
	/** Bank transfer not yet arrived: recorded as pending, marked received from the order later. */
	received: z.boolean().default(true),
	note: z.string().trim().max(500).nullable().default(null),
	proofMediaId: Id.nullable().default(null),
	collector: z.enum(['staff', 'courier']).nullable().default(null),
	/** od08: who collected the cash, typed by staff. */
	collectedBy: z.string().trim().max(120).nullable().default(null),
	/** Brief 26 B9: more than the balance is taken only as an advance (kept for later on the order). */
	advance: z.boolean().optional(),
	/**
	 * A-21, A-22: the first open day the person accepted ("Book it on <day>?") when the day the money was received
	 * lies in a month shut for receipts. The receipt keeps its own day; only its entry in the books takes this one.
	 * Left out, a receipt in a shut month is refused with the day to offer.
	 */
	bookOn: IsoDate.nullable().optional(),
	/** Revision 9 (F4): the method row and the instrument picked; absent on screens not yet showing the list. */
	methodId: Id.nullable().optional(),
	instrumentId: Id.nullable().optional(),
	/** Revision 11 (K3): where it was taken; the list it was picked from followed it. */
	placeLocationId: PaymentPlaceWrite,
	/**
	 * Money from abroad (decision 7): a bank transfer from a buyer abroad, received, refused while export is off. Its
	 * `amountINR` is the amount due it settles, `reference` the bank reference and `receivedOn` the FIRA date.
	 */
	abroad: ForeignRemittanceWrite.nullable().optional(),
	revision: z.number().int().nonnegative(),
});
export type ManualPaymentWrite = z.infer<typeof ManualPaymentWrite>;

export const MarkPaymentReceivedWrite = z.object({
	reference: z.string().trim().min(1).max(120),
	receivedOn: IsoDate,
	/**
	 * A-21, A-22: the first open day the person accepted ("Book it on <day>?") when the day the money was received
	 * lies in a month shut for receipts. The receipt keeps its own day; only its entry in the books takes this one.
	 * Left out, a receipt in a shut month is refused with the day to offer.
	 */
	bookOn: IsoDate.nullable().optional(),
	revision: z.number().int().nonnegative(),
});
export type MarkPaymentReceivedWrite = z.infer<typeof MarkPaymentReceivedWrite>;

/* ---------------------------------------------------------------------------------------------- */
/* Shop payment attempts                                                                           */
/* ---------------------------------------------------------------------------------------------- */

/** Where an attempt stands, in the words of core `PaymentState`. */
export const PaymentAttemptState = z.enum([
	'pending',
	'authorized',
	'captured',
	'failed',
	'cancelled',
	'refunded',
	'review',
]);
export type PaymentAttemptState = z.infer<typeof PaymentAttemptState>;

/**
 * One press of Pay at the shop checkout (OD1: the pieces are held for 15 minutes from Pay). Each
 * attempt has its own id, sent to the gateway as its order id, so a retry never reuses one. The
 * gateway's answers reach it only through core `decidePaymentResult`: the browser's return is a
 * claim, the status enquiry is the proof. Amounts are whole minor units, as the gateway is sent them.
 */
export const PaymentAttempt = z.object({
	/** `ST2611482190-1`: the order number's text form and the attempt's count (CCAvenue: 30 letters and digits). */
	id: z.string().regex(/^[A-Za-z0-9-]{1,30}$/),
	orderId: Id,
	gateway: PaymentGateway,
	currency: z.string().length(3),
	amountMinor: z.number().int().positive(),
	amountINR: PriceINR,
	state: PaymentAttemptState,
	/** PayPal's order id (the status enquiry needs it); null for CCAvenue. */
	gatewayOrderId: z.string().nullable().default(null),
	/** The gateway's payment reference once it gave one (CCAvenue tracking id, PayPal capture id). */
	gatewayReference: z.string().nullable().default(null),
	/** How the browser goes to the gateway, kept so a double press answers with the same hand-off. */
	handoff: z
		.discriminatedUnion('kind', [
			z.object({ kind: z.literal('redirect'), url: z.string() }),
			z.object({ kind: z.literal('form-post'), url: z.string(), fields: z.record(z.string(), z.string()) }),
		])
		.nullable()
		.default(null),
	/** The gateway's reason for a failure, for staff and for choosing the shopper's popup. */
	failureReason: z.string().max(300).nullable().default(null),
	/** Why core sent it to an operator (amount or currency mismatch, a paid return with no record…). */
	reviewReason: z.string().nullable().default(null),
	/** A payment that came after the hold ended for a piece sold meanwhile: refunded in full (OD1). */
	refund: z
		.object({
			reference: z.string(),
			outcome: z.enum(['accepted', 'duplicate', 'refused', 'unknown']),
			soldOutLineIds: z.array(Id),
			at: IsoDateTime,
		})
		.nullable()
		.default(null),
	/** The status enquiry runs again at `nextCheckAt` while the attempt is pending (HDFC: returns can be 5–10 minutes late). */
	checks: z.number().int().nonnegative().default(0),
	nextCheckAt: IsoDateTime.nullable().default(null),
	lastCheckedAt: IsoDateTime.nullable().default(null),
	createdAt: IsoDateTime,
	updatedAt: IsoDateTime,
});
export type PaymentAttempt = z.infer<typeof PaymentAttempt>;

/* ---------------------------------------------------------------------------------------------- */
/* Payment requests                                                                               */
/* ---------------------------------------------------------------------------------------------- */

/**
 * `making`: saved here and asked of the gateway, whose answer is not kept yet; it becomes `active`, or ends as `failed`
 * (the gateway refused it, or holds none) or `cancelled` (the order no longer owes it).
 */
export const PaymentRequestStatus = z.enum(['making', 'active', 'paid', 'expired', 'cancelled', 'replaced', 'failed']);
export type PaymentRequestStatus = z.infer<typeof PaymentRequestStatus>;

export const PaymentRequestAttempt = z.object({
	at: IsoDateTime,
	/** What the gateway said, in our words. */
	state: z.enum(['pending', 'failed', 'captured', 'cancelled']),
	method: z.string().nullable().default(null),
	/** The bank's or gateway's reason, for staff only. */
	reason: z.string().max(300).nullable().default(null),
	gatewayReference: z.string().nullable().default(null),
});
export type PaymentRequestAttempt = z.infer<typeof PaymentRequestAttempt>;

export const PaymentRequestSend = z.object({
	channel: z.enum(['sms', 'email']),
	to: z.string(),
	at: IsoDateTime,
	by: z.string(),
});
export type PaymentRequestSend = z.infer<typeof PaymentRequestSend>;

export const PaymentRequest = z.object({
	id: Id,
	orderId: Id,
	/** `ST-48213-90761/Q1`. */
	number: z.string(),
	gateway: PaymentGateway,
	currency: z.string().length(3),
	/** In the request's currency (minor units avoided: two decimals at most). */
	amount: z.number().positive(),
	amountINR: PriceINR,
	/** The rate and markup a foreign request was priced at (each PayPal request at that day's rate, K10). */
	rateFromINR: z.number().positive(),
	markupPercent: z.number().nonnegative(),
	/** The gateway's own request id and link (payit.cc/…, paypal.com/invoice/…). */
	gatewayRequestId: z.string().nullable(),
	gatewayUrl: z.string().nullable(),
	/** Hash of the opaque token in our forwarding link. The token is never stored: the server works it out from `id`. */
	tokenHash: z.string(),
	/**
	 * Our forwarding link (sahatextile.com/pay/<token>), for copy and for our own messages. Never stored: the server
	 * works it out for an answer to the request's own staff or buyer, and it is blank in the stored record and when
	 * the link can no longer be built (it is then given a new token the first time the request is sent again).
	 */
	ourUrl: z.string().nullable().default(null),
	sentTo: z.object({ email: z.string().nullable(), mobile: z.string().nullable() }),
	expiresAt: IsoDateTime,
	status: PaymentRequestStatus,
	attempts: z.array(PaymentRequestAttempt).default([]),
	sends: z.array(PaymentRequestSend).default([]),
	replacedBy: Id.nullable().default(null),
	/**
	 * The link this request is the rest of, when the buyer's wallet pays part of one on the pay page. Written with the
	 * first save and never changed: only that wallet payment, in its own transaction, may put it in the link's place.
	 */
	restOf: Id.optional(),
	lastCheckedAt: IsoDateTime.nullable().default(null),
	/**
	 * When the round asks the gateway about this request next, once it is no longer active here or is still being made:
	 * the gateway's own link may have to be stopped, or may still be paid. Null when there is nothing left to ask.
	 */
	askAgainAt: IsoDateTime.nullable().default(null),
	/** A £/$ link that ran out unpaid: the gateway's own request was cancelled too, with no email to the buyer. */
	gatewayCancelled: z.boolean().optional(),
	createdBy: z.string(),
	createdAt: IsoDateTime,
});
export type PaymentRequest = z.infer<typeof PaymentRequest>;

/** Request online payment: never more than is due (oo07). */
export const PaymentRequestWrite = z.object({
	amountINR: EnteredINR.positive(),
	/** The currency picks the gateway: ₹ → the INR gateway, any other → PayPal. */
	currency: z.string().length(3),
	/** Rupee requests only; a £ or $ request lasts the store's `foreignLinkHours`, whatever is sent here. */
	validDays: z.number().int().min(1).max(30).optional(),
	revision: z.number().int().nonnegative(),
});
export type PaymentRequestWrite = z.infer<typeof PaymentRequestWrite>;

/** Ask the server what a request would be before it is sent (oo07, pl05). */
export const PaymentRequestPreviewQuery = z.object({
	currency: z.string().length(3).default('INR'),
	/** Defaults to the amount due now. */
	amountINR: z.coerce.number().positive().optional(),
});
export type PaymentRequestPreviewQuery = z.infer<typeof PaymentRequestPreviewQuery>;

/** Why a request can't be sent as asked; the popup names it and keeps Send off. */
export const PaymentRequestPreviewProblem = z.enum([
	'method_off',
	'nothing_due',
	'more_than_due',
	/** The whole-rupee rule: a part amount typed by staff is whole rupees (all that is due may be asked as it is). */
	'whole_rupees',
	'gateway_not_configured',
	'no_contact',
	'currency_unknown',
	/**
	 * The gateway can deliver its own request to nobody here (owner, 24 Dec 2026: a safeguard only where the gateway
	 * truly needs it): PayPal sends its invoice by email only; CCAvenue sends by email, or by SMS to an Indian mobile only.
	 */
	'needs_email',
	'needs_email_or_indian_mobile',
	/** Another request for the order is still being made at its gateway; it is settled within minutes. */
	'being_made',
]);
export type PaymentRequestPreviewProblem = z.infer<typeof PaymentRequestPreviewProblem>;

/** The request as it would go out now: gateway, today's rate with the markup, and who the gateway sends it to. */
export const PaymentRequestPreview = z.object({
	dueINR: z.number().nonnegative(),
	amountINR: z.number().nonnegative(),
	currency: z.string().length(3),
	gateway: PaymentGateway,
	/** In the request's currency at today's rate (with the PayPal markup for a foreign currency). */
	amount: z.number().nonnegative(),
	rateFromINR: z.number().positive().nullable(),
	markupPercent: z.number().nonnegative(),
	sendTo: z.object({ email: z.string().nullable(), mobile: z.string().nullable() }),
	/** Whether our own SMS can go to the billing mobile: any country (owner, 24 Dec 2026, replacing pr01's India only). */
	smsReachable: z.boolean(),
	/** Whether the gateway itself texts its request to the mobile too (CCAvenue: an Indian mobile only; PayPal: never). */
	gatewaySms: z.boolean().default(false),
	validDays: z.number().int().min(1).max(30),
	/** £ and $ requests: the hours their one price holds (shown, not asked). */
	foreignLinkHours: z.number().int().min(1).max(72).default(24),
	/** The currencies a request can be in: ₹ through the INR gateway, the rest through PayPal. */
	currencies: z.array(
		z.object({
			code: z.string().length(3),
			symbol: z.string(),
			gateway: PaymentGateway,
			/** False while that gateway isn't set up on this server. */
			ready: z.boolean(),
		}),
	),
	problem: PaymentRequestPreviewProblem.nullable(),
});
export type PaymentRequestPreview = z.infer<typeof PaymentRequestPreview>;

/** What a status check found (pl02, pl03). */
export const PaymentRequestCheck = z.object({
	request: PaymentRequest,
	/** True when this check recorded the payment on the order. */
	recorded: z.boolean(),
	payment: OrderPayment.nullable(),
});
export type PaymentRequestCheck = z.infer<typeof PaymentRequestCheck>;

/** The exact message before Send as SMS / Send as email (pr01, pr02). */
export const PaymentRequestMessagePreview = z.object({
	channel: z.enum(['sms', 'email']),
	to: z.string().nullable(),
	/**
	 * Why the button is off: no address on file (a number that cannot take an SMS counts as none), or the channel switched
	 * off. `not_indian_mobile` is no longer given since our SMS goes to any country (owner, 24 Dec 2026); it waits on the
	 * end-of-project clean-up list.
	 */
	unavailable: z.enum(['not_indian_mobile', 'no_mobile', 'no_email', 'sms_off', 'email_off']).nullable(),
	text: z.string(),
});
export type PaymentRequestMessagePreview = z.infer<typeof PaymentRequestMessagePreview>;

export const PaymentRequestSendWrite = z.object({ channel: z.enum(['sms', 'email']) });
export type PaymentRequestSendWrite = z.infer<typeof PaymentRequestSendWrite>;

/** What the shop's pay page shows for a link (shop10, shop11). */
export const PayPageView = z.discriminatedUnion('state', [
	z.object({
		state: z.literal('payable'),
		orderNumber: z.string(),
		currency: z.string().length(3),
		amount: z.number().positive(),
		items: z.array(z.object({ title: z.string(), quantity: z.number().int(), imageUrl: z.string().nullable() })),
		deliveryCity: z.string().nullable(),
		deliveryCountry: z.string().nullable(),
		expiresAt: IsoDateTime,
		/**
		 * A £/$ link's life in whole hours, sent to end (owner, 1 Dec: 24); null for rupees. The shop says "for 24 hours"
		 * only for a link made under that rule (72 hours or less), so older 7-day links keep their words.
		 */
		lifeHours: z.number().int().positive().nullable().optional(),
		/** The gateway's own request page; the pay page starts it only when Pay is pressed. */
		payUrl: z.string().url(),
	}),
	z.object({ state: z.literal('paid'), orderNumber: z.string() }),
	/** Expired, cancelled or replaced without a newer request: nothing is charged. */
	z.object({
		state: z.literal('expired'),
		orderNumber: z.string(),
		/** From the store's contact settings, for the Call us / Email us anchors. */
		contactPhone: z.string().nullable(),
		contactEmail: z.string().nullable(),
	}),
]);
export type PayPageView = z.infer<typeof PayPageView>;

/* ---------------------------------------------------------------------------------------------- */
/* Shipments                                                                                       */
/* ---------------------------------------------------------------------------------------------- */

export const ProofOfDelivery = z.object({
	source: z.enum(['staff', 'courier']),
	reference: z.string().max(120).nullable().default(null),
	receivedBy: z.string().max(120).nullable().default(null),
	url: z.string().url().nullable().default(null),
	note: z.string().max(500).nullable().default(null),
});
export type ProofOfDelivery = z.infer<typeof ProofOfDelivery>;

/**
 * A parcel's own status (OD11): the order keeps one status as a whole beside it. A parcel ends `delivered` (with the
 * buyer), `returned` (it came back to us undelivered) or `lost` (the courier lost it, or damaged it on the way); the
 * order's status is worked out from its parcels (`orderStatusFromParcels`).
 */
export const ShipmentStatus = z.enum(['shipped', 'out_for_delivery', 'delivered', 'returned', 'lost']);
export type ShipmentStatus = z.infer<typeof ShipmentStatus>;

/**
 * A parcel set back to "on the way" after it was marked delivered, come back or lost by mistake (a courier's wrong
 * scan, a wrong press). Kept on the parcel for good: what it was marked as, by whom, why, and the delivery day and
 * proof it carried.
 */
export const ParcelCorrection = z.object({
	at: IsoDateTime,
	by: z.string().nullable(),
	from: ShipmentStatus,
	reason: z.string(),
	deliveredOn: IsoDate.nullable().default(null),
	endedOn: IsoDate.nullable().default(null),
	pod: ProofOfDelivery.nullable().default(null),
});
export type ParcelCorrection = z.infer<typeof ParcelCorrection>;

/** OD11: how many of one line's pieces a parcel holds. */
export const ParcelPiece = z.object({ lineId: Id, quantity: z.number().int().positive() });
export type ParcelPiece = z.infer<typeof ParcelPiece>;

/**
 * Export details on a parcel (locations and money brief §6, decision 7): the shipping bill (the courier's bill for a
 * courier export) and the port it left India from, typed at Shipped once customs has it. Asked only while Settings ›
 * Shipping › Orders abroad is set to export, for a parcel going abroad; GSTR-1 table 6A reports them with the invoice.
 */
export const ShipmentExport = z.object({
	shippingBillNumber: z.string().trim().min(1).max(20),
	shippingBillDate: IsoDate,
	/** The customs port code, six letters and digits (INCCU4 is Kolkata air cargo). */
	portCode: z
		.string()
		.trim()
		.toUpperCase()
		.regex(/^[A-Z0-9]{6}$/, 'export_port_code_shape'),
});
export type ShipmentExport = z.infer<typeof ShipmentExport>;

/**
 * One row of a parcel's delivery challan (Order to Invoice brief, picture 23): this parcel's share of one invoice line,
 * split by pieces from the invoice's own figures to the paisa. `delivery` is the invoice's delivery charge, which goes
 * with its first parcel.
 */
export const ParcelChallanRow = z.object({
	kind: z.enum(['goods', 'delivery']).default('goods'),
	/** The order line; '' for the delivery charge. */
	lineId: z.string(),
	sku: z.string(),
	title: z.string(),
	hsn: z.string(),
	quantity: z.number().nonnegative(),
	unit: z.enum(['PCS', 'MTR']).default('PCS'),
	ratePercent: z.number().nonnegative(),
	taxableINR: z.number().nonnegative(),
	cgstINR: z.number().nonnegative(),
	sgstINR: z.number().nonnegative(),
	igstINR: z.number().nonnegative(),
	totalINR: z.number().nonnegative(),
});
export type ParcelChallanRow = z.infer<typeof ParcelChallanRow>;

/**
 * A delivery challan (Rule 55) travelling with one parcel of a tax invoice whose pieces leave in several parcels
 * (Order to Invoice brief, pictures 17 and 23, approved 2026-12-22). Issued in the parcel's own transaction from the
 * `deliveryChallan` series of the invoice's GSTIN; everything on it is kept as issued on purpose (the invoice, its
 * parcel count, courier, address and share as they were the day the parcel left).
 */
export const ParcelChallan = z.object({
	id: Id,
	/** `DC/26-27/000001`. */
	number: z.string().min(1),
	/** The day the parcel left (India). */
	date: IsoDate,
	invoiceId: Id,
	invoiceNumber: z.string(),
	invoiceDate: IsoDate,
	/** The place the parcel left from: its name, address and GSTIN head the print. */
	locationId: Id,
	gstRegistrationId: Id,
	/** "parcel 1 of 2": this parcel's place among the invoice's parcels, and how many there were known to be. */
	parcelNo: z.number().int().positive(),
	parcelsOf: z.number().int().positive(),
	courierName: z.string(),
	trackingNumber: z.string(),
	/** The consignee: the buyer's delivery address. */
	sentTo: z.array(z.string()),
	interState: z.boolean(),
	billOfSupply: z.boolean().default(false),
	rows: z.array(ParcelChallanRow).min(1),
	taxableINR: z.number().nonnegative(),
	cgstINR: z.number().nonnegative(),
	sgstINR: z.number().nonnegative(),
	igstINR: z.number().nonnegative(),
	/** This parcel's share of the invoice, before its round off. */
	totalINR: z.number().nonnegative(),
});
export type ParcelChallan = z.infer<typeof ParcelChallan>;

export const Shipment = z.object({
	id: Id,
	orderId: Id,
	/** `ST-48213-90761/P1`. */
	number: z.string(),
	/** The lines with pieces in this parcel. */
	lineIds: z.array(Id),
	/** OD11: how many of each line's pieces; empty on parcels saved before it, which hold their lines whole. */
	pieces: z.array(ParcelPiece).default([]),
	/** `manual`: courier details typed in; `provider`: a connected courier (none connected yet). */
	mode: z.enum(['manual', 'provider']),
	provider: z.string().nullable().default(null),
	courierName: z.string(),
	trackingNumber: z.string(),
	trackingUrl: z.string().url().nullable().default(null),
	shippedOn: IsoDate,
	deliveredOn: IsoDate.nullable().default(null),
	pod: ProofOfDelivery.nullable().default(null),
	events: z.array(z.object({ at: IsoDateTime, status: z.string(), note: z.string().nullable() })).default([]),
	/** Null on parcels saved before OD11: they read Delivered once they have a delivery day, Shipped before. */
	status: ShipmentStatus.nullable().default(null),
	/** The day (India) a parcel was marked come back or lost; null on every other parcel. */
	endedOn: IsoDate.nullable().default(null),
	/** Each time the parcel was set back to "on the way", oldest first; empty on a parcel never corrected. */
	corrections: z.array(ParcelCorrection).default([]),
	/** OD11: the extra delivery charge staff added when splitting the order into this parcel (₹0 when none). */
	extraDeliveryINR: z.number().nonnegative().default(0),
	/**
	 * Q1 (developer, 30 Nov): the document that billed `extraDeliveryINR`: the tax invoice of the parcel sent separately,
	 * or a debit note against the invoice that already billed its pieces (s.34(3)); null until a later parcel leaves.
	 */
	extraBilledBy: z
		.object({
			kind: z.enum(['taxInvoice', 'debitNote']),
			id: z.string(),
			/**
			 * Order to Invoice brief, picture 17: the document's number and, for a debit note (the supplementary invoice),
			 * the tax invoice it is for; absent on parcels billed before. Kept as issued on purpose: a number never changes.
			 */
			number: z.string().nullable().optional(),
			invoiceNumber: z.string().nullable().optional(),
		})
		.nullable()
		.default(null),
	/** Export details (decision 7): only on a parcel sent abroad while export is on; absent on every other one. */
	export: ShipmentExport.nullable().optional(),
	/**
	 * Order to Invoice brief, picture 17: the delivery challans this parcel travels with, one for each invoice whose
	 * pieces leave in several parcels; empty when it carries whole invoices (and on parcels saved before).
	 */
	challans: z.array(ParcelChallan).default([]),
	createdBy: z.string().nullable(),
	createdAt: IsoDateTime,
});
export type Shipment = z.infer<typeof Shipment>;
