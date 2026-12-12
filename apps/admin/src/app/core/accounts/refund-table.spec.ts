import { describe, expect, it } from 'vitest';

import { paymentBacks, refundTableOf } from './refund-table';

import type { GiftCardRefundLot, OrderPayment } from '@saha-textile/contracts';

/** Owner, 12 Dec 2026 (option B): every refund screen splits the refund the way the order was paid, as a table. */

const t = (key: string, params?: Record<string, unknown>) => (params ? `${key} ${JSON.stringify(params)}` : key);
const money = (value: number) => `₹${value}`;
const pay = (id: string, method: OrderPayment['method'], amountINR: number, gateway: string | null = null) =>
	({
		id,
		method,
		amountINR,
		gateway: gateway ? { id: gateway, attemptId: 'a', reference: 'R1', requestId: null } : null,
	}) as OrderPayment;
const lot = (last4: string, paidINR: number, backINR: number, until: string): GiftCardRefundLot => ({
	cardId: `gc_${last4}`,
	last4,
	paidINR,
	backINR,
	until,
	why: { rule: 'card_date', cardExpiresOn: until },
});
const table = (payments: OrderPayment[], more: Partial<Parameters<typeof refundTableOf>[0]> = {}) =>
	refundTableOf({
		payments,
		partINR: null,
		offINR: 0,
		lots: undefined,
		markup: { percent: 0, ours: false },
		t,
		money,
		...more,
	});

describe('what goes back of each payment', () => {
	const two = [pay('a', 'giftCard', 1_750), pay('b', 'gateway', 500, 'ccavenue')];

	it('gives back all of each payment, or its share of a part as the order was paid', () => {
		expect(paymentBacks(two, null, 0).map((p) => [p.id, p.backINR])).toEqual([
			['a', 1_750],
			['b', 500],
		]);
		expect(paymentBacks(two, 750, 0).map((p) => [p.id, p.backINR])).toEqual([
			['a', 583.33],
			['b', 166.67],
		]);
	});

	it('lets a set-off take its part first, payment by payment in order', () => {
		expect(paymentBacks(two, null, 2_000).map((p) => [p.id, p.backINR])).toEqual([
			['a', 0],
			['b', 250],
		]);
		expect(paymentBacks([pay('z', 'upi', 0)], 100, 0).map((p) => [p.id, p.backINR])).toEqual([['z', 0]]);
	});
});

describe('the refund table', () => {
	it('has a row per card with its date, the rupee money as one row, and the share line', () => {
		const view = table([pay('gc', 'giftCard', 1_750), pay('u', 'upi', 300), pay('g', 'gateway', 200, 'ccavenue')], {
			lots: { gc: [lot('BBBB', 750, 750, '2027-12-31'), lot('AAAA', 1_000, 1_000, '2027-06-30')] },
		});
		expect(view?.rows.map((r) => [r.kind, r.by, r.paidINR, r.backINR])).toEqual([
			['card', 'gc_split_by_card {"last4":"BBBB"}', 750, 750],
			['card', 'gc_split_by_card {"last4":"AAAA"}', 1_000, 1_000],
			['rupee', 'ord_method_upi', 500, 500],
		]);
		expect(view?.rows[0]?.until).toContain('gc_split_until');
		expect(view?.rows[0]?.why).toContain('gc_why_card_date');
		expect(view?.share).toBe('gc_split_share {"back":"₹2250","paid":"₹2250","percent":100}');
	});

	it('keeps a card with no dates from the server as one row, and a part as its share', () => {
		const view = table([pay('gc', 'giftCard', 600), pay('u', 'upi', 400)], { partINR: 500, lots: {} });
		expect(view?.rows.map((r) => [r.kind, r.by, r.backINR, r.until])).toEqual([
			['card', 'ord_method_giftCard', 300, ''],
			['rupee', 'ord_method_upi', 200, ''],
		]);
		expect(view?.share).toContain('"percent":50');
		// A payment that names its cards: the row says which.
		const drawn = {
			...pay('gc', 'giftCard', 600),
			giftCardDraws: [{ last4: 'E7A4' }, { last4: 'K2P9' }, { last4: 'E7A4' }],
		};
		expect(table([drawn as OrderPayment])?.rows[0]?.by).toBe('gc_split_by_card {"last4":"E7A4, K2P9"}');
	});

	it('sends PayPal money to the wallet with its mark-up when it goes back, and the wallet’s own share without', () => {
		const paypal = [pay('pp', 'gateway', 1_000, 'paypal')];
		expect(table(paypal, { markup: { percent: 6, ours: true } })?.rows).toEqual([
			{ kind: 'wallet', by: 'ord_gateway_paypal', paidINR: 1_000, backINR: 1_060, until: '', why: '' },
		]);
		expect(table(paypal, { markup: { percent: 6, ours: false } })?.rows[0]?.backINR).toBe(1_000);
		expect(table([pay('w', 'wallet', 250)])?.rows[0]).toMatchObject({ by: 'ord_method_wallet', backINR: 250 });
	});

	it('is none without money paid', () => {
		expect(table([])).toBeNull();
		expect(table([pay('z', 'upi', 0)])).toBeNull();
	});
});
