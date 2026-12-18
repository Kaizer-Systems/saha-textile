import { expect, test } from '@playwright/test';

import { AdminApi } from '../business-setup';
import { withDatabase } from '../database';
import { COPIES, adminOnEveryCopy, asGateway, expectOnce, needTwoCopies, raceAtOnce } from './copies';
import {
	NEEDS_SIMULATOR,
	SIMULATOR,
	Shopper,
	approveAtPaypal,
	attemptIdOf,
	count,
	ensureSelling,
	paypalOrderOf,
	paypalWebhookFor,
	piece,
	simulator,
	simulatorState,
} from './selling';

/**
 * N-08 (NCOPY-DESIGN §3.4): PayPal's webhook reaches one copy while the buyer's return reaches the other. Each asks PayPal
 * about the order and captures it once approved; PayPal answers a second capture with the first one, and the payment is
 * recorded once by its gateway reference. It must leave one capture at the gateway simulator for the order's
 * PayPal-Request-Id, one payment, the order placed once and one Order confirmed. Runs with the copies on the gateway
 * simulator (`pnpm e2e:stack -- --two-copies`).
 */
test.describe('PayPal’s webhook beside the return across two API copies', () => {
	test.beforeEach(needTwoCopies);

	let dispose = async () => {};
	test.beforeAll(async () => {
		test.setTimeout(120_000);
		const signedIn = await adminOnEveryCopy();
		dispose = signedIn.dispose;
		if (SIMULATOR) await ensureSelling(new AdminApi(signedIn.context));
	});
	test.afterAll(() => dispose());

	test('PayPal’s webhook reaches one copy while the buyer’s return reaches the other', async () => {
		test.skip(!SIMULATOR, NEEDS_SIMULATOR);
		test.setTimeout(120_000);
		const shopper = await Shopper.signIn('amit.sharma.019@example.com');
		try {
			// PayPal turns the dollars it keeps into rupees at its own rate, a little under the market's. The simulator's
			// default rate is above the stack's stored one, which would make PayPal's charges less than nothing; the payment
			// record refuses that (reported separately), so the simulator converts below the stored rate, as PayPal does.
			await simulator('POST', '/simulator/settings', { rates: { USD: 80 } });
			const placed = await shopper.buy([piece('prd_1287')], 'USD');
			const paypalOrder = paypalOrderOf(placed.handoff);
			const attemptId = attemptIdOf(placed.orderNumber);
			const webhook = await paypalWebhookFor(paypalOrder, attemptId);
			await approveAtPaypal(paypalOrder);
			const sendBoth = () =>
				raceAtOnce(2, async (index) =>
					index === 0
						? (
								await shopper.call(
									'POST',
									`/storefront/checkout/attempts/${attemptId}/confirm`,
									{ token: paypalOrder },
									0,
								)
							).status
						: asGateway(`${COPIES[1]}/payments/paypal/webhook`, {
								data: webhook.body,
								headers: webhook.headers,
							}),
				);
			const first = await sendBoth();
			expect(first.map((result) => (result.ok ? result.value : String(result.error)))).toEqual([200, 200]);
			const orderId = placed.orderId;
			await expect
				.poll(() =>
					withDatabase(
						async (db) => (await db.collection('orders').findOne({ _id: orderId as never }))?.['status'],
					),
				)
				.toBe('placed');
			// The return and the webhook once more, at once: nothing new.
			await sendBoth();

			const state = await simulatorState();
			const record = state.paypal[paypalOrder];
			expect(record?.requestId).toBe(attemptId);
			expect(record?.captureId, 'PayPal captured the order').toBeTruthy();
			const captures = state.log.filter(
				(entry) =>
					entry.gateway === 'paypal' &&
					entry.operation === 'captured' &&
					entry.detail.startsWith(`${paypalOrder} `),
			);
			expect(captures, 'captures of the order at PayPal').toHaveLength(1);
			await expectOnce(() => count('payments', { orderId, method: 'gateway' }), 'gateway payment of the order');
			await expectOnce(
				() => count('payments', { gatewayKey: `paypal:${record?.captureId}` }),
				'payment of the PayPal capture',
			);
			const order = await withDatabase((db) => db.collection('orders').findOne({ _id: orderId as never }));
			const history = (order?.['history'] ?? []) as Array<{
				kind: string;
				to: string | null;
				messages: Array<{ channel: string; template: string }>;
			}>;
			expect(history.filter((entry) => entry.kind === 'payment')).toHaveLength(1);
			expect(history.filter((entry) => entry.kind === 'status' && entry.to === 'placed')).toHaveLength(1);
			expect(
				history.flatMap((entry) =>
					entry.messages.filter(
						(message) => message.template === 'order_confirmed' && message.channel === 'email',
					),
				),
				'Order confirmed emails',
			).toHaveLength(1);
			expect(order?.['paymentReview'] ?? null).toBeNull();
		} finally {
			await simulator('POST', '/simulator/settings', { rates: { USD: 84.1 } });
			await shopper.dispose();
		}
	});
});
