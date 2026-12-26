import { ConflictException } from '@nestjs/common';
import { Order, OrderSettings, type OrderPayment } from '@saha-textile/contracts';
import { describe, expect, it } from 'vitest';

import { harness, makeOrder } from './shop-payments-harness';

/** The customer wallet as a way to pay (owner, 29 Nov): its share, an order it pays in full, and its return. */

const NOW = new Date('2026-11-29T10:00:00.000Z');
const withBuyer = (over: Record<string, unknown> = {}) =>
	Order.parse({ ...makeOrder(over), buyer: { kind: 'person', customerId: 'cus_1', name: 'Kavya Sharma' } });

function walletHarness(options: { short?: boolean; boom?: boolean; currency?: string } = {}) {
	const moves: unknown[] = [];
	const posted: unknown[] = [];
	const refunded: unknown[] = [];
	const h = harness({
		order: withBuyer({ currency: options.currency ?? 'INR' }),
		books: { paymentReceived: async (payment: OrderPayment) => void posted.push(payment.id) },
		refundVouchers: {
			automatic: async (_order: Order, payment: OrderPayment) => {
				if (options.boom) throw new Error('no location');
				refunded.push(payment.id);
				return {};
			},
		},
		orderSettings: { get: async () => OrderSettings.parse({ cancelUnpaidShopOrdersAfterHours: 24 }) },
		wallet: {
			move: async (input: unknown) => {
				if (options.short) throw new Error('wallet_balance_short');
				moves.push(input);
				return input;
			},
		},
		ledger: { ensureRoleLedger: async () => 'led_wallet' },
	});
	return { ...h, moves, posted, refunded };
}

describe('the wallet’s share of an order', () => {
	it('is a received payment with its receipt and posting, and a spend on the wallet', async () => {
		const h = walletHarness();
		const order = h.orders.get('ord_1') as Order;
		const payment = await h.service.spendWallet(order, { takesINR: 5_000, takes: 5_000 }, {} as never, NOW);
		expect(payment).toMatchObject({
			method: 'wallet',
			state: 'received',
			amountINR: 5_000,
			ledgerId: 'led_wallet',
			receiptNumber: expect.any(String),
		});
		expect(h.moves).toEqual([
			expect.objectContaining({ customerId: 'cus_1', kind: 'spent', amountINR: 5_000, by: 'cus_1' }),
		]);
		expect(h.posted).toEqual([payment.id]);
	});

	it('stops Pay when the balance was spent elsewhere meanwhile, and passes on anything else', async () => {
		const h = walletHarness({ short: true });
		const order = h.orders.get('ord_1') as Order;
		await expect(
			h.service.spendWallet(order, { takesINR: 5_000, takes: 5_000 }, {} as never, NOW),
		).rejects.toMatchObject({
			response: { issues: [expect.objectContaining({ code: 'wallet_balance_changed' })] },
		});
		const broken = harness({
			order: withBuyer(),
			wallet: { move: async () => Promise.reject(new Error('db down')) },
			ledger: { ensureRoleLedger: async () => 'led_wallet' },
		});
		await expect(
			broken.service.spendWallet(
				broken.orders.get('ord_1') as Order,
				{ takesINR: 1, takes: 1 },
				{} as never,
				NOW,
			),
		).rejects.toThrow('db down');
	});

	it('is refused without a wallet, a ledger service or a customer', async () => {
		const bare = harness({ order: withBuyer() });
		await expect(
			bare.service.spendWallet(bare.orders.get('ord_1') as Order, { takesINR: 1, takes: 1 }, {} as never, NOW),
		).rejects.toBeInstanceOf(ConflictException);
		const h = walletHarness();
		const guest = { ...(h.orders.get('ord_1') as Order), buyer: undefined };
		await expect(h.service.spendWallet(guest, { takesINR: 1, takes: 1 }, {} as never, NOW)).rejects.toBeInstanceOf(
			ConflictException,
		);
	});

	it('leaves the gateway only what the wallet didn’t pay, in rupees and in pounds', async () => {
		const h = walletHarness();
		const order = h.orders.get('ord_1') as Order;
		await h.service.spendWallet(order, { takesINR: 5_000, takes: 5_000 }, {} as never, NOW);
		const attempt = await h.service.start(order, 'en', NOW);
		expect(attempt).toMatchObject({
			amountINR: order.totalINR - 5_000,
			amountMinor: (order.totalINR - 5_000) * 100,
		});
		const gbp = walletHarness({ currency: 'GBP' });
		const pounds = gbp.orders.get('ord_1') as Order;
		await gbp.service.spendWallet(pounds, { takesINR: 5_000, takes: 49.82 }, {} as never, NOW);
		const second = await gbp.service.start(pounds, 'en', NOW);
		expect(second.amountMinor).toBe(Math.round((pounds.totalPaid - 49.82) * 100));
	});

	it('places an order it pays in full, and tells the shopper; one it doesn’t place stays as it was', async () => {
		const h = walletHarness();
		const order = h.orders.get('ord_1') as Order;
		await h.service.spendWallet(order, { takesINR: order.totalINR, takes: order.totalINR }, {} as never, NOW);
		const placed = await h.service.placeWhenNothingDue(order, NOW);
		expect(placed.status).toBe('placed');
		expect(h.calls.told).toContain('awaiting_payment→placed');
		const part = walletHarness();
		const waiting = part.orders.get('ord_1') as Order;
		await part.service.spendWallet(waiting, { takesINR: 100, takes: 100 }, {} as never, NOW);
		expect((await part.service.placeWhenNothingDue(waiting, NOW)).status).toBe('awaiting_payment');
		expect(part.calls.told).toEqual([]);
	});
});

describe('an unpaid shop order cancelled after a day', () => {
	const DAY_LATER = new Date('2026-11-30T11:00:00.000Z');

	it('gives the wallet’s share back in the same step as the cancel, and leaves the order for the next round when it can’t', async () => {
		for (const boom of [false, true]) {
			const h = walletHarness({ boom });
			const order = { ...(h.orders.get('ord_1') as Order), lastPayAt: NOW.toISOString(), holdUntil: null };
			h.orders.set('ord_1', order);
			const share = await h.service.spendWallet(order, { takesINR: 100, takes: 100 }, {} as never, NOW);
			expect((await h.service.sweep(DAY_LATER)).cancelled).toBe(boom ? 0 : 1);
			expect(h.refunded).toEqual(boom ? [] : [share.id]);
		}
	});
});

describe('the unpaid sweep pages past orders it has to leave (review B12)', () => {
	it('reaches a newer order even when older ones fill a whole page', async () => {
		const h = harness({
			orderSettings: { get: async () => OrderSettings.parse({ cancelUnpaidShopOrdersAfterHours: 24 }) },
		});
		const base = { ...(h.orders.get('ord_1') as Order), lastPayAt: '2026-11-28T10:00:00.000Z', holdUntil: null };
		h.orders.delete('ord_1');
		const review = { attemptId: 'att_x', reason: 'amountMismatch', at: '2026-11-28T10:00:00.000Z' };
		h.orders.set('ord_a', { ...base, id: 'ord_a', createdAt: '2026-11-28T09:00:00.000Z', paymentReview: review });
		h.orders.set('ord_b', { ...base, id: 'ord_b', createdAt: '2026-11-28T09:01:00.000Z', paymentReview: review });
		h.orders.set('ord_c', { ...base, id: 'ord_c', createdAt: '2026-11-28T09:02:00.000Z' });
		expect((await h.service.sweep(new Date('2026-11-30T11:00:00.000Z'), 1)).cancelled).toBe(1);
		expect(h.orders.get('ord_c')?.status).toBe('cancelled');
	});
});

describe('a paid order that can’t keep its pieces, with a wallet share', () => {
	it('says which balances paid a share of an order, promotional gift card money too', async () => {
		const h = walletHarness();
		const order = h.orders.get('ord_1') as Order;
		expect(await h.service.balancesOn(order)).toEqual({ wallet: false, giftCards: false });
		const share = await h.service.spendWallet(order, { takesINR: 100, takes: 100 }, {} as never, NOW);
		expect(await h.service.balancesOn(order)).toEqual({ wallet: true, giftCards: false });
		h.payments.push({ ...share, id: 'pay_gift', method: 'giftCard' });
		expect(await h.service.balancesOn(order)).toEqual({ wallet: true, giftCards: true });
		// Gone back already: no share of this order any more.
		h.payments.splice(0, h.payments.length, { ...share, state: 'refunded' });
		expect(await h.service.balancesOn(order)).toEqual({ wallet: false, giftCards: false });
		const discounted = { ...order, giftCardDiscounts: [{ cardId: 'gc_1' }] as never };
		expect(await h.service.balancesOn(discounted)).toEqual({ wallet: false, giftCards: true });
	});

	it('gives the wallet share back as the order is cancelled (sold out before the payment landed)', async () => {
		const h = walletHarness();
		const before = h.orders.get('ord_1') as Order;
		const order = { ...before, holdUntil: null, lines: before.lines.map((line) => ({ ...line, held: false })) };
		h.orders.set('ord_1', order);
		const share = await h.service.spendWallet(order, { takesINR: 2_000, takes: 2_000 }, {} as never, NOW);
		const sold = harness({
			order: h.orders.get('ord_1') as Order,
			soldOut: ['l1'],
			refundVouchers: {
				automatic: async (_o: Order, payment: OrderPayment) => (h.refunded.push(payment.id), { id: 'rf' }),
			},
		});
		sold.payments.push(...h.payments);
		const attempt = await sold.service.start(sold.orders.get('ord_1') as Order, 'en', NOW);
		await sold.service.settle(attempt, undefined, NOW);
		expect(h.refunded).toContain(share.id);
	});

	it('refunds a late payment, never reopening the order, once its wallet share went back', async () => {
		const h = walletHarness();
		const order = h.orders.get('ord_1') as Order;
		const share = await h.service.spendWallet(order, { takesINR: 100, takes: 100 }, {} as never, NOW);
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
		});
		late.payments.push({ ...(h.payments.find((p) => p.id === share.id) as OrderPayment), state: 'refunded' });
		const attempt = await late.service.start(late.orders.get('ord_1') as Order, 'en', NOW);
		await late.service.settle(attempt, undefined, NOW);
		expect(late.calls.refunds).toHaveLength(1);
		expect((late.orders.get('ord_1') as Order).status).toBe('cancelled');
	});
});
