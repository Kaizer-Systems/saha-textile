import { afterEach, describe, expect, it } from 'vitest';

import type { RunningSimulator } from '../src/index.ts';
import { control, PAYPAL_PAGES, postForm, receiver, simulatorWithAdapters } from './support.ts';

/** The real PayPal adapter (Orders v2, refunds, webhooks, disputes, Invoicing v2) against the simulator. */

let running: RunningSimulator | null = null;
afterEach(async () => {
	await running?.close();
	running = null;
});

async function setUp(settings = {}, timeoutMs?: number) {
	const parts = await simulatorWithAdapters(settings, timeoutMs);
	running = parts.simulator;
	return parts;
}

const SHOP = 'https://localhost:4832/en/checkout/payment-return?attempt=ST-PP-1';

async function start(paypal: Awaited<ReturnType<typeof setUp>>['paypal'], attemptId = 'ST-PP-1', currency = 'USD') {
	const intent = await paypal.createPayment({
		attemptId,
		amountMinor: 2500,
		currency,
		returnUrl: SHOP,
		cancelUrl: `${SHOP}&cancelled=1`,
	});
	if (intent.handoff.kind !== 'redirect') throw new Error('expected a redirect');
	return { intent, approveUrl: intent.handoff.url, orderId: intent.auditRecord['paypal_order_id'] as string };
}

describe('a PayPal payment on the simulator', () => {
	it('approves on the payer page, returns to the shop and captures with PayPal’s figures', async () => {
		const { simulator, paypal } = await setUp();
		const { approveUrl, orderId } = await start(paypal);
		// PayPal's own payer page, as PayPal links it; the redirect (a browser test: the routing) brings it here.
		expect(approveUrl).toBe(`${PAYPAL_PAGES}/checkoutnow?token=${orderId}`);
		await expect(
			paypal.fetchPaymentStatus({ attemptId: 'ST-PP-1', gatewayReference: orderId }),
		).resolves.toMatchObject({
			state: 'pending',
		});
		const page = await (await fetch(approveUrl)).text();
		expect(page).toContain('USD 25.00');
		const back = await postForm(`${simulator.address}/simulator/paypal/approve/${orderId}`, { outcome: 'approve' });
		expect(back.status).toBe(303);
		expect(back.headers.get('location')).toBe(`${SHOP}&token=${orderId}&PayerID=LOCALPAYER01`);
		await expect(paypal.verifyCallback({ attempt: 'ST-PP-1', token: orderId })).resolves.toMatchObject({
			state: 'pending',
		});
		const report = await paypal.fetchPaymentStatus({ attemptId: 'ST-PP-1', gatewayReference: orderId });
		expect(report).toMatchObject({
			state: 'captured',
			amountMinor: 2500,
			currency: 'USD',
			receivable: { grossAmount: 25, fee: 1.4, net: 23.6, receivableINR: 1984.76, exchangeRate: { value: 84.1 } },
		});
		// Captured once: asking again reads the same capture.
		await expect(
			paypal.fetchPaymentStatus({ attemptId: 'ST-PP-1', gatewayReference: orderId }),
		).resolves.toMatchObject({
			gatewayReference: report?.gatewayReference,
		});
		// The approval page after approval sends the payer straight back.
		expect((await fetch(approveUrl, { redirect: 'manual' })).status).toBe(303);
		// The same request id gives the same order.
		const again = await start(paypal);
		expect(again.orderId).toBe(orderId);
	});

	it('plays a held capture, a declined card, a cancel and an abandoned page', async () => {
		const { simulator, paypal } = await setUp();
		await control(simulator, '/simulator/plans', { gateway: 'paypal', outcome: 'approvePending', match: 'ST-H' });
		await control(simulator, '/simulator/plans', { gateway: 'paypal', outcome: 'approveDeclined', match: 'ST-D' });
		await control(simulator, '/simulator/plans', { gateway: 'paypal', outcome: 'cancel', match: 'ST-C' });
		await control(simulator, '/simulator/plans', { gateway: 'paypal', outcome: 'abandon', match: 'ST-A' });
		const held = await start(paypal, 'ST-H-1');
		expect((await fetch(held.approveUrl, { redirect: 'manual' })).headers.get('location')).toContain('PayerID=');
		const report = await paypal.fetchPaymentStatus({ attemptId: 'ST-H-1', gatewayReference: held.orderId });
		expect(report).toMatchObject({ state: 'pending' });
		const settled = await control(simulator, `/simulator/paypal/captures/${report?.gatewayReference}`, {
			status: 'COMPLETED',
		});
		expect(settled.body).toMatchObject({ webhook: null });
		const denied = await control(simulator, `/simulator/paypal/captures/${report?.gatewayReference}`, {
			status: 'DECLINED',
		});
		expect(denied.status).toBe(200);
		expect((await control(simulator, '/simulator/paypal/captures/NONE', {})).status).toBe(404);
		const declined = await start(paypal, 'ST-D-1');
		await fetch(declined.approveUrl, { redirect: 'manual' });
		await expect(
			paypal.fetchPaymentStatus({ attemptId: 'ST-D-1', gatewayReference: declined.orderId }),
		).rejects.toMatchObject({
			failure: 'rejected',
		});
		const cancelled = await start(paypal, 'ST-C-1');
		expect((await fetch(cancelled.approveUrl, { redirect: 'manual' })).headers.get('location')).toBe(
			`${SHOP}&cancelled=1&token=${cancelled.orderId}`,
		);
		const abandoned = await start(paypal, 'ST-A-1');
		expect(await (await fetch(abandoned.approveUrl)).text()).toContain('left without going back');
		expect(await (await fetch(`${simulator.address}/checkoutnow?token=NONE`)).text()).toContain('does not exist');
		expect(
			await (await postForm(`${simulator.address}/simulator/paypal/approve/${abandoned.orderId}`, {})).text(),
		).toContain('left without going back');
		expect(await (await postForm(`${simulator.address}/simulator/paypal/approve/NONE`, {})).text()).toContain(
			'not waiting for the payer',
		);
	});

	it('refunds once per request id, and never more than was paid', async () => {
		const { simulator, paypal } = await setUp();
		await control(simulator, '/simulator/plans', { gateway: 'paypal', outcome: 'approve' });
		const { approveUrl, orderId } = await start(paypal);
		await fetch(approveUrl, { redirect: 'manual' });
		const capture = (await paypal.fetchPaymentStatus({ attemptId: 'ST-PP-1', gatewayReference: orderId }))
			?.gatewayReference as string;
		const refund = (refundReference: string, amountMinor: number) =>
			paypal.refundPayment({ gatewayReference: capture, refundReference, amountMinor, currency: 'USD' });
		const first = await refund('RF1', 1000);
		expect(first).toMatchObject({ outcome: 'accepted' });
		await expect(refund('RF1', 1000)).resolves.toMatchObject({ auditRecord: first.auditRecord });
		await expect(refund('RF2', 2000)).resolves.toMatchObject({ outcome: 'refused', refusalCode: '422' });
		await expect(
			paypal.refundPayment({ gatewayReference: 'NONE', refundReference: 'RF3', amountMinor: 1, currency: 'USD' }),
		).rejects.toMatchObject({ failure: 'unavailable' });
		const raw = (body: unknown, headers: Record<string, string> = {}) =>
			fetch(`${simulator.address}/v2/payments/captures/${capture}/refund`, {
				method: 'POST',
				headers: { authorization: `Bearer ${simulator.store.state.tokens[0]}`, ...headers },
				body: JSON.stringify(body),
			});
		expect((await raw({})).status).toBe(201);
		expect((await raw({})).status).toBe(422);
		await control(simulator, `/simulator/paypal/captures/${capture}`, { status: 'PENDING' });
		expect((await raw({ amount: { value: '1.00' } }, { 'paypal-request-id': 'X' })).status).toBe(422);
	});

	it('signs its webhooks so the adapter’s check passes, and only those', async () => {
		const hooks = await receiver();
		const { simulator, paypal } = await setUp({ paypalWebhookUrl: `${hooks.url}/payments/paypal/webhook` });
		try {
			await control(simulator, '/simulator/plans', { gateway: 'paypal', outcome: 'approvePending' });
			const { approveUrl, orderId } = await start(paypal);
			await fetch(approveUrl, { redirect: 'manual' });
			const sent = await control(simulator, '/simulator/paypal/webhooks', {
				eventType: 'CHECKOUT.ORDER.APPROVED',
				orderId,
			});
			expect(sent.body).toMatchObject({ status: 200 });
			const capture = (await paypal.fetchPaymentStatus({ attemptId: 'ST-PP-1', gatewayReference: orderId }))
				?.gatewayReference as string;
			const settled = await control(simulator, `/simulator/paypal/captures/${capture}`, {
				status: 'COMPLETED',
				webhook: true,
			});
			expect(settled.body).toMatchObject({ webhook: { status: 200 } });
			await control(simulator, `/simulator/paypal/captures/${capture}`, { status: 'DECLINED', webhook: true });
			const [approved, completed, denied] = hooks.received;
			expect(JSON.parse(approved?.body ?? '{}')).toMatchObject({
				event_type: 'CHECKOUT.ORDER.APPROVED',
				resource: { id: orderId, purchase_units: [{ custom_id: 'ST-PP-1' }] },
			});
			expect(JSON.parse(completed?.body ?? '{}')).toMatchObject({
				event_type: 'PAYMENT.CAPTURE.COMPLETED',
				resource: {
					id: capture,
					custom_id: 'ST-PP-1',
					supplementary_data: { related_ids: { order_id: orderId } },
				},
			});
			expect(JSON.parse(denied?.body ?? '{}')).toMatchObject({ event_type: 'PAYMENT.CAPTURE.DENIED' });
			await expect(paypal.verifyWebhook(completed?.headers ?? {}, completed?.body ?? '')).resolves.toBe(true);
			const forged = { ...completed?.headers, 'paypal-transmission-sig': 'forged' };
			await expect(paypal.verifyWebhook(forged, completed?.body ?? '')).resolves.toBe(false);
			expect(
				(await control(simulator, '/simulator/paypal/webhooks', { eventType: 'X', orderId: 'NONE' })).status,
			).toBe(400);
			expect((await control(simulator, '/simulator/paypal/webhooks', { orderId })).status).toBe(400);
			const dispute = await control(simulator, '/simulator/paypal/disputes', {
				captureId: capture,
				chargeback: true,
				webhook: true,
			});
			expect(dispute.body).toMatchObject({
				dispute: {
					dispute_life_cycle_stage: 'CHARGEBACK',
					disputed_transactions: [{ seller_transaction_id: capture }],
				},
				webhook: { status: 200 },
			});
			await control(simulator, '/simulator/paypal/disputes', {
				captureId: capture,
				value: '5.00',
				reason: 'NOT_AS_DESCRIBED',
			});
			await expect(paypal.listDisputes('2026-01-01T00:00:00Z')).resolves.toMatchObject([
				{ dispute_amount: { value: '25.00' } },
				{ dispute_amount: { value: '5.00' }, dispute_life_cycle_stage: 'INQUIRY', reason: 'NOT_AS_DESCRIBED' },
			]);
			expect((await control(simulator, '/simulator/paypal/disputes', { captureId: 'NONE' })).status).toBe(404);
			const token = simulator.store.state.tokens[0] as string;
			expect(
				(
					await fetch(`${simulator.address}/v1/customer/disputes/NONE`, {
						headers: { authorization: `Bearer ${token}` },
					})
				).status,
			).toBe(404);
		} finally {
			await hooks.close();
		}
	});

	it('cannot send a webhook without an address, and counts a dead address as 0', async () => {
		const { simulator, paypal } = await setUp({ paypalWebhookUrl: 'http://127.0.0.1:1/hook' });
		const { orderId } = await start(paypal);
		expect(
			(await control(simulator, '/simulator/paypal/webhooks', { eventType: 'CHECKOUT.ORDER.APPROVED', orderId }))
				.body,
		).toMatchObject({ status: 0 });
		await simulator.close();
		running = null;
		const quiet = await setUp();
		const second = await start(quiet.paypal);
		const answer = await control(quiet.simulator, '/simulator/paypal/webhooks', {
			eventType: 'CHECKOUT.ORDER.APPROVED',
			orderId: second.orderId,
		});
		expect(answer).toMatchObject({
			status: 500,
			body: { error: expect.stringContaining('No PayPal webhook address') },
		});
	});

	it('drafts, sends, reads, pays and cancels invoices (Invoicing v2)', async () => {
		const { simulator, paypal } = await setUp();
		const input = {
			reference: 'ST-INV-1/Q1',
			orderNumber: 'ST-INV-1',
			currency: 'GBP',
			amountMinor: 3444,
			customer: { name: 'Pia', email: 'pia@example.test', mobile: null },
			validDays: 7,
			emailSubject: 'Pay',
			smsText: null,
			items: [{ name: 'Saree', quantity: 2, unitAmountMinor: 1722 }],
		};
		const created = await paypal.createPaymentRequest(input);
		expect(created.url).toBe(`${PAYPAL_PAGES}/simulator/paypal/invoices/${created.gatewayRequestId}`);
		await expect(paypal.fetchPaymentRequestStatus(created.gatewayRequestId)).resolves.toMatchObject({
			state: 'open',
		});
		// The same number again: PayPal refuses it, and the adapter tries once more with a suffix.
		const second = await paypal.createPaymentRequest(input);
		expect(second.auditRecord['invoice_number']).toMatch(/^ST-INV-1\/Q1-[0-9A-F]{4}$/);
		// Our invoices allow no part payment, so PayPal takes only the whole amount from the payer (A-42's lesson).
		const short = await control(simulator, `/simulator/paypal/invoices/${created.gatewayRequestId}/pay`, {
			value: '10.00',
		});
		expect(short).toMatchObject({ status: 409, body: { error: expect.stringContaining('whole amount') } });
		await control(simulator, `/simulator/paypal/invoices/${created.gatewayRequestId}/pay`, {
			value: '10.00',
			status: 'MARKED_AS_PARTIALLY_PAID',
		});
		await expect(paypal.fetchPaymentRequestStatus(created.gatewayRequestId)).resolves.toMatchObject({
			state: 'partlyPaid',
			payments: [{ amountMinor: 1000, currency: 'GBP' }],
		});
		// The buyer disputes what they paid on the request: for that payment's own amount.
		const [part] = simulator.store.state.invoices[created.gatewayRequestId]?.payments ?? [];
		const disputed = await control(simulator, '/simulator/paypal/disputes', { captureId: part?.reference });
		expect(disputed).toMatchObject({
			status: 201,
			body: {
				dispute: {
					dispute_amount: { currency_code: 'GBP', value: '10.00' },
					disputed_transactions: [{ seller_transaction_id: part?.reference }],
				},
			},
		});
		expect(await (await postForm(`${created.url}/paid`, {})).text()).toContain('is paid');
		await expect(paypal.fetchPaymentRequestStatus(created.gatewayRequestId)).resolves.toMatchObject({
			state: 'paid',
		});
		await expect(paypal.cancelPaymentRequest(created.gatewayRequestId)).rejects.toMatchObject({
			failure: 'rejected',
		});
		await paypal.cancelPaymentRequest(second.gatewayRequestId);
		await expect(paypal.fetchPaymentRequestStatus(second.gatewayRequestId)).resolves.toMatchObject({
			state: 'cancelled',
		});
		await control(simulator, `/simulator/paypal/invoices/${second.gatewayRequestId}/pay`, {
			status: 'PAYMENT_PENDING',
		});
		await expect(paypal.fetchPaymentRequestStatus(second.gatewayRequestId)).resolves.toMatchObject({
			state: 'pending',
		});
		await expect(paypal.fetchPaymentRequestStatus('INV2-NONE')).rejects.toMatchObject({ failure: 'rejected' });
		await expect(paypal.cancelPaymentRequest('INV2-NONE')).rejects.toMatchObject({ failure: 'rejected' });
		expect((await control(simulator, '/simulator/paypal/invoices/INV2-NONE/pay', {})).status).toBe(404);
		const token = simulator.store.state.tokens[0] as string;
		const post = (path: string, body: unknown) =>
			fetch(`${simulator.address}${path}`, {
				method: 'POST',
				headers: { authorization: `Bearer ${token}` },
				body: JSON.stringify(body),
			});
		expect((await post('/v2/invoicing/invoices', { detail: {} })).status).toBe(400);
		expect((await post('/v2/invoicing/invoices/INV2-NONE/send', {})).status).toBe(404);
		// A search that names no reference finds nothing: an invoice always has the reference it was made with, or none.
		const found = await post('/v2/invoicing/search-invoices?page=1&page_size=100', {});
		expect(await found.json()).toEqual({ total_items: 0, total_pages: 1, items: [] });
		expect(
			(await post('/v2/invoicing/invoices', { detail: { invoice_number: 'N1', currency_code: 'USD' } })).status,
		).toBe(201);
		expect(
			(
				await post('/v2/invoicing/invoices', {
					detail: { invoice_number: 'N2', currency_code: 'USD' },
					items: [{}],
				})
			).status,
		).toBe(201);
		const partial = await post('/v2/invoicing/invoices', {
			detail: { invoice_number: 'N3', currency_code: 'USD' },
			items: [{ quantity: '1', unit_amount: { value: '20' } }],
			configuration: { partial_payment: { allow_partial_payment: true } },
		});
		const partialId = ((await partial.json()) as { id: string }).id;
		expect(
			(await control(simulator, `/simulator/paypal/invoices/${partialId}/pay`, { value: '5.00' })).body,
		).toMatchObject({
			status: 'PARTIALLY_PAID',
		});
	});

	it('refuses wrong keys and missing tokens, and plays faults and slow lines', async () => {
		const { simulator, paypal, newPayPal } = await setUp({}, 300);
		const tokenWith = (authorization: string) =>
			fetch(`${simulator.address}/v1/oauth2/token`, {
				method: 'POST',
				headers: { authorization },
				body: 'grant_type=client_credentials',
			});
		expect((await tokenWith('Basic d3Jvbmc6a2V5')).status).toBe(401);
		expect((await fetch(`${simulator.address}/v2/checkout/orders/X`)).status).toBe(401);
		expect(
			(await fetch(`${simulator.address}/v2/checkout/orders/X`, { headers: { authorization: 'Bearer nope' } }))
				.status,
		).toBe(401);
		// A refused sign-in fails the payment. That adapter's SDK keeps the failure (audit 2 L-12, its own test in
		// paypal-sdk.test.ts), so the faults after it are played on another adapter.
		await control(simulator, '/simulator/faults', { gateway: 'paypal', operation: 'token', status: 503 });
		await expect(start(newPayPal())).rejects.toMatchObject({ failure: 'unavailable' });
		await control(simulator, '/simulator/faults', {
			gateway: 'paypal',
			operation: 'createOrder',
			loseAnswer: true,
		});
		await expect(start(paypal)).rejects.toMatchObject({ failure: 'unavailable' });
		// The order was made all the same: the same request id now finds it.
		const { orderId } = await start(paypal);
		await control(simulator, '/simulator/faults', { gateway: 'paypal', operation: 'getOrder', delayMs: 600 });
		await expect(
			paypal.fetchPaymentStatus({ attemptId: 'ST-PP-1', gatewayReference: orderId }),
		).rejects.toMatchObject({
			failure: 'unavailable',
		});
		await control(simulator, '/simulator/settings', { latencyMs: 5, rates: { USD: 85 } });
		await expect(
			paypal.fetchPaymentStatus({ attemptId: 'ST-PP-1', gatewayReference: orderId }),
		).resolves.toMatchObject({
			state: 'pending',
		});
		const token = simulator.store.state.tokens.at(-1) as string;
		const call = (method: string, path: string, body?: string) =>
			fetch(`${simulator.address}${path}`, { method, headers: { authorization: `Bearer ${token}` }, body });
		expect((await call('POST', '/v2/checkout/orders', '{}')).status).toBe(400);
		expect((await call('POST', '/v2/checkout/orders', 'not json')).status).toBe(400);
		expect((await call('GET', '/v2/checkout/orders/NONE')).status).toBe(404);
		expect((await call('POST', '/v2/checkout/orders/NONE/capture')).status).toBe(404);
		expect((await call('POST', `/v2/checkout/orders/${orderId}/capture`)).status).toBe(422);
		expect((await call('POST', '/v1/notifications/verify-webhook-signature', 'x')).status).toBe(200);
		expect((await call('GET', '/v9/unknown')).status).toBe(404);
	});

	it('keeps a hundred tokens at most, and orders without a custom id', async () => {
		const { simulator } = await setUp();
		const basic = `Basic ${Buffer.from('local-gateway-simulator-client:local-gateway-simulator-secret').toString('base64')}`;
		for (let index = 0; index < 101; index += 1)
			await fetch(`${simulator.address}/v1/oauth2/token`, { method: 'POST', headers: { authorization: basic } });
		expect(simulator.store.state.tokens).toHaveLength(100);
		const created = await fetch(`${simulator.address}/v2/checkout/orders`, {
			method: 'POST',
			headers: { authorization: `Bearer ${simulator.store.state.tokens[0]}` },
			body: JSON.stringify({
				purchase_units: [{ reference_id: 'REF-1', amount: { currency_code: 'XYZ', value: '1' } }],
				payment_source: { paypal: { experience_context: { return_url: 'http://x/r' } } },
			}),
		});
		const order = (await created.json()) as { id: string };
		expect(simulator.store.state.paypal[order.id]).toMatchObject({ customId: 'REF-1', cancelUrl: 'http://x/r' });
		const record = simulator.store.state.paypal[order.id];
		if (record) record.status = 'APPROVED';
		const captured = await fetch(`${simulator.address}/v2/checkout/orders/${order.id}/capture`, {
			method: 'POST',
			headers: { authorization: `Bearer ${simulator.store.state.tokens[0]}` },
		});
		expect(JSON.stringify(await captured.json())).toContain(
			'"exchange_rate":{"source_currency":"XYZ","target_currency":"INR","value":"80"}',
		);
		const bare = await fetch(`${simulator.address}/v2/checkout/orders`, {
			method: 'POST',
			headers: { authorization: `Bearer ${simulator.store.state.tokens[0]}` },
			body: JSON.stringify({
				purchase_units: [{ amount: { currency_code: 'USD', value: '1' } }],
				payment_source: {
					paypal: { experience_context: { return_url: 'http://x/r', cancel_url: 'http://x/c' } },
				},
			}),
		});
		expect(simulator.store.state.paypal[((await bare.json()) as { id: string }).id]).toMatchObject({
			customId: '',
		});
	});
});
