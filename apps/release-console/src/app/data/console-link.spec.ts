import { DOCUMENT } from '@angular/core';
import { TestBed } from '@angular/core/testing';

import { QueryClient, onlineManager, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { CONSOLE_API } from './console-api';
import {
	ConsoleLink,
	LINK_EVERY_MS,
	backoff,
	consoleSilent,
	injectConsoleLink,
	seenAt,
	signedOut,
} from './console-link';

/** The console's live state (round-7 brief part D): LIVE, or RECONNECTING with the time it was last seen. */
function setUp(document: object | null = null) {
	const queries = new QueryClient();
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		providers: [provideTanStackQuery(queries), ...(document ? [{ provide: DOCUMENT, useValue: document }] : [])],
	});
	const refetch = vi.spyOn(queries, 'refetchQueries').mockResolvedValue(undefined);
	return { link: TestBed.inject(ConsoleLink), queries, refetch };
}

describe('the console’s live state', () => {
	beforeEach(() => vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] }));
	afterEach(() => {
		vi.useRealTimers();
		vi.unstubAllGlobals();
	});

	it('tells silence from an answer, waits 1, 2, 4 … at most 30 s, and writes the time as the pill does', () => {
		expect(
			[null, { status: 502 }, { status: 503 }, { status: 504 }, { status: 520 }, { status: 530 }].map(
				consoleSilent,
			),
		).toEqual([true, true, true, true, true, true]);
		expect(
			[{ status: 200 }, { status: 401 }, { status: 429 }, { status: 500 }, { status: 531 }].map(consoleSilent),
		).toEqual([false, false, false, false, false]);
		expect([0, 1, 2, 5, 9].map(backoff)).toEqual([1000, 2000, 4000, 30_000, 30_000]);
		const at = new Date('2026-12-07T06:01:54+05:30').getTime();
		expect(seenAt(at)).toBe('06:01:54');
	});

	it('asks the console while a live screen is open, says RECONNECTING when it stops, LIVE on its first answer', async () => {
		vi.setSystemTime(new Date('2026-12-07T06:01:00+05:30'));
		const { link, refetch } = setUp();
		expect([link.state(), link.lastSeen(), link.lastSeenWords()]).toEqual(['live', null, '—']);
		let answer: Response | Error = new Response('{}', { status: 200 });
		const fetch = vi.fn(async () => {
			if (answer instanceof Error) throw answer;
			return answer;
		});
		vi.stubGlobal('fetch', fetch);
		const leave = link.watch();
		// A second screen shares the questions.
		const other = link.watch();
		await vi.advanceTimersByTimeAsync(LINK_EVERY_MS);
		expect(fetch).toHaveBeenCalledTimes(1);
		expect(fetch.mock.calls[0]?.[0]).toBe(`${CONSOLE_API}/api/lock/status`);
		expect(link.lastSeenWords()).toBe('06:01:10');
		// The console stops answering: RECONNECTING at once, last seen when it last answered.
		answer = new TypeError('Failed to fetch');
		await vi.advanceTimersByTimeAsync(LINK_EVERY_MS);
		expect(link.state()).toBe('reconnecting');
		expect(link.lastSeenWords()).toBe('06:01:10');
		// It tries again after 1, 2, 4 seconds…
		await vi.advanceTimersByTimeAsync(999);
		expect(fetch).toHaveBeenCalledTimes(2);
		await vi.advanceTimersByTimeAsync(1);
		expect(fetch).toHaveBeenCalledTimes(3);
		// …the tunnel answering for a stopped console is silence too…
		answer = new Response('origin down', { status: 530 });
		await vi.advanceTimersByTimeAsync(2000);
		expect(fetch).toHaveBeenCalledTimes(4);
		expect(link.state()).toBe('reconnecting');
		// …and LIVE on the first answer (any the console gives), the held figures read afresh.
		answer = new Response('{}', { status: 429 });
		await vi.advanceTimersByTimeAsync(4000);
		expect(fetch).toHaveBeenCalledTimes(5);
		expect(link.state()).toBe('live');
		expect(refetch).toHaveBeenCalledWith({ type: 'active' });
		other();
		other();
		leave();
		// Nothing open: nothing asked.
		await vi.advanceTimersByTimeAsync(LINK_EVERY_MS * 3);
		expect(fetch).toHaveBeenCalledTimes(5);
	});

	it('hears the stream and every read: a drop says RECONNECTING, any answer LIVE', async () => {
		vi.setSystemTime(new Date('2026-12-07T06:01:00+05:30'));
		const { link, queries, refetch } = setUp();
		const fetch = vi.fn(async () => new Response('{}', { status: 200 }));
		vi.stubGlobal('fetch', fetch);
		// No screen open: the state moves, nothing is asked.
		link.lost();
		expect(link.state()).toBe('reconnecting');
		link.lost();
		await vi.advanceTimersByTimeAsync(LINK_EVERY_MS);
		expect(fetch).not.toHaveBeenCalled();
		// A read the screens made comes back: LIVE.
		queries.setQueryData(['anything'], 1);
		expect(link.state()).toBe('live');
		expect(refetch).toHaveBeenCalledTimes(1);
		link.seen();
		expect(refetch).toHaveBeenCalledTimes(1);
		// A screen opens while the console is silent: it asks after a second.
		link.lost();
		const leave = link.watch();
		await vi.advanceTimersByTimeAsync(1000);
		expect(fetch).toHaveBeenCalledTimes(1);
		expect(link.state()).toBe('live');
		// A drop while a question is on its way leaves the timing to that question.
		let release: (r: Response) => void = () => undefined;
		fetch.mockImplementationOnce(() => new Promise<Response>((done) => (release = done)));
		await vi.advanceTimersByTimeAsync(LINK_EVERY_MS);
		link.lost();
		release(new Response('{}', { status: 200 }));
		await vi.advanceTimersByTimeAsync(0);
		expect(link.state()).toBe('live');
		// The screen goes while a question is on its way: its answer asks nothing more.
		fetch.mockImplementationOnce(() => new Promise<Response>((done) => (release = done)));
		await vi.advanceTimersByTimeAsync(LINK_EVERY_MS);
		const asked = fetch.mock.calls.length;
		leave();
		release(new Response('{}', { status: 200 }));
		await vi.advanceTimersByTimeAsync(LINK_EVERY_MS * 3);
		expect(fetch).toHaveBeenCalledTimes(asked);
	});

	it('is watched by a live screen while it is open', () => {
		const { link } = setUp();
		const leave = vi.fn();
		vi.spyOn(link, 'watch').mockReturnValue(leave);
		expect(TestBed.runInInjectionContext(() => injectConsoleLink())).toBe(link);
		expect(leave).not.toHaveBeenCalled();
		TestBed.resetTestingModule();
		expect(leave).toHaveBeenCalledTimes(1);
	});
});

describe('the screens wait with the console, and an ended Access sign-in says so (review R7 L5)', () => {
	beforeEach(() => vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] }));
	afterEach(() => {
		vi.useRealTimers();
		vi.unstubAllGlobals();
		onlineManager.setOnline(true);
	});

	it('pauses every read while a live screen waits for the console, and lets them go on LIVE', async () => {
		const { link } = setUp();
		vi.stubGlobal(
			'fetch',
			vi.fn(async () => new Response('{}', { status: 200 })),
		);
		// Nothing open: a drop the palette saw pauses nothing (nothing would ask again).
		link.lost();
		expect(onlineManager.isOnline()).toBe(true);
		link.seen();
		const leave = link.watch();
		link.lost();
		// The agents' 2-second poll and Fleet's 5-second reads wait (TanStack holds them while offline).
		expect(onlineManager.isOnline()).toBe(false);
		await vi.advanceTimersByTimeAsync(1000);
		expect(link.state()).toBe('live');
		expect(onlineManager.isOnline()).toBe(true);
		// Leaving the screen while the console is silent lets the reads go again.
		link.lost();
		expect(onlineManager.isOnline()).toBe(false);
		leave();
		expect(onlineManager.isOnline()).toBe(true);
	});

	it('tells an ended Cloudflare Access sign-in from silence: its sign-in page or a 401/403, and offers Reload', async () => {
		expect(
			[
				{ status: 0, type: 'opaqueredirect' },
				{ status: 401, type: 'basic' },
				{ status: 403, type: 'cors' },
				{ status: 200, type: 'basic' },
				{ status: 530, type: 'basic' },
			].map(signedOut),
		).toEqual([true, true, true, false, false]);
		expect(signedOut(null)).toBe(false);
		const reload = vi.fn();
		const { link } = setUp({ defaultView: { location: { reload } } });
		let answer: Response | { status: number; type: string } = { status: 0, type: 'opaqueredirect' };
		const fetch = vi.fn(async (_url: string, init: RequestInit) => {
			// Access's sign-in page is on another address: the question does not follow it.
			expect(init.redirect).toBe('manual');
			return answer;
		});
		vi.stubGlobal('fetch', fetch);
		const leave = link.watch();
		await vi.advanceTimersByTimeAsync(LINK_EVERY_MS);
		expect(link.state()).toBe('signin');
		expect(onlineManager.isOnline()).toBe(false);
		link.reload();
		expect(reload).toHaveBeenCalled();
		// Signed in again (another tab): LIVE on the next answer.
		answer = new Response('{}', { status: 200 });
		await vi.advanceTimersByTimeAsync(1000);
		expect(link.state()).toBe('live');
		leave();
	});
});

describe('Reload with no window', () => {
	it('does nothing where the page has no window', () => {
		const { link } = setUp({ defaultView: null });
		expect(() => link.reload()).not.toThrow();
	});
});
