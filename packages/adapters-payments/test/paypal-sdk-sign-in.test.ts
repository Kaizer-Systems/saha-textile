import http from 'node:http';
import https from 'node:https';
import type { AddressInfo } from 'node:net';

import type { SignInOutcome } from '@saha-textile/core-domain';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { parsePayPalConfig, PayPalPaymentGateway, type PayPalGatewayOptions, type PayPalOrdersApi } from '../src/index';

/**
 * PayPal's orders and refunds go through its server SDK, whose sign-in the adapter keeps. Here the SDK runs for real: its
 * HTTPS calls are brought to a small server on this computer, which answers sign-ins and order calls as each test says.
 */

/** One answer of the server: a status and a JSON body, or no answer at all (the connection is closed). */
type Reply = { status: number; body?: unknown } | 'closed';
const token = (name: string, seconds?: number): Reply => ({
	status: 200,
	body: { access_token: name, token_type: 'Bearer', ...(seconds === undefined ? {} : { expires_in: seconds }) },
});
const order: Reply = {
	status: 201,
	body: { id: 'PPORDER1', links: [{ rel: 'payer-action', href: 'https://pay.example.test/PPORDER1' }] },
};

let server: http.Server | null = null;
afterEach(async () => {
	vi.restoreAllMocks();
	await new Promise((closed) => (server ? server.close(closed) : closed(null)));
	server = null;
});

/** PayPal as the test needs it: `signIns` and `orders` are answered in turn, the last one repeating. */
async function payPal(
	script: { signIns: Reply[]; orders?: Reply[] },
	options: Partial<PayPalGatewayOptions> = {},
	env: 'sandbox' | 'live' = 'sandbox',
) {
	const hosts = new Set<string>();
	const calls: string[] = [];
	const outcomes: SignInOutcome[] = [];
	const signIns = [...script.signIns];
	const orders = [...(script.orders ?? [order])];
	const next = (replies: Reply[]): Reply => (replies.length > 1 ? replies.shift() : replies[0]) as Reply;
	const listening = http.createServer((request, response) => {
		const signingIn = request.url?.startsWith('/v1/oauth2/token') === true;
		calls.push(signingIn ? 'sign-in' : `${request.method} ${request.url} ${request.headers.authorization}`);
		const reply = next(signingIn ? signIns : orders);
		request.resume();
		if (reply === 'closed') return void request.socket.destroy();
		response.writeHead(reply.status, { 'content-type': 'application/json' });
		response.end(JSON.stringify(reply.body ?? {}));
	});
	server = listening;
	await new Promise<void>((ready) => listening.listen(0, '127.0.0.1', ready));
	const { port } = listening.address() as AddressInfo;
	vi.spyOn(https, 'request').mockImplementation(((asked: http.RequestOptions, answered: never) => {
		hosts.add(String(asked.hostname ?? asked.host));
		return http.request(
			{ method: asked.method, path: asked.path, headers: asked.headers, host: '127.0.0.1', port },
			answered,
		);
	}) as never);
	const config = parsePayPalConfig({
		clientId: 'id',
		clientSecret: 'secret',
		env,
		deployEnv: env === 'live' ? 'production' : 'staging',
	});
	if (!config.configured) throw new Error('test config');
	const gateway = new PayPalPaymentGateway({
		config,
		timeoutMs: 2_000,
		onSignIn: (outcome) => outcomes.push(outcome),
		...options,
	});
	const pay = (attemptId: string) =>
		gateway.createPayment({
			attemptId,
			amountMinor: 2_500,
			currency: 'USD',
			returnUrl: 'https://shop.example.test/pay/return',
		});
	return { gateway, pay, calls, outcomes, hosts };
}

describe('PayPal’s sign-in through its SDK', () => {
	it('signs in once and uses the token for every payment after it, on the sandbox', async () => {
		const { pay, calls, outcomes, hosts } = await payPal({ signIns: [token('first', 3_600)] });
		await expect(pay('att_1')).resolves.toMatchObject({
			attemptId: 'att_1',
			handoff: { kind: 'redirect', url: 'https://pay.example.test/PPORDER1' },
		});
		await pay('att_2');
		expect(calls).toEqual([
			'sign-in',
			'POST /v2/checkout/orders Bearer first',
			'POST /v2/checkout/orders Bearer first',
		]);
		expect(outcomes).toEqual([{ result: 'signedIn' }]);
		expect([...hosts]).toEqual(['api-m.sandbox.paypal.com']);
	});

	it('goes to PayPal’s live address on the production server', async () => {
		const { pay, hosts } = await payPal({ signIns: [token('live', 3_600)] }, {}, 'live');
		await pay('att_1');
		expect([...hosts]).toEqual(['api-m.paypal.com']);
	});

	it('keeps a token whose end PayPal does not name', async () => {
		const { pay, calls } = await payPal({ signIns: [token('no-end')] });
		await pay('att_1');
		await pay('att_2');
		expect(calls.filter((call) => call === 'sign-in')).toHaveLength(1);
	});

	it('signs in again and makes the call once more when PayPal ended the token early', async () => {
		const { pay, calls } = await payPal({
			signIns: [token('first', 3_600), token('second', 3_600)],
			orders: [{ status: 401 }, order],
		});
		await expect(pay('att_1')).resolves.toMatchObject({ attemptId: 'att_1' });
		expect(calls).toEqual([
			'sign-in',
			'POST /v2/checkout/orders Bearer first',
			'sign-in',
			'POST /v2/checkout/orders Bearer second',
		]);
	});

	it.each([
		['refuses the keys', { status: 401 }, 'rejected', 'refused (401)', { result: 'refused', status: 401 }],
		['is in trouble', { status: 503 }, 'unavailable', 'failed (503)', { result: 'unavailable', status: 503 }],
		['does not answer', 'closed', 'unavailable', 'did not answer', { result: 'unavailable', status: null }],
	] as const)(
		'makes no payment when PayPal %s, and signs in again for the next one',
		async (_when, reply, failure, words, outcome) => {
			const { pay, calls, outcomes } = await payPal({ signIns: [reply, token('later', 3_600)] });
			await expect(pay('att_1')).rejects.toMatchObject({ failure, message: `PayPal sign-in ${words}` });
			expect(calls).toEqual(['sign-in']);
			await expect(pay('att_2')).resolves.toMatchObject({ attemptId: 'att_2' });
			expect(outcomes).toEqual([outcome, { result: 'signedIn' }]);
		},
	);

	it('does not call with a token about to end when it cannot get another, and pays again once it can', async () => {
		// Ten seconds is within the minute a token is renewed ahead of its end, so the SDK's own call asks for a new one.
		const { pay, calls } = await payPal({
			signIns: [token('short', 10), { status: 503 }, token('long', 3_600)],
		});
		await expect(pay('att_1')).rejects.toMatchObject({ failure: 'unavailable', message: 'PayPal did not answer' });
		expect(calls).toEqual(['sign-in', 'sign-in']);
		await expect(pay('att_2')).resolves.toMatchObject({ attemptId: 'att_2' });
		expect(calls.slice(2)).toEqual(['sign-in', 'POST /v2/checkout/orders Bearer long']);
	});

	it('signs in before a call of controllers handed in for only one half of the API', async () => {
		const getOrder = vi.fn(async () => ({ result: { id: 'PPORDER1', status: 'VOIDED' } }));
		const { gateway, calls } = await payPal(
			{ signIns: [token('first', 3_600)] },
			{ orders: { getOrder } as unknown as PayPalOrdersApi },
		);
		await expect(
			gateway.fetchPaymentStatus({ attemptId: 'att_1', gatewayReference: 'PPORDER1' }),
		).resolves.toMatchObject({ state: 'cancelled' });
		expect(getOrder).toHaveBeenCalledOnce();
		expect(calls).toEqual(['sign-in']);
	});

	it('uses its own orders controller beside a payments controller handed in', async () => {
		const { pay, calls } = await payPal(
			{ signIns: [token('first', 3_600)] },
			{ payments: {} as unknown as NonNullable<PayPalGatewayOptions['payments']> },
		);
		await pay('att_1');
		expect(calls).toEqual(['sign-in', 'POST /v2/checkout/orders Bearer first']);
	});
});
