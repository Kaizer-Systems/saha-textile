import { Order } from '@saha-textile/contracts';
import { describe, expect, it } from 'vitest';

import { OrdersService } from '../src/orders/orders.service';
import { shopOrderView } from '../src/orders/shop-order-view';

/** The shop's order page with gift cards (brief "Gift cards", 7 Dec 2026): bought cards, spends and refunds. */

const card = {
	lineId: 'line_gc',
	designId: 'gcd_1',
	occasionId: 'gco_1',
	designVersion: 1,
	designName: { en: 'Durga Puja', bn: 'দুর্গাপূজা' },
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
	sendAt: '2026-10-21T02:30:00.000Z',
};

const order = Order.parse({
	id: 'ord_1',
	orderNumber: 'ST-2612-000001',
	userId: 'cus_1',
	currency: 'INR',
	locale: 'bn',
	status: 'processing',
	createdAt: '2026-12-07T05:00:00.000Z',
	lines: [
		{
			lineId: 'p',
			productId: 'p',
			title: { en: 'Saree' },
			sku: 'S',
			quantity: 1,
			unitPriceINR: 5_900,
			unitPricePaid: 5_900,
			lineTotalINR: 5_900,
			lineTotalPaid: 5_900,
		},
	],
	subtotalINR: 5_900,
	subtotalPaid: 5_900,
	shipping: { value: 45, currency: 'INR', chargeINR: 45, zone: 'domestic' },
	totalINR: 15_945,
	totalPaid: 15_945,
	giftCards: [
		card,
		{ ...card, lineId: 'line_gc2', designName: { en: 'Plain' }, refundedAt: '2026-12-08T00:00:00.000Z' },
	],
});

describe('a shop order with gift cards', () => {
	it('lists the cards bought, in the order’s language, and leaves them out of the coupon', () => {
		const view = shopOrderView(order);
		expect(view.coupon).toBe(0);
		expect(view.giftCards).toEqual([
			{
				designName: 'দুর্গাপূজা',
				amount: 5_000,
				recipientName: 'Riya',
				delivery: 'send',
				sendAt: card.sendAt,
				refunded: false,
			},
			{
				designName: 'Plain',
				amount: 5_000,
				recipientName: 'Riya',
				delivery: 'send',
				sendAt: card.sendAt,
				refunded: true,
			},
		]);
		expect(view).not.toHaveProperty('giftCardPaid');
		const english = shopOrderView({
			...order,
			locale: undefined,
			giftCards: [{ ...card, designName: { bn: 'x' } } as never],
		});
		expect(english.giftCards?.[0]?.designName).toBe('');
		expect(shopOrderView({ ...order, giftCards: [] })).not.toHaveProperty('giftCards');
	});

	it('says what the gift card balance paid, with the cards, and what refunds gave back until when', async () => {
		const svc = new OrdersService(
			...(Array.from({ length: 6 }, () => ({}) as never) as unknown as ConstructorParameters<
				typeof OrdersService
			>),
		);
		const entry = (over: Record<string, unknown>) => ({
			kind: 'spent',
			amountINR: -2_000,
			last4: '7Q4R',
			document: { id: 'pay_1' },
			...over,
		});
		Object.assign(svc, {
			orders: { findByOrderNumber: async (number: string) => (number === 'ST-2612-000001' ? order : null) },
			giftCards: {
				entriesOfOrder: async () => [
					entry({}),
					entry({ amountINR: -1_000, last4: '2KX9' }),
					entry({ amountINR: -200, last4: '2KX9' }),
					entry({ amountINR: -50, document: null }),
					entry({ kind: 'refund', amountINR: 1_200, until: '2027-04-05' }),
					entry({ kind: 'refund', amountINR: 10, until: null }),
					entry({ kind: 'added' }),
				],
			},
		});
		const view = await svc.shopView('cus_1', 'ST-2612-000001');
		expect(view.giftCardPaid).toEqual([
			{ amountINR: 3_200, last4s: ['7Q4R', '2KX9'] },
			{ amountINR: 50, last4s: ['7Q4R'] },
		]);
		expect(view.giftCardBack).toEqual([{ amountINR: 1_200, until: '2027-04-05' }]);
		// Without the gift card store: nothing more.
		Object.assign(svc, { giftCards: null });
		expect(await svc.shopView('cus_1', 'ST-2612-000001')).not.toHaveProperty('giftCardBack');
	});
});
