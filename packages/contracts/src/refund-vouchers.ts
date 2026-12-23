import { z } from 'zod';

import { Id, IsoDateTime } from './common';
import { StatusChangeWrite } from './order-admin';
import { ParcelPiece } from './order-payment';
import { GiftCardRefundLot } from './gift-cards';
import { IsoDate } from './purchasing';
import { RefundPaymentWays } from './refund-ways';
import { BuyerAsked, BuyerAskedWrite } from './wallet';

/**
 * Refund vouchers (accounts brief C, Rule 51): money given back before anything was invoiced. Made with the
 * refund, never by hand; never edited, deleted or cancelled once the money has gone back. A refund the gateway
 * refused is tried again or paid by bank transfer.
 */
export const RefundVoucherReason = z.enum([
	'order_cancelled',
	'line_cancelled',
	'sold_out_before_payment',
	'paid_after_cancel',
	// A bought gift card given back to its buyer within 7 days, nobody having added it (gift cards decision 3).
	'gift_card_refunded',
	// Order to Invoice brief: money held for pieces a stock-out note left out, given back the way the buyer chose.
	'pieces_left_out',
]);
export type RefundVoucherReason = z.infer<typeof RefundVoucherReason>;

/**
 * `wallet`: a PayPal payment, or the wallet's own share of an order, goes back to the customer's wallet (owner, 29 Nov);
 * a rupee payment only when the buyer asked (owner, 7 Dec 2026), with the request kept in `buyerAsked`.
 */
/** `set_off` (wallet brief W24): the money stays on the business account and settles its unpaid tax invoices. */
/** `gift_card` (brief "Gift cards", 7 Dec 2026): a gift card payment's share comes back to the gift card balance as a lot. */
/**
 * `card_machine`, `upi`, `cash` (brief "Refunds, fees and draft entries" §1, 19 Dec 2026): a card machine payment refunded
 * on its machine (against that machine's clearing, with the machine's refund reference), UPI sent back from one of our
 * bank accounts with its UTR, cash from a cash ledger with a receipt or note.
 */
export const RefundVoucherHow = z.enum([
	'gateway',
	'bank_transfer',
	'wallet',
	'set_off',
	'gift_card',
	'card_machine',
	'upi',
	'cash',
]);
export type RefundVoucherHow = z.infer<typeof RefundVoucherHow>;

/**
 * `kept`: set off against the buyer's unpaid invoices (W24), nothing paid out or printed as paid.
 *
 * `to_send` (audit verdict, 23 Dec 2026: RR-01, RR-02, A-76): the refund's intent, saved with the order's change and the
 * payment's cap before anything is asked of a gateway or posted. From there it is sent: `refunded` (or `kept`) once the
 * money has gone, `failed` when the gateway answered that it made no refund, `waiting_for_gateway` when the gateway was
 * asked and gave no answer. A voucher that stopped anywhere short of `refunded` is resumed from its own row; a second
 * voucher is never made for the same refund.
 */
export const RefundVoucherStatus = z.enum(['to_send', 'refunded', 'waiting_for_gateway', 'failed', 'kept']);
export type RefundVoucherStatus = z.infer<typeof RefundVoucherStatus>;

export const RefundVoucher = z.object({
	id: Id,
	/** RF/26-27/000003. */
	number: z.string().min(1),
	/**
	 * The GST registration whose Refund voucher series counted `number` (numbering review, 23 Dec 2026, N4; s.31(3)(e),
	 * rule 51): the receipt voucher's own, else the registration of the order's place; null for a company with none.
	 * Copied value: kept as issued on purpose. One number per registration is a unique key. Absent on a voucher issued
	 * before, until release step 0049 writes it.
	 */
	gstRegistrationId: Id.nullable().optional(),
	/** The refund's date. */
	date: IsoDate,
	orderId: Id,
	orderNumber: z.string(),
	paymentId: Id,
	/**
	 * The refund event this voucher belongs to: this cancel, this press of Cancel pieces, this held-money give-back, this
	 * gift card given back, this automatic refund. One voucher per payment and event (a unique key in the database), so a
	 * double press, a retry or a second API copy never makes a second one. Vouchers made before 23 Dec 2026 got
	 * `legacy:<id>` from the release step.
	 */
	eventKey: z.string().min(1).max(200).optional(),
	receiptNumber: z.string().nullable(),
	receiptDate: IsoDate.nullable(),
	payee: z.string(),
	amountINR: z.number().nonnegative(),
	/** The money as it moved (a PayPal payment is refunded in its own currency). */
	currency: z.string().length(3),
	amount: z.number().nonnegative(),
	how: RefundVoucherHow,
	/**
	 * Gateway: our own refund reference (a retry never refunds twice). Bank transfer and UPI: the UTR typed in. Cash: the
	 * receipt or note typed in. Card machine: the machine's refund reference.
	 */
	reference: z.string(),
	reason: RefundVoucherReason,
	status: RefundVoucherStatus,
	/** The gateway's words when it refused; never shown to customers. */
	refusal: z.string().nullable().default(null),
	/**
	 * A gateway refund paid by bank transfer instead keeps the reference the gateway was asked with, so a payout file's
	 * refund row can still be traced to it. Kept as issued on purpose. Absent on every other voucher.
	 */
	gatewayReference: z.string().nullable().optional(),
	/** When the gateway was last asked about this refund (sent, or its refund list read). */
	askedAt: IsoDateTime.nullable().optional(),
	/**
	 * Why our own step stopped the last time this voucher was sent (the books refused the entry, the wallet could not take
	 * it), as the server's refusal code; cleared when it goes through. Never the gateway's words: those are `refusal`.
	 */
	stoppedWhy: z.string().max(300).nullable().optional(),
	/** The cash or bank ledger a bank transfer, UPI or cash refund was paid from; a card machine refund's clearing. */
	ledgerId: Id.nullable().default(null),
	/** Rupees kept as "PayPal charges" on a cancelled PayPal order (6%, a setting); the rest went to the wallet. */
	chargeINR: z.number().nonnegative().default(0),
	/**
	 * Owner, 30 Nov (CA A2.10): the PayPal mark-up given back on top of `amountINR` when the shop or the courier is at
	 * fault; the wallet gets both. 0 when the buyer chose to cancel (the mark-up is kept by refunding the rupee value).
	 */
	markupINR: z.number().nonnegative().default(0),
	/**
	 * Owner, 7 Dec 2026: a rupee payment paid to the wallet because the buyer asked, with how they asked and their words
	 * as staff recorded them. Null for every other refund (PayPal money goes to the wallet without asking).
	 */
	buyerAsked: BuyerAsked.nullable().default(null),
	/** A gift card payment's refund: the lots it came back as, each with its date and why. */
	giftCardLots: z.array(GiftCardRefundLot).optional(),
	locationId: Id,
	voucherId: Id.nullable().default(null),
	createdAt: IsoDateTime,
	createdBy: Id.nullable().default(null),
	updatedAt: IsoDateTime,
});
export type RefundVoucher = z.infer<typeof RefundVoucher>;

/**
 * What may be done to a voucher now, worked out by the server from its way and status (core-domain
 * `refundVoucherActions`): `send` a voucher still to send, `ask_gateway` again with the same reference, `pay_by_bank`
 * once the gateway has answered that it made no refund. The screens offer exactly these and nothing else.
 */
export const RefundVoucherAction = z.enum(['send', 'ask_gateway', 'pay_by_bank']);
export type RefundVoucherAction = z.infer<typeof RefundVoucherAction>;

/** A refund voucher as its page reads it: the voucher, and what may be done to it now. Never stored. */
export const RefundVoucherView = RefundVoucher.extend({ actions: z.array(RefundVoucherAction).default([]) });
export type RefundVoucherView = z.infer<typeof RefundVoucherView>;

/** Paid by bank transfer instead (C1 second choice, or a failed gateway refund): from which ledger, with its UTR. */
export const RefundByHand = z.object({
	ledgerId: Id,
	reference: z.string().trim().min(4).max(60),
});
export type RefundByHand = z.infer<typeof RefundByHand>;

/**
 * How a rupee payment goes back. A PayPal payment (and the wallet's own share) always goes to the customer's wallet, whatever
 * is chosen here; `wallet` may be sent for an order paid only that way. A rupee payment goes to the wallet only with
 * `buyerAsked` (owner, 7 Dec 2026); without it the server refuses `refund_wallet_needs_buyer_request`.
 *
 * A gift card payment always comes back to the cards it was paid from (brief "Gift cards" A3, 7 Dec 2026). `gift_card` is
 * sent when no rupee money is left to choose a way for: all of it gift card money, with any wallet share. The server
 * refuses `gift_card` while some rupee money needs a way (`refund_gift_card_rest_needs_a_way`), and any other way when
 * there is none (`refund_gift_card_goes_back_to_card`).
 */
/**
 * `each` (brief "Refunds, fees and draft entries" §1, 19 Dec 2026): one instruction per payment, each going back its own
 * way for its own share (`RefundWay`), so an order paid online and by hand refunds both. Every rupee payment that gets
 * money back needs its instruction (`refund_payment_way_missing`); gift card, wallet and PayPal money ignore theirs.
 */
const RefundPayout = z.discriminatedUnion('how', [
	z.object({ how: z.literal('gateway') }),
	RefundByHand.extend({ how: z.literal('bank_transfer') }),
	z.object({ how: z.literal('wallet'), buyerAsked: BuyerAskedWrite.nullable().default(null) }),
	z.object({ how: z.literal('gift_card') }),
	z.object({ how: z.literal('each'), payments: RefundPaymentWays }),
]);

export const RefundHowWrite = z.discriminatedUnion('how', [
	...RefundPayout.options,
	/**
	 * W24: set off against the business account's unpaid tax invoices, oldest first. `rest` is how anything over what
	 * they owe goes back, the usual way; refused as `set_off_rest_needed` when it is needed and missing.
	 */
	z.object({ how: z.literal('set_off'), rest: RefundPayout.nullable().default(null) }),
]);
export type RefundHowWrite = z.infer<typeof RefundHowWrite>;

/** Wallet brief W24 (approved 30 Nov): one unpaid tax invoice a refund could be set off against. */
export const SetOffRow = z.object({
	orderId: Id,
	orderNumber: z.string(),
	invoiceNumber: z.string(),
	invoiceDate: z.string(),
	dueOn: z.string().nullable(),
	dueINR: z.number().positive(),
});
export type SetOffRow = z.infer<typeof SetOffRow>;

/**
 * W24: what a refund could be set off against: the business account's unpaid tax invoices, oldest first, and whether
 * set-off may be chosen. `blocked` says why not: the money came through PayPal and Settings › Features keeps PayPal
 * set-off off until the CA answers A2.9.
 */
export const SetOffView = z.object({
	buyerName: z.string(),
	rows: z.array(SetOffRow),
	owedINR: z.number().nonnegative(),
	paypal: z.boolean(),
	blocked: z.enum(['paypal_set_off_off']).nullable(),
});
export type SetOffView = z.infer<typeof SetOffView>;

/** C1 "Cancel and refund": the existing cancel step's fields, and how the money goes back. */
export const CancelAndRefundWrite = z.object({
	/** The status the pop-up was opened on: refused as `order_status_changed` once the order has moved on. */
	from: StatusChangeWrite.shape.from,
	comment: StatusChangeWrite.shape.comment,
	cancel: StatusChangeWrite.shape.cancel.unwrap().unwrap(),
	revision: z.number().int().nonnegative(),
	refund: RefundHowWrite,
});
export type CancelAndRefundWrite = z.infer<typeof CancelAndRefundWrite>;

/**
 * OD11 Q2 (brief approved 28 Nov): once a parcel has left, pieces still waiting for one can be cancelled. They go back
 * on sale; the money paid for them comes back with a refund voucher, or, for pieces already on a tax invoice, a credit
 * note draft. The cancel reason and how the money goes back are the Cancel and refund fields.
 */
export const WaitingPiecesCancelWrite = CancelAndRefundWrite.omit({ from: true }).extend({
	pieces: z.array(ParcelPiece).min(1),
});
export type WaitingPiecesCancelWrite = z.infer<typeof WaitingPiecesCancelWrite>;

/**
 * Order to Invoice brief (picture 3's Held card): money held for left-out pieces goes back the way the buyer chose:
 * how they paid, their wallet, or bank transfer; shared across the order's payments as Cancel and refund shares it.
 */
export const MoneyLeftRefundWrite = z.object({
	revision: z.number().int().nonnegative(),
	refund: RefundPayout,
});
export type MoneyLeftRefundWrite = z.infer<typeof MoneyLeftRefundWrite>;

/** What cancelling waiting pieces gave back: the vouchers made, and the credit note drafted for invoiced pieces. */
export const WaitingPiecesCancelResult = z.object({
	vouchers: z.array(RefundVoucherView),
	/** The first credit note drafted (kept for older screens); `creditNoteIds` lists one per invoice. */
	creditNoteId: Id.nullable(),
	creditNoteIds: z.array(Id).default([]),
});
export type WaitingPiecesCancelResult = z.infer<typeof WaitingPiecesCancelResult>;
