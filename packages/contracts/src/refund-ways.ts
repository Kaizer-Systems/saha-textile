import { z } from 'zod';

import { Id } from './common';
import { BuyerAskedWrite } from './wallet';

/**
 * Brief "Refunds, fees and draft entries" §1 (owner, 16 Dec 2026; R1–R4 approved 18 Dec): every payment goes back its
 * own way, for its own share only. One instruction per payment: an online payment through its gateway, a card machine
 * payment on that machine, UPI straight to our account as UPI from one of our bank accounts, cash in cash, a bank
 * transfer by bank transfer. Cash and bank transfer, being by hand, are the fallback on every rupee row; the buyer's shop
 * wallet only when the buyer asked (owner, 7 Dec 2026). Gift card, wallet and PayPal money never take an instruction:
 * they go back where the rules send them.
 */

/** Paid by hand from one of our cash or bank ledgers, with the UTR, receipt or note it went with. */
const ByHand = z.object({
	ledgerId: Id,
	reference: z.string().trim().min(4).max(60),
});

export const RefundWay = z.discriminatedUnion('how', [
	/** An online payment: a refund request to the gateway that took it, for this payment's share only. */
	z.object({ how: z.literal('gateway') }),
	/** R2: refunded on the card machine it was paid on, with the machine's refund reference (required). */
	z.object({ how: z.literal('card_machine'), reference: z.string().trim().min(4).max(60) }),
	/** UPI straight to our account: sent back by UPI from one of our bank accounts, with its UTR. */
	ByHand.extend({ how: z.literal('upi') }),
	/** By bank transfer from one of our bank (or cash) ledgers, with its UTR. */
	ByHand.extend({ how: z.literal('bank_transfer') }),
	/** In cash from one of our cash ledgers, with a receipt or note. */
	ByHand.extend({ how: z.literal('cash') }),
	/** The buyer's shop wallet, only because the buyer asked: how they asked and their words (R4). */
	z.object({ how: z.literal('wallet'), buyerAsked: BuyerAskedWrite.nullable().default(null) }),
]);
export type RefundWay = z.infer<typeof RefundWay>;
export type RefundWayHow = RefundWay['how'];

/** One payment's instruction. */
export const RefundPaymentWay = z.object({ paymentId: Id, way: RefundWay });
export type RefundPaymentWay = z.infer<typeof RefundPaymentWay>;

/** The instructions for one refund: one per payment, each payment named once. */
export const RefundPaymentWays = z
	.array(RefundPaymentWay)
	.min(1)
	.max(50)
	.refine((ways) => new Set(ways.map((w) => w.paymentId)).size === ways.length, 'refund_payment_named_twice');

/**
 * Start a return (the same table, 19 Dec 2026): what staff picked for each payment before any money moves. The ledger
 * and the reference are typed at the credit note's Refund now, which opens with these picks.
 */
export const RefundWayPlan = z.object({
	paymentId: Id,
	how: z.enum(['own', 'bank_transfer', 'cash', 'wallet']),
});
export type RefundWayPlan = z.infer<typeof RefundWayPlan>;
