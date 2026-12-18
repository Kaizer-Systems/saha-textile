import { expect, test } from '@playwright/test';

import { AdminApi } from '../business-setup';
import { withDatabase } from '../database';
import { COPIES, adminOnEveryCopy, asGateway, expectOnce, needTwoCopies, raceAtOnce } from './copies';
import {
	NEEDS_SIMULATOR,
	SIMULATOR,
	Shopper,
	attemptIdOf,
	count,
	ensureSelling,
	giftCardDesign,
	giftCardLine,
	payAtCcavenue,
	piece,
	raceCoupon,
	simulatorState,
} from './selling';

/**
 * N-07 and N-08 (NCOPY-DESIGN §3.4): CCAvenue's return and its server notice for one payment arrive at different copies
 * at the same moment. Both run the same settle; the payment is recorded once by its gateway reference and the order's
 * after-placing steps run once, for whichever copy marks it (MC-12, fc36209e4). It must leave one payment, the bag
 * cleared, the coupon counted once (one use row), one gift card for the bought card line, at most one receipt journal,
 * one Order confirmed, and the order paid exactly its total. Runs with the copies on the gateway simulator (`pnpm e2e:stack -- --two-copies`).
 */
test.describe('CCAvenue’s return and server notice across two API copies', () => {
	test.beforeEach(needTwoCopies);

	let api: AdminApi;
	let dispose = async () => {};
	test.beforeAll(async () => {
		test.setTimeout(120_000);
		const signedIn = await adminOnEveryCopy();
		dispose = signedIn.dispose;
		api = new AdminApi(signedIn.context);
		if (SIMULATOR) await ensureSelling(api);
	});
	test.afterAll(() => dispose());

	test('CCAvenue’s return and its server notice for one payment arrive at different copies at the same moment', async () => {
		test.skip(!SIMULATOR, NEEDS_SIMULATOR);
		test.setTimeout(120_000);
		const [design, coupon] = [await giftCardDesign(api), await raceCoupon(api)];
		const shopper = await Shopper.signIn('sahil.sharma.014@example.com');
		try {
			const placed = await shopper.buy([piece('prd_1288'), giftCardLine(design)], 'INR', [coupon]);
			const answer = await payAtCcavenue(placed.handoff, attemptIdOf(placed.orderNumber));
			const sendBoth = () =>
				raceAtOnce(2, (index) =>
					index === 0
						? asGateway(`${COPIES[0]}/payments/ccavenue/return`, { form: answer })
						: asGateway(`${COPIES[1]}/payments/ccavenue/notify`, { form: answer }),
				);
			const first = await sendBoth();
			expect(first.map((result) => (result.ok ? result.value : String(result.error)))).toEqual([303, 200]);

			const orderId = placed.orderId;
			const status = () =>
				withDatabase(
					async (db) => (await db.collection('orders').findOne({ _id: orderId as never }))?.['status'],
				);
			await expect.poll(status).toBe('placed');
			// The gift card is issued after the order is placed: wait for it before counting.
			await expect.poll(() => count('giftCards', { orderId }), { timeout: 15_000 }).toBeGreaterThan(0);
			// CCAvenue says it again, to both copies at once: nothing new.
			await sendBoth();

			await expectOnce(() => count('payments', { orderId, method: 'gateway' }), 'gateway payment of the order');
			await expectOnce(() => count('couponUses', { orderId }), 'coupon use of the order');
			const couponRow = await withDatabase((db) => db.collection('coupons').findOne({ code: coupon }));
			expect(couponRow?.['usedCount'], 'the coupon’s use count').toBe(1);
			await expectOnce(() => count('giftCards', { orderId, kind: 'sold' }), 'gift card sold on the order');
			const payment = await withDatabase((db) =>
				db.collection('payments').findOne({ orderId, method: 'gateway' }),
			);
			// The receipt journal is keyed by the payment (none when the books are not set up to take it).
			expect(
				await count('journalVouchers', { idempotencyKey: { $regex: String(payment?.['_id']) } }),
				'receipt journals of the payment',
			).toBeLessThanOrEqual(1);
			// The order's history: paid once, placed once, Order confirmed sent once, nothing for a person to check.
			const order = await withDatabase((db) => db.collection('orders').findOne({ _id: orderId as never }));
			const history = (order?.['history'] ?? []) as Array<{
				kind: string;
				to: string | null;
				messages: Array<{ channel: string; template: string }>;
			}>;
			expect(history.filter((entry) => entry.kind === 'payment')).toHaveLength(1);
			expect(history.filter((entry) => entry.kind === 'status' && entry.to === 'placed')).toHaveLength(1);
			const confirmed = history.flatMap((entry) =>
				entry.messages.filter(
					(message) => message.template === 'order_confirmed' && message.channel === 'email',
				),
			);
			expect(confirmed, 'Order confirmed emails').toHaveLength(1);
			expect(order?.['paymentReview'] ?? null).toBeNull();
			expect((order?.['balance'] as { paidINR: number; totalINR: number }).paidINR).toBe(
				(order?.['balance'] as { totalINR: number }).totalINR,
			);
			const bag = await shopper.ok<{ lines?: unknown[] } | null>('GET', '/cart/current');
			expect(bag?.lines ?? [], 'the bag after the order').toEqual([]);
			// The gateway took one payment and gave nothing back.
			const state = await simulatorState();
			const tracking = state.ccavenue[attemptIdOf(placed.orderNumber)]?.tracking;
			expect(state.refunds.filter((refund) => refund.paymentReference === tracking)).toEqual([]);
		} finally {
			await shopper.dispose();
		}
	});
});
