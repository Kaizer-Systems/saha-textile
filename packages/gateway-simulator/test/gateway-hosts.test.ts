import { describe, expect, it, vi } from 'vitest';

import {
	browserOrigin,
	isGatewayHost,
	routeGatewaysToSimulator,
	type GatewayRoute,
	type Routable,
} from '../src/gateway-hosts.ts';
import { linkBases } from '../src/http.ts';

describe('the gateways’ hosts', () => {
	it('are every PayPal and CCAvenue address, Gmail’s and Google’s token host, and nothing else', () => {
		for (const host of [
			'paypal.com',
			'api-m.sandbox.paypal.com',
			'WWW.PAYPAL.COM',
			'api-m.paypal.com:443',
			'ccavenue.com',
			'test.ccavenue.com',
			'apitest.ccavenue.com',
			'gmail.googleapis.com',
			'oauth2.googleapis.com:443',
		])
			expect(isGatewayHost(host), host).toBe(true);
		for (const host of [
			'www.googleapis.com',
			'accounts.google.com',
			'notpaypal.com',
			'paypal.com.example.test',
			'localhost:4000',
			'127.0.0.1',
			'ccavenue.co',
		])
			expect(isGatewayHost(host), host).toBe(false);
	});

	it('send a payer’s browser where the gateway itself would', () => {
		expect(browserOrigin('api-m.sandbox.paypal.com')).toBe('https://www.sandbox.paypal.com');
		expect(browserOrigin('api-m.paypal.com:443')).toBe('https://www.paypal.com');
		expect(browserOrigin('apitest.ccavenue.com')).toBe('https://test.ccavenue.com');
		expect(browserOrigin('test.ccavenue.com')).toBe('https://test.ccavenue.com');
		expect(browserOrigin('api.ccavenue.com')).toBe('https://secure.ccavenue.com');
	});

	it('decide where an answer’s links point: the gateway’s hosts through the redirect, else the simulator', () => {
		const own = 'http://127.0.0.1:4734';
		expect(
			linkBases({ headers: { 'x-forwarded-host': 'api-m.sandbox.paypal.com', host: '127.0.0.1' } }, own),
		).toEqual({
			api: 'https://api-m.sandbox.paypal.com',
			browser: 'https://www.sandbox.paypal.com',
		});
		expect(linkBases({ headers: { host: 'apitest.ccavenue.com' } }, own)).toEqual({
			api: 'https://apitest.ccavenue.com',
			browser: 'https://test.ccavenue.com',
		});
		expect(linkBases({ headers: { host: '127.0.0.1:4734' } }, own)).toEqual({ api: own, browser: own });
		expect(linkBases({ headers: {} }, own)).toEqual({ api: own, browser: own });
	});
});

/** What the stand-in's fetch answers (Playwright's APIResponse in a real browser). */
interface Fetched {
	answer: string;
}

/** A stand-in for Playwright's BrowserContext: keeps the routes, and plays one browser request through them. */
function context() {
	type Handler = (route: GatewayRoute<Fetched>) => Promise<void>;
	const routes: Array<{ url: string | ((url: URL) => boolean); handler: Handler }> = [];
	const target: Routable<Fetched> = {
		route: vi.fn(async (url, handler) => {
			routes.push({ url, handler });
		}),
		unroute: vi.fn(async (url, handler) => {
			const at = routes.findIndex((entry) => entry.url === url && entry.handler === handler);
			routes.splice(at, 1);
		}),
	};
	/** The browser asks for `url`: the first matching route answers; what it fetched and fulfilled is returned. */
	async function visit(url: string, headers: Record<string, string> = { accept: 'text/html' }) {
		const matched = routes.find((entry) =>
			typeof entry.url === 'string'
				? new URL(url).href.startsWith(entry.url.replace(/\*\*$/, ''))
				: entry.url(new URL(url)),
		);
		if (!matched) return null;
		const fetched: unknown[] = [];
		const fulfilled: unknown[] = [];
		await matched.handler({
			request: () => ({ url: () => url, headers: () => headers }),
			fetch: async (options) => {
				fetched.push(options);
				return { answer: options.url };
			},
			fulfill: async (options) => {
				fulfilled.push(options);
			},
		});
		return { fetched, fulfilled };
	}
	return { target, routes, visit };
}

describe('the browser routing (Playwright)', () => {
	it('sends a browser’s gateway pages to the simulator at the same path, redirects passed back as they are', async () => {
		const { target, routes, visit } = context();
		const stop = await routeGatewaysToSimulator(target, { simulator: 'http://127.0.0.1:4734/' });
		expect(routes).toHaveLength(1);
		await expect(
			visit('https://test.ccavenue.com/transaction/transaction.do?command=initiateTransaction'),
		).resolves.toEqual({
			fetched: [
				{
					url: 'http://127.0.0.1:4734/transaction/transaction.do?command=initiateTransaction',
					headers: { accept: 'text/html', 'x-forwarded-host': 'test.ccavenue.com' },
					maxRedirects: 0,
				},
			],
			fulfilled: [
				{
					response: {
						answer: 'http://127.0.0.1:4734/transaction/transaction.do?command=initiateTransaction',
					},
				},
			],
		});
		await expect(visit('https://www.sandbox.paypal.com/checkoutnow?token=T1')).resolves.toMatchObject({
			fetched: [{ url: 'http://127.0.0.1:4734/checkoutnow?token=T1' }],
		});
		await expect(visit('https://localhost:4200/en/checkout')).resolves.toBeNull();
		await stop();
		expect(routes).toEqual([]);
	});

	it('serves an https return address from a plain-http test API when told to', async () => {
		const { target, routes, visit } = context();
		const stop = await routeGatewaysToSimulator(target, {
			simulator: 'http://127.0.0.1:4734',
			origins: { 'https://localhost:4815': 'http://localhost:4815/' },
		});
		expect(routes.map((entry) => entry.url)).toContain('https://localhost:4815/**');
		await expect(
			visit('https://localhost:4815/payments/ccavenue/return', {
				'content-type': 'application/x-www-form-urlencoded',
			}),
		).resolves.toEqual({
			fetched: [
				{
					url: 'http://localhost:4815/payments/ccavenue/return',
					headers: { 'content-type': 'application/x-www-form-urlencoded' },
					maxRedirects: 0,
				},
			],
			fulfilled: [{ response: { answer: 'http://localhost:4815/payments/ccavenue/return' } }],
		});
		await stop();
		expect(routes).toEqual([]);
		expect(target.unroute).toHaveBeenCalledTimes(2);
	});
});
