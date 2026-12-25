import { ReadableStream } from 'node:stream/web';

import { DOCUMENT, Injector, runInInjectionContext, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';

import { IDLE_HEADER } from '@saha-textile/release-console-contracts';
import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AGENTS_POLL_MS, AgentStream, STREAM_SILENCE_MS, backoff, injectAgents, readEvents } from './agent-stream';
import { CONSOLE_API, ConsoleApi } from './console-api';
import { ConsoleLink } from './console-link';
import { Presence } from './presence';
import { ConsoleSession } from './session';

const view = (everyMs = 2000) => ({ agents: [], everyMs });

/** A server-sent event stream the test writes into; aborting the request errors it, as a real one does. */
function stream() {
	let controller!: ReadableStreamDefaultController<Uint8Array>;
	const body = new ReadableStream<Uint8Array>({ start: (c) => (controller = c) });
	return {
		body,
		push: (text: string) => controller.enqueue(new TextEncoder().encode(text)),
		end: () => controller.close(),
		fail: () => controller.error(new Error('aborted')),
	};
}
type Stream = ReturnType<typeof stream>;

/** The page as the stream sees it: whether it is in view, and its visibility listener. */
function pageOf(hidden = false) {
	const on: Record<string, () => void> = {};
	return {
		on,
		doc: { hidden, addEventListener: (type: string, fn: () => void) => (on[type] = fn) },
		show(h: boolean) {
			this.doc.hidden = h;
			on['visibilitychange']?.();
		},
	};
}

function streamOf(hidden = false, token: string | null = 'tok') {
	const page = pageOf(hidden);
	const queries = new QueryClient();
	const opened: Stream[] = [];
	const fetch = vi.fn(async (_url: string, init: RequestInit) => {
		const s = stream();
		opened.push(s);
		init.signal?.addEventListener('abort', () => s.fail());
		// The body as fetch hands it over: the stream itself (the test page has no ReadableStream of its own).
		return { ok: true, status: 200, body: s.body } as unknown as Response;
	});
	vi.stubGlobal('fetch', fetch);
	// The console's live state hears of every byte and every drop (round-7 brief part D).
	const link = { seen: vi.fn(), lost: vi.fn() };
	const injector = Injector.create({
		providers: [
			{ provide: QueryClient, useValue: queries },
			{ provide: ConsoleSession, useValue: { token: signal(token) } },
			{ provide: DOCUMENT, useValue: page.doc },
			{ provide: ConsoleLink, useValue: link },
			{ provide: Presence, useValue: { idle: () => 7 } },
		],
	});
	return { live: runInInjectionContext(injector, () => new AgentStream()), page, queries, fetch, opened, link };
}
const flush = async () => {
	for (let i = 0; i < 3; i++) await new Promise((done) => setImmediate(done));
};

describe('reading server-sent events', () => {
	it('splits complete events from the rest, joins data lines and skips comments', () => {
		expect(
			readEvents('event: agents\r\ndata: {"a":1}\r\n\r\n: beat\n\ndata: x\ndata:y\n\nevent: agents\ndata: {"b"'),
		).toEqual({
			events: [
				{ event: 'agents', data: '{"a":1}' },
				{ event: 'message', data: 'x\ny' },
			],
			rest: 'event: agents\ndata: {"b"',
		});
		expect(readEvents('')).toEqual({ events: [], rest: '' });
	});

	it('waits longer after each failure, at most 30 seconds', () => {
		expect([-1, 0, 1, 2, 5, 9].map(backoff)).toEqual([1000, 1000, 2000, 4000, 30_000, 30_000]);
	});
});

describe('the agents’ live stream (owner direction 3, 6 Dec)', () => {
	// Only the stream's own timers: reading a response body runs on the real event loop.
	beforeEach(() => vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }));
	afterEach(() => {
		vi.useRealTimers();
		vi.unstubAllGlobals();
	});

	it('opens one stream an environment however many pages ask, and writes each event into the cache', async () => {
		const { live, queries, fetch, opened } = streamOf();
		const first = live.open('staging');
		const second = live.open('staging');
		await flush();
		expect(fetch).toHaveBeenCalledTimes(1);
		expect(fetch.mock.calls[0]?.[0]).toBe(`${CONSOLE_API}/api/agents/stream?environment=staging`);
		expect(fetch.mock.calls[0]?.[1]).toMatchObject({
			headers: { 'x-console-session': 'tok', [IDLE_HEADER]: '7', accept: 'text/event-stream' },
		});
		expect(live.connected('staging')).toBe(false);
		opened[0]?.push('event: agents\ndata: {"agents":[],"ev');
		await flush();
		opened[0]?.push('eryMs":2000}\n\n');
		await flush();
		expect(queries.getQueryData(['agents', 'staging'])).toEqual(view());
		expect([live.connected('staging'), live.connected('production'), live.connected(null)]).toEqual([
			true,
			false,
			false,
		]);
		// Other events, broken JSON and answers that break the contract are left alone.
		opened[0]?.push('event: other\ndata: {}\n\nevent: agents\ndata: nope\n\nevent: agents\ndata: {"agents":1}\n\n');
		await flush();
		expect(queries.getQueryData(['agents', 'staging'])).toEqual(view());
		first();
		first();
		expect(live.connected('staging')).toBe(true);
		second();
		await flush();
		expect(live.connected('staging')).toBe(false);
		await vi.advanceTimersByTimeAsync(60_000);
		expect(fetch).toHaveBeenCalledTimes(1);
	});

	it('opens again after a growing wait when the stream ends, fails or is refused', async () => {
		const { live, fetch, opened, link } = streamOf();
		const close = live.open('staging');
		await flush();
		opened[0]?.push(`event: agents\ndata: ${JSON.stringify(view())}\n\n`);
		await flush();
		// Every byte is the console answering.
		expect(link.seen).toHaveBeenCalled();
		opened[0]?.end();
		await flush();
		expect(live.connected('staging')).toBe(false);
		// A stream that drops is the console gone silent: the live screens say RECONNECTING at once.
		expect(link.lost).toHaveBeenCalledTimes(1);
		await vi.advanceTimersByTimeAsync(999);
		expect(fetch).toHaveBeenCalledTimes(1);
		await vi.advanceTimersByTimeAsync(1);
		expect(fetch).toHaveBeenCalledTimes(2);
		// Refused, then no body: each wait doubles until an event arrives. A try that never delivered is no drop: the
		// console's own question decides whether it answers.
		fetch.mockResolvedValueOnce(new Response('no', { status: 401 }));
		opened[1]?.end();
		await vi.advanceTimersByTimeAsync(2000);
		expect(fetch).toHaveBeenCalledTimes(3);
		expect(link.lost).toHaveBeenCalledTimes(1);
		fetch.mockResolvedValueOnce(new Response(null, { status: 200 }));
		await vi.advanceTimersByTimeAsync(4000);
		expect(fetch).toHaveBeenCalledTimes(4);
		expect(link.lost).toHaveBeenCalledTimes(1);
		fetch.mockResolvedValueOnce(new Response('origin down', { status: 530 }));
		await vi.advanceTimersByTimeAsync(8000);
		expect(fetch).toHaveBeenCalledTimes(5);
		expect(link.lost).toHaveBeenCalledTimes(1);
		await vi.advanceTimersByTimeAsync(16_000);
		expect(fetch).toHaveBeenCalledTimes(6);
		opened[2]?.push(`event: agents\ndata: ${JSON.stringify(view())}\n\n`);
		await flush();
		expect(live.connected('staging')).toBe(true);
		// Delivering, then it ends: a drop (the next try, refused, is the console answering).
		fetch.mockResolvedValueOnce(new Response('locked', { status: 401 }));
		opened[2]?.end();
		await flush();
		expect(link.lost).toHaveBeenCalledTimes(2);
		await vi.advanceTimersByTimeAsync(1000);
		expect(fetch).toHaveBeenCalledTimes(7);
		close();
	});

	it('treats a stream silent for a minute as dead, and opens it again', async () => {
		const { live, fetch, opened } = streamOf();
		const close = live.open('staging');
		await flush();
		opened[0]?.push(': beat\n\n');
		await vi.advanceTimersByTimeAsync(STREAM_SILENCE_MS - 1);
		expect(fetch).toHaveBeenCalledTimes(1);
		await vi.advanceTimersByTimeAsync(1);
		await vi.advanceTimersByTimeAsync(1000);
		expect(fetch).toHaveBeenCalledTimes(2);
		close();
	});

	it('waits while locked, without asking', async () => {
		const { live, fetch } = streamOf(false, null);
		const close = live.open('staging');
		await vi.advanceTimersByTimeAsync(3000);
		expect(fetch).not.toHaveBeenCalled();
		close();
	});

	it('closes while the page is hidden and opens again, caught up, when it shows', async () => {
		const { live, page, fetch, opened } = streamOf(true);
		const close = live.open('staging');
		await flush();
		expect(fetch).not.toHaveBeenCalled();
		page.show(false);
		await flush();
		expect(fetch).toHaveBeenCalledTimes(1);
		opened[0]?.push(`event: agents\ndata: ${JSON.stringify(view())}\n\n`);
		await flush();
		page.show(false);
		expect(fetch).toHaveBeenCalledTimes(1);
		page.show(true);
		await flush();
		expect(live.connected('staging')).toBe(false);
		await vi.advanceTimersByTimeAsync(60_000);
		expect(fetch).toHaveBeenCalledTimes(1);
		page.show(false);
		await flush();
		expect(fetch).toHaveBeenCalledTimes(2);
		close();
	});
});

describe('an environment’s agents, live', () => {
	afterEach(() => vi.useRealTimers());

	it('opens the stream while asked, and polls only while it is not connected', async () => {
		vi.useFakeTimers();
		const api = { agents: vi.fn(async () => view()) };
		const connected = signal(false);
		const close = vi.fn();
		const stream = { open: vi.fn(() => close), connected: (env: string | null) => env !== null && connected() };
		TestBed.resetTestingModule();
		TestBed.configureTestingModule({
			providers: [
				provideTanStackQuery(new QueryClient({ defaultOptions: { queries: { retry: false } } })),
				{ provide: ConsoleApi, useValue: api },
				{ provide: AgentStream, useValue: stream },
			],
		});
		const env = signal<string | null>(null);
		const agents = TestBed.runInInjectionContext(() => injectAgents(env));
		TestBed.tick();
		expect(stream.open).not.toHaveBeenCalled();
		env.set('staging');
		TestBed.tick();
		await vi.advanceTimersByTimeAsync(10);
		expect(stream.open).toHaveBeenCalledWith('staging');
		expect(agents.data()).toEqual(view());
		await vi.advanceTimersByTimeAsync(AGENTS_POLL_MS);
		expect(api.agents).toHaveBeenCalledTimes(2);
		connected.set(true);
		TestBed.tick();
		await vi.advanceTimersByTimeAsync(AGENTS_POLL_MS * 3);
		expect(api.agents).toHaveBeenCalledTimes(2);
		env.set(null);
		TestBed.tick();
		expect(close).toHaveBeenCalled();
	});
});
