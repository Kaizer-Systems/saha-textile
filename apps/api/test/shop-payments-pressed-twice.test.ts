import { ConflictException } from '@nestjs/common';
import type { Order, PaymentAttempt } from '@saha-textile/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { isBalanceShort, shortSku } from '../src/shop-checkout/pay-refusals';
import { harness, makeOrder, outOfStock, type Options } from './shop-payments-harness';

const NOW = new Date('2026-11-20T10:00:00.000Z');
const later = (seconds: number) => new Date(NOW.getTime() + seconds * 1000);
const dollars = () => makeOrder({ currency: 'USD', billingCountry: 'GB' });
const ended = { held: false, holdUntil: '2026-11-20T09:00:00.000Z' };
const orderOf = (h: ReturnType<typeof harness>) => h.orders.get('ord_1') as Order;

/** PayPal answering only once `answer` settles, and how often it was asked for a payment. */
function slowPayPal(answer: () => Promise<void>, options: Options = {}) {
	const asked: string[] = [];
	const h = harness({
		order: dollars(),
		...options,
		gateways: (built) => {
			const paypal = built.paypal as { createPayment: (input: { attemptId: string }) => Promise<unknown> };
			return {
				...built,
				paypal: {
					...paypal,
					createPayment: async (input: { attemptId: string }) => {
						asked.push(input.attemptId);
						await answer();
						return paypal.createPayment(input);
					},
				},
			};
		},
	});
	return { h, asked };
}

describe('Pay pressed twice at the same moment', () => {
	afterEach(() => void vi.useRealTimers());

	it('one press asks the gateway, and the other answers with what that one was given', async () => {
		let answer = () => undefined as void;
		const answered = new Promise<void>((resolve) => (answer = resolve));
		const { h, asked } = slowPayPal(() => answered);
		const both = [h.service.start(orderOf(h), 'en', NOW), h.service.start(orderOf(h), 'en', NOW)];
		// A third press, while the first is still waiting for the gateway: it reads the attempt already written.
		await vi.waitFor(() => expect(asked).toHaveLength(1));
		both.push(h.service.start(orderOf(h), 'en', later(1)));
		answer();
		const attempts = await Promise.all(both);
		expect(asked).toEqual(['ST2611482190-1']);
		expect(new Set(attempts.map((attempt) => attempt.id))).toEqual(new Set(['ST2611482190-1']));
		expect(attempts.map((attempt) => attempt.handoff)).toEqual(attempts.map(() => attempts[0]?.handoff));
		expect(attempts[0]?.handoff?.kind).toBe('redirect');
		expect(h.attempts.size).toBe(1);
		expect(h.attempts.get('ST2611482190-1')?.gatewayOrderId).toBe('5O190127TN364715T');
	});

	it('both are told to try again when the gateway refuses the one that asked', async () => {
		const { h, asked } = slowPayPal(async () => {
			throw new Error('PayPal is down');
		});
		const both = await Promise.allSettled([
			h.service.start(orderOf(h), 'en', NOW),
			h.service.start(orderOf(h), 'en', NOW),
		]);
		expect(both.map((press) => press.status)).toEqual(['rejected', 'rejected']);
		for (const press of both)
			expect((press as PromiseRejectedResult).reason).toMatchObject({
				response: { issues: [{ code: 'payment_not_started' }] },
			});
		expect(asked).toHaveLength(1);
		expect(h.attempts.get('ST2611482190-1')?.state).toBe('failed');
	});

	it('a press waits no longer than 20 seconds for an attempt nobody finishes, and the next minute starts a new one', async () => {
		const h = harness({ order: dollars() });
		const started = await h.service.start(orderOf(h), 'en', NOW);
		h.attempts.set(started.id, { ...started, handoff: null, gatewayOrderId: null });
		vi.useFakeTimers({ toFake: ['setTimeout'] });
		const press = h.service.start(orderOf(h), 'en', later(5)).catch((error: unknown) => error);
		await vi.advanceTimersByTimeAsync(20_000);
		expect(await press).toMatchObject({ response: { issues: [{ code: 'payment_not_started' }] } });
		vi.useRealTimers();
		expect(await h.service.start(orderOf(h), 'en', later(61))).toMatchObject({ id: 'ST2611482190-2' });
	});

	it('an earlier order whose payment is starting now is being paid, and one left there a minute ago is free', async () => {
		const h = harness({ order: dollars(), status: null });
		const started = await h.service.start(orderOf(h), 'en', NOW);
		h.attempts.set(started.id, { ...started, handoff: null, gatewayOrderId: null } satisfies PaymentAttempt);
		expect((await h.service.earlier('ord_1', later(20))).kind).toBe('beingPaid');
		expect((await h.service.earlier('ord_1', later(61))).kind).toBe('free');
	});
});

describe('a payment that lands after the pieces were let go, while the order is being saved', () => {
	it('is saved again over the order as it stands: placed, and nothing refunded', async () => {
		const h = harness({ order: makeOrder(ended), savedMeanwhile: 2 });
		const attempt = await h.service.start(orderOf(h), 'en', NOW);
		const paid = await h.service.settle(attempt, undefined, NOW);
		expect(paid.state).toBe('captured');
		expect(orderOf(h).status).toBe('placed');
		expect(h.calls.refunds).toEqual([]);
		expect(h.calls.flags).toEqual([]);
	});

	it('is left for the next round, and the order flagged, when the order is never free to save', async () => {
		const h = harness({ order: makeOrder(ended), savedMeanwhile: 5 });
		const attempt = await h.service.start(orderOf(h), 'en', NOW);
		await expect(h.service.settle(attempt, undefined, NOW)).rejects.toBeInstanceOf(ConflictException);
		expect(h.calls.refunds).toEqual([]);
		expect(orderOf(h)).toMatchObject({
			status: 'awaiting_payment',
			paymentReview: { attemptId: attempt.id, reason: 'paymentNotRecorded' },
		});
	});

	it('names every line of the piece that sold while it was being kept', async () => {
		const order = makeOrder(ended);
		const [line] = order.lines;
		if (!line) throw new Error('the order has no line');
		const h = harness({
			order: { ...order, lines: [line, { ...line, lineId: undefined }, { ...line, lineId: 'l3', sku: 'SAR-2' }] },
			race: 'soldOut',
		});
		const attempt = await h.service.start(orderOf(h), 'en', NOW);
		const refunded = await h.service.settle(attempt, undefined, NOW);
		expect(refunded.refund?.soldOutLineIds).toEqual(['l1', 'SAR-1']);
		expect(orderOf(h).status).toBe('cancelled');
	});
});

it('only "out of stock" names a piece that sold', () => {
	expect(shortSku(outOfStock('SAR-1'))).toBe('SAR-1');
	expect(shortSku(new ConflictException('Someone else changed this order first'))).toBeNull();
	expect(shortSku(new Error('db down'))).toBeNull();
	expect(isBalanceShort(outOfStock('SAR-1'))).toBe(false);
});
