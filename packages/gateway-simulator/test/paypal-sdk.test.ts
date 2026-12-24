import { afterEach, describe, expect, it } from 'vitest';

import type { SignInOutcome } from '@saha-textile/core-domain';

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

	it('signs in again after one failed sign-in: the next payment works without a restart', async () => {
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
	});

	it('shares one sign-in between payments made at the same moment, its failure too', async () => {
		const { simulator, paypal } = await setUp();
		await control(simulator, '/simulator/faults', {
			gateway: 'paypal',
			operation: 'token',
			client: 'sdk',
			status: 503,
			delayMs: 50,
		});
		const crowd = (name: string) =>
			Promise.allSettled([1, 2, 3, 4, 5].map((n) => pay(paypal, `ST-SDK-${name}-${n}`)));
		expect((await crowd('A')).map((payment) => payment.status)).toEqual(Array(5).fill('rejected'));
		expect(calls(simulator)).toEqual(['token sdk refused 503']);
		expect((await crowd('B')).map((payment) => payment.status)).toEqual(Array(5).fill('fulfilled'));
		expect(calls(simulator)).toEqual([
			'token sdk refused 503',
			'token sdk asked',
			...Array(5).fill('createOrder sdk'),
		]);
	});

	it('signs in again when PayPal ends a token early, and makes the call once more', async () => {
		const { simulator, paypal } = await setUp();
		await pay(paypal, 'ST-SDK-6');
		await control(simulator, '/simulator/faults', {
			gateway: 'paypal',
			operation: 'createOrder',
			client: 'sdk',
			status: 401,
		});
		await expect(pay(paypal, 'ST-SDK-7')).resolves.toMatchObject({ attemptId: 'ST-SDK-7' });
		expect(calls(simulator).filter((call) => call.startsWith('token'))).toEqual([
			'token sdk asked',
			'token sdk asked',
		]);
	});

	it('tells how each sign-in was answered, by its status only, and refused keys apart from no answer', async () => {
		const outcomes: SignInOutcome[] = [];
		const { simulator, newPayPal } = await setUp();
		const paypal = newPayPal((outcome) => outcomes.push(outcome));
		for (const status of [401, 503])
			await control(simulator, '/simulator/faults', {
				gateway: 'paypal',
				operation: 'token',
				client: 'sdk',
				status,
			});
		await expect(pay(paypal, 'ST-SDK-8')).rejects.toMatchObject({ failure: 'rejected' });
		await expect(pay(paypal, 'ST-SDK-9')).rejects.toMatchObject({ failure: 'unavailable' });
		await expect(pay(paypal, 'ST-SDK-10')).resolves.toMatchObject({ attemptId: 'ST-SDK-10' });
		expect(outcomes).toEqual([
			{ result: 'refused', status: 401 },
			{ result: 'unavailable', status: 503 },
			{ result: 'signedIn' },
		]);
	});
});
