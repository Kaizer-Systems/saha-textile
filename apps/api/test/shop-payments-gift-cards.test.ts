import { Order, OrderSettings, type OrderPayment } from '@saha-textile/contracts';
import { describe, expect, it, vi } from 'vitest';

import { harness, makeOrder } from './shop-payments-harness';

/**
 * Gift cards and the shop's payments (brief "Gift cards", 7 Dec 2026): the gift card share is left out of what the
 * gateway takes, cards are issued once their order is paid, and an order never paid gives its gift card money back.
 */

const NOW = new Date('2026-12-07T10:00:00.000Z');
const DAY_LATER = new Date('2026-12-08T11:00:00.000Z');

const card = {
	lineId: 'line_gc',
	designId: 'gcd_1',
	occasionId: 'gco_1',
	designVersion: 1,
	designName: { en: 'Durga Puja' },
	textTone: 'light',
	amountINR: 5_000,
	currency: 'INR',
	amount: 5_000,
	delivery: 'send',
	recipientName: 'Riya',
	recipientEmail: 'riya@example.com',
	recipientMobile: null,
	message: '',
	fromName: 'Ananya',
	sendAt: null,
};

const withCards = (over: Record<string, unknown> = {}) => Order.parse({ ...makeOrder(), giftCards: [card], ...over });

const giftPayment = (over: Partial<OrderPayment> = {}): OrderPayment =>
	({
		id: 'pay_gc',
		orderId: 'ord_1',
		method: 'giftCard',
		state: 'received',
		amountINR: 5_000,
		currency: 'INR',
		amount: 5_000,
		reference: '7Q4R',
		gateway: null,
		receivedOn: '2026-12-07',
		receiptNumber: 'RC/26-27/000014',
		...over,
	}) as OrderPayment;

function cardsService(fails = false) {
	return {
		issueForOrder: vi.fn(async () => {
			if (fails) throw new Error('lots not written');
			return [];
		}),
		returnSpend: vi.fn(async () => undefined),
	};
}

describe('the gift card share of an order', () => {
	it('is left out of what the gateway takes, as the wallet’s is', async () => {
		const h = harness();
		h.payments.push(giftPayment(), giftPayment({ id: 'pay_old', state: 'void' }));
		const attempt = await h.service.start(h.orders.get('ord_1') as Order, 'en', NOW);
		expect(attempt).toMatchObject({ amountINR: 15_000, amountMinor: 1_500_000 });
	});
});

describe('gift cards once their order is paid', () => {
	it('takes the cards out of the bag and issues them', async () => {
		const h = harness({ order: withCards() });
		const cards = cardsService();
		Object.assign(h.service, { giftCards: cards });
		h.cart.lines.push({ id: 'line_gc', productId: 'gift-card', variationId: 'gcd_1' as never });
		h.payments.push(giftPayment({ amountINR: 20_000, amount: 20_000 }));
		const placed = await h.service.placeWhenNothingDue(h.orders.get('ord_1') as Order, NOW);
		expect(placed.status).toBe('placed');
		expect(h.cart.lines.map((line) => line.id)).toEqual(['c2']);
		expect(cards.issueForOrder).toHaveBeenCalledWith('ord_1');
	});

	it('leaves cards that fail to issue for the next round, and issues nothing without the gift card service', async () => {
		const failing = harness({ order: withCards() });
		const cards = cardsService(true);
		const warn = vi.fn();
		Object.assign(failing.service, { giftCards: cards, logger: { warn, log: vi.fn(), error: vi.fn() } });
		failing.payments.push(giftPayment({ amountINR: 20_000, amount: 20_000 }));
		expect((await failing.service.placeWhenNothingDue(failing.orders.get('ord_1') as Order, NOW)).status).toBe(
			'placed',
		);
		expect(warn).toHaveBeenCalledWith('Gift cards on ST-2611-482190 not issued yet: lots not written');
		const bare = harness({ order: withCards() });
		bare.payments.push(giftPayment({ amountINR: 20_000, amount: 20_000 }));
		expect((await bare.service.placeWhenNothingDue(bare.orders.get('ord_1') as Order, NOW)).status).toBe('placed');
		// An order with no gift cards never asks.
		const plain = harness();
		const unused = cardsService();
		Object.assign(plain.service, { giftCards: unused });
		plain.payments.push(giftPayment({ amountINR: 20_000, amount: 20_000 }));
		await plain.service.placeWhenNothingDue(plain.orders.get('ord_1') as Order, NOW);
		expect(unused.issueForOrder).not.toHaveBeenCalled();
	});
});

describe('an order never paid, with gift card money on it', () => {
	it('gives the gift card money back to the same lots in the step that cancels it', async () => {
		const h = harness({
			orderSettings: { get: async () => OrderSettings.parse({ cancelUnpaidShopOrdersAfterHours: 24 }) },
		});
		const cards = cardsService();
		Object.assign(h.service, { giftCards: cards });
		const order = { ...(h.orders.get('ord_1') as Order), lastPayAt: NOW.toISOString(), holdUntil: null };
		h.orders.set('ord_1', order);
		expect((await h.service.sweep(DAY_LATER)).cancelled).toBe(1);
		expect(cards.returnSpend).toHaveBeenCalledWith(
			expect.objectContaining({ id: 'ord_1', status: 'cancelled' }),
			{},
			DAY_LATER,
		);
	});

	it('refunds a late payment, never reopening the order, once its gift card money went back', async () => {
		const order = makeOrder();
		const late = harness({
			order: {
				...order,
				status: 'cancelled',
				holdUntil: null,
				history: [
					...order.history,
					{
						at: NOW.toISOString(),
						by: null,
						byName: null,
						kind: 'status',
						from: 'awaiting_payment',
						to: 'cancelled',
						comment: null,
						messages: [],
						detail: { reason: 'notPaid', auto: true },
					},
				],
			},
			refundVouchers: { automatic: async () => ({ id: 'rf' }) },
		});
		late.payments.push(giftPayment({ state: 'void' }));
		const attempt = await late.service.start(late.orders.get('ord_1') as Order, 'en', NOW);
		await late.service.settle(attempt, undefined, NOW);
		expect(late.calls.refunds).toHaveLength(1);
		expect((late.orders.get('ord_1') as Order).status).toBe('cancelled');
	});
});
