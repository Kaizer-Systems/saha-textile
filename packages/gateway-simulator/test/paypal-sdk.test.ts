import { afterEach, describe, expect, it } from 'vitest';

import type { RunningSimulator } from '../src/index.ts';
import type { LogEntry } from '../src/state.ts';
import { control, PAYPAL_PAGES, simulatorWithAdapters } from './support.ts';

/**
 * PayPal's orders and refunds run through its server SDK (`@paypal/paypal-server-sdk`), on PayPal's sandbox settings
 * as a test server has them: the redirect brings the SDK's own calls, sign-in included, to the simulator. So what lives
 * inside the SDK can be tested here, audit 2 L-12 first (one failed sign-in kept by the SDK until a restart).
 */

let running: RunningSimulator | null = null;
afterEach(async () => {
	await running?.close();
	running = null;
});

async function setUp(timeoutMs?: number) {
	const parts = await simulatorWithAdapters({}, timeoutMs);
	running = parts.simulator;
	return parts;
}

const pay = (paypal: Awaited<ReturnType<typeof setUp>>['paypal'], attemptId: string) =>
	paypal.createPayment({ attemptId, amountMinor: 2500, currency: 'USD', returnUrl: 'https://localhost:4832/r' });

/** PayPal's API calls the simulator saw, as `operation client` (sign-ins with how they were answered). */
const calls = (simulator: RunningSimulator) =>
	simulator.store.state.log
		.filter((entry: LogEntry) => entry.gateway === 'paypal' && entry.client !== undefined)
		.map((entry) => `${entry.operation} ${entry.client}${entry.operation === 'token' ? ` ${entry.detail}` : ''}`);

describe('PayPal’s server SDK on the simulator', () => {
	it('signs in, creates, captures and refunds through the SDK, the path a server runs', async () => {
		const { simulator, paypal } = await setUp();
		const intent = await pay(paypal, 'ST-SDK-1');
		const orderId = intent.auditRecord['paypal_order_id'] as string;
		expect(intent.handoff).toEqual({ kind: 'redirect', url: `${PAYPAL_PAGES}/checkoutnow?token=${orderId}` });
		// The payer approves on PayPal's page (here through the redirect, as a browser test does through its routing).
		expect(await (await fetch(intent.handoff.kind === 'redirect' ? intent.handoff.url : '')).text()).toContain(
			'USD 25.00',
		);
		const back = await fetch(`${PAYPAL_PAGES}/simulator/paypal/approve/${orderId}`, {
			method: 'POST',
			headers: { 'content-type': 'application/x-www-form-urlencoded' },
			body: 'outcome=approve',
			redirect: 'manual',
		});
		expect(back.headers.get('location')).toBe(`https://localhost:4832/r?token=${orderId}&PayerID=LOCALPAYER01`);
		const report = await paypal.fetchPaymentStatus({ attemptId: 'ST-SDK-1', gatewayReference: orderId });
		expect(report).toMatchObject({ state: 'captured', amountMinor: 2500, receivable: { grossAmount: 25 } });
		await expect(
			paypal.refundPayment({
				gatewayReference: report?.gatewayReference as string,
				refundReference: 'RF-SDK-1',
				amountMinor: 500,
				currency: 'USD',
			}),
		).resolves.toMatchObject({ outcome: 'accepted' });
		expect(calls(simulator)).toEqual([
			'token sdk asked',
			'createOrder sdk',
			'getOrder sdk',
			'captureOrder sdk',
			'refund sdk',
		]);
		// The adapter's own REST calls (invoices, webhooks, disputes) sign in for themselves, not through the SDK.
		await paypal.listDisputes('2026-12-01T00:00:00Z');
		expect(calls(simulator).slice(-2)).toEqual(['token rest asked', 'disputes rest']);
	});

	it('fails a payment when the SDK’s own sign-in is refused, and only the SDK’s', async () => {
		const { simulator, paypal } = await setUp();
		await control(simulator, '/simulator/faults', {
			gateway: 'paypal',
			operation: 'token',
			client: 'sdk',
			status: 503,
			times: 0,
		});
		await expect(pay(paypal, 'ST-SDK-2')).rejects.toMatchObject({ failure: 'unavailable' });
		// The adapter's own sign-in is untouched by a fault aimed at the SDK.
		await expect(paypal.listDisputes('2026-12-01T00:00:00Z')).resolves.toEqual([]);
		expect(calls(simulator)).toEqual(['token sdk refused 503', 'token rest asked', 'disputes rest']);
	});

	it('fails a payment when the SDK’s sign-in hangs past the time-out', async () => {
		const { simulator, paypal } = await setUp(300);
		await control(simulator, '/simulator/faults', {
			gateway: 'paypal',
			operation: 'token',
			client: 'sdk',
			delayMs: 1_500,
		});
		const started = Date.now();
		await expect(pay(paypal, 'ST-SDK-3')).rejects.toMatchObject({ failure: 'unavailable' });
		expect(Date.now() - started).toBeLessThan(1_500);
		// The SDK's sign-in reached the simulator, which answers it once the hang is over (too late).
		await expect.poll(() => calls(simulator), { timeout: 4_000 }).toEqual(['token sdk asked']);
	});

	// Audit 2 L-12, open: the SDK keeps its first failed sign-in and fails every later call at once, without asking PayPal
	// again, until the server restarts. This states what must hold once it is fixed, and fails today (`it.fails`); the
	// fix turns it into a plain `it`.
	it.fails(
		'L-12: after one failed sign-in, the next payment signs in again and works without a restart',
		async () => {
			const { simulator, paypal } = await setUp();
			await control(simulator, '/simulator/faults', {
				gateway: 'paypal',
				operation: 'token',
				client: 'sdk',
				status: 503,
			});
			await expect(pay(paypal, 'ST-SDK-4')).rejects.toMatchObject({ failure: 'unavailable' });
			await expect(pay(paypal, 'ST-SDK-5')).resolves.toMatchObject({ attemptId: 'ST-SDK-5' });
			expect(calls(simulator)).toEqual(['token sdk refused 503', 'token sdk asked', 'createOrder sdk']);
		},
	);

	it('shows L-12 today: the failed sign-in is kept, and the next payment fails without PayPal being asked', async () => {
		const { simulator, paypal, newPayPal } = await setUp();
		await control(simulator, '/simulator/faults', {
			gateway: 'paypal',
			operation: 'token',
			client: 'sdk',
			status: 503,
		});
		await expect(pay(paypal, 'ST-SDK-6')).rejects.toMatchObject({ failure: 'unavailable' });
		await expect(pay(paypal, 'ST-SDK-7')).rejects.toMatchObject({ failure: 'unavailable' });
		expect(calls(simulator)).toEqual(['token sdk refused 503']);
		// A new SDK client (a restarted server) signs in again.
		await expect(pay(newPayPal(), 'ST-SDK-8')).resolves.toMatchObject({ attemptId: 'ST-SDK-8' });
		expect(calls(simulator)).toEqual(['token sdk refused 503', 'token sdk asked', 'createOrder sdk']);
	});
});
