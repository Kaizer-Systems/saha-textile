import { expect, test } from '@playwright/test';

import { AdminApi } from '../business-setup';
import { withDatabase } from '../database';
import { COPIES, adminOnEveryCopy, asGateway, needTwoCopies, raceAtOnce, type CopyApi } from './copies';
import {
	NEEDS_SIMULATOR,
	SIMULATOR,
	Shopper,
	adminOrder,
	approveAtPaypal,
	attemptIdOf,
	cancelOrder,
	count,
	ensureSelling,
	orderOf,
	payAtCcavenue,
	paypalOrderOf,
	paypalWebhookFor,
	piece,
	simulator,
	simulatorState,
} from './selling';

/**
 * N-03 and §1.5 note 8 (NCOPY-DESIGN §3.4): every money action sent to both copies at once, as a double click through
 * the edge can: a refund to the card, a refund to the wallet, a payment request's cancel, and a payment that lands
 * while staff cancel its order. Each must leave one accepted refund per refund reference at the gateway simulator, one
 * cancel call, one wallet entry and one refund voucher per action. Runs with the copies on the gateway simulator
 * (`pnpm e2e:stack -- --two-copies`). Each action has its own order, of a product no other spec sells.
 */

/** The statuses of a race's answers, in copy order. */
const statusesOf = (results: Array<{ ok: boolean; value?: { status: number }; error?: unknown }>) =>
	results.map((result) => (result.ok ? (result.value as { status: number }).status : String(result.error)));

/** One copy accepted and the other was refused with a conflict (a stale revision, or the work already done). */
const oneAccepted = (statuses: Array<number | string>) =>
	expect([...statuses].sort(), `answers: ${statuses.join(', ')}`).toEqual([200, 409]);

test.describe('money actions sent twice across two API copies', () => {
	test.describe.configure({ mode: 'serial' });
	test.beforeEach(needTwoCopies);

	let copies: CopyApi[] = [];
	let dispose = async () => {};
	test.beforeAll(async () => {
		test.setTimeout(120_000);
		const signedIn = await adminOnEveryCopy();
		({ copies, dispose } = signedIn);
		if (SIMULATOR) await ensureSelling(new AdminApi(signedIn.context));
	});
	test.afterAll(() => dispose());

	/** A shop order paid at CCAvenue (its return to the first copy); the order id and CCAvenue's tracking id. */
	async function paidAtCcavenue(email: string, productId: string): Promise<{ orderId: string; tracking: string }> {
		const shopper = await Shopper.signIn(email);
		try {
			const placed = await shopper.buy([piece(productId)], 'INR');
			const attemptId = attemptIdOf(placed.orderNumber);
			const answer = await payAtCcavenue(placed.handoff, attemptId);
			expect(await asGateway(`${COPIES[0]}/payments/ccavenue/return`, { form: answer })).toBe(303);
			const { order } = await orderOf(copies[0] as CopyApi, placed.orderId);
			expect(order.status).toBe('placed');
			return {
				orderId: placed.orderId,
				tracking: (await simulatorState()).ccavenue[attemptId]?.tracking as string,
			};
		} finally {
			await shopper.dispose();
		}
	}

	/** Cancel and refund, the same request to both copies at once (one revision, as two tabs would send it). */
	async function cancelAndRefundTwice(
		orderId: string,
		refund: Record<string, unknown>,
	): Promise<Array<number | string>> {
		const { order } = await orderOf(copies[0] as CopyApi, orderId);
		const body = {
			comment: null,
			cancel: { reason: 'customerAsked', note: null },
			revision: order.revision,
			refund,
		};
		return statusesOf(
			await raceAtOnce(2, (index) =>
				(copies[index] as CopyApi).call('POST', `/admin/orders/${orderId}/cancel-and-refund`, { data: body }),
			),
		);
	}

	/** The refund vouchers of an order's payments. */
	const vouchersOf = async (orderId: string) => {
		const ids = await withDatabase(async (db) =>
			(await db.collection('payments').find({ orderId }).project({ _id: 1 }).toArray()).map((row) => row['_id']),
		);
		return count('refundVouchers', { paymentId: { $in: ids } });
	};

	test('a refund to the card sent to both copies at once is refunded once at the gateway', async () => {
		test.skip(!SIMULATOR, NEEDS_SIMULATOR);
		test.setTimeout(120_000);
		const { orderId, tracking } = await paidAtCcavenue('sonia.sharma.020@example.com', 'prd_1286');
		oneAccepted(await cancelAndRefundTwice(orderId, { how: 'gateway' }));
		// Both again, later: the order is cancelled and refunded already.
		expect(await cancelAndRefundTwice(orderId, { how: 'gateway' })).not.toContain(200);
		const refunds = (await simulatorState()).refunds.filter((refund) => refund.paymentReference === tracking);
		expect(refunds, 'refunds at CCAvenue for the payment').toHaveLength(1);
		expect(await vouchersOf(orderId), 'refund vouchers').toBe(1);
	});

	test('a refund to the wallet sent to both copies at once makes one wallet entry', async () => {
		test.skip(!SIMULATOR, NEEDS_SIMULATOR);
		test.setTimeout(120_000);
		const { orderId, tracking } = await paidAtCcavenue('shreya.sharma.026@example.com', 'prd_1285');
		oneAccepted(
			await cancelAndRefundTwice(orderId, {
				how: 'wallet',
				buyerAsked: { how: 'whatsapp', words: 'Please put the money in my wallet' },
			}),
		);
		expect(await count('walletEntries', { orderId, kind: 'refund' }), 'wallet refund entries').toBe(1);
		expect(await vouchersOf(orderId), 'refund vouchers').toBe(1);
		const refunds = (await simulatorState()).refunds.filter((refund) => refund.paymentReference === tracking);
		expect(refunds, 'refunds at CCAvenue (the money went to the wallet)').toEqual([]);
	});

	test('a payment request’s cancel sent to both copies at once calls PayPal once', async () => {
		test.skip(!SIMULATOR, NEEDS_SIMULATOR);
		// Found by this race (19 Dec 2026): cancel() checks that the request is active, calls PayPal, and only then saves,
		// so both copies call PayPal's cancel (the order write refuses the second). Expected to fail until the request is
		// claimed before the call; Playwright then reports it as passing unexpectedly, and this line goes.
		test.fail(true, 'both copies call PayPal’s cancel: the request is not claimed before the call');
		test.setTimeout(120_000);
		const one = copies[0] as CopyApi;
		const orderId = await adminOrder(one, 'prd_1284', { method: 'paymentLink' }, 'USD');
		try {
			// The screen sends the request once the order is saved: the whole amount due, in dollars, through PayPal.
			const { order } = await orderOf(one, orderId);
			const request = await one.ok<{ id: string; gatewayRequestId: string; status: string }>(
				'POST',
				`/admin/orders/${orderId}/requests`,
				{
					amountINR: (order['balance'] as { dueINR: number }).dueINR,
					currency: 'USD',
					validDays: 7,
					revision: order.revision,
				},
			);
			expect(request.status).toBe('active');
			const invoice = request.gatewayRequestId;
			const statuses = statusesOf(
				await raceAtOnce(2, (index) =>
					(copies[index] as CopyApi).call(
						'POST',
						`/admin/orders/${orderId}/requests/${request.id}/cancel`,
						{},
					),
				),
			);
			oneAccepted(statuses);
			const cancels = (await simulatorState()).log.filter(
				(entry) =>
					entry.gateway === 'paypal' && entry.detail.includes(`/v2/invoicing/invoices/${invoice}/cancel`),
			);
			expect(cancels, 'cancel calls to PayPal for the request').toHaveLength(1);
		} finally {
			await cancelOrder(one, orderId);
		}
	});

	test('a PayPal payment that lands while staff cancel its order goes back once, to the wallet', async () => {
		test.skip(!SIMULATOR, NEEDS_SIMULATOR);
		// Found by this race (19 Dec 2026, every local run): the copy taking the payment reads the order before the cancel
		// and saves the payment after it, inside the transaction that re-reads the order (record() in
		// shop-payments.service.ts). It records the money on the cancelled order and neither refunds it nor flags it for a
		// person. Expected to fail until record() sends a cancelled order to the refund path; then this line goes.
		test.fail(true, 'a payment saved after the cancel stays on the cancelled order with no refund and no flag');
		test.setTimeout(180_000);
		const shopper = await Shopper.signIn('varun.sharma.037@example.com');
		// PayPal's own rate, under the stored one (see the PayPal race).
		await simulator('POST', '/simulator/settings', { rates: { USD: 80 } });
		const outcomes: string[] = [];
		try {
			// The cancel goes a moment after PayPal's webhook in each round, so the rounds meet the payment at different steps.
			for (const lateMs of [0, 10, 25]) {
				const placed = await shopper.buy([piece('prd_1283')], 'USD');
				const paypalOrder = paypalOrderOf(placed.handoff);
				const attemptId = attemptIdOf(placed.orderNumber);
				const webhook = await paypalWebhookFor(paypalOrder, attemptId);
				await approveAtPaypal(paypalOrder);
				const { order } = await orderOf(copies[0] as CopyApi, placed.orderId);
				await raceAtOnce(2, async (index) => {
					if (index === 1)
						return asGateway(`${COPIES[1]}/payments/paypal/webhook`, {
							data: webhook.body,
							headers: webhook.headers,
						});
					await new Promise((done) => setTimeout(done, lateMs));
					return (copies[0] as CopyApi).call('POST', `/admin/orders/${placed.orderId}/status`, {
						data: {
							to: 'cancelled',
							cancel: { reason: 'paymentNotReceived', note: null },
							comment: null,
							shipped: null,
							delivered: null,
							lineIds: [],
							revision: order.revision,
						},
					});
				});
				// The buyer's return and PayPal's webhook again, to both copies at once.
				await raceAtOnce(2, (index) =>
					index === 0
						? shopper
								.call(
									'POST',
									`/storefront/checkout/attempts/${attemptId}/confirm`,
									{ token: paypalOrder },
									0,
								)
								.then((answer) => answer.status)
						: asGateway(`${COPIES[1]}/payments/paypal/webhook`, {
								data: webhook.body,
								headers: webhook.headers,
							}),
				);
				const state = await simulatorState();
				const captureId = state.paypal[paypalOrder]?.captureId;
				expect(captureId, 'PayPal captured the order once approved').toBeTruthy();
				expect(
					state.log.filter(
						(entry) => entry.operation === 'captured' && entry.detail.startsWith(`${paypalOrder} `),
					),
					'captures at PayPal',
				).toHaveLength(1);
				expect(state.refunds.filter((refund) => refund.paymentReference === captureId)).toEqual([]);
				const orderId = placed.orderId;
				expect(await count('payments', { orderId, method: 'gateway' }), 'gateway payments').toBe(1);
				const final = await withDatabase((db) => db.collection('orders').findOne({ _id: orderId as never }));
				const wallet = await count('walletEntries', { orderId, kind: 'refund' });
				const vouchers = await vouchersOf(orderId);
				outcomes.push(
					`${lateMs} ms: ${String(final?.['status'])}, ${wallet} wallet refund, ${vouchers} voucher`,
				);
				// Whichever came first: cancelled with the money back in the wallet once, or placed with nothing given back.
				const back = final?.['status'] === 'cancelled' ? 1 : 0;
				expect(wallet, outcomes.join('; ')).toBe(back);
				expect(vouchers, outcomes.join('; ')).toBe(back);
			}
		} finally {
			test.info().annotations.push({ type: 'rounds', description: outcomes.join('; ') });
			await simulator('POST', '/simulator/settings', { rates: { USD: 84.1 } });
			await shopper.dispose();
		}
	});
});
