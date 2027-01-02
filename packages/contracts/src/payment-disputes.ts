import { z } from 'zod';

import { EnteredINR, hasAtMostTwoDecimals, Id, IsoDateTime } from './common';
import { PaymentMethodName, PaymentPlaceWrite } from './payment-methods';
import { IsoDate } from './purchasing';

/**
 * Payment disputes and chargebacks (orders chat's three stages, 30 Nov 2026). A buyer disputes a payment with the gateway
 * (PayPal) or their bank (a chargeback); the gateway takes the money from our balance at once, often below zero, before
 * any investigation. Staff record that on the order (or confirm a draft a gateway notice or the scheduled check made),
 * and record the end: won (the money comes back) or lost (it becomes the customer's refund). Gateway-neutral.
 */
export const PaymentDisputeKind = z.enum(['dispute', 'chargeback']);
export type PaymentDisputeKind = z.infer<typeof PaymentDisputeKind>;

/** Who started the record: staff by hand, a gateway notice (webhook), or the scheduled check of the gateway's list. */
export const PaymentDisputeSource = z.enum(['staff', 'webhook', 'scheduled']);
export type PaymentDisputeSource = z.infer<typeof PaymentDisputeSource>;

/** `discarded`: a draft staff found to be no dispute of ours; it holds nothing and was never in the books. */
export const PaymentDisputeStatus = z.enum(['draft', 'open', 'won', 'lost', 'discarded']);
export type PaymentDisputeStatus = z.infer<typeof PaymentDisputeStatus>;

/** Where the gateway took the money from: its own balance (usual), or our bank. */
export const DisputeMoneyFrom = z.enum(['gateway_balance', 'bank']);
export type DisputeMoneyFrom = z.infer<typeof DisputeMoneyFrom>;

const Rupees = z.number().nonnegative();
/** B11-ED3T: rupees as the pop-ups type them, two decimals at most. */
const TypedRupees = EnteredINR;

export const PaymentDisputeClose = z.object({
	outcome: z.enum(['won', 'lost']),
	on: IsoDate,
	/** Won: the rupees the gateway gave back, and any fee it refunded with its GST. */
	backINR: Rupees.default(0),
	feeBackINR: Rupees.default(0),
	feeGstBackINR: Rupees.default(0),
	/** Lost: what the customer was owed, and where each part was settled. */
	owedINR: Rupees.default(0),
	walletINR: Rupees.default(0),
	advanceINR: Rupees.default(0),
	creditNoteINR: Rupees.default(0),
	creditNoteId: Id.nullable().default(null),
	receivableINR: Rupees.default(0),
	/** Rupees held less what came back or was owed: a loss when positive (Exchange gain or loss). */
	differenceINR: z.number().default(0),
	voucherId: Id,
	note: z.string().trim().max(500).default(''),
	at: IsoDateTime,
	by: Id.nullable().default(null),
});
export type PaymentDisputeClose = z.infer<typeof PaymentDisputeClose>;

/** W18: how the customer paid back, as Record payment takes it (wallet brief version 3, Q17 A). */
export const ChargebackRecoveryMethod = z.enum(['cash', 'upi', 'bankTransfer', 'card']);
export type ChargebackRecoveryMethod = z.infer<typeof ChargebackRecoveryMethod>;

export const ChargebackRecovery = z.object({
	amountINR: z.number().positive(),
	on: IsoDate,
	/** The ledger the money landed in. */
	ledgerId: Id,
	reference: z.string().trim().min(4).max(60),
	/**
	 * W18 (wallet brief version 3, Q17 A): the way it came back, the Settings › Payment methods row and instrument picked
	 * (a machine, a QR code, a bank account) with their names then, and the store it was taken at. Older payments back
	 * have none; one picked from the books' list has only the way "cash", when the ledger picked is cash.
	 */
	method: ChargebackRecoveryMethod.nullable().optional(),
	methodId: Id.nullable().optional(),
	instrumentId: Id.nullable().optional(),
	methodName: PaymentMethodName.nullable().optional(),
	instrumentName: z.string().max(200).nullable().optional(),
	placeLocationId: Id.nullable().optional(),
	placeName: z.string().max(120).nullable().optional(),
	/** Its receipt (RC series, as every payment received on an order; W17, W18 as drawn). Older ones: none. */
	receiptNumber: z.string().nullable().optional(),
	voucherId: Id,
	at: IsoDateTime,
	by: Id.nullable().default(null),
});
export type ChargebackRecovery = z.infer<typeof ChargebackRecovery>;

/** A write-off asks a reason; a super admin approves it (a second person, unless a super admin asks it themselves). */
export const ChargebackWriteOff = z.object({
	amountINR: z.number().positive(),
	reason: z.string().trim().min(10).max(500),
	requestedAt: IsoDateTime,
	requestedBy: Id.nullable(),
	approvedAt: IsoDateTime.nullable().default(null),
	approvedBy: Id.nullable().default(null),
	on: IsoDate.nullable().default(null),
	voucherId: Id.nullable().default(null),
});
export type ChargebackWriteOff = z.infer<typeof ChargebackWriteOff>;

/**
 * A case discarded by staff while it was a draft: who, when and why, with what the gateway had said of it then. The same
 * said again (a repeated notice, the hourly check) brings nothing back; something else said of it does (core
 * `caseAnswered`). Another number of the same chargeback, told for the same amount, is discarded with it, as a row of its
 * own. Copied value: the gateway's words are kept as it gave them, on purpose.
 */
export const PaymentDisputeDiscard = z.object({
	at: IsoDateTime,
	by: Id.nullable(),
	reason: z.string().trim().min(3).max(500),
	caseId: z.string().trim().min(3).max(64),
	kind: PaymentDisputeKind,
	currency: z.string().length(3),
	amount: z.number().positive(),
	gatewayReason: z.string().max(120),
});
export type PaymentDisputeDiscard = z.infer<typeof PaymentDisputeDiscard>;

export const PaymentDispute = z.object({
	id: Id,
	orderId: Id,
	orderNumber: z.string().min(1),
	paymentId: Id,
	gateway: z.string().min(1),
	/** The gateway's own case number (PayPal's dispute ID, or the reversed capture's); one record per gateway and case. */
	caseId: z.string().trim().min(3).max(64),
	/**
	 * Other case numbers the gateway named for the same payment while this case stood, or after it took the whole payment
	 * (a bank chargeback comes as a dispute and as a reversed payment): one payment has one open case (audit A-44). One
	 * of another amount is a dispute of another part: the payment's money in the wallet is held for it too, and it becomes
	 * the payment's next draft when this case closes (core `casesWaiting`).
	 * Copied value: kept as the gateway gave it, on purpose.
	 */
	otherCases: z
		.array(
			z.object({
				caseId: z.string().trim().min(3).max(64),
				kind: PaymentDisputeKind,
				source: PaymentDisputeSource,
				openedOn: IsoDate,
				currency: z.string().length(3),
				amount: z.number().positive(),
				gatewayReason: z.string().max(120).default(''),
			}),
		)
		.optional(),
	kind: PaymentDisputeKind,
	source: PaymentDisputeSource,
	status: PaymentDisputeStatus,
	/** The gateway's reason, as it gave it (e.g. MERCHANDISE_OR_SERVICE_NOT_RECEIVED). */
	gatewayReason: z.string().max(120).default(''),
	openedOn: IsoDate,
	/** What the buyer disputes, in the payment's currency. */
	currency: z.string().length(3),
	amount: z.number().positive(),
	/**
	 * The amount the gateway named, kept when the draft is for less: lost cases had taken part of the payment. Copied
	 * value: kept as the gateway gave it, on purpose.
	 */
	reportedAmount: z.number().positive().optional(),
	/** What staff discarded on this record, the latest last; a case that came back with news keeps it. */
	discards: z.array(PaymentDisputeDiscard).optional(),
	/** The rupees the gateway took (its own figures); null on a draft until staff confirm them. */
	heldINR: z.number().positive().nullable().default(null),
	feeINR: Rupees.default(0),
	feeGstINR: Rupees.default(0),
	gstInvoice: z.boolean().default(false),
	moneyFrom: DisputeMoneyFrom.default('gateway_balance'),
	bankLedgerId: Id.nullable().default(null),
	note: z.string().trim().max(500).default(''),
	/** The wallet balance held while the dispute is open (money from this payment that went to the wallet). */
	walletHeldINR: Rupees.default(0),
	openVoucherId: Id.nullable().default(null),
	close: PaymentDisputeClose.nullable().default(null),
	recoveries: z.array(ChargebackRecovery).default([]),
	writeOff: ChargebackWriteOff.nullable().default(null),
	locationId: Id,
	version: z.number().int().nonnegative().default(0),
	createdAt: IsoDateTime,
	createdBy: Id.nullable().default(null),
	confirmedAt: IsoDateTime.nullable().default(null),
	confirmedBy: Id.nullable().default(null),
	updatedAt: IsoDateTime,
});
export type PaymentDispute = z.infer<typeof PaymentDispute>;

const moneyRefine = <
	T extends { gstInvoice: boolean; feeGstINR: number; moneyFrom: string; bankLedgerId: string | null },
>(
	shape: z.ZodType<T>,
) =>
	shape
		.refine((w) => w.gstInvoice || w.feeGstINR === 0, { message: 'dispute_gst_needs_invoice', path: ['feeGstINR'] })
		.refine((w) => (w.moneyFrom === 'bank') === (w.bankLedgerId !== null), {
			message: 'dispute_bank_ledger',
			path: ['bankLedgerId'],
		});

/** Stage 1 by hand: the case and PayPal's own figures. */
export const PaymentDisputeOpenWrite = moneyRefine(
	z.object({
		/** NA-33: the online payment the buyer or their bank disputes; the order's PayPal payment when left out. */
		paymentId: Id.optional(),
		caseId: PaymentDispute.shape.caseId,
		kind: PaymentDisputeKind.default('dispute'),
		gatewayReason: z.string().trim().max(120).default(''),
		openedOn: IsoDate,
		amount: z.number().positive().refine(hasAtMostTwoDecimals, { message: 'two_decimals' }),
		heldINR: TypedRupees.positive(),
		feeINR: TypedRupees.default(0),
		feeGstINR: TypedRupees.default(0),
		gstInvoice: z.boolean().default(false),
		moneyFrom: DisputeMoneyFrom.default('gateway_balance'),
		bankLedgerId: Id.nullable().default(null),
		note: z.string().trim().max(500).default(''),
	}),
);
export type PaymentDisputeOpenWrite = z.infer<typeof PaymentDisputeOpenWrite>;

/** A draft (from a notice or the scheduled check) confirmed with the rupees the gateway took and its fee. */
export const PaymentDisputeConfirmWrite = moneyRefine(
	z.object({
		version: z.number().int().nonnegative(),
		heldINR: TypedRupees.positive(),
		feeINR: TypedRupees.default(0),
		feeGstINR: TypedRupees.default(0),
		gstInvoice: z.boolean().default(false),
		moneyFrom: DisputeMoneyFrom.default('gateway_balance'),
		bankLedgerId: Id.nullable().default(null),
		note: z.string().trim().max(500).default(''),
	}),
);
export type PaymentDisputeConfirmWrite = z.infer<typeof PaymentDisputeConfirmWrite>;

/** A draft that is no dispute of ours, discarded with why: kept in the order's History and the edit log. */
export const PaymentDisputeDiscardWrite = z.object({
	version: z.number().int().nonnegative(),
	reason: PaymentDisputeDiscard.shape.reason,
});
export type PaymentDisputeDiscardWrite = z.infer<typeof PaymentDisputeDiscardWrite>;

/** Stage 3: won (what came back) or lost (and, when the goods came back, the issued credit note it settles). */
export const PaymentDisputeCloseWrite = z.discriminatedUnion('outcome', [
	z.object({
		outcome: z.literal('won'),
		version: z.number().int().nonnegative(),
		on: IsoDate,
		backINR: TypedRupees.positive(),
		feeBackINR: TypedRupees.default(0),
		feeGstBackINR: TypedRupees.default(0),
		note: z.string().trim().max(500).default(''),
	}),
	z.object({
		outcome: z.literal('lost'),
		version: z.number().int().nonnegative(),
		on: IsoDate,
		creditNoteId: Id.nullable().default(null),
		note: z.string().trim().max(500).default(''),
	}),
]);
export type PaymentDisputeCloseWrite = z.infer<typeof PaymentDisputeCloseWrite>;

export const ChargebackRecoveryWrite = ChargebackRecovery.pick({
	amountINR: true,
	on: true,
	reference: true,
})
	.extend({
		amountINR: TypedRupees.positive(),
		/** A screen with no payment methods set up: the cash or bank ledger picked from the books' list. */
		ledgerId: Id.optional(),
		/** W18: the way it came back and, from Settings › Payment methods, the row and instrument picked there. */
		method: ChargebackRecoveryMethod.optional(),
		methodId: Id.nullable().optional(),
		instrumentId: Id.nullable().optional(),
		/** Where it was taken; the list it was picked from followed it. */
		placeLocationId: PaymentPlaceWrite,
		version: z.number().int().nonnegative(),
	})
	.refine((write) => !!write.method || !!write.ledgerId, {
		message: 'payment_dispute_needs_method',
		path: ['method'],
	});
export type ChargebackRecoveryWrite = z.infer<typeof ChargebackRecoveryWrite>;

export const ChargebackWriteOffWrite = z.object({
	version: z.number().int().nonnegative(),
	reason: ChargebackWriteOff.shape.reason,
});
export type ChargebackWriteOffWrite = z.infer<typeof ChargebackWriteOffWrite>;

/** A-46: an order let go of its dispute's hold, with why (kept in the order's History). */
export const DisputeHoldReleaseWrite = z.object({ reason: ChargebackWriteOff.shape.reason });
export type DisputeHoldReleaseWrite = z.infer<typeof DisputeHoldReleaseWrite>;

export const ChargebackWriteOffApprove = z.object({ version: z.number().int().nonnegative(), on: IsoDate });

/**
 * Wallet brief W16: what recording a lost dispute would settle, before it is saved: what the customer was owed, taken
 * in turn from the wallet hold, an advance, the credit note chosen, and the rest owed; and the gap to the rupees held.
 */
export const DisputeLostPreview = z.object({
	owedINR: Rupees,
	walletINR: Rupees,
	advanceINR: Rupees,
	creditNoteINR: Rupees,
	receivableINR: Rupees,
	differenceINR: z.number(),
});
export type DisputeLostPreview = z.infer<typeof DisputeLostPreview>;

/** Wallet brief W13–W17: an order's disputes, and whether the one looking may approve a write-off (a super admin). */
export const OrderDisputesView = z.object({
	disputes: z.array(PaymentDispute),
	canApproveWriteOff: z.boolean(),
});
export type OrderDisputesView = z.infer<typeof OrderDisputesView>;

export const DisputeLostPreviewQuery = z.object({ creditNoteId: Id.optional() });
export type DisputeLostPreviewQuery = z.infer<typeof DisputeLostPreviewQuery>;
export type ChargebackWriteOffApprove = z.infer<typeof ChargebackWriteOffApprove>;

/**
 * Wallet brief W19 (approved 30 Nov): what a customer or business account still owes after a lost dispute, as their
 * page's "Owed by the customer" card lists it: what was owed, paid back and left, and whether a write-off waits.
 */
export const CustomerOwedRow = z.object({
	disputeId: Id,
	caseId: z.string(),
	orderId: Id,
	orderNumber: z.string(),
	since: IsoDate,
	owedINR: z.number().nonnegative(),
	paidBackINR: z.number().nonnegative(),
	leftINR: z.number().positive(),
	status: z.enum(['owed', 'writeOffAsked']),
});
export type CustomerOwedRow = z.infer<typeof CustomerOwedRow>;
