import type { Order, PaymentAttempt } from '@saha-textile/contracts';
import { describe, expect, it } from 'vitest';

import { harness } from './shop-payments-harness';

/**
 * Two askers of one payment attempt (the return page, the gateway's server notice, the timed check): each reads the
 * attempt, asks the gateway and saves what it heard. The one whose answer comes last may have asked first: `asked` is
 * the attempt as it read it.
 */
const NOW = new Date('2026-11-20T10:00:00.000Z');
const start = async (h: ReturnType<typeof harness>): Promise<PaymentAttempt> =>
	h.service.start(h.orders.get('ord_1') as Order, 'en', NOW);
const paid = async (options: Parameters<typeof harness>[0] = {}) => {
	const h = harness(options);
	const asked = await start(h);
	const attempt = await h.service.settle(asked, undefined, NOW);
	expect(attempt.state).toBe('captured');
	return { h, asked, attempt, told: [...h.calls.told] };
};

describe('an answer that comes after a newer one was saved', () => {
	it('leaves a paid attempt as it is, whatever it says, and flags and tells nothing', async () => {
		const { h, asked, attempt, told } = await paid();
		for (const older of [
			{ state: 'failed', failureReason: 'Insufficient funds' },
			{ state: 'cancelled' },
			{ state: 'pending' },
			// No answer for this attempt at all: a person would have been asked to look.
			{ state: 'captured', amountMinor: 1 },
		] as const) {
			h.setStatus(older);
			expect(await h.service.settle(asked, undefined, NOW)).toEqual(attempt);
		}
		expect(h.attempts.get(attempt.id)).toEqual(attempt);
		expect(h.orders.get('ord_1')?.status).toBe('placed');
		expect(h.calls.told).toEqual(told);
		expect(h.calls.flags).toEqual([]);
	});

	it('leaves it so when the gateway could not be reached', async () => {
		let down = false;
		const { h, asked, attempt } = await paid({
			gateways: (g) => {
				const inr = g.inr as { fetchPaymentStatus: (query: unknown) => Promise<unknown> };
				const answer = inr.fetchPaymentStatus.bind(inr);
				return {
					...g,
					inr: {
						...inr,
						fetchPaymentStatus: async (query: unknown) => {
							if (down) throw new Error('timeout');
							return answer(query);
						},
					},
				};
			},
		});
		down = true;
		expect(await h.service.settle(asked, undefined, NOW)).toEqual(attempt);
	});

	it('says the same as the newer one: recorded once, refunded once', async () => {
		const { h, asked, attempt } = await paid();
		expect(await h.service.settle(asked, undefined, NOW)).toEqual(attempt);
		expect(h.payments).toHaveLength(1);
		const back = harness({ status: { state: 'refunded' } });
		const first = await start(back);
		const refunded = await back.service.settle(first, undefined, NOW);
		expect(refunded.state).toBe('refunded');
		expect(await back.service.settle(first, undefined, NOW)).toEqual(refunded);
	});

	it('refunds nothing once the payment is recorded on the order', async () => {
		const h = harness();
		const asked = await start(h);
		// This asker found the order cancelled; the newer answer has saved the attempt as paid.
		h.orders.set('ord_1', { ...(h.orders.get('ord_1') as Order), status: 'cancelled' });
		const recorded: PaymentAttempt = { ...asked, state: 'captured', gatewayReference: '313012345678' };
		h.attempts.set(asked.id, recorded);
		expect(await h.service.settle(asked, undefined, NOW)).toEqual(recorded);
		expect(h.calls.refunds).toEqual([]);
		expect(h.calls.flags).toEqual([]);
	});
});

describe('an answer that moves the attempt on', () => {
	it('is saved over an older refusal, whose reason stays with it', async () => {
		const h = harness({ status: { state: 'failed', failureReason: 'Insufficient funds' } });
		const asked = await start(h);
		expect(await h.service.settle(asked, undefined, NOW)).toMatchObject({
			state: 'failed',
			failureReason: 'Insufficient funds',
			checks: 1,
		});
		h.setStatus({ state: 'captured' });
		expect(await h.service.settle(asked, undefined, NOW)).toMatchObject({
			state: 'captured',
			failureReason: 'Insufficient funds',
			checks: 2,
		});
	});

	it('takes an authorised payment to captured without recording it again', async () => {
		const h = harness({ status: { state: 'authorized' } });
		const authorised = await h.service.settle(await start(h), undefined, NOW);
		expect(authorised.state).toBe('authorized');
		h.setStatus({ state: 'captured' });
		expect((await h.service.settle(authorised, undefined, NOW)).state).toBe('captured');
		expect(h.payments).toHaveLength(1);
		expect(h.calls.flags).toEqual([]);
	});
});
