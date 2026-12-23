import { createServer, request as httpRequest, Agent as HttpAgent, type IncomingMessage, type Server } from 'node:http';
import { Agent as HttpsAgent, request as httpsRequest } from 'node:https';
import type { AddressInfo } from 'node:net';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { installGatewayRedirect, redirectFromImport, simulatorTarget, type GatewayRedirect } from '../src/redirect.ts';

/** What reached the stand-in simulator: method, path, the Host and x-forwarded-host headers, and the body. */
interface Seen {
	method: string;
	path: string;
	host: string | undefined;
	forwarded: string | undefined;
	body: string;
}

let server: Server | null = null;
let redirect: GatewayRedirect | null = null;
afterEach(async () => {
	redirect?.uninstall();
	redirect = null;
	await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()));
	server = null;
});

/** A stand-in for the simulator: records each call and answers 200 with its path. */
async function standIn(): Promise<{ address: string; seen: Seen[] }> {
	const seen: Seen[] = [];
	server = createServer((request: IncomingMessage, response) => {
		const chunks: Buffer[] = [];
		request.on('data', (chunk: Buffer) => chunks.push(chunk));
		request.on('end', () => {
			seen.push({
				method: request.method ?? '',
				path: request.url ?? '',
				host: request.headers.host,
				forwarded: request.headers['x-forwarded-host'] as string | undefined,
				body: Buffer.concat(chunks).toString('utf8'),
			});
			response.writeHead(200, { 'content-type': 'text/plain' }).end(`seen ${request.url}`);
		});
	});
	await new Promise<void>((resolve) => server?.listen(0, '127.0.0.1', resolve));
	return { address: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, seen };
}

/** One request through Node's agents (as PayPal's server SDK makes them), answered as status and text. */
function viaAgent(
	url: string,
	options: { method?: string; body?: string } = {},
): Promise<{ status: number; text: string }> {
	const target = new URL(url);
	const send = target.protocol === 'https:' ? httpsRequest : httpRequest;
	return new Promise((resolve, reject) => {
		const outgoing = send(target, { method: options.method ?? 'GET' }, (answer) => {
			const chunks: Buffer[] = [];
			answer.on('data', (chunk: Buffer) => chunks.push(chunk));
			answer.on('end', () =>
				resolve({ status: answer.statusCode ?? 0, text: Buffer.concat(chunks).toString('utf8') }),
			);
		});
		outgoing.on('error', reject);
		outgoing.end(options.body);
	});
}

describe('the simulator’s address for the redirect', () => {
	it('is plain http on this computer, an origin only', () => {
		expect(simulatorTarget('http://127.0.0.1:4734').href).toBe('http://127.0.0.1:4734/');
		expect(simulatorTarget('http://localhost:4734/').port).toBe('4734');
		expect(simulatorTarget('http://[::1]:4734').hostname).toBe('[::1]');
		for (const refused of [
			'https://127.0.0.1:4734',
			'http://192.168.1.5:4734',
			'http://simulator.example.test',
			'http://127.0.0.1:4734/path',
			'not a url',
		])
			expect(() => simulatorTarget(refused)).toThrow('only to the simulator on this computer');
	});
});

describe('the test-only redirect', () => {
	it('sends fetch calls to PayPal and CCAvenue hosts to the simulator, with everything else as it was', async () => {
		const { address, seen } = await standIn();
		redirect = installGatewayRedirect(address);
		expect(redirect.target).toBe(address);
		const answer = await fetch('https://api-m.sandbox.paypal.com/v1/oauth2/token?x=1', {
			method: 'POST',
			headers: { authorization: 'Basic abc' },
			body: 'grant_type=client_credentials',
			signal: AbortSignal.timeout(2_000),
		});
		expect(await answer.text()).toBe('seen /v1/oauth2/token?x=1');
		await fetch(new URL('https://apitest.ccavenue.com/apis/servlet/DoWebTrans'), { method: 'POST', body: 'a=1' });
		await fetch(new Request('https://www.sandbox.paypal.com/checkoutnow?token=T1'));
		await fetch(
			new Request('https://test.ccavenue.com/transaction/transaction.do', { method: 'POST', body: 'b=2' }),
		);
		await fetch(new Request('https://api-m.paypal.com/v2/checkout/orders/X', { method: 'HEAD' }));
		expect(seen).toEqual([
			{
				method: 'POST',
				path: '/v1/oauth2/token?x=1',
				host: expect.stringMatching(/^127\.0\.0\.1:/),
				forwarded: 'api-m.sandbox.paypal.com',
				body: 'grant_type=client_credentials',
			},
			expect.objectContaining({ method: 'POST', forwarded: 'apitest.ccavenue.com', body: 'a=1' }),
			expect.objectContaining({
				method: 'GET',
				path: '/checkoutnow?token=T1',
				forwarded: 'www.sandbox.paypal.com',
			}),
			expect.objectContaining({ method: 'POST', forwarded: 'test.ccavenue.com', body: 'b=2' }),
			expect.objectContaining({ method: 'HEAD', forwarded: 'api-m.paypal.com', body: '' }),
		]);
		// Any other address is fetched as it was.
		expect(await (await fetch(`${address}/own`)).text()).toBe('seen /own');
		expect(seen.at(-1)).toMatchObject({ path: '/own', forwarded: undefined });
	});

	it('keeps the time-out signal of a redirected fetch', async () => {
		const { address } = await standIn();
		redirect = installGatewayRedirect(address);
		const aborted = new AbortController();
		aborted.abort();
		await expect(
			fetch('https://api-m.sandbox.paypal.com/v1/oauth2/token', { signal: aborted.signal }),
		).rejects.toThrow();
	});

	it('connects Node’s agents for a gateway host to the simulator, the request and its Host unchanged', async () => {
		const { address, seen } = await standIn();
		redirect = installGatewayRedirect(address);
		await expect(
			viaAgent('https://api-m.sandbox.paypal.com/v2/checkout/orders', { method: 'POST', body: '{"a":1}' }),
		).resolves.toEqual({ status: 200, text: 'seen /v2/checkout/orders' });
		await expect(viaAgent('http://secure.ccavenue.com/x')).resolves.toMatchObject({ status: 200 });
		expect(seen).toEqual([
			{
				method: 'POST',
				path: '/v2/checkout/orders',
				host: 'api-m.sandbox.paypal.com',
				forwarded: undefined,
				body: '{"a":1}',
			},
			expect.objectContaining({ path: '/x', host: 'secure.ccavenue.com' }),
		]);
		// Another host goes where it was going (here: this computer, by its own address).
		await expect(viaAgent(`${address}/own`)).resolves.toMatchObject({ text: 'seen /own' });
	});

	it('reads the host from either name a direct caller gives, and leaves other hosts to the agent', async () => {
		const { address, seen } = await standIn();
		redirect = installGatewayRedirect(address);
		const byHostname = new HttpsAgent().createConnection({ hostname: 'api-m.paypal.com' });
		await new Promise((resolve) => byHostname?.once('connect', resolve));
		byHostname?.destroy();
		const plain = new HttpAgent().createConnection({ port: Number(new URL(address).port), host: '127.0.0.1' });
		await new Promise((resolve) => plain?.once('connect', resolve));
		plain?.destroy();
		const unnamed = new HttpAgent().createConnection({ port: Number(new URL(address).port) });
		await new Promise((resolve) => unnamed?.once('connect', resolve));
		unnamed?.destroy();
		expect(seen).toEqual([]);
	});

	it('is one at a time, and uninstalling puts fetch and the agents back', async () => {
		const { address } = await standIn();
		const fetchBefore = globalThis.fetch;
		const httpsBefore = HttpsAgent.prototype.createConnection;
		const httpBefore = HttpAgent.prototype.createConnection;
		redirect = installGatewayRedirect(address);
		expect(() => installGatewayRedirect(address)).toThrow(`already on (to ${address})`);
		expect(globalThis.fetch).not.toBe(fetchBefore);
		// A connection still open when the redirect ends is closed with it.
		const open = new HttpsAgent().createConnection({ host: 'api-m.paypal.com' });
		await new Promise((resolve) => open?.once('connect', resolve));
		redirect.uninstall();
		redirect = null;
		await new Promise((resolve) => setImmediate(resolve));
		expect(open?.destroyed).toBe(true);
		expect(globalThis.fetch).toBe(fetchBefore);
		expect(HttpsAgent.prototype.createConnection).toBe(httpsBefore);
		expect(HttpAgent.prototype.createConnection).toBe(httpBefore);
		// Port 80 when the address names none.
		const bare = installGatewayRedirect('http://localhost');
		expect(bare.target).toBe('http://localhost');
		bare.uninstall();
	});
});

describe('the preload', () => {
	it('goes to the simulator its import names, or the default address, and says so on its first line', () => {
		const lines: string[] = [];
		const named = redirectFromImport(
			`file:///repo/preload.ts?to=${encodeURIComponent('http://127.0.0.1:4799')}`,
			{ DEPLOY_ENV: 'local' },
			(line) => lines.push(line),
		);
		expect(named.target).toBe('http://127.0.0.1:4799');
		named.uninstall();
		const plain = redirectFromImport('file:///repo/preload.ts', {}, (line) => lines.push(line));
		expect(plain.target).toBe('http://127.0.0.1:4734');
		plain.uninstall();
		expect(lines).toEqual([
			'Gateway redirect (test only): PayPal, CCAvenue and Gmail hosts go to the simulator at http://127.0.0.1:4799',
			'Gateway redirect (test only): PayPal, CCAvenue and Gmail hosts go to the simulator at http://127.0.0.1:4734',
		]);
	});

	it('refuses to run on a deployment', () => {
		for (const deployment of ['development', 'staging', 'production', ' Production '])
			expect(() =>
				redirectFromImport('file:///repo/preload.ts', { DEPLOY_ENV: deployment }, () => undefined),
			).toThrow('runs only on a local or test stack');
		expect(globalThis.fetch.name).not.toBe('redirectedFetch');
	});

	it('installs itself when Node loads it', async () => {
		const write = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
		const before = process.env['DEPLOY_ENV'];
		delete process.env['DEPLOY_ENV'];
		try {
			const { redirect: loaded } = await import('../src/preload.ts');
			expect(loaded.target).toBe('http://127.0.0.1:4734');
			expect(write).toHaveBeenCalledWith(expect.stringContaining('Gateway redirect (test only)'));
			loaded.uninstall();
		} finally {
			if (before !== undefined) process.env['DEPLOY_ENV'] = before;
			write.mockRestore();
		}
	});
});
