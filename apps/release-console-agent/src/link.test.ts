import { generateKeyPairSync } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { type IncomingHttpHeaders, type Server, createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';
import { type WebSocket, WebSocketServer } from 'ws';

import { type Backlog, DiskBacklog } from './backlog.js';
import { BUFFER_MAX, BUFFER_MAX_AGE_MS, type Buffered, FrameBuffer } from './buffer.js';
import { BACKLOG_IN_FLIGHT, ConsoleLink, DEAD_MS, type LinkIo, POST_RETRY_MS, STEADY_MS, backoff } from './link.js';
import { accessHeaders, agentEnvSchema, realIo, run, streamUrl } from './main.js';
import { type Clock, Pace, SLOW_MS, nothing, systemClock } from './pace.js';

const KEY = generateKeyPairSync('ed25519').privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64');

/** A clock that moves only when the test moves it, firing the timers that fall due in order. */
class TestClock implements Clock {
	at = 1_000_000;
	chance = 0.5;
	private timers: { due: number; n: number; fn: () => void }[] = [];
	private made = 0;
	now = (): number => this.at;
	random = (): number => this.chance;
	after = (ms: number, fn: () => void): (() => void) => {
		const timer = { due: this.at + ms, n: this.made++, fn };
		this.timers.push(timer);
		return () => {
			this.timers = this.timers.filter((t) => t !== timer);
		};
	};
	advance(ms: number): void {
		const end = this.at + ms;
		for (;;) {
			const next = this.timers.filter((t) => t.due <= end).sort((a, b) => a.due - b.due || a.n - b.n)[0];
			if (!next) break;
			this.timers = this.timers.filter((t) => t !== next);
			this.at = next.due;
			next.fn();
		}
		this.at = end;
	}
	/** The timers armed now, in ms from now, shortest first. */
	get pending(): number[] {
		return this.timers.map((t) => t.due - this.at).sort((a, b) => a - b);
	}
}

/** Waits (in real time) until `check` holds. */
async function until(check: () => boolean, what = 'the condition'): Promise<void> {
	const end = Date.now() + 5000;
	while (!check()) {
		if (Date.now() > end) throw new Error(`Timed out waiting for ${what}`);
		await new Promise((r) => setTimeout(r, 5));
	}
}

interface Seen {
	via: 'socket' | 'post';
	seq: number;
}

/** A console on 127.0.0.1: the live line (/api/agent/stream) and the POST fallback (/api/agent/frames). */
class TestConsole {
	readonly seen: Seen[] = [];
	readonly sockets: WebSocket[] = [];
	readonly upgrades: IncomingHttpHeaders[] = [];
	pongs = 0;
	/** Answer the upgrade with this status instead of opening the socket. */
	refuseUpgrade: number | null = null;
	/** How a POST is answered, and a gate it waits at first. */
	postAnswer = { status: 200, body: '{"everyMs":2000}' };
	gate: Promise<void> | null = null;
	/** Answers every frame on the socket with its ack and this pace (none: the test answers). */
	autoAck: number | null = null;
	url = '';
	private readonly wss = new WebSocketServer({ noServer: true });
	private readonly http: Server = createServer((req, res) => {
		let body = '';
		req.on('data', (chunk: Buffer) => (body += String(chunk)));
		req.on('end', async () => {
			this.seen.push({ via: 'post', seq: this.seqOf(body) });
			await this.gate;
			res.statusCode = this.postAnswer.status;
			res.end(this.postAnswer.body);
		});
	});

	private seqOf(text: string): number {
		return (JSON.parse((JSON.parse(text) as { frame: string }).frame) as { seq: number }).seq;
	}

	async start(): Promise<this> {
		this.http.on('upgrade', (req, socket, head) => {
			this.upgrades.push(req.headers);
			if (this.refuseUpgrade !== null) {
				socket.end(`HTTP/1.1 ${this.refuseUpgrade} No\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
				return;
			}
			this.wss.handleUpgrade(req, socket, head, (ws) => {
				this.sockets.push(ws);
				ws.on('pong', () => this.pongs++);
				ws.on('message', (data) => {
					const seq = this.seqOf(String(data));
					this.seen.push({ via: 'socket', seq });
					if (this.autoAck !== null) ws.send(JSON.stringify({ ack: seq, everyMs: this.autoAck }));
				});
			});
		});
		await new Promise<void>((r) => this.http.listen(0, '127.0.0.1', r));
		this.url = `http://127.0.0.1:${(this.http.address() as AddressInfo).port}`;
		return this;
	}

	/** The newest socket, server side. */
	get socket(): WebSocket {
		return this.sockets.at(-1) as WebSocket;
	}

	send(message: unknown): void {
		this.socket.send(typeof message === 'string' ? message : JSON.stringify(message));
	}

	seqs(via: Seen['via']): number[] {
		return this.seen.filter((s) => s.via === via).map((s) => s.seq);
	}

	async close(): Promise<void> {
		for (const ws of this.wss.clients) ws.terminate();
		this.wss.close();
		this.http.closeAllConnections();
		await new Promise((r) => this.http.close(r));
	}
}

const ENV = {
	CONSOLE_URL: 'https://console.example.com',
	AGENT_SERVER: 'app-1',
	AGENT_ENVIRONMENT: 'staging',
	AGENT_KEY: KEY,
};

const cleanups: (() => unknown)[] = [];
afterEach(async () => {
	for (const clean of cleanups.splice(0)) await clean();
});

/** A backlog in a list: what the disk would hold, and what the link made of it. */
class ListBacklog implements Backlog {
	taken = 0;
	flushed = 0;
	constructor(readonly items: Buffered[]) {}
	take(at: number): void {
		this.taken = Math.max(this.taken, at);
	}
	between(after: number, before: number, limit: number): Buffered[] {
		return this.items.filter((i) => i.at > after && i.at < before).slice(0, limit);
	}
	flush(): void {
		this.flushed++;
	}
}

/** A console, a clock and a link to it (the real `ws` client and fetch), cleaned up after the test. */
async function setUp(io: Partial<LinkIo> = {}, backlog?: Backlog) {
	const server = await new TestConsole().start();
	const clock = new TestClock();
	const pace = new Pace(clock);
	const env = agentEnvSchema.parse({
		...ENV,
		CONSOLE_URL: `${server.url}/`,
		CF_ACCESS_CLIENT_ID: 'id',
		CF_ACCESS_CLIENT_SECRET: 'secret',
	});
	const link = new ConsoleLink(streamUrl(env), accessHeaders(env), { ...realIo(env), ...io }, clock, pace, backlog);
	cleanups.push(
		() => link.stop(),
		() => server.close(),
	);
	const item = (seq: number) => ({ seq, at: clock.now(), envelope: { frame: JSON.stringify({ seq }), sig: 'x' } });
	const pending = () => link.pending.map((i) => i.seq);
	return { server, clock, pace, link, item, pending };
}

describe('the frames kept until the console takes them', () => {
	it('keeps them oldest first, at most 300 and at most 15 minutes old', () => {
		const buffer = new FrameBuffer();
		const item = (seq: number, at: number) => ({ seq, at, envelope: { frame: '{}', sig: 'x' } });
		expect(buffer.first()).toBeUndefined();
		for (let seq = 0; seq < BUFFER_MAX + 5; seq++) buffer.add(item(seq, 1000), 1000);
		expect(buffer.items).toHaveLength(BUFFER_MAX);
		expect(buffer.first()?.seq).toBe(5);
		buffer.add(item(400, 1000 + BUFFER_MAX_AGE_MS), 1000 + BUFFER_MAX_AGE_MS);
		expect(buffer.items).toHaveLength(BUFFER_MAX);
		buffer.prune(1001 + BUFFER_MAX_AGE_MS);
		expect(buffer.items.map((i) => i.seq)).toEqual([400]);
		buffer.add(item(401, 2000 + BUFFER_MAX_AGE_MS), 2000 + BUFFER_MAX_AGE_MS);
		buffer.add(item(402, 2000 + BUFFER_MAX_AGE_MS), 2000 + BUFFER_MAX_AGE_MS);
		buffer.removeUpTo(401);
		expect(buffer.items.map((i) => i.seq)).toEqual([402]);
		buffer.remove(402);
		expect(buffer.items).toEqual([]);
	});
});

describe('the pace', () => {
	it('waits the pace from the last frame, re-timed at once when the console changes it', async () => {
		const clock = new TestClock();
		const pace = new Pace(clock);
		expect(pace.everyMs).toBe(SLOW_MS);
		// No wait under way: it only changes the next one.
		pace.set(2000);
		pace.slow();
		let done = 0;
		const from = clock.now();
		const waited = pace.wait(from).then(() => done++);
		expect(clock.pending).toEqual([SLOW_MS]);
		clock.advance(1000);
		pace.set(5000);
		expect(clock.pending).toEqual([4000]);
		pace.set(5000);
		expect(clock.pending).toEqual([4000]);
		clock.advance(1500);
		// Faster than the time already gone: the wait ends now.
		pace.set(2000);
		expect(clock.pending).toEqual([0]);
		clock.advance(0);
		await waited;
		expect(done).toBe(1);
		// The machine's own clock.
		expect(systemClock.now()).toBeGreaterThan(0);
		expect(systemClock.random()).toBeLessThan(1);
		let fired = false;
		systemClock.after(1, () => (fired = true));
		systemClock.after(1, () => (fired = false))();
		await until(() => fired, 'the real timer');
		expect(nothing()).toBeUndefined();
	});
});

describe('the console link', () => {
	it('waits 1 s, 2 s, 4 s … at most 60 s between attempts, each ±30 %', () => {
		expect([0, 1, 2, 5, 6, 30].map((n) => backoff(n, 0.5))).toEqual([1000, 2000, 4000, 32_000, 60_000, 60_000]);
		expect([backoff(0, 0), backoff(0, 1), backoff(6, 0)]).toEqual([700, 1300, 42_000]);
	});

	it('sends kept frames in order once the socket opens, through Access; an ack takes every frame up to it', async () => {
		const { server, pace, link, item, pending } = await setUp();
		link.push(item(0));
		link.push(item(1));
		expect(link.mode).toBe('waiting');
		link.start();
		await until(() => server.seen.length === 2, 'the kept frames');
		expect(server.seqs('socket')).toEqual([0, 1]);
		expect(server.upgrades[0]).toMatchObject({ 'cf-access-client-id': 'id', 'cf-access-client-secret': 'secret' });
		expect(link.mode).toBe('socket');
		// A new frame goes at once.
		link.push(item(2));
		await until(() => server.seen.length === 3, 'the new frame');
		server.send({ ack: 1, everyMs: 2000 });
		await until(() => pending().length === 1, 'the ack');
		expect(pending()).toEqual([2]);
		expect(pace.everyMs).toBe(2000);
	});

	it('drops a refused frame for good; a refusal with no number drops the oldest frame still waiting', async () => {
		const { server, clock, pace, link, item, pending } = await setUp();
		link.start();
		await until(() => link.mode === 'socket', 'the socket');
		for (const seq of [0, 1, 2, 3]) link.push(item(seq));
		await until(() => server.seen.length === 4, 'four frames');
		server.send({ ack: 0, everyMs: 2000 });
		server.send({ refused: 1, reason: 'Signed by another key.' });
		await until(() => pending().join() === '2,3', 'the refusal');
		server.send({ refused: null, reason: 'Not a frame.' });
		await until(() => pending().join() === '3', 'the refusal with no number');
		// Not a message of the console's: ignored.
		server.send('not json');
		server.send({ hello: 1 });
		server.send({ refused: null, reason: 'Not a frame.' });
		// Nothing waits for an answer now.
		server.send({ refused: null, reason: 'Not a frame.' });
		server.send({ everyMs: 5000 });
		await until(() => pace.everyMs === 5000, 'the new pace');
		expect(pending()).toEqual([]);
		// A lost socket slows the pace; the next one carries only what was not answered.
		link.push(item(4));
		link.push(item(5));
		await until(() => server.seen.length === 6, 'two more frames');
		server.send({ ack: 4, everyMs: 5000 });
		await until(() => pending().join() === '5', 'the ack');
		server.socket.terminate();
		await until(() => link.mode === 'waiting', 'the closed socket');
		expect(pace.everyMs).toBe(SLOW_MS);
		expect(clock.pending).toEqual([1000]);
		clock.advance(1000);
		await until(() => server.sockets.length === 2 && server.seen.length === 7, 'the frame sent again');
		expect(server.seen.at(-1)).toEqual({ via: 'socket', seq: 5 });
	});

	it('takes 75 s without a word for a dead socket and reconnects; pings and pongs keep it alive', async () => {
		const { server, clock, pace, link } = await setUp();
		link.start();
		await until(() => link.mode === 'socket', 'the socket');
		clock.advance(DEAD_MS - 5000);
		server.socket.ping();
		await until(() => server.pongs === 1, 'the pong');
		clock.advance(DEAD_MS - 5000);
		expect(link.mode).toBe('socket');
		server.socket.pong();
		server.send({ everyMs: 2000 });
		await until(() => pace.everyMs === 2000, 'the pace');
		clock.advance(DEAD_MS);
		await until(() => link.mode === 'waiting', 'the dead socket closed');
		expect(pace.everyMs).toBe(SLOW_MS);
		clock.advance(clock.pending[0] as number);
		await until(() => server.sockets.length === 2 && link.mode === 'socket', 'the new socket');
	});

	it('starts the waits from 1 s again once a socket stayed open 60 s', async () => {
		const { server, clock, link } = await setUp();
		link.start();
		const drop = async (n: number) => {
			await until(() => server.sockets.length === n && link.mode === 'socket', `socket ${n}`);
			server.socket.terminate();
			await until(() => link.mode === 'waiting', `socket ${n} closed`);
			return clock.pending;
		};
		expect(await drop(1)).toEqual([1000]);
		clock.advance(1000);
		expect(await drop(2)).toEqual([2000]);
		clock.advance(2000);
		await until(() => server.sockets.length === 3 && link.mode === 'socket', 'socket 3');
		clock.advance(STEADY_MS);
		expect(await drop(3)).toEqual([1000]);
	});

	it('after 3 failed attempts in a row sends by POST, and tries the socket again every 5 minutes', async () => {
		const { server, clock, pace, link, item, pending } = await setUp();
		server.refuseUpgrade = 503;
		link.start();
		for (const wait of [1000, 2000]) {
			await until(() => clock.pending.length === 1, `the wait of ${wait}`);
			expect(clock.pending).toEqual([wait]);
			expect(link.mode).toBe('waiting');
			clock.advance(wait);
		}
		await until(() => clock.pending.length === 1, 'the third failure');
		expect(clock.pending).toEqual([POST_RETRY_MS]);
		expect(link.mode).toBe('post');
		// Taken: it leaves, and its pace applies.
		link.push(item(0));
		await until(() => pace.everyMs === 2000, 'the POST answer');
		expect(pending()).toEqual([]);
		// Refused: it leaves too.
		server.postAnswer = { status: 403, body: '' };
		link.push(item(1));
		await until(() => server.seen.length === 2 && pending().length === 0, 'the refused POST');
		// No answer: it stays, and the pace slows.
		server.postAnswer = { status: 502, body: '' };
		link.push(item(2));
		await until(() => pace.everyMs === SLOW_MS, 'the failed POST');
		expect(pending()).toEqual([2]);
		// The next frame sends the one kept first.
		server.postAnswer = { status: 200, body: '{"everyMs":2000}' };
		link.push(item(3));
		await until(() => pending().length === 0, 'both frames');
		expect(server.seqs('post')).toEqual([0, 1, 2, 2, 3]);
		// A retry that fails stays on POST.
		clock.advance(POST_RETRY_MS);
		await until(() => clock.pending.length === 1, 'the failed retry');
		expect(link.mode).toBe('post');
		expect(clock.pending).toEqual([POST_RETRY_MS]);
		// The socket opens again: frames go on it.
		server.refuseUpgrade = null;
		clock.advance(POST_RETRY_MS);
		await until(() => link.mode === 'socket', 'the socket again');
		link.push(item(4));
		await until(() => server.seqs('socket').length === 1, 'the frame on the socket');
		expect(server.seqs('socket')).toEqual([4]);
	});

	it('sends by POST at once when the upgrade is answered 4xx; a POST with no answer keeps the frame', async () => {
		let posts = 0;
		const { server, clock, pace, link, item, pending } = await setUp({
			post: async () => {
				if (++posts === 1) throw new Error('No route to the console');
				return { kind: 'taken', everyMs: null };
			},
		});
		server.refuseUpgrade = 401;
		pace.set(2000);
		link.start();
		await until(() => link.mode === 'post', 'POST');
		expect(clock.pending).toEqual([POST_RETRY_MS]);
		link.push(item(0));
		await until(() => pace.everyMs === SLOW_MS, 'the failed POST');
		expect(pending()).toEqual([0]);
		// Taken with no pace named: the pace stays.
		pace.set(2000);
		link.push(item(1));
		await until(() => pending().length === 0, 'both frames taken');
		expect(pace.everyMs).toBe(2000);
	});

	it('lets a POST round finish before the socket that opened meanwhile takes the rest', async () => {
		const { server, clock, link, item } = await setUp();
		server.refuseUpgrade = 401;
		link.start();
		await until(() => link.mode === 'post', 'POST');
		let release = nothing;
		server.gate = new Promise((r) => (release = r));
		link.push(item(0));
		await until(() => server.seen.length === 1, 'the held POST');
		link.push(item(1));
		server.refuseUpgrade = null;
		clock.advance(POST_RETRY_MS);
		await until(() => link.mode === 'socket', 'the socket');
		expect(server.seen).toEqual([{ via: 'post', seq: 0 }]);
		release();
		await until(() => server.seen.length === 2, 'the rest on the socket');
		expect(server.seen).toEqual([
			{ via: 'post', seq: 0 },
			{ via: 'socket', seq: 1 },
		]);
	});

	it('stops: the socket closes and nothing more is armed', async () => {
		const { server, clock, link } = await setUp();
		// A link never started has no socket to close.
		const refuse = async () => Promise.reject(new Error('never'));
		new ConsoleLink(
			'ws://127.0.0.1:9/',
			{},
			{ open: () => refuse as never, post: refuse },
			clock,
			new Pace(clock),
		).stop();
		link.start();
		await until(() => link.mode === 'socket', 'the socket');
		link.stop();
		await until(() => link.mode === 'waiting', 'the closed socket');
		expect(clock.pending).toEqual([]);
		expect(server.sockets).toHaveLength(1);
	});
});

describe('the durable backlog on the link', () => {
	/** `n` kept frames from `seq` on, read a minute apart and long before the frames in memory. */
	const kept = (seq: number, n: number, at: number): Buffered[] =>
		Array.from({ length: n }, (_, i) => ({
			seq: seq + i,
			at: at + i * 60_000,
			envelope: { frame: JSON.stringify({ seq: seq + i, backlog: true }), sig: 'x' },
		}));

	it('sends the backlog first, 32 at a time as answers come, then the frames in memory, in the order read', async () => {
		const backlog = new ListBacklog(kept(100, BACKLOG_IN_FLIGHT + 8, 1000));
		const { server, clock, link, item, pending } = await setUp({}, backlog);
		clock.advance(3 * 60 * 60_000);
		link.push(item(200));
		link.push(item(201));
		link.start();
		await until(() => server.seen.length === BACKLOG_IN_FLIGHT, 'the first backlog frames');
		expect(server.seqs('socket')).toEqual(backlog.items.slice(0, BACKLOG_IN_FLIGHT).map((i) => i.seq));
		// Memory waits until the backlog is out, so a new frame does not go either.
		link.push(item(202));
		expect(server.seen).toHaveLength(BACKLOG_IN_FLIGHT);
		// One answer for many: they all leave, the backlog moves past them, and the next ones go.
		server.send({ ack: 110, everyMs: 30_000 });
		await until(() => server.seen.length === BACKLOG_IN_FLIGHT + 8 + 3, 'the rest, then memory');
		expect(server.seqs('socket')).toEqual([...backlog.items.map((i) => i.seq), 200, 201, 202]);
		expect(backlog.taken).toBe(backlog.items[10]?.at);
		// A refusal with no number is the oldest waiting: it never travels again either.
		server.send({ refused: null, reason: 'Refused: not newer than the last frame.' });
		await until(() => backlog.taken === backlog.items[11]?.at, 'the refusal');
		server.send({ ack: 202, everyMs: 30_000 });
		await until(() => pending().length === 0, 'memory taken');
		expect(backlog.taken).toBe(clock.now());
		// Once out, the backlog is not asked again on this socket.
		link.push(item(203));
		await until(() => server.seen.length === BACKLOG_IN_FLIGHT + 12, 'the next frame');
		link.stop();
		expect(backlog.flushed).toBe(1);
	});

	it('sends again only what the console did not answer when the socket is lost', async () => {
		const backlog = new ListBacklog(kept(10, 3, 1000));
		const { server, clock, link } = await setUp({}, backlog);
		clock.advance(60 * 60_000);
		link.start();
		await until(() => server.seen.length === 3, 'the backlog');
		server.send({ ack: 10, everyMs: 30_000 });
		await until(() => backlog.taken === 1000, 'the first answer');
		server.socket.terminate();
		await until(() => link.mode === 'waiting', 'the lost socket');
		clock.advance(clock.pending[0] as number);
		await until(() => server.seen.length === 5, 'the two unanswered again');
		expect(server.seqs('socket')).toEqual([10, 11, 12, 11, 12]);
		// An answer for a frame not waiting here (from before the socket was lost) changes nothing.
		server.send({ ack: 9, everyMs: 2000 });
		server.send({ ack: 11, everyMs: 30_000 });
		await until(() => backlog.taken === 61_000, 'the next answer');
	});

	it('posts the backlog first too, oldest first, and stops at the first one with no answer', async () => {
		const backlog = new ListBacklog(kept(10, 2, 1000));
		const { server, clock, pace, link, item, pending } = await setUp({}, backlog);
		server.refuseUpgrade = 401;
		clock.advance(60 * 60_000);
		server.postAnswer = { status: 502, body: '' };
		pace.set(2000);
		link.start();
		await until(() => link.mode === 'post', 'POST');
		link.push(item(20));
		// The pace slows once the agent has read the answer; a frame pushed before that would not start a new round.
		await until(() => pace.everyMs === SLOW_MS, 'the failed POST');
		expect(server.seqs('post')).toEqual([10]);
		expect(backlog.taken).toBe(0);
		server.postAnswer = { status: 200, body: '{"everyMs":30000}' };
		link.push(item(21));
		await until(() => pending().length === 0, 'all taken');
		expect(server.seqs('post')).toEqual([10, 10, 11, 20, 21]);
		expect(backlog.taken).toBe(clock.now());
	});
});

describe('running the agent', () => {
	it('builds a frame at the pace and hands it to the link; one that cannot be built is skipped', async () => {
		const server = await new TestConsole().start();
		cleanups.push(() => server.close());
		server.autoAck = 2000;
		const dir = mkdtempSync(join(tmpdir(), 'agent-run-'));
		cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
		const env = agentEnvSchema.parse({ ...ENV, CONSOLE_URL: server.url, BACKLOG_DIR: dir });
		const unreadable = async () => {
			throw new Error('unreadable');
		};
		const clock = new TestClock();
		const io = {
			...realIo(env),
			docker: async () => [],
			disk: unreadable,
			readFile: unreadable,
			now: () => clock.now(),
		};
		let loops = 0;
		const running = run(env, io, clock, () => loops++ >= 2);
		await until(() => server.seen.length === 1, 'the first frame');
		// Its ack names 2 s, which cuts the 30 s wait short.
		await until(() => clock.pending.includes(2000), 'the faster pace');
		clock.advance(2000);
		await until(() => server.seen.length === 2, 'the second frame');
		await until(() => clock.pending.includes(2000), 'the next wait');
		clock.advance(2000);
		await running;
		expect(server.seqs('socket')).toEqual([0, 1]);
		// Each frame's backlog copy went to the disk first (one per 30 s: the second shares the first's 30 s).
		expect(
			new DiskBacklog(dir, () => clock.now()).between(0, Number.POSITIVE_INFINITY, 10).map((f) => f.seq),
		).toEqual([0]);
		// What the console took is written down (at the latest as the link stopped).
		expect(Number(readFileSync(join(dir, 'taken'), 'utf8'))).toBeGreaterThanOrEqual(1_000_000);
		// The link stopped with the loop.
		await until(() => clock.pending.length === 0, 'nothing armed');

		const still = new TestClock();
		let once = 0;
		const skipped = run(env, { ...io, now: () => Number.NaN }, still, () => once++ >= 1);
		await until(() => still.pending.includes(SLOW_MS), 'the wait after a frame that could not be built');
		still.advance(SLOW_MS);
		await skipped;
		expect(server.seen).toHaveLength(2);
	});
});
