import type { GiftCard, Order } from '@saha-textile/contracts';
import { CouponUsedUpError } from '@saha-textile/core-domain';
import { describe, expect, it, vi } from 'vitest';

import { giftCardHarness, giftOrder, orderCard } from './gift-card-store';
import { harness, makeOrder } from './shop-payments-harness';

/**
 * MC-11 and MC-12 (owner, 12 Dec 2026) with the stores in memory: one issuer per order, a line's card made once, and
 * the after-placing steps run by the one settler that marks the order. The races themselves run on the replica set
 * (placed-once-replica-set.test.ts).
 */

const NOW = new Date('2026-12-07T05:00:00.000Z');

/** A card already made for the order's line by another issuer, written straight to the store. */
async function madeElsewhere(made: ReturnType<typeof giftCardHarness>): Promise<GiftCard> {
	await made.service.issueForOrder('ord_1', NOW);
	const [card] = await made.store.cardsForOrder('ord_1');
	// The order forgets its mark, and the issuer under test starts again.
	made.orders.set('ord_1', { ...(made.orders.get('ord_1') as Order), status: 'placed', giftCards: [orderCard()] });
	made.books.giftCardSold.mockClear();
	made.notices.sendCard.mockClear();
	made.orderRepo.update.mockClear();
	return card as GiftCard;
}

describe('issuing an order’s gift cards once', () => {
	it('leaves an order another issuer holds, and gives its own claim back when done or failed', async () => {
		const made = giftCardHarness();
		made.claims.set('ord_1', '2026-12-07T05:01:00.000Z');
		expect(await made.service.issueForOrder('ord_1', NOW)).toEqual([]);
		expect(made.store.cards.size).toBe(0);
		// That claim runs out; the next round takes the order over and gives its claim back.
		const later = new Date('2026-12-07T05:01:00.000Z');
		expect(await made.service.issueForOrder('ord_1', later)).toHaveLength(1);
		expect(made.orderRepo.claimGiftCardIssue).toHaveBeenLastCalledWith(
			'ord_1',
			'2026-12-07T05:03:00.000Z',
			later.toISOString(),
		);
		expect(made.claims.size).toBe(0);
		const failing = giftCardHarness();
		failing.books.giftCardSold.mockRejectedValueOnce(new Error('books_not_set_up'));
		await expect(failing.service.issueForOrder('ord_1', NOW)).rejects.toThrow('books_not_set_up');
		expect(failing.claims.size).toBe(0);
	});

	it('returns a line’s card made meanwhile by another issuer, and marks, books and sends nothing for it', async () => {
		const made = giftCardHarness();
		const card = await madeElsewhere(made);
		// The first read missed it; the issue's own transaction finds it.
		vi.spyOn(made.store, 'cardsForOrder').mockResolvedValueOnce([]);
		const cards = await made.service.issueForOrder('ord_1', NOW);
		expect(cards.map((c) => c.id)).toEqual([card.id]);
		expect(made.store.cards.size).toBe(1);
		expect(made.books.giftCardSold).not.toHaveBeenCalled();
		expect(made.notices.sendCard).not.toHaveBeenCalled();
		expect(made.orderRepo.update).not.toHaveBeenCalled();
	});

	it('reads the line’s card when the store’s key refuses a second one', async () => {
		const made = giftCardHarness({
			orders: [giftOrder({ giftCards: [orderCard(), orderCard({ lineId: 'line_gc2' })] })],
		});
		await made.service.issueForOrder('ord_1', NOW);
		const [first] = await made.store.cardsForOrder('ord_1');
		// Only the first line's card survives elsewhere; the second line is this issuer's to make.
		made.store.cards.delete((await made.store.cardsForOrder('ord_1'))[1]?.id as string);
		made.orders.set('ord_1', {
			...(made.orders.get('ord_1') as Order),
			status: 'placed',
			giftCards: [orderCard(), orderCard({ lineId: 'line_gc2' })],
		});
		made.notices.sendCard.mockClear();
		made.books.giftCardSold.mockClear();
		// Both reads miss the first line's card (two issuers writing at once): the key refuses the second one.
		vi.spyOn(made.store, 'cardsForOrder').mockResolvedValueOnce([]).mockResolvedValueOnce([]);
		const cards = await made.service.issueForOrder('ord_1', NOW);
		expect(cards[0]?.id).toBe(first?.id);
		expect(made.store.cards.size).toBe(2);
		// Only the card this issuer made is booked, marked and sent.
		expect(made.books.giftCardSold).toHaveBeenCalledTimes(1);
		expect(made.notices.sendCard).toHaveBeenCalledTimes(1);
		expect(made.orders.get('ord_1')?.giftCards?.map((line) => line.cardId)).toEqual([null, cards[1]?.id]);
	});
});

describe('the after-placing steps, once per order', () => {
	const paid = async (h: ReturnType<typeof harness>) => {
		const attempt = await h.service.start(
			h.orders.get('ord_1') as Order,
			'en',
			new Date('2026-11-20T10:00:00.000Z'),
		);
		await h.service.ccavenueReturn({ attemptId: attempt.id }, new Date('2026-11-20T10:05:00.000Z'));
	};

	it('are left to the settler that marked the order first', async () => {
		const h = harness({ order: { ...makeOrder(), coupons: [{ couponId: 'cpn_1', code: 'PUJA' }] } as never });
		h.placedEffects.add('ord_1');
		await paid(h);
		expect(h.orders.get('ord_1')?.status).toBe('placed');
		expect(h.calls.uses).toBe(0);
		expect(h.calls.told).toEqual([]);
		expect(h.cart.lines).toHaveLength(2);
		const wallet = harness();
		wallet.placedEffects.add('ord_1');
		wallet.payments.push({ id: 'pay_w', orderId: 'ord_1', state: 'received', amountINR: 20_000 } as never);
		expect((await wallet.service.placeWhenNothingDue(wallet.orders.get('ord_1') as Order, NOW)).status).toBe(
			'placed',
		);
		expect(wallet.calls.told).toEqual([]);
	});

	it('count each coupon inside a transaction of its own, and keep going past one used up meanwhile', async () => {
		const h = harness({
			order: {
				...makeOrder(),
				coupons: [
					{ couponId: 'cpn_1', code: 'PUJA' },
					{ couponId: 'cpn_2', code: 'FULL' },
				],
			} as never,
		});
		const recordUse = vi.fn(async (couponId: string, _buyer: string, _order: string, context: unknown) => {
			expect(context).toEqual({});
			if (couponId === 'cpn_2') throw new CouponUsedUpError(couponId);
			return true;
		});
		Object.assign(h.service, { coupons: { recordUse } });
		await paid(h);
		expect(recordUse.mock.calls.map((call) => call.slice(0, 3))).toEqual([
			['cpn_1', 'customer:cus_1', 'ord_1'],
			['cpn_2', 'customer:cus_1', 'ord_1'],
		]);
		expect(h.calls.told).toEqual(['awaiting_payment→placed']);
	});
});
