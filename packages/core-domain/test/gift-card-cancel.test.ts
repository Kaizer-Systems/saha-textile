import type { GiftCard } from '@saha-textile/contracts';
import { describe, expect, it } from 'vitest';

import {
	BUYER_REFUND_DAYS,
	buyerRefundAllowed,
	giftCardUndoneOnCancel,
	orderGiftCardsINR,
} from '../src/gift-cards/gift-card-rules';
import { orderMoney } from '../src/orders/order-money';

/**
 * A-74 (lead's decision, 23 Dec 2026): on cancelling an order, a bought gift card nobody has added or spent is undone
 * and refunded whatever its age; a card added or spent stays with its holder and is not refunded. The truth table of
 * the rule, then the money it leads to on the cancelled order by the one order money rule.
 */
type Card = Pick<
	GiftCard,
	| 'kind'
	| 'delivery'
	| 'recipientEmail'
	| 'sentAt'
	| 'heldBy'
	| 'blocked'
	| 'refundedAt'
	| 'createdAt'
	| 'orderId'
	| 'amountINR'
	| 'leftINR'
>;

const SOLD_AT = '2026-06-01T06:00:00.000Z';
const card = (over: Partial<Card> = {}): Card => ({
	kind: 'sold',
	delivery: 'send',
	recipientEmail: 'riya@example.com',
	sentAt: SOLD_AT,
	heldBy: null,
	blocked: null,
	refundedAt: null,
	createdAt: SOLD_AT,
	orderId: 'ord_1',
	amountINR: 1000,
	leftINR: 1000,
	...over,
});
const holder = { customerId: 'cus_9', name: 'Asha' };
const daysAfter = (days: number): Date => new Date(Date.parse(SOLD_AT) + days * 86_400_000);

describe('giftCardUndoneOnCancel', () => {
	const table: [string, Partial<Card>, boolean][] = [
		['sold, nobody has added it, all its money on it', {}, true],
		['someone has added it, nothing spent', { heldBy: holder }, false],
		['added and part spent', { heldBy: holder, leftINR: 400 }, false],
		['added and all spent', { heldBy: holder, leftINR: 0 }, false],
		['not added, yet part of its money has gone', { leftINR: 999.99 }, false],
		['already given back to its buyer', { refundedAt: '2026-06-02T06:00:00.000Z', leftINR: 0 }, false],
		['a promotional card (never sold)', { kind: 'promotional' }, false],
		['a card with no order', { orderId: null }, false],
		[
			'blocked by staff, nobody has added it',
			{ blocked: { at: '2026-06-03T06:00:00.000Z', by: null, reason: 'Asked' } },
			true,
		],
		['a card in paise, all of it left', { amountINR: 1499.5, leftINR: 1499.5 }, true],
	];
	it.each(table)('%s', (_name, over, undone) => {
		expect(giftCardUndoneOnCancel(card(over))).toBe(undone);
	});

	it('does not look at the card’s age, where the buyer’s own refund does', () => {
		const old = daysAfter(BUYER_REFUND_DAYS + 200);
		expect(buyerRefundAllowed(card(), old)).toBe(false);
		expect(giftCardUndoneOnCancel(card())).toBe(true);
		// Inside the buyer's days the two agree for a card nobody has added.
		expect(buyerRefundAllowed(card(), daysAfter(1))).toBe(true);
		// And a card someone has added is kept by both, however new.
		expect(buyerRefundAllowed(card({ heldBy: holder }), daysAfter(1))).toBe(false);
		expect(giftCardUndoneOnCancel(card({ heldBy: holder }))).toBe(false);
	});
});

describe('the cancelled order’s money after its gift cards are undone or kept', () => {
	/** A saree ₹3,000 and two cards (₹1,000 and ₹500), paid ₹4,500 in one payment; the order is cancelled. */
	const cancelled = (cards: { amountINR: number; refundedAt: string | null }[]) =>
		orderMoney({
			cancelled: true,
			lines: [{ lineTotalINR: 3000, quantity: 1 }],
			couponINR: 0,
			shippingINR: 0,
			giftCardsINR: orderGiftCardsINR(cards),
			payments: [{ id: 'pay_1', amountINR: 4500, state: 'received' }],
		});
	const undoneAt = '2026-12-23T06:00:00.000Z';

	it('both cards undone (nobody added either): everything goes back', () => {
		const money = cancelled([
			{ amountINR: 1000, refundedAt: undoneAt },
			{ amountINR: 500, refundedAt: undoneAt },
		]);
		expect(money.worthINR).toBe(0);
		expect(money.toRefundINR).toBe(4500);
	});

	it('one card kept (its holder added it): the order stays worth that card, the rest goes back', () => {
		const money = cancelled([
			{ amountINR: 1000, refundedAt: undoneAt },
			{ amountINR: 500, refundedAt: null },
		]);
		expect(money.worthINR).toBe(500);
		expect(money.toRefundINR).toBe(4000);
		expect(money.dueINR).toBe(0);
	});

	it('both cards kept: only the saree’s money goes back', () => {
		const money = cancelled([
			{ amountINR: 1000, refundedAt: null },
			{ amountINR: 500, refundedAt: null },
		]);
		expect(money.worthINR).toBe(1500);
		expect(money.toRefundINR).toBe(3000);
	});

	it('an old card nobody added, undone on the cancel: its money goes back with the rest (was kept before)', () => {
		const old = card({ amountINR: 500, leftINR: 500 });
		expect(buyerRefundAllowed(old, daysAfter(BUYER_REFUND_DAYS + 1))).toBe(false);
		const undone = giftCardUndoneOnCancel(old);
		const money = cancelled([
			{ amountINR: 1000, refundedAt: undoneAt },
			{ amountINR: 500, refundedAt: undone ? undoneAt : null },
		]);
		expect(money.toRefundINR).toBe(4500);
	});
});
