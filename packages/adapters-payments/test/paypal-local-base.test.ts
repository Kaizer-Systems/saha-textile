import { describe, expect, it } from 'vitest';

import { PAYPAL_OFF_MESSAGES, parsePayPalConfig, PayPalPaymentGateway } from '../src/index';
import { PayPalRefusal, PayPalRestOrders, renameKeys } from '../src/paypal/paypal-rest-orders';

const keys = { clientId: 'id', clientSecret: 'secret' };
const SIMULATOR = 'http://127.0.0.1:4734';

describe('PAYPAL_API_BASE: a local sandbox on the gateway simulator (owner, 6 Dec)', () => {
	it('points a local sandbox at this computer', () => {
		for (const apiBase of [SIMULATOR, `${SIMULATOR}/`, 'https://localhost:4734', 'http://[::1]:4734']) {
			expect(parsePayPalConfig({ ...keys, env: 'sandbox', apiBase, loopbackHosts: true })).toMatchObject({
				configured: true,
				apiBase: new URL(apiBase).origin,
			});
		}
		expect(parsePayPalConfig({ ...keys, env: 'sandbox', apiBase: ' ', loopbackHosts: true })).toMatchObject({
			apiBase: 'https://api-m.sandbox.paypal.com',
		});
	});

	it('turns PayPal off rather than talk to anything else', () => {
		const refused = { configured: false, reason: 'apiBaseRefused' };
		expect(parsePayPalConfig({ ...keys, env: 'sandbox', apiBase: SIMULATOR })).toEqual(refused);
		expect(parsePayPalConfig({ ...keys, env: 'sandbox', apiBase: SIMULATOR, loopbackHosts: false })).toEqual(
			refused,
		);
		expect(
			parsePayPalConfig({
				...keys,
				env: 'live',
				deployEnv: 'production',
				apiBase: SIMULATOR,
				loopbackHosts: true,
			}),
		).toEqual(refused);
		for (const apiBase of ['https://paypal.example.test', 'not a url', `${SIMULATOR}/v2`, 'ftp://127.0.0.1:21'])
			expect(parsePayPalConfig({ ...keys, env: 'sandbox', apiBase, loopbackHosts: true })).toEqual(refused);
		expect(PAYPAL_OFF_MESSAGES.apiBaseRefused).toContain('PAYPAL_API_BASE');
	});
});

describe('Orders v2 over REST on the simulator', () => {
	const config = parsePayPalConfig({ ...keys, env: 'sandbox', apiBase: SIMULATOR, loopbackHosts: true });
	if (!config.configured) throw new Error('expected a configured PayPal');

	type Call = { method: string; path: string; headers: Record<string, string>; body: unknown };
	const answering = (answers: Record<string, () => Response>) => {
		const calls: Call[] = [];
		const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
			const path = String(url).replace(SIMULATOR, '');
			const headers = Object.fromEntries(Object.entries((init?.headers ?? {}) as Record<string, string>));
			calls.push({
				method: init?.method ?? 'GET',
				path,
				headers,
				body: typeof init?.body === 'string' && path !== '/v1/oauth2/token' ? JSON.parse(init.body) : null,
			});
			if (path === '/v1/oauth2/token') return Response.json({ access_token: 'tok', expires_in: 3600 });
			const answer = answers[`${init?.method} ${path}`];
			if (!answer) throw new Error('offline');
			return answer();
		}) as typeof fetch;
		return { calls, gateway: new PayPalPaymentGateway({ config, fetch: fetchImpl }) };
	};

	it('creates an order with PayPal’s own field names and request id', async () => {
		const { calls, gateway } = answering({
			'POST /v2/checkout/orders': () =>
				Response.json(
					{
						id: 'ORDER1',
						status: 'PAYER_ACTION_REQUIRED',
						links: [{ rel: 'payer-action', href: 'http://x/1' }],
					},
					{ status: 201 },
				),
		});
		const intent = await gateway.createPayment({
			attemptId: 'ST-1-1',
			amountMinor: 2500,
			currency: 'USD',
			returnUrl: 'https://shop.example.test/back',
		});
		expect(intent).toMatchObject({ handoff: { kind: 'redirect', url: 'http://x/1' } });
		const create = calls[1] as Call;
		expect(create.headers).toMatchObject({ 'paypal-request-id': 'ST-1-1', prefer: 'return=minimal' });
		expect(create.body).toMatchObject({
			intent: 'CAPTURE',
			purchase_units: [{ custom_id: 'ST-1-1', amount: { currency_code: 'USD', value: '25.00' } }],
			payment_source: { paypal: { experience_context: { return_url: 'https://shop.example.test/back' } } },
		});
	});

	it('captures an approved order and reads PayPal’s figures back', async () => {
		const unit = { custom_id: 'ST-1-1', amount: { currency_code: 'USD', value: '25.00' } };
		const captured = {
			id: 'ORDER1',
			status: 'COMPLETED',
			purchase_units: [
				{
					...unit,
					payments: {
						captures: [
							{
								id: 'CAP1',
								status: 'COMPLETED',
								amount: { currency_code: 'USD', value: '25.00' },
								seller_receivable_breakdown: {
									gross_amount: { currency_code: 'USD', value: '25.00' },
									paypal_fee: { currency_code: 'USD', value: '1.40' },
									net_amount: { currency_code: 'USD', value: '23.60' },
									receivable_amount: { currency_code: 'INR', value: '1984.76' },
									exchange_rate: { source_currency: 'USD', target_currency: 'INR', value: '84.1' },
								},
							},
						],
					},
				},
			],
		};
		const { calls, gateway } = answering({
			'GET /v2/checkout/orders/ORDER1': () =>
				Response.json({ id: 'ORDER1', status: 'APPROVED', purchase_units: [unit] }),
			'POST /v2/checkout/orders/ORDER1/capture': () => Response.json(captured, { status: 201 }),
		});
		const report = await gateway.fetchPaymentStatus({ attemptId: 'ST-1-1', gatewayReference: 'ORDER1' });
		expect(report).toMatchObject({
			state: 'captured',
			gatewayReference: 'CAP1',
			amountMinor: 2500,
			receivable: { fee: 1.4, net: 23.6, receivableINR: 1984.76, exchangeRate: { value: 84.1 } },
		});
		expect((calls[2] as Call).headers).toMatchObject({ 'paypal-request-id': 'ST-1-1-capture' });
	});

	it('refunds by request id, reads a refusal as refused, and a dead line as unavailable', async () => {
		const refund = { gatewayReference: 'CAP1', refundReference: 'RF1', amountMinor: 500, currency: 'USD' };
		const accepting = answering({
			'POST /v2/payments/captures/CAP1/refund': () =>
				Response.json({ id: 'R1', status: 'COMPLETED' }, { status: 201 }),
		});
		await expect(accepting.gateway.refundPayment(refund)).resolves.toMatchObject({
			outcome: 'accepted',
			auditRecord: { refund_id: 'R1', status: 'COMPLETED' },
		});
		expect(accepting.calls[1]).toMatchObject({
			headers: { 'paypal-request-id': 'RF1' },
			body: { amount: { currency_code: 'USD', value: '5.00' } },
		});
		const refusing = answering({
			'POST /v2/payments/captures/CAP1/refund': () =>
				Response.json({ name: 'UNPROCESSABLE_ENTITY' }, { status: 422 }),
		});
		await expect(refusing.gateway.refundPayment(refund)).resolves.toMatchObject({
			outcome: 'refused',
			refusalCode: '422',
		});
		await expect(answering({}).gateway.refundPayment(refund)).rejects.toMatchObject({ failure: 'unavailable' });
	});

	it('reads a refused or unreadable Orders answer as PayPal not answering properly', async () => {
		const { gateway } = answering({
			'GET /v2/checkout/orders/GONE': () => Response.json({ name: 'RESOURCE_NOT_FOUND' }, { status: 404 }),
			'GET /v2/checkout/orders/BROKEN': () => new Response('<html>', { status: 200 }),
			'GET /v2/checkout/orders/EMPTY': () => new Response('', { status: 200 }),
		});
		await expect(gateway.fetchPaymentStatus({ attemptId: 'a', gatewayReference: 'GONE' })).rejects.toMatchObject({
			failure: 'rejected',
		});
		await expect(gateway.fetchPaymentStatus({ attemptId: 'a', gatewayReference: 'BROKEN' })).rejects.toMatchObject({
			failure: 'unavailable',
		});
		await expect(gateway.fetchPaymentStatus({ attemptId: 'a', gatewayReference: 'EMPTY' })).resolves.toMatchObject({
			state: 'pending',
		});
	});

	it('sends only the headers and body it is given', async () => {
		const sent: unknown[] = [];
		const orders = new PayPalRestOrders(async (method, path, body, headers) => {
			sent.push({ method, path, body, headers });
			return { status: 201, body: { id: 'X1', purchase_units: [] } };
		});
		await expect(orders.createOrder({ body: { purchaseUnits: [] } })).resolves.toEqual({
			result: { id: 'X1', purchaseUnits: [] },
		});
		await orders.refundCapturedPayment({ captureId: 'C/1' });
		expect(sent).toEqual([
			{ method: 'POST', path: '/v2/checkout/orders', body: { purchase_units: [] }, headers: {} },
			{ method: 'POST', path: '/v2/payments/captures/C%2F1/refund', body: {}, headers: {} },
		]);
	});

	it('renames keys deeply and carries the status on a refusal', () => {
		expect(renameKeys([{ a_b: { c_d: [1, null] } }], (name) => name.toUpperCase())).toEqual([
			{ A_B: { C_D: [1, null] } },
		]);
		expect(new PayPalRefusal(409)).toMatchObject({ statusCode: 409, name: 'PayPalRefusal' });
	});
});
