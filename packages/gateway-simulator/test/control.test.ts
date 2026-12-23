import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { CONTROL_ROUTES, KitCipher, startGatewaySimulator, type RunningSimulator } from '../src/index.ts';
import { clientOf, Faults, readFault } from '../src/faults.ts';
import { escapeHtml, jsonOf, minorOf, objectOf, withQuery } from '../src/http.ts';
import { isLoopbackHost } from '../src/settings.ts';
import { StateStore } from '../src/state.ts';
import { control, postForm, RETURN_URL, simulatorWithAdapters } from './support.ts';

let running: RunningSimulator[] = [];
afterEach(async () => {
	await Promise.all(running.map((simulator) => simulator.close()));
	running = [];
});

async function simulator(settings = {}) {
	const started = await startGatewaySimulator({ port: 0, ...settings });
	running.push(started);
	return started;
}

describe('the simulator’s own controls', () => {
	it('lists its routes and the API settings, and reports state and calls', async () => {
		const sim = await simulator();
		const list = await control(sim, '/simulator', undefined, 'GET');
		expect(list.body).toMatchObject({
			routes: CONTROL_ROUTES,
			apiSettings: { CCAVENUE_BASE_URL: 'https://test.ccavenue.com', PAYPAL_ENV: 'sandbox' },
			preload: sim.preload,
		});
		expect(list.body['apiSettings']).not.toHaveProperty('PAYPAL_API_BASE');
		expect(sim.preload).toMatch(/^--import=file:\/\/\S+\/src\/preload\.ts\?to=http%3A%2F%2F127\.0\.0\.1%3A\d+$/);
		expect((await control(sim, '/simulator/state', undefined, 'GET')).body).toMatchObject({
			plans: [],
			faults: [],
		});
		expect((await control(sim, '/simulator/log', undefined, 'GET')).body).toMatchObject([{ operation: 'start' }]);
		expect((await control(sim, '/simulator/nothing', {})).status).toBe(404);
		expect((await control(sim, '/simulator/plans', [1])).body).toEqual({ error: 'The body must be a JSON object' });
	});

	it('checks every plan it is given, and drops them all on request', async () => {
		const sim = await simulator();
		for (const [plan, error] of [
			[{ gateway: 'stripe' }, 'gateway must be ccavenue or paypal'],
			[{ gateway: 'ccavenue' }, 'outcome must be one of'],
			[{ gateway: 'paypal', outcome: 'success' }, 'outcome must be one of approve'],
			[{ gateway: 'ccavenue', outcome: 'success', way: 'cheque' }, 'way must be one of'],
		] as const)
			expect((await control(sim, '/simulator/plans', plan)).body['error']).toContain(error);
		const made = await control(sim, '/simulator/plans', {
			gateway: 'ccavenue',
			outcome: 'success',
			match: '',
			returnDelayMs: -1,
			notifyAfterMs: 1.5,
		});
		expect(made.body).toMatchObject({
			match: null,
			returnDelayMs: 0,
			notifyAfterMs: null,
			paidMinor: null,
			way: 'upi',
		});
		expect((await control(sim, '/simulator/plans', undefined, 'DELETE')).body).toEqual({ plans: [] });
		expect(sim.store.state.plans).toEqual([]);
	});

	it('checks every fault it is given', async () => {
		const sim = await simulator();
		for (const [fault, error] of [
			[{ gateway: 'x' }, 'gateway must be'],
			[{ gateway: 'paypal', operation: 'pay' }, 'operation must be * or one of token'],
			[{ gateway: 'ccavenue', operation: 'refund' }, 'operation must be * or one of paymentPage'],
			[{ gateway: 'paypal', operation: '*', delayMs: -1 }, 'delayMs must be a whole number'],
			[{ gateway: 'paypal', operation: '*', times: 1.5 }, 'times must be a whole number'],
			[{ gateway: 'paypal', operation: '*', status: 'x' }, 'status must be a whole number'],
			[{ gateway: 'paypal', operation: '*', status: 200 }, 'status must be 400 to 599'],
			[{ gateway: 'paypal', operation: '*', status: 600 }, 'status must be 400 to 599'],
			[{ gateway: 'paypal', operation: 'token', client: 'adapter' }, 'client must be sdk or rest'],
		] as const)
			expect((await control(sim, '/simulator/faults', fault)).body['error']).toContain(error);
		expect(readFault(null)).toBe('a fault is an object');
		expect(readFault({ gateway: 'paypal', operation: 7 })).toContain('operation must be');
		const faults = new Faults();
		faults.add(readFault({ gateway: 'paypal', operation: 'getOrder', times: 2 }) as never);
		expect(faults.take('paypal', 'token')).toBeNull();
		expect(faults.take('ccavenue', 'getOrder')).toBeNull();
		expect(faults.take('paypal', 'getOrder')).toMatchObject({ times: 1 });
		expect(faults.list()).toHaveLength(1);
		expect(faults.take('paypal', 'getOrder')).not.toBeNull();
		expect(faults.list()).toHaveLength(0);
		// A fault for one client: PayPal's server SDK (known by its user agent) or any other caller.
		faults.add(readFault({ gateway: 'paypal', operation: 'token', client: 'sdk', times: 0 }) as never);
		faults.add(readFault({ gateway: 'paypal', operation: 'token', client: 'rest', status: 500 }) as never);
		expect(faults.take('paypal', 'token', 'sdk')).toMatchObject({ client: 'sdk' });
		expect(faults.take('paypal', 'token')).toMatchObject({ client: 'rest', status: 500 });
		expect(faults.take('paypal', 'token')).toBeNull();
		expect(readFault({ gateway: 'paypal', operation: '*' })).toMatchObject({ client: null });
		expect(clientOf('PayPal REST API TypeScript SDK, Version: 2.5.0, on OS {os-info}')).toBe('sdk');
		expect(clientOf('node')).toBe('rest');
		expect(clientOf(undefined)).toBe('rest');
	});

	it('changes its settings and forgets everything on reset', async () => {
		const sim = await simulator();
		await control(sim, '/simulator/plans', { gateway: 'paypal', outcome: 'approve' });
		await control(sim, '/simulator/faults', { gateway: 'paypal', operation: '*' });
		expect(
			(await control(sim, '/simulator/settings', { latencyMs: -5, ccavenueRefundStatus: 7, rates: null })).body,
		).toMatchObject({
			latencyMs: 0,
			ccavenueRefundStatus: 'TS-REFC',
		});
		expect((await control(sim, '/simulator/reset', {})).body).toEqual({ reset: true });
		expect((await control(sim, '/simulator/state', undefined, 'GET')).body).toMatchObject({
			plans: [],
			faults: [],
		});
	});

	it('refuses a body over a megabyte, and says what it does not play', async () => {
		const sim = await simulator();
		const big = await fetch(`${sim.address}/simulator/plans`, { method: 'POST', body: 'x'.repeat(1_000_001) });
		expect(big.status).toBe(413);
		const unknown = await fetch(`${sim.address}/v3/anything`);
		expect(await unknown.json()).toMatchObject({ name: 'NOT_FOUND' });
		expect(sim.store.state.log.at(-1)).toMatchObject({ operation: 'unknown', detail: 'GET /v3/anything' });
		expect(await (await fetch(`${sim.address}/simulator/paypal/invoices/NONE`)).text()).toContain(
			'No such payment request',
		);
		expect(await (await postForm(`${sim.address}/simulator/paypal/invoices/NONE/paid`, {})).text()).toContain(
			'No such payment request',
		);
	});

	it('listens on this computer only', async () => {
		await expect(startGatewaySimulator({ host: '0.0.0.0', port: 0 })).rejects.toThrow(
			'listens on this computer only',
		);
		expect(isLoopbackHost('::1')).toBe(true);
		const ipv6 = await simulator({ host: '::1' });
		expect(ipv6.address).toMatch(/^http:\/\/\[::1\]:\d+$/);
		const taken = await simulator();
		await expect(startGatewaySimulator({ port: Number(new URL(taken.address).port) })).rejects.toThrow();
	});

	it('keeps its state in a file between starts', async () => {
		const folder = mkdtempSync(join(tmpdir(), 'gateway-simulator-'));
		try {
			const file = join(folder, 'state.json');
			const first = await simulator({ stateFile: file });
			await control(first, '/simulator/plans', { gateway: 'paypal', outcome: 'approve', match: 'ST-1' });
			expect(JSON.parse(readFileSync(file, 'utf8'))).toMatchObject({ plans: [{ match: 'ST-1' }] });
			await first.close();
			running = [];
			const second = await simulator({ stateFile: file });
			expect(second.store.state.plans).toMatchObject([{ match: 'ST-1' }]);
			const store = new StateStore(file);
			for (let index = 0; index < 510; index += 1) store.log('simulator', 'x', String(index));
			expect(store.state.log).toHaveLength(500);
			expect(store.takePlan('ccavenue', 'ST-1')).toBeNull();
			expect(store.takePlan('paypal', 'ST-1-2')).toMatchObject({ match: 'ST-1' });
		} finally {
			rmSync(folder, { recursive: true, force: true });
		}
	});

	it('reads its small helpers right', () => {
		expect(escapeHtml(`<a href="x">'&'</a>`)).toBe('&lt;a href=&quot;x&quot;&gt;&#39;&amp;&#39;&lt;/a&gt;');
		expect(withQuery('http://x/r', { a: '1' })).toBe('http://x/r?a=1');
		expect(withQuery('http://x/r?b=2', { a: '1' })).toBe('http://x/r?b=2&a=1');
		expect(jsonOf('')).toEqual({});
		expect(jsonOf('{')).toBeNull();
		expect(objectOf('[]')).toBeNull();
		expect(minorOf('12.5')).toBe(1250);
		expect(minorOf('12')).toBe(1200);
		expect(minorOf('1.234')).toBeNull();
		expect(new KitCipher('k').decrypt(new KitCipher('other').encrypt('x'))).toBeNull();
	});
});

describe('edges of the gateways', () => {
	it('answers CCAvenue calls whose fields are missing', async () => {
		const { simulator: sim } = await simulatorWithAdapters();
		running.push(sim);
		const kit = new KitCipher('localgatewaysimulatorworkingkey1');
		const servlet = `${sim.address}/apis/servlet/DoWebTrans`;
		const call = async (fields: Record<string, string>) => (await postForm(servlet, fields)).text();
		const base = { access_code: 'LOCALGATEWAYSIMULATOR' };
		expect(await call(base)).toContain('51419');
		for (const command of ['orderStatusTracker', 'getRefundDetails', 'invoiceList'])
			expect(await call({ ...base, command, enc_request: kit.encrypt('{}') })).toContain('51419');
		const decoded = (answer: string) =>
			JSON.parse(kit.decrypt(answer.replace('status=0&enc_response=', '')) as string) as Record<string, unknown>;
		expect(decoded(await call({ ...base, command: 'refundOrder', enc_request: kit.encrypt('{}') }))).toMatchObject({
			error_code: '51310',
		});
		expect(
			decoded(await call({ ...base, command: 'generateQuickInvoice', enc_request: kit.encrypt('{}') })),
		).toMatchObject({
			invoice_status: '0',
		});
		// A payment page with no fields at all, a choice with no outcome, and a choice for an order never seen.
		expect(await (await postForm(`${sim.address}/transaction/transaction.do`, {})).text()).toContain(
			'Invalid access code',
		);
		expect(await (await postForm(`${sim.address}/transaction/transaction.do`, base)).text()).toContain(
			'could not be read',
		);
		expect(await (await postForm(`${sim.address}/simulator/ccavenue/pay/NONE`, {})).text()).toContain(
			'not waiting',
		);
		const page = await postForm(`${sim.address}/transaction/transaction.do`, {
			...base,
			encRequest: kit.encrypt('merchant_id=100001&order_id=E-1&currency=INR&amount=1&redirect_url=http://x/r&'),
		});
		expect(await page.text()).toContain('Order E-1');
		expect(
			await (await postForm(`${sim.address}/simulator/ccavenue/pay/E-1`, { outcome: 'nonsense' })).text(),
		).toContain('not waiting');
		expect(await (await postForm(`${sim.address}/simulator/ccavenue/pay/E-1`, {})).text()).toContain('not waiting');
		// The same order id again while it still waits: the same page.
		const again = await postForm(`${sim.address}/transaction/transaction.do`, {
			...base,
			encRequest: kit.encrypt('merchant_id=100001&order_id=E-1&currency=INR&amount=1&redirect_url=http://x/r&'),
		});
		expect(await again.text()).toContain('Order E-1');
		expect(
			await (await postForm(`${sim.address}/simulator/ccavenue/pay/E-1`, { outcome: 'abandon' })).text(),
		).toContain('left without going back');
		expect((await control(sim, '/simulator/ccavenue/orders/E-1', { notify: true })).body).toMatchObject({
			notified: null,
		});
		expect(RETURN_URL).toContain('/payments/ccavenue/return');
	});

	it('answers PayPal calls at their edges', async () => {
		const { simulator: sim, paypal } = await simulatorWithAdapters({ paypalWebhookUrl: 'http://127.0.0.1:1/x' });
		running.push(sim);
		const intent = await paypal.createPayment({
			attemptId: 'ST-E-1',
			amountMinor: 100,
			currency: 'USD',
			returnUrl: 'http://x/r',
		});
		const orderId = intent.auditRecord['paypal_order_id'] as string;
		const token = sim.store.state.tokens[0] as string;
		const call = (method: string, path: string, body?: string) =>
			fetch(`${sim.address}${path}`, { method, headers: { authorization: `Bearer ${token}` }, body });
		expect((await fetch(`${sim.address}/checkoutnow`)).status).toBe(200);
		await control(sim, '/simulator/faults', { gateway: 'paypal', operation: 'getOrder', status: 500 });
		expect((await call('GET', `/v2/checkout/orders/${orderId}`)).status).toBe(500);
		await postForm(`${sim.address}/simulator/paypal/approve/${orderId}`, { outcome: 'approve' });
		expect((await call('POST', `/v2/checkout/orders/${orderId}/capture`)).status).toBe(201);
		expect((await call('POST', `/v2/checkout/orders/${orderId}/capture`)).status).toBe(201);
		expect((await call('POST', '/v2/payments/captures/NONE/refund', '{}')).status).toBe(404);
		expect((await control(sim, '/simulator/paypal/webhooks', { eventType: 'PING', orderId })).body).toMatchObject({
			status: 0,
		});
		const invoice = await call(
			'POST',
			'/v2/invoicing/invoices',
			JSON.stringify({
				detail: { invoice_number: 'E-1', currency_code: 'USD' },
				items: [{ unit_amount: { value: '2' } }],
			}),
		);
		const { id } = (await invoice.json()) as { id: string };
		expect((await call('POST', `/v2/invoicing/invoices/${id}/send`, '{}')).status).toBe(202);
		expect((await call('POST', `/v2/invoicing/invoices/${id}/send`, '{}')).status).toBe(202);
		expect(sim.store.state.invoices[id]).toMatchObject({ status: 'SENT', amount: '2.00' });
		expect((await call('POST', '/v2/invoicing/invoices/NONE/cancel', '{}')).status).toBe(404);
		expect((await call('GET', '/v2/invoicing/invoices/9100000001')).status).toBe(404);
		expect((await control(sim, '/simulator/ccavenue/invoices/INV2-NONE/pay', {})).status).toBe(404);
		expect((await control(sim, '/simulator/paypal/webhooks', { eventType: 'PING' })).status).toBe(400);
		expect((await control(sim, '/simulator/paypal/disputes', {})).status).toBe(404);
	});

	it('counts a CCAvenue notice to a dead address as 0', async () => {
		const { simulator: sim, ccavenue } = await simulatorWithAdapters({
			ccavenueNotifyUrl: 'http://127.0.0.1:1/notify',
		});
		running.push(sim);
		await control(sim, '/simulator/plans', { gateway: 'ccavenue', outcome: 'success' });
		const intent = await ccavenue.createPayment({
			attemptId: 'ST-N-1',
			amountMinor: 100,
			currency: 'INR',
			returnUrl: RETURN_URL,
		});
		if (intent.handoff.kind !== 'form-post') throw new Error('expected a form post');
		await postForm(intent.handoff.url, intent.handoff.fields);
		expect((await control(sim, '/simulator/ccavenue/orders/ST-N-1', { notify: true })).body).toMatchObject({
			notified: 0,
		});
	});
});
