import { createPrivateKey, sign } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { type Server, createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WebSocket } from 'ws';

import { AgentRegistry } from './agent-registry.js';
import { ALWAYS, AgentSockets, TRY_LATER, seqOf } from './agent-sockets.js';
import { ConsoleStore } from '../store/console-store.js';

const GB = 1024 ** 3;
const frameAt = (ms: number, seq = 0) => ({
	v: 1,
	server: 'app-1',
	environment: 'staging',
	at: new Date(ms).toISOString(),
	seq,
	host: {
		cores: [1],
		cpu: 1,
		memTotal: 4 * GB,
		memUsed: GB,
		diskTotal: 100 * GB,
		diskUsed: GB,
		netRx: 1,
		netTx: 1,
		load1: 0.1,
		uptimeS: 1,
	},
	containers: [],
	links: [],
});
const seal = (frame: object, privateKey: string) => {
	const text = JSON.stringify(frame);
	const key = createPrivateKey({ key: Buffer.from(privateKey, 'base64'), format: 'der', type: 'pkcs8' });
	return { frame: text, sig: sign(null, Buffer.from(text), key).toString('base64') };
};

/** Messages arriving on a client socket, read one at a time. */
function inbox(ws: WebSocket) {
	const queue: unknown[] = [];
	const waiting: ((m: unknown) => void)[] = [];
	ws.on('message', (data) => {
		const m = JSON.parse(String(data)) as unknown;
		const w = waiting.shift();
		if (w) w(m);
		else queue.push(m);
	});
	return () => new Promise<unknown>((r) => (queue.length ? r(queue.shift()) : waiting.push(r)));
}
const opened = (ws: WebSocket) => new Promise<void>((r) => ws.once('open', () => r()));
/** The status a refused upgrade answered with. */
const refusedWith = (url: string, headers: Record<string, string> = {}) =>
	new Promise<number>((resolve) => {
		const ws = new WebSocket(url, { headers });
		ws.once('unexpected-response', (_req, res) => resolve(res.statusCode ?? 0));
		ws.once('error', () => undefined);
	});

describe('the agents’ WebSocket (AGENT-PROTOCOL.md)', () => {
	let store: ConsoleStore;
	let agents: AgentRegistry;
	let sockets: AgentSockets;
	let server: Server;
	let base: string;
	beforeEach(async () => {
		process.env['CONSOLE_DATA_DIR'] = mkdtempSync(join(tmpdir(), 'release-console-sockets-'));
		store = new ConsoleStore();
		agents = new AgentRegistry(store);
		server = createServer();
		sockets = new AgentSockets(
			agents,
			{ httpAdapter: { getHttpServer: () => server } } as never,
			{
				allows: async () => true,
			} as never,
		);
		await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
		base = `ws://127.0.0.1:${(server.address() as AddressInfo).port}`;
	});
	afterEach(async () => {
		sockets.onModuleDestroy();
		await new Promise<void>((r) => server.close(() => r()));
		store.onModuleDestroy();
		delete process.env['CONSOLE_DATA_DIR'];
	});

	it('acknowledges each frame, refuses what it cannot take, and pushes a new pace at once', async () => {
		sockets.attach(server, ALWAYS);
		const { privateKey } = agents.enrol('staging', 'app-1');
		const ws = new WebSocket(`${base}/api/agent/stream`);
		const next = inbox(ws);
		await opened(ws);
		expect(sockets.count()).toBe(1);
		const now = Date.now();
		ws.send(JSON.stringify(seal(frameAt(now, 4), privateKey)));
		expect(await next()).toEqual({ ack: 4, everyMs: 30_000 });
		ws.send('not json');
		expect(await next()).toEqual({ refused: null, reason: 'Not a frame.' });
		ws.send(JSON.stringify(seal(frameAt(now - 1000, 5), privateKey)));
		expect(await next()).toEqual({ refused: 5, reason: 'Refused: not newer than the last frame.' });
		ws.send(JSON.stringify({ frame: '{"seq":7}', sig: 'x' }));
		expect(await next()).toEqual({ refused: 7, reason: 'Not a frame.' });
		const unwatch = agents.watch();
		expect(await next()).toEqual({ everyMs: 2000 });
		unwatch();
		expect(await next()).toEqual({ everyMs: 30_000 });
		ws.close();
	});

	it('refuses other paths, and requests Cloudflare Access does not allow', async () => {
		sockets.attach(server, async (path, headers) => path === '/api/agent/stream' && !headers['x-deny']);
		expect(await refusedWith(`${base}/api/other`)).toBe(404);
		expect(await refusedWith(`${base}/api/agent/stream`, { 'x-deny': '1' })).toBe(401);
	});

	it('keeps an agent that answers its pings, and closes one that did not answer the last', async () => {
		sockets.attach(server, ALWAYS);
		const ws = new WebSocket(`${base}/api/agent/stream`);
		const closed = new Promise<void>((r) => ws.once('close', () => r()));
		await opened(ws);
		// The client answers the ping by itself; its answer arrives before the next beat.
		const ponged = new Promise<void>((r) => ws.once('ping', () => setTimeout(r, 50)));
		sockets.beat();
		await ponged;
		sockets.beat();
		expect(sockets.count()).toBe(1);
		sockets.beat();
		await closed;
		await vi.waitFor(() => expect(sockets.count()).toBe(0));
	});

	it('takes the console’s own server on start, and pings on a timer', async () => {
		vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
		const beat = vi.spyOn(sockets, 'beat');
		sockets.onApplicationBootstrap();
		vi.advanceTimersByTime(25_000);
		expect(beat).toHaveBeenCalledTimes(1);
		vi.useRealTimers();
		const ws = new WebSocket(`${base}/api/agent/stream`);
		await opened(ws);
		ws.close();
	});

	it('while the console takes no frames: closes every socket, turns upgrades away, and answers nothing', async () => {
		sockets.attach(server, ALWAYS);
		const ws = new WebSocket(`${base}/api/agent/stream`);
		const closed = new Promise<number>((r) => ws.once('close', (code) => r(code)));
		await opened(ws);
		agents.hold('Moved to the Mac on 6 Dec.');
		expect(await closed).toBe(TRY_LATER);
		// "Not now", never "refused": the agent keeps its frames and tries again.
		expect(await refusedWith(`${base}/api/agent/stream`)).toBe(503);
		// A frame already on its way gets no answer: the socket closes and the frame stays with the agent.
		const sent: string[] = [];
		const closes: number[] = [];
		const { privateKey } = agents.enrol('staging', 'app-1');
		agents.hold(null);
		agents.hold('Moved.');
		sockets.message(
			{ send: (t: string) => sent.push(t), close: (code: number) => closes.push(code) } as never,
			JSON.stringify(seal(frameAt(Date.now()), privateKey)),
		);
		expect(sent).toEqual([]);
		expect(closes).toEqual([TRY_LATER]);
		// Taking frames again lets the agents in.
		agents.hold(null);
		const back = new WebSocket(`${base}/api/agent/stream`);
		await opened(back);
		back.close();
	});

	it('answers a failure that is not a refusal with plain words', () => {
		const sent: string[] = [];
		const quiet = new AgentSockets(
			{
				onPace: () => () => undefined,
				onHold: () => () => undefined,
				accept: () => {
					throw new Error('disk full');
				},
			} as never,
			{} as never,
			{} as never,
		);
		quiet.message({ send: (t: string) => sent.push(t) } as never, JSON.stringify({ frame: '{}', sig: 'x' }));
		expect(sent).toEqual([JSON.stringify({ refused: null, reason: 'Refused.' })]);
		quiet.onModuleDestroy();
	});

	it('reads a refused frame’s number only when it has one', () => {
		expect([seqOf('{"seq":3}'), seqOf('{"seq":-1}'), seqOf('{"seq":"3"}'), seqOf('x'), seqOf('{}')]).toEqual([
			3,
			null,
			null,
			null,
			null,
		]);
	});
});
