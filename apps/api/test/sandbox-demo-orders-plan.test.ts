import { describe, expect, it } from 'vitest';

import {
	ABROAD_COUNTRIES,
	DEMO_ORDERS_WINDOW,
	dayWeight,
	INDIA_REGIONS,
	planDemoOrders,
	seededRandom,
	tally,
	weighted,
} from '../src/sandbox/demo-orders-plan';

describe('the demo orders plan (brief 16.5)', () => {
	const plan = planDemoOrders();

	it('draws the same numbers from the same seed, always in [0, 1)', () => {
		const [a, b] = [seededRandom(42), seededRandom(42)];
		const drawn = Array.from({ length: 200 }, () => a());
		expect(drawn).toEqual(Array.from({ length: 200 }, () => b()));
		expect(drawn.every((n) => n >= 0 && n < 1)).toBe(true);
		expect(seededRandom(43)()).not.toBe(drawn[0]);
	});

	it('picks by weight, the last item when the draw reaches the top', () => {
		const items = [
			['a', 1],
			['b', 3],
		] as const;
		expect(weighted(items, 0)).toBe('a');
		expect(weighted(items, 0.3)).toBe('b');
		expect(weighted(items, 1)).toBe('b');
	});

	it('makes the Puja season busiest, then weddings and Poila Baisakh, Sundays a little busier', () => {
		const base = dayWeight('2026-06-10');
		expect(dayWeight('2025-10-08') / dayWeight('2025-10-29')).toBeCloseTo(3 / 1, 0);
		expect(dayWeight('2026-10-14')).toBeGreaterThan(2.9 * base);
		expect(dayWeight('2025-12-10')).toBeGreaterThan(1.3);
		expect(dayWeight('2026-01-20')).toBeGreaterThan(1.3);
		expect(dayWeight('2026-04-14')).toBeGreaterThan(1.8);
		expect(dayWeight('2026-06-14') / dayWeight('2026-06-15')).toBeCloseTo(1.2, 2);
		expect(dayWeight(DEMO_ORDERS_WINDOW.to)).toBeGreaterThan(dayWeight(DEMO_ORDERS_WINDOW.from) / 3);
	});

	it('plans about 600 orders from October 2025 to November 2026, in date order, the same every time', () => {
		expect(plan).toHaveLength(600);
		expect(planDemoOrders()).toEqual(plan);
		const first = plan[0]?.steps[0]?.at as string;
		const last = plan.at(-1)?.steps[0]?.at as string;
		expect(first >= '2025-09-30T18:30:00.000Z').toBe(true);
		expect(last < '2026-11-30T18:30:00.000Z').toBe(true);
		const creates = plan.map((order) => order.steps[0]?.at as string);
		expect([...creates].sort()).toEqual(creates);
		expect(plan.every((order) => order.steps.every((step) => step.at < '2026-11-30T18:30:00.000Z'))).toBe(true);
		const puja = plan.filter((order) => (order.steps[0]?.at as string).startsWith('2026-10')).length;
		expect(puja).toBeGreaterThan(
			plan.filter((order) => (order.steps[0]?.at as string).startsWith('2026-06')).length,
		);
	});

	it('ends about 70% delivered, 10% shipped, 8% open, 7% cancelled and 5% returned, the newest still open', () => {
		expect(tally(plan.map((order) => order.outcome))).toEqual({
			delivered: 420,
			shipped: 60,
			open: 48,
			cancelled: 42,
			returned: 30,
		});
		expect(plan.slice(-48).every((order) => order.outcome === 'open')).toBe(true);
	});

	it('sends about 15% abroad, paid by PayPal, each with an Indian invoice address, a third given at checkout', () => {
		const abroad = plan.filter((order) => order.market === 'abroad');
		expect(abroad.length).toBeGreaterThan(60);
		expect(abroad.length).toBeLessThan(120);
		expect(
			abroad.every((order) => order.payment === 'paypal' && order.indianInvoice && order.business === null),
		).toBe(true);
		const atCheckout = abroad.filter((order) => order.invoiceAtCheckout).length / abroad.length;
		expect(atCheckout).toBeGreaterThan(0.2);
		expect(atCheckout).toBeLessThan(0.5);
		expect(new Set(abroad.map((order) => order.countryCode))).toEqual(new Set(['US', 'GB', 'AE', 'SG', 'CA']));
		expect(
			abroad.every(
				(order) =>
					order.currency === ABROAD_COUNTRIES.find((c) => c.countryCode === order.countryCode)?.currency,
			),
		).toBe(true);
	});

	it('pays in rupees by UPI, card and bank transfer in India, with a few business orders on account', () => {
		const india = plan.filter((order) => order.market === 'india');
		expect(india.every((order) => order.currency === 'INR' && order.indianInvoice === null)).toBe(true);
		const payments = tally(india.map((order) => order.payment));
		expect(Object.keys(payments).sort()).toEqual(['bankTransfer', 'card', 'onAccount', 'upi']);
		expect(payments.onAccount).toBeLessThan(40);
		expect(india.filter((order) => order.business !== null).every((order) => order.payment === 'onAccount')).toBe(
			true,
		);
		const states = new Set(india.map((order) => order.place.state));
		expect(states.size).toBe(20);
		expect(INDIA_REGIONS).toHaveLength(20);
	});

	it('gives each ending its own steps', () => {
		const shapes = new Set(
			plan.map(
				(order) =>
					`${order.payment === 'paypal' ? 'paypal' : 'rupees'} ${order.steps.map((step) => step.step).join(' ')}`,
			),
		);
		for (const shape of [
			'rupees create process pack ship deliver',
			'rupees create process pack ship',
			'rupees create process',
			'rupees create cancel',
			'rupees create process pack ship deliver returnAsked returnReceived returnRefunded',
			'paypal create requestPayment checkPayment process pack ship deliver',
			'paypal create requestPayment cancel',
			'paypal create requestPayment',
			'paypal create requestPayment checkPayment process',
		]) {
			expect(shapes).toContain(shape);
		}
		expect([...shapes].some((shape) => shape.endsWith('deliver settleOnAccount'))).toBe(true);
		const small = planDemoOrders(5, 1);
		expect(small).toHaveLength(5);
	});
});
