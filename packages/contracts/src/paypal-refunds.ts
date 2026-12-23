import { z } from 'zod';

import { EnteredINR, hasAtMostTwoDecimals, Id, IsoDateTime } from './common';
import { IsoDate } from './purchasing';

/**
 * "Refunded in PayPal" (wallet brief W11, approved 29 Nov 2026; CA A2.5 (a)): the rare refund staff make inside PayPal
 * itself, recorded on the order afterwards for the books only. Nothing is sent to PayPal or to the customer. It settles
 * what the customer was owed on one document (a credit note, a refund voucher that went to the customer's wallet, or a
 * cancelled order's payment), books the rupees PayPal really took, PayPal's fee and its GST, and puts the difference to
 * Exchange gain or loss. The same record takes a dispute PayPal settled or a chargeback (Q4).
 */
export const PaypalRefundKind = z.enum(['refund', 'dispute', 'chargeback']);
export type PaypalRefundKind = z.infer<typeof PaypalRefundKind>;

/** The document whose money this settles. A cancellation is the cancelled order's PayPal payment still held. */
export const PaypalRefundAgainstType = z.enum(['creditNote', 'refundVoucher', 'cancellation']);
export type PaypalRefundAgainstType = z.infer<typeof PaypalRefundAgainstType>;

/** Where PayPal took the money: out of its own balance (an unsettled payout), or out of the linked bank. */
export const PaypalRefundTakenFrom = z.enum(['paypal_balance', 'bank']);
export type PaypalRefundTakenFrom = z.infer<typeof PaypalRefundTakenFrom>;

export const PaypalRefund = z.object({
	id: Id,
	orderId: Id,
	orderNumber: z.string().min(1),
	/** The order's PayPal payment. */
	paymentId: Id,
	kind: PaypalRefundKind,
	/** PayPal's own transaction ID for the refund (one record per ID). */
	transactionId: z.string().trim().min(6).max(40),
	date: IsoDate,
	/** What PayPal gave back, in the buyer's currency. */
	currency: z.string().length(3),
	amount: z.number().positive(),
	/** The rupees PayPal debited for it. */
	rupeesDebitedINR: z.number().positive(),
	/** PayPal's rate on this refund, rupees per unit, worked out from the two amounts (never our rate service's). */
	rate: z.number().positive(),
	feeINR: z.number().nonnegative().default(0),
	/** GST on the fee, claimed as input tax only when PayPal's tax invoice shows it charged to our GSTIN. */
	feeGstINR: z.number().nonnegative().default(0),
	gstInvoice: z.boolean().default(false),
	takenFrom: PaypalRefundTakenFrom,
	/** The bank ledger PayPal debited, when it took the money from the bank. */
	bankLedgerId: Id.nullable().default(null),
	reason: z.string().trim().min(3).max(300),
	against: z.object({ type: PaypalRefundAgainstType, id: Id, number: z.string().nullable() }),
	/** What the customer was owed on that document, in rupees. */
	owedINR: z.number().positive(),
	/** Rupees debited less what was owed: a loss when positive, a gain when negative (Exchange gain or loss). */
	differenceINR: z.number(),
	locationId: Id,
	voucherId: Id,
	createdAt: IsoDateTime,
	createdBy: Id.nullable().default(null),
});
export type PaypalRefund = z.infer<typeof PaypalRefund>;

export const PaypalRefundWrite = z
	.object({
		kind: PaypalRefundKind.default('refund'),
		transactionId: PaypalRefund.shape.transactionId,
		date: IsoDate,
		amount: z.number().positive().refine(hasAtMostTwoDecimals, { message: 'two_decimals' }),
		rupeesDebitedINR: EnteredINR.positive(),
		feeINR: EnteredINR.default(0),
		feeGstINR: EnteredINR.default(0),
		gstInvoice: z.boolean().default(false),
		takenFrom: PaypalRefundTakenFrom,
		bankLedgerId: Id.nullable().default(null),
		reason: PaypalRefund.shape.reason,
		/** The credit note or refund voucher it settles; a cancellation is the order itself (its id). */
		against: z.object({ type: PaypalRefundAgainstType, id: Id }),
	})
	.refine((w) => w.gstInvoice || w.feeGstINR === 0, {
		message: 'paypal_refund_gst_needs_invoice',
		path: ['feeGstINR'],
	})
	.refine((w) => (w.takenFrom === 'bank') === (w.bankLedgerId !== null), {
		message: 'paypal_refund_bank_ledger',
		path: ['bankLedgerId'],
	});
export type PaypalRefundWrite = z.infer<typeof PaypalRefundWrite>;
