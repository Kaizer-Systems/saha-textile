import { Order, OrderSettings, type PaymentAttempt } from '@saha-textile/contracts';
import { describe, expect, it, vi } from 'vitest';

import { cancelledAsUnpaid, replacedBy } from '../src/shop-checkout/shop-payments.service';
import { harness, makeOrder, type Options } from './shop-payments-harness';

/**
 * Unpaid shop orders (owner, 2026-11-27: "Cancel after 24 hours"): a shop order still awaiting payment a day after
 * Pay is cancelled as not paid once the gateway has been asked about every attempt one last time; nothing is sent to
 * the shopper; a payment that still comes in follows OD1.
 */

const NOW = new Date('2026-11-20T10:00:00.000Z');
const DAY_LATER = new Date('2026-11-21T10:30:00.000Z');
const LATER = new Date('2026-11-21T12:00:00.000Z');

const unpaidOrder = (held = false) =>
	Order.parse({ ...makeOrder({ held, holdUntil: null }), lastPayAt: NOW.toISOString() });

/** An order whose hold has long ended, with one attempt started at Pay that the gateway has no record of. */
async function waiting(options: Options = {}) {
	const h = harness({ status: null, order: unpaidOrder(), ...options });
	const attempt = await h.service.start(h.orders.get('ord_1') as Order, 'en', NOW);
	h.attempts.set(attempt.id, { ...attempt, nextCheckAt: null });
	return { ...h, attempt };
}

const cancelEntry = (order: Order | undefined) =>
	order?.history.findLast((entry) => entry.kind === 'status' && entry.to === 'cancelled');

describe('a shop order still unpaid a day after Pay', () => {
	it('is cancelled as not paid after one last question to the gateway, and nothing is sent', async () => {
		const h = await waiting();
		expect((await h.service.sweep(new Date('2026-11-21T09:00:00.000Z'))).cancelled).toBe(0);
		expect(await h.service.sweep(DAY_LATER)).toEqual({ checked: 0, released: 0, cancelled: 1 });
		const order = h.orders.get('ord_1') as Order;
		expect(order.status).toBe('cancelled');
		expect(order.closedAt).toBe(DAY_LATER.toISOString());
		expect(order.statusTimeline.at(-1)).toEqual({ status: 'cancelled', at: DAY_LATER.toISOString() });
		expect(cancelEntry(order)).toMatchObject({
			from: 'awaiting_payment',
			by: null,
			messages: [],
			detail: { reason: 'notPaid', auto: true, hours: 24 },
		});
		expect(cancelledAsUnpaid(order)).toBe(true);
		expect(h.attempts.get(h.attempt.id)?.checks).toBe(1);
		expect(h.calls.told).toEqual([]);
		expect(h.calls.release).toBe(0);
		// Cancelled once: the next round finds nothing.
		expect((await h.service.sweep(LATER)).cancelled).toBe(0);
	});

	it('is placed instead when the gateway has the payment after all', async () => {
		const h = await waiting();
		h.setStatus({ state: 'captured' });
		expect((await h.service.sweep(DAY_LATER)).cancelled).toBe(0);
		expect(h.orders.get('ord_1')?.status).toBe('placed');
		expect(h.calls.reserve).toBe(1);
	});

	it('lets go of pieces still kept', async () => {
		const h = await waiting({ order: unpaidOrder(true) });
		expect((await h.service.sweep(DAY_LATER)).cancelled).toBe(1);
		expect(h.calls.release).toBe(1);
		expect(h.orders.get('ord_1')?.lines.every((line) => !line.held)).toBe(true);
	});

	it('waits when Pay was pressed again inside the day, the gateway gave no answer, or staff are to look', async () => {
		const again = await waiting();
		await again.service.start(again.orders.get('ord_1') as Order, 'en', new Date('2026-11-21T06:00:00.000Z'));
		expect((await again.service.sweep(DAY_LATER)).cancelled).toBe(0);
		expect(again.orders.get('ord_1')?.status).toBe('awaiting_payment');

		const silent = await waiting({
			gateways: (g) => ({
				...g,
				inr: {
					...(g.inr as object),
					fetchPaymentStatus: async () => {
						throw new Error('timeout');
					},
				},
			}),
		});
		expect((await silent.service.sweep(DAY_LATER)).cancelled).toBe(0);
		expect(silent.orders.get('ord_1')?.status).toBe('awaiting_payment');

		const review = await waiting({
			order: Order.parse({
				...unpaidOrder(),
				paymentReview: { attemptId: 'x', reason: 'amount-mismatch', at: NOW.toISOString() },
			}),
		});
		expect((await review.service.sweep(DAY_LATER)).cancelled).toBe(0);
	});

	it('waits when the last question raises something for staff to look at', async () => {
		const h = await waiting();
		h.setStatus({ state: 'captured', amountMinor: 1 });
		expect((await h.service.sweep(DAY_LATER)).cancelled).toBe(0);
		expect(h.orders.get('ord_1')).toMatchObject({
			status: 'awaiting_payment',
			paymentReview: { attemptId: h.attempt.id },
		});
	});

	it('asks about every attempt but those already refunded, and an attempt whose gateway is gone needs no answer', async () => {
		const asked = vi.fn(async () => null);
		const h = await waiting({
			gateways: (g) => ({ ...g, inr: { ...(g.inr as object), fetchPaymentStatus: asked } }),
		});
		const base = h.attempts.get(h.attempt.id) as PaymentAttempt;
		h.attempts.set('a-refunded', { ...base, id: 'a-refunded', state: 'refunded' });
		h.attempts.set('a-returned', {
			...base,
			id: 'a-returned',
			state: 'captured',
			refund: { reference: 'R1', outcome: 'accepted', soldOutLineIds: [], at: NOW.toISOString() },
		});
		h.attempts.set('a-gone', { ...base, id: 'a-gone', gateway: 'stripe' } as never);
		expect((await h.service.sweep(DAY_LATER)).cancelled).toBe(1);
		expect(asked).toHaveBeenCalledOnce();
	});

	it('follows the order settings: another number of hours, or never', async () => {
		const settings = (hours: number | null) => ({
			get: async () => OrderSettings.parse({ cancelUnpaidShopOrdersAfterHours: hours }),
		});
		const two = await waiting({ orderSettings: settings(48) });
		expect((await two.service.sweep(DAY_LATER)).cancelled).toBe(0);
		expect((await two.service.sweep(new Date('2026-11-22T10:30:00.000Z'))).cancelled).toBe(1);
		expect(cancelEntry(two.orders.get('ord_1'))?.detail).toMatchObject({ hours: 48 });

		const never = await waiting({ orderSettings: settings(null) });
		expect((await never.service.sweep(new Date('2026-12-20T10:00:00.000Z'))).cancelled).toBe(0);
		expect(never.orders.get('ord_1')?.status).toBe('awaiting_payment');
	});

	it('carries on past an order that fails', async () => {
		const h = await waiting({ failGet: 'ord_1' });
		expect((await h.service.sweep(DAY_LATER)).cancelled).toBe(0);
	});
});

describe('a payment that comes in after the not-paid cancel (OD1)', () => {
	async function cancelledThenPaid(options: Options = {}) {
		const h = await waiting(options);
		await h.service.sweep(DAY_LATER);
		h.setStatus({ state: 'captured' });
		await h.service.settle(h.attempts.get(h.attempt.id) as PaymentAttempt, undefined, LATER);
		return h;
	}

	it('keeps the pieces again and places the order when every one is still free', async () => {
		const h = await cancelledThenPaid();
		const order = h.orders.get('ord_1') as Order;
		expect(order.status).toBe('placed');
		expect(order.closedAt).toBeNull();
		expect(h.calls.reserve).toBe(1);
		expect(h.calls.refunds).toEqual([]);
		expect(h.calls.told).toEqual(['cancelled→placed']);
		expect(h.calls.entries.at(-1)).toMatchObject({
			kind: 'payment',
			detail: { gateway: 'ccavenue', amountINR: 20_000, afterCancel: true },
		});
		// Placed: its pieces leave the shopper's bag.
		expect(h.cart.lines.map((line) => line.id)).toEqual(['c2']);
	});

	it('refunds the whole payment and names the sold lines when a piece has sold', async () => {
		const h = await cancelledThenPaid({ soldOut: ['l1'] });
		expect(h.orders.get('ord_1')?.status).toBe('cancelled');
		expect(h.calls.refunds).toHaveLength(1);
		expect(h.calls.entries.at(-1)).toMatchObject({
			kind: 'payment',
			messages: [],
			detail: { outcome: 'accepted', gateway: 'ccavenue', amountINR: 20_000, soldOutLines: 'l1' },
		});
		expect(h.calls.told).toEqual(['order_refunded_sold_out']);
	});

	it('records the payment on an order placed meanwhile, without keeping its pieces twice', async () => {
		const h = await cancelledThenPaid({
			beforeKeep: (orders) => {
				const order = orders.get('ord_1') as Order;
				orders.set('ord_1', { ...order, status: 'placed' });
			},
		});
		expect(h.orders.get('ord_1')?.status).toBe('placed');
		expect(h.calls.reserve).toBe(0);
		expect(h.payments).toHaveLength(1);
	});
});

describe('cancelledAsUnpaid', () => {
	it('is true only for the sweep’s own not-paid cancel', () => {
		const order = unpaidOrder();
		const cancelled = (detail: Record<string, string | number | boolean>) =>
			Order.parse({
				...order,
				status: 'cancelled',
				history: [{ at: NOW.toISOString(), by: null, kind: 'status', to: 'cancelled', detail }],
			});
		expect(cancelledAsUnpaid(order)).toBe(false);
		expect(cancelledAsUnpaid(cancelled({ reason: 'notPaid' }))).toBe(false);
		expect(cancelledAsUnpaid(cancelled({ reason: 'customerAsked' }))).toBe(false);
		expect(cancelledAsUnpaid(cancelled({ reason: 'notPaid', auto: true, hours: 24 }))).toBe(true);
		// The shopper's newer order took its place: never opened again, and it names that order.
		const replaced = cancelled({ reason: 'notPaid', replacedBy: 'ST/26-27/0002' });
		expect(cancelledAsUnpaid(replaced)).toBe(false);
		expect(replacedBy(replaced)).toBe('ST/26-27/0002');
		expect(replacedBy(order)).toBeNull();
	});
});
