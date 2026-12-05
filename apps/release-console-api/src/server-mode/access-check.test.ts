import { type KeyObject, generateKeyPairSync, sign } from 'node:crypto';
import { IncomingMessage } from 'node:http';
import { Socket } from 'node:net';

import Fastify from 'fastify';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ACCESS_HEADER, AccessCheck } from './access-check.js';
import { ServerSettings, readServerEnv } from './server-env.js';

/**
 * The Cloudflare Access check against a real Fastify server, with key pairs made here and the team's key list
 * answered by a stubbed fetch: nothing leaves this computer.
 */

const TEAM = 'example-team';
const AUD = 'a1b2c3d4e5f6a7b8c9d0a1b2c3d4e5f6';
const AGENT_AUD = 'f6e5d4c3b2a1f6e5d4c3b2a1f6e5d4c3';
const PEOPLE_PATH = '/api/projects';
const READER = '0123456789abcdef0123456789abcdef.access';
const NOW_S = 1_800_000_000;
/** The console on its own server, behind Access (on the Mac a request from the Mac itself is exempt). */
const on = () => readServerEnv({ CONSOLE_MODE: 'server', CONSOLE_ACCESS_TEAM: TEAM, CONSOLE_ACCESS_AUD: AUD });

const pair = () => generateKeyPairSync('rsa', { modulusLength: 2048 });
const first = pair();
const second = pair();
const stranger = pair();
const jwk = (kid: string, key: KeyObject) => ({ kid, alg: 'RS256', use: 'sig', ...key.export({ format: 'jwk' }) });

const b64 = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
function token(
	claims: Record<string, unknown> = {},
	{ kid = 'k1', key = first.privateKey, alg = 'RS256' }: { kid?: string; key?: KeyObject; alg?: string } = {},
): string {
	const head = b64({ alg, kid, typ: 'JWT' });
	const body = b64({
		iss: `https://${TEAM}.cloudflareaccess.com`,
		aud: [AUD],
		exp: NOW_S + 600,
		nbf: NOW_S - 10,
		email: 'owner@example.test',
		...claims,
	});
	return `${head}.${body}.${sign('sha256', Buffer.from(`${head}.${body}`), key).toString('base64url')}`;
}

/** The team's key list as fetch answers it; each call is counted. */
function certs(...answers: Array<() => Promise<Response>>) {
	const fetch = vi.fn(async (_url: string, _init?: RequestInit) => {
		const next = answers.length > 1 ? answers.shift() : answers[0];
		return (next as () => Promise<Response>)();
	});
	vi.stubGlobal('fetch', fetch);
	return fetch;
}
const keyList =
	(...keys: unknown[]) =>
	async () =>
		Response.json({ keys });

async function serverWith(check: AccessCheck) {
	const app = Fastify();
	check.install(app);
	app.get('/api/health', async () => ({ status: 'ok' }));
	app.get('/api/projects', async () => ({ projects: [] }));
	app.get('/api/agents', async () => ({ agents: [] }));
	app.post('/api/agent/frames', async () => ({ everyMs: 2000 }));
	app.get('/api/agent/stream', async () => ({ stream: true }));
	await app.ready();
	return app;
}

beforeEach(() => {
	vi.useFakeTimers({ toFake: ['Date'] });
	vi.setSystemTime(NOW_S * 1000);
});
afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllGlobals();
});

describe('the Cloudflare Access check', () => {
	it('is off on the Mac: nothing is added and every request passes as before', async () => {
		const check = new AccessCheck(readServerEnv({}));
		expect(check.enabled()).toBe(false);
		const app = await serverWith(check);
		expect((await app.inject({ url: '/api/projects' })).statusCode).toBe(200);
		// Asked directly (a WebSocket upgrade outside Fastify), it lets everything through too.
		expect(await check.allows('/api/agent/stream', {})).toBe(true);
	});

	it('lets the health check through without a sign-in, and nothing else', async () => {
		const fetch = certs(keyList(jwk('k1', first.publicKey)));
		const check = new AccessCheck(on());
		expect(check.enabled()).toBe(true);
		const app = await serverWith(check);
		expect((await app.inject({ url: '/api/health?full=1' })).statusCode).toBe(200);
		const missing = await app.inject({ url: '/api/projects' });
		expect(missing.statusCode).toBe(401);
		expect(missing.json()).toEqual({ statusCode: 401, message: 'Sign in through Cloudflare Access first.' });
		expect((await app.inject({ url: '/api/projects', headers: { [ACCESS_HEADER]: '' } })).statusCode).toBe(401);
		expect((await app.inject({ method: 'HEAD', url: '/api/health' })).statusCode).toBe(401);
		// Unknown addresses are refused before routing, so they say nothing about what exists.
		expect((await app.inject({ url: '/nowhere' })).statusCode).toBe(401);
		expect(fetch).not.toHaveBeenCalled();
	});

	it('lets a valid sign-in through, people and service tokens alike, before the body is read', async () => {
		const fetch = certs(keyList(jwk('k1', first.publicKey), { kid: 'ec', kty: 'EC' }));
		const app = await serverWith(new AccessCheck(on()));
		const person = await app.inject({ url: '/api/projects', headers: { [ACCESS_HEADER]: token() } });
		expect(person.statusCode).toBe(200);
		const agent = await app.inject({
			method: 'POST',
			url: '/api/agent/frames',
			headers: { [ACCESS_HEADER]: token({ aud: AUD, email: undefined, common_name: 'agent.access' }) },
			payload: { v: 1 },
		});
		expect(agent.json()).toEqual({ everyMs: 2000 });
		expect(fetch).toHaveBeenCalledTimes(1);
		expect(fetch.mock.calls[0]?.[0]).toBe(`https://${TEAM}.cloudflareaccess.com/cdn-cgi/access/certs`);
		const refused = await app.inject({
			method: 'POST',
			url: '/api/agent/frames',
			headers: { 'content-type': 'application/json' },
			payload: '{ not json',
		});
		expect(refused.statusCode).toBe(401);
	});

	it('refuses a sign-in that is malformed, of another team or application, out of date, or signed by another key', async () => {
		certs(keyList(jwk('k1', first.publicKey)));
		const app = await serverWith(new AccessCheck(on()));
		const status = async (value: string) =>
			(await app.inject({ url: '/api/projects', headers: { [ACCESS_HEADER]: value } })).statusCode;
		expect(await status('not-a-token')).toBe(401);
		expect(await status('a.b.c')).toBe(401);
		expect(await status(token({ exp: undefined }))).toBe(401);
		expect(await status(token({ iss: 'https://other-team.cloudflareaccess.com' }))).toBe(401);
		expect(await status(token({ aud: ['another-application-aud'] }))).toBe(401);
		expect(await status(token({ exp: NOW_S - 61 }))).toBe(401);
		expect(await status(token({ nbf: NOW_S + 61 }))).toBe(401);
		expect(await status(token({}, { alg: 'HS256' }))).toBe(401);
		expect(await status(token({}, { key: stranger.privateKey }))).toBe(401);
		const invalid = await app.inject({ url: '/api/projects', headers: { [ACCESS_HEADER]: token({ aud: 'x' }) } });
		expect(invalid.json()).toEqual({
			statusCode: 401,
			message: 'The Cloudflare Access sign-in is not valid. Sign in again.',
		});
		// Within the minute of leeway either side, and without nbf at all, it holds.
		expect(await status(token({ exp: NOW_S - 59 }))).toBe(200);
		expect(await status(token({ nbf: NOW_S + 59 }))).toBe(200);
		expect(await status(token({ nbf: undefined }))).toBe(200);
	});

	it('asks for the keys again for a key it does not know, at most once a minute', async () => {
		const fetch = certs(
			keyList(jwk('k1', first.publicKey)),
			keyList(jwk('k1', first.publicKey), jwk('k2', second.publicKey)),
		);
		const check = new AccessCheck(on());
		expect(await check.allows(PEOPLE_PATH, { [ACCESS_HEADER]: token() })).toBe(true);
		const rotated = token({}, { kid: 'k2', key: second.privateKey });
		// Asked for at start a moment ago: the new key waits for the minute to pass.
		expect(await check.allows(PEOPLE_PATH, { [ACCESS_HEADER]: rotated })).toBe(false);
		expect(fetch).toHaveBeenCalledTimes(1);
		vi.setSystemTime(NOW_S * 1000 + 60_000);
		const later = token({ exp: NOW_S + 3600 }, { kid: 'k2', key: second.privateKey });
		// Two requests at once share one ask.
		expect(
			await Promise.all([
				check.allows(PEOPLE_PATH, { [ACCESS_HEADER]: later }),
				check.allows(PEOPLE_PATH, { [ACCESS_HEADER]: later }),
			]),
		).toEqual([true, true]);
		expect(fetch).toHaveBeenCalledTimes(2);
		// A known key needs no ask.
		expect(await check.allows(PEOPLE_PATH, { [ACCESS_HEADER]: token({ exp: NOW_S + 3600 }) })).toBe(true);
		expect(fetch).toHaveBeenCalledTimes(2);
	});

	it('keeps the keys it knows when the key list cannot be read', async () => {
		const fetch = certs(
			keyList(jwk('k1', first.publicKey)),
			async () => {
				throw new TypeError('fetch failed');
			},
			async () => new Response('<html>', { status: 200 }),
			async () => Response.json({ keys: [] }, { status: 500 }),
			async () => Response.json({ certs: 'none' }),
		);
		const check = new AccessCheck(on());
		expect(await check.allows(PEOPLE_PATH, { [ACCESS_HEADER]: token() })).toBe(true);
		for (let minute = 1; minute <= 4; minute++) {
			vi.setSystemTime(NOW_S * 1000 + minute * 60_000);
			const fresh = { exp: NOW_S + 3600 };
			expect(await check.allows(PEOPLE_PATH, { [ACCESS_HEADER]: token(fresh, { kid: `new-${minute}` }) })).toBe(
				false,
			);
			expect(await check.allows(PEOPLE_PATH, { [ACCESS_HEADER]: token(fresh) })).toBe(true);
		}
		expect(fetch).toHaveBeenCalledTimes(5);
	});

	it('takes the agents’ application only under /api/agent/, the WebSocket upgrade included, and the people’s everywhere', async () => {
		certs(keyList(jwk('k1', first.publicKey)));
		const app = await serverWith(
			new AccessCheck(
				readServerEnv({
					CONSOLE_ACCESS_TEAM: TEAM,
					CONSOLE_ACCESS_AUD: AUD,
					CONSOLE_ACCESS_AGENT_AUD: AGENT_AUD,
				}),
			),
		);
		const agent = token({ aud: [AGENT_AUD], email: undefined, common_name: 'web-1.access' });
		const person = token();
		const status = async (method: 'GET' | 'POST', url: string, value: string, more: Record<string, string> = {}) =>
			(await app.inject({ method, url, headers: { [ACCESS_HEADER]: value, ...more } })).statusCode;
		expect(await status('POST', '/api/agent/frames', agent)).toBe(200);
		expect(await status('POST', '/api/agent/frames', person)).toBe(200);
		// The stream's upgrade request is an ordinary request to the check, so it is checked the same way.
		const upgrade = {
			connection: 'Upgrade',
			upgrade: 'websocket',
			'sec-websocket-version': '13',
			'sec-websocket-key': 'dGhlIHNhbXBsZSBub25jZQ==',
		};
		expect(await status('GET', '/api/agent/stream', agent, upgrade)).toBe(200);
		expect(await status('GET', '/api/agent/stream?seq=1', agent, upgrade)).toBe(200);
		expect(await status('GET', '/api/agent/stream', 'not-a-token', upgrade)).toBe(401);
		expect(await status('GET', '/api/agent/stream', token({ aud: ['another-application-aud'] }), upgrade)).toBe(
			401,
		);
		// Anywhere else an agent's token is refused: Fleet's reads, the rest of the console, look-alike paths.
		expect(await status('GET', '/api/agents', agent)).toBe(401);
		expect(await status('GET', PEOPLE_PATH, agent)).toBe(401);
		expect(await status('GET', '/api/agent/../projects', agent)).toBe(401);
		expect(await status('GET', '/api/agent/%2e%2e/projects', agent)).toBe(401);
		expect(await status('GET', PEOPLE_PATH, person)).toBe(200);
		expect(await status('GET', '/api/agents', person)).toBe(200);
	});

	it('without an agents’ tag, lets /api/agent/* take the people’s application alone', async () => {
		certs(keyList(jwk('k1', first.publicKey)));
		const app = await serverWith(new AccessCheck(on()));
		const agent = token({ aud: AGENT_AUD });
		const frames = (value: string) =>
			app.inject({ method: 'POST', url: '/api/agent/frames', headers: { [ACCESS_HEADER]: value } });
		expect((await frames(agent)).statusCode).toBe(401);
		expect((await frames(token())).statusCode).toBe(200);
	});

	it('lets everything through on a server without Access settings, as on the Mac', async () => {
		const check = new AccessCheck(
			new ServerSettings({ mode: 'server', access: null, infisical: null, fleet: null }),
		);
		expect(await check.allows(PEOPLE_PATH, {})).toBe(true);
	});

	it('answers the same when asked directly, as the agents’ WebSocket upgrade outside Fastify asks', async () => {
		const fetch = certs(keyList(jwk('k1', first.publicKey)));
		const check = new AccessCheck(
			readServerEnv({ CONSOLE_ACCESS_TEAM: TEAM, CONSOLE_ACCESS_AUD: AUD, CONSOLE_ACCESS_AGENT_AUD: AGENT_AUD }),
		);
		const agent = { [ACCESS_HEADER]: token({ aud: AGENT_AUD }), upgrade: 'websocket' };
		expect(await check.allows('/api/agent/stream?seq=4', agent)).toBe(true);
		expect(await check.allows('/api/agent/stream', { [ACCESS_HEADER]: token() })).toBe(true);
		expect(await check.allows('/api/agents', agent)).toBe(false);
		expect(await check.allows('/api/agent/stream', { upgrade: 'websocket' })).toBe(false);
		expect(await check.allows('/api/agent/stream', { [ACCESS_HEADER]: 'not-a-token' })).toBe(false);
		// The health check's exemption belongs to the hook alone: asked directly, it needs a sign-in too.
		expect(await check.allows('/api/health', {})).toBe(false);
		expect(fetch).toHaveBeenCalledTimes(1);
	});

	it('marks the requests that came with the Mac’s Fleet service token, and only those', async () => {
		certs(keyList(jwk('k1', first.publicKey)));
		const check = new AccessCheck(
			readServerEnv({ CONSOLE_ACCESS_TEAM: TEAM, CONSOLE_ACCESS_AUD: AUD, CONSOLE_ACCESS_READER_ID: READER }),
		);
		const app = Fastify();
		check.install(app);
		const seen: boolean[] = [];
		app.get('/api/agents', async (req) => {
			seen.push(check.isReader(req.raw));
			return { agents: [] };
		});
		await app.ready();
		const reader = token({ email: undefined, common_name: READER });
		const read = async (value: string) =>
			(await app.inject({ url: '/api/agents', headers: { [ACCESS_HEADER]: value } })).statusCode;
		expect(await read(reader)).toBe(200);
		expect(await read(token())).toBe(200);
		expect(await read(token({ email: undefined, common_name: 'another-token.access' }))).toBe(200);
		expect(seen).toEqual([true, false, false]);
		// The reader's token still has to be valid for the people's application.
		expect(await read(token({ aud: ['another-application-aud'], common_name: READER }))).toBe(401);
		expect(seen).toHaveLength(3);
		// Asked directly, for a request outside Fastify (a WebSocket upgrade).
		expect(await check.isReaderRequest('/api/agents/stream?x=1', { [ACCESS_HEADER]: reader })).toBe(true);
		expect(await check.isReaderRequest('/api/agents/stream', { [ACCESS_HEADER]: token() })).toBe(false);
		expect(await check.isReaderRequest('/api/agents/stream', {})).toBe(false);
		expect(await check.allows('/api/agents', { [ACCESS_HEADER]: reader })).toBe(true);
	});

	it('marks no reader when none is named, nor on the Mac', async () => {
		certs(keyList(jwk('k1', first.publicKey)));
		const check = new AccessCheck(on());
		const app = Fastify();
		check.install(app);
		const seen: boolean[] = [];
		app.get('/api/agents', async (req) => {
			seen.push(check.isReader(req.raw));
			return {};
		});
		await app.ready();
		const reader = token({ email: undefined, common_name: READER });
		await app.inject({ url: '/api/agents', headers: { [ACCESS_HEADER]: reader } });
		expect(seen).toEqual([false]);
		expect(await check.isReaderRequest('/api/agents', { [ACCESS_HEADER]: reader })).toBe(false);
		const mac = new AccessCheck(readServerEnv({}));
		expect(mac.isReader(new IncomingMessage(new Socket()))).toBe(false);
		expect(await mac.isReaderRequest('/api/agents', { [ACCESS_HEADER]: reader })).toBe(false);
	});
});
