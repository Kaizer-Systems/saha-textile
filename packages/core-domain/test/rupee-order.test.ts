import { describe, expect, it } from 'vitest';

import type { Order, OrderPayment } from '@saha-textile/contracts';

import { orderInRupees, rupeeOrderRefusal } from '../src';

const AT = '2026-12-25T06:00:00.000Z';

const pounds = (over: Partial<Order> = {}): Order =>
	({
		currency: 'GBP',
		status: 'awaiting_payment',
		lines: [
			{
				sku: 'KS-1',
				quantity: 2,
				unitPriceINR: 10_000,
				unitPricePaid: 92.68,
				lineTotalINR: 20_000,
				lineTotalPaid: 185.36,
			},
			{
				sku: 'BL-1',
				quantity: 1,
				unitPriceINR: 499.5,
				unitPricePaid: 4.63,
				lineTotalINR: 499.5,
				lineTotalPaid: 4.63,
			},
		],
		subtotalINR: 20_499.5,
		subtotalPaid: 189.99,
		shipping: { value: 1.85, currency: 'GBP', chargeINR: 200, zone: 'domestic' },
		totalINR: 20_199.5,
		totalPaid: 187.21,
		balance: {
			goodsINR: 20_499.5,
			couponINR: 500,
			shippingINR: 200,
			totalINR: 20_199.5,
			paidINR: 0,
			dueINR: 20_199.5,
		},
		...over,
	}) as unknown as Order;

describe('an order in another currency made again in rupees (owner, 25 Dec 2026)', () => {
	it.each([
		['one waiting for its payment', {}, null],
		['an open one', { status: 'open' }, null],
		['a rupee one', { currency: 'INR' }, 'alreadyRupees'],
		['one that is placed', { status: 'placed' }, 'notWaiting'],
		['a cancelled one', { status: 'cancelled' }, 'notWaiting'],
		['one with a gift card bought on it', { giftCards: [{ id: 'gc_1' }] }, 'giftCards'],
		[
			'one with promotional gift card money off its price',
			{ giftCardDiscounts: [{ cardId: 'gc_2' }] },
			'giftCards',
		],
		['one whose gift card lists are empty', { giftCards: [], giftCardDiscounts: [] }, null],
	] as const)('%s', (_name, over, answer) => {
		expect(rupeeOrderRefusal(pounds(over as never), [])).toBe(answer);
	});

	it.each([
		['bankTransfer', 'pending', 'moneyOnIt'],
		['gateway', 'received', 'moneyOnIt'],
		['wallet', 'received', 'moneyOnIt'],
		['setOff', 'received', 'moneyOnIt'],
		['gateway', 'failed', null],
	] as const)('with a %s payment that is %s', (method, state, answer) => {
		expect(rupeeOrderRefusal(pounds(), [{ method, state }] as unknown as OrderPayment[])).toBe(answer);
	});

	it('asks for the rupees the order was made at, line by line, with nothing paid', () => {
		expect(orderInRupees(pounds(), AT)).toEqual({
			currency: 'INR',
			currencyRecord: {
				code: 'INR',
				rateFromINR: 1,
				inrPerUnit: null,
				source: 'home',
				rateSetAt: null,
				markupPercent: 0,
				pricedAt: AT,
			},
			lines: [
				expect.objectContaining({ sku: 'KS-1', unitPricePaid: 10_000, lineTotalPaid: 20_000 }),
				expect.objectContaining({ sku: 'BL-1', unitPricePaid: 499.5, lineTotalPaid: 499.5 }),
			],
			subtotalINR: 20_499.5,
			subtotalPaid: 20_499.5,
			shipping: { value: 200, currency: 'INR', chargeINR: 200, zone: 'domestic' },
			totalINR: 20_199.5,
			totalPaid: 20_199.5,
			balance: expect.objectContaining({ totalINR: 20_199.5, paidINR: 0, dueINR: 20_199.5 }),
		});
	});

	it('keeps the whole-rupee rule of the order it is made from', () => {
		const made = orderInRupees(pounds({ wholeRupees: true }), AT);
		expect(made.wholeRupees).toBe(true);
		expect(made.balance).toMatchObject({ roundOffINR: 0.5, dueINR: 20_200 });
	});

	it('an older order without its own delivery row or balance starts from what it has', () => {
		const bare = pounds({ shipping: undefined, balance: undefined });
		expect(orderInRupees(bare, AT)).not.toHaveProperty('shipping');
		expect(orderInRupees(bare, AT).balance).toMatchObject({ shippingINR: 0, couponINR: 0 });
		// The rupee charge is on the row, or only in the balance.
		const onRow = pounds({ balance: undefined });
		expect(orderInRupees(onRow, AT).balance).toMatchObject({ shippingINR: 200 });
		const noCharge = { value: 1.85, currency: 'GBP', trace: [], ruleSets: [], pending: false, pieces: [] };
		const inBalance = pounds({ shipping: noCharge });
		expect(orderInRupees(inBalance, AT).shipping).toEqual({ ...noCharge, value: 200, currency: 'INR' });
	});
});
