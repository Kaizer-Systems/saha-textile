import { Logger } from '@nestjs/common';
import { Order, type OrderPayment, PaymentRoutingSettings } from '@saha-textile/contracts';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { gatewayForNewPayment } from '../src/shop-checkout/shop-payments.service';
import { harness, makeOrder, type Options } from './shop-payments-harness';

/**
 * A shop payment when something else happens at the same moment: a gateway switched off, another copy or a person
 * changing the order, a reference the gateway used before, a refund that can't be sent or written down now.
 */
const NOW = new Date('2026-11-20T10:00:00.000Z');
const LATER = new Date('2026-11-20T10:30:00.000Z');

type Harness = ReturnType<typeof harness>;
const swap = (h: Harness, field: string, value: unknown) => Object.defineProperty(h.service, field, { value });
/** The order steps the service was built with, to change one of them. */
const ordersOf = (h: Harness) =>
	(h.service as unknown as { orders: Record<string, (...args: unknown[]) => Promise<unknown>> }).orders;
/** The shopper pressed Pay and is at the gateway. */
async function started(over: Options = {}) {
	const h = harness(over);
	const attempt = await h.service.start(h.orders.get('ord_1') as Order, 'en', NOW);
	return { ...h, h, attempt };
}

const warn = vi.spyOn(Logger.prototype, 'warn');
beforeEach(() => {
	warn.mockReset().mockImplementation(() => undefined);
});

describe('which gateway takes a new payment', () => {
	const routing = (over: Record<string, unknown>) => ({
		current: async () => PaymentRoutingSettings.parse(over),
		gatewayReady: async () => true,
	});

	it('is the one Settings routes the currency to, and none when it is off or has no adapter', async () => {
		expect(await gatewayForNewPayment('INR', routing({}))).toBe('ccavenue');
		expect(await gatewayForNewPayment('GBP', routing({}))).toBe('paypal');
		expect(await gatewayForNewPayment('INR', routing({ activeInrGateway: null }))).toBeNull();
		expect(await gatewayForNewPayment('GBP', routing({ paypalTakesNewPayments: false }))).toBeNull();
		// Razorpay can be made the active one before its adapter is built: Pay stays off, never another gateway.
		expect(await gatewayForNewPayment('INR', routing({ activeInrGateway: 'razorpay' }))).toBeNull();
	});

	it('leaves Pay off when none does', async () => {
		const h = harness();
		swap(h, 'routing', routing({ activeInrGateway: null }));
		await expect(h.service.start(h.orders.get('ord_1') as Order, 'en', NOW)).rejects.toMatchObject({
			response: { issues: [{ code: 'pay_blocked' }] },
		});
		expect(h.attempts.size).toBe(0);
	});
});

describe('an order with nothing left to pay', () => {
	const free = () => {
		const order = makeOrder();
		return Order.parse({
			...order,
			totalINR: 0,
			totalPaid: 0,
			balance: { ...order.balance, totalINR: 0, dueINR: 0 },
		});
	};

	it('is placed with that in its history, also when its money rule gives no balance', async () => {
		const h = harness({ order: free() });
		ordersOf(h)['summary'] = async () => ({ paymentStatus: 'paid' });
		await expect(h.service.placeWhenNothingDue(free(), NOW)).resolves.toMatchObject({ status: 'placed' });
		expect(h.calls.entries).toEqual([{ kind: 'payment', detail: { nothingDue: true } }]);
	});

	it('answers with the order another press placed at this moment, whose own steps after placing are that press’s', async () => {
		const h = harness({ order: free() });
		const placed = { ...free(), status: 'placed' as const };
		swap(h, 'transactions', {
			withTransaction: async () => {
				h.orders.set('ord_1', placed);
				throw new Error('stale');
			},
		});
		await expect(h.service.placeWhenNothingDue(free(), NOW)).resolves.toBe(placed);
		expect(h.calls.told).toEqual([]);
	});

	it('stays unpaid and says so when it could not be saved', async () => {
		const h = harness({ order: free(), updateFails: true });
		await expect(h.service.placeWhenNothingDue(free(), NOW)).rejects.toThrow('stale');
		expect(h.orders.get('ord_1')?.status).toBe('awaiting_payment');
		expect(h.calls.told).toEqual([]);
	});
});

describe('a payment the gateway reports', () => {
	it('is not recorded under a reference another order already has; staff are asked to look', async () => {
		const { service, attempt, payments, orders, calls } = await started();
		payments.push({
			id: 'pay_other',
			orderId: 'ord_other',
			gateway: { id: 'ccavenue' },
			reference: '313012345678',
			state: 'received',
			amountINR: 20_000,
		} as unknown as OrderPayment);
		await expect(service.settle(attempt, undefined, NOW)).resolves.toMatchObject({ state: 'captured' });
		expect(payments.map((row) => row.id)).toEqual(['pay_other']);
		expect(orders.get('ord_1')).toMatchObject({
			status: 'awaiting_payment',
			paymentReview: { attemptId: attempt.id, reason: 'referenceOnAnotherOrder' },
		});
		expect(calls.told).toEqual([]);
		expect(warn.mock.calls).toEqual([
			[`Attempt ${attempt.id} is paid at ccavenue under a reference already recorded on order ord_other`],
		]);
	});

	it('takes an order line that kept no bag line’s id out of the bag by what it names', async () => {
		const order = makeOrder();
		const older = Order.parse({ ...order, lines: order.lines.map(({ lineId: _lineId, ...line }) => line) });
		const { service, attempt, cart } = await started({ order: older });
		await service.settle(attempt, undefined, NOW);
		expect(cart.lines).toEqual([{ id: 'c2', productId: 'p9', variationId: null }]);
	});
});

describe('the refund of a payment whose pieces were sold', () => {
	/** The hold ran out and the saree went before the money arrived (OD1). */
	const sold = { order: makeOrder({ held: false, holdUntil: null }), soldOut: ['l1'] };

	it('stays with its voucher, flagged, when it can be neither sent nor read again now', async () => {
		const down = async () => Promise.reject(new Error('gateway down'));
		const { service, attempt, orders, calls } = await started({
			...sold,
			refundVouchers: (built: object) => ({ ...built, retry: down, get: down }),
		});
		const saved = await service.settle(attempt, undefined, LATER);
		expect(saved.refund?.outcome).toBe('unknown');
		expect(orders.get('ord_1')?.paymentReview?.reason).toBe('refundNotConfirmed');
		expect(calls.told).toEqual([]);
		expect(warn).toHaveBeenCalledWith(`Refund of ${attempt.id} could not be sent: gateway down`);
	});

	it('keeps the flag when taking it off meets another save: the refund itself stands', async () => {
		const { service, h, attempt, orders } = await started(sold);
		const review = { attemptId: attempt.id, reason: 'refundVoucherNotMade' as const, at: NOW.toISOString() };
		orders.set('ord_1', { ...(orders.get('ord_1') as Order), paymentReview: review });
		const { orderRepo } = h.service as unknown as {
			orderRepo: { update: (next: Order, revision: number) => Promise<Order> };
		};
		const save = orderRepo.update;
		// Everything else is saved; only the save that takes the flag off meets the other one.
		const update = vi.fn(async (next: Order, revision: number) => {
			if (!next.paymentReview) throw new Error('stale');
			return save(next, revision);
		});
		Object.assign(orderRepo, { update });
		expect((await service.settle(attempt, undefined, LATER)).refund?.outcome).toBe('accepted');
		expect(update.mock.calls.filter(([next]) => !next.paymentReview)).toHaveLength(1);
		expect(orders.get('ord_1')?.paymentReview).toEqual(review);
	});

	it('is told to the shopper even when the order’s history could not take it', async () => {
		const { service, h, attempt, calls } = await started(sold);
		const settle = ordersOf(h)['settle'] as (...args: unknown[]) => Promise<unknown>;
		ordersOf(h)['settle'] = async (...args: unknown[]) => {
			if ((args[5] as { detail?: { outcome?: string } })?.detail?.outcome === 'accepted')
				throw new Error('Someone else changed this order first');
			return settle(...args);
		};
		const saved = await service.settle(attempt, undefined, LATER);
		expect(saved.refund?.outcome).toBe('accepted');
		expect(calls.told).toHaveLength(1);
		expect(warn).toHaveBeenLastCalledWith(
			`Refund of ${attempt.id} not written in the order's history: Someone else changed this order first`,
		);
	});
});

describe('letting an unpaid order’s pieces go', () => {
	it('gives the coupon back but no pieces when another copy let them go first', async () => {
		const order = Order.parse({
			...makeOrder(),
			coupons: [
				{ couponId: 'cpn_1', code: 'PUJA10', kind: 'freeDelivery', amountINR: 0, lines: [], combines: false },
			],
		});
		const h = harness({
			order,
			atTransaction: (orders) => {
				const now = orders.get('ord_1') as Order;
				orders.set('ord_1', { ...now, lines: now.lines.map((line) => ({ ...line, held: false })) });
			},
		});
		const left = await h.service.releaseHold(order, null, 'holdEnded', LATER);
		expect(left.lines.map((line) => line.held)).toEqual([false]);
		expect(h.calls).toMatchObject({ release: 0, usesGivenBack: 1 });
	});

	it('is free to do when Pay was never pressed on it', async () => {
		const h = harness();
		await expect(h.service.earlier('ord_1', NOW)).resolves.toMatchObject({ kind: 'free', attempts: 0 });
		const pressed = harness({ order: Order.parse({ ...makeOrder(), lastPayAt: NOW.toISOString() }) });
		await expect(pressed.service.earlier('ord_1', NOW)).resolves.toMatchObject({ kind: 'beingPaid' });
	});
});
