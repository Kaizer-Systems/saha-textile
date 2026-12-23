/**
 * Readiness and the drain. This file sits beside `readiness.ts`, never in `plugins/` or `middleware/`: Nitro registers
 * every file in those folders as a plugin or a request handler.
 */
import { EventEmitter } from 'node:events';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import readinessPlugin, { READY_CHECK_RETRY_MS } from './plugins/readiness';
import {
	STOP_SIGNALS,
	isStopping,
	markServed,
	markServedWhenDrawn,
	readiness,
	resetReadiness,
	startStopping,
	watchForStop,
} from './readiness';

vi.mock('h3', () => ({ getResponseStatus: (event: { status: number }) => event.status }));

type Hook = (event: unknown, response: { body?: unknown }) => void;
type LocalFetch = (path: string, init?: { headers?: Record<string, string> }) => Promise<{ status: number }>;

/** A process stand-in: its signals are only events, and raising one again is recorded. */
const fakeProcess = () => Object.assign(new EventEmitter(), { pid: 4242, kill: vi.fn() });

beforeEach(() => resetReadiness());
afterEach(() => {
	vi.useRealTimers();
	vi.restoreAllMocks();
	resetReadiness();
});

/** A page's answer: sent when `finish` is raised, with the status and type given. */
const answer = (statusCode: number, type?: string) =>
	Object.assign(new EventEmitter(), {
		statusCode,
		getHeader: (name: string) => (name === 'content-type' ? type : 0),
	});

describe('a page seen from the middleware side', () => {
	it('makes the copy ready once a drawn page (HTML below 500) is sent, and not before', () => {
		const page = answer(404, 'text/html; charset=utf-8');
		markServedWhenDrawn(page);
		expect(readiness()).toBe('starting');
		page.emit('finish');
		expect(readiness()).toBe('ready');
	});

	it('leaves the copy starting for a failed page, an answer that is not a page, or one with no type', () => {
		const answers = [answer(500, 'text/html'), answer(503, 'text/plain'), answer(200, 'text/plain'), answer(302)];
		for (const sent of answers) {
			markServedWhenDrawn(sent);
			sent.emit('finish');
		}
		expect(readiness()).toBe('starting');
	});

	it('listens no more once the copy is ready', () => {
		markServed();
		const page = answer(200, 'text/html');
		markServedWhenDrawn(page);
		expect(page.listenerCount('finish')).toBe(0);
	});
});

describe('readiness', () => {
	it('is starting until the copy has drawn a page, then ready, then stopping for good', () => {
		expect(readiness()).toBe('starting');
		markServed();
		expect(readiness()).toBe('ready');
		expect(isStopping()).toBe(false);
		startStopping();
		expect(readiness()).toBe('stopping');
		expect(isStopping()).toBe(true);
		markServed();
		expect(readiness()).toBe('stopping');
	});

	it('is stopping from the first moment of a stop signal, and leaves the exit to Nitro’s shutdown', () => {
		const target = fakeProcess();
		const nitroShutdown = vi.fn();
		watchForStop(target);
		for (const signal of STOP_SIGNALS) target.on(signal, nitroShutdown);
		markServed();
		target.emit('SIGTERM');
		expect(readiness()).toBe('stopping');
		expect(nitroShutdown).toHaveBeenCalledOnce();
		expect(target.kill).not.toHaveBeenCalled();
	});

	it('stops at once, as before, where nothing else listens for the signal', () => {
		const target = fakeProcess();
		watchForStop(target);
		target.emit('SIGINT');
		expect(readiness()).toBe('stopping');
		expect(target.kill).toHaveBeenCalledWith(4242, 'SIGINT');
	});

	it('watches this process by default', () => {
		const once = vi.spyOn(process, 'once').mockImplementation(() => process);
		watchForStop();
		expect(once.mock.calls.map((call) => call[0])).toEqual([...STOP_SIGNALS]);
	});
});

describe('the readiness plugin', () => {
	const boot = (localFetch?: LocalFetch) => {
		vi.spyOn(process, 'once').mockImplementation(() => process);
		let hook: Hook | null = null;
		readinessPlugin({ hooks: { hook: (_name, fn) => (hook = fn as Hook) }, localFetch });
		return (status: number, body: unknown) => (hook as Hook)({ status }, { body });
	};

	it('is ready once a page answers below 500, and not for a file, a broken page or a non-text answer', () => {
		const answer = boot();
		resetReadiness();
		answer(200, '{"json":true}');
		answer(500, '<!doctype html><html>');
		answer(200, { stream: true });
		expect(readiness()).toBe('starting');
		answer(404, '<html lang="en">');
		expect(readiness()).toBe('ready');
		// Once ready, nothing it answers changes that.
		answer(500, '<!doctype html>');
		expect(readiness()).toBe('ready');
	});

	it('draws its own Home after a start, as the warm-up, and tries again until a page answers', async () => {
		vi.useFakeTimers();
		const opened: Array<{ path: string; headers?: Record<string, string> }> = [];
		let answer: ReturnType<typeof boot> | null = null;
		let broken = 2;
		answer = boot(async (path, init) => {
			opened.push({ path, headers: init?.headers });
			if (broken > 0) {
				broken -= 1;
				if (broken === 1) throw new Error('refused');
				answer?.(500, '<!doctype html>');
				return { status: 500 };
			}
			answer?.(200, '<!doctype html>');
			return { status: 200 };
		});
		await vi.advanceTimersByTimeAsync(0);
		expect(opened).toEqual([{ path: '/en/', headers: { 'x-st-warm-up': '1' } }]);
		expect(readiness()).toBe('starting');
		await vi.advanceTimersByTimeAsync(READY_CHECK_RETRY_MS);
		expect(readiness()).toBe('starting');
		await vi.advanceTimersByTimeAsync(READY_CHECK_RETRY_MS);
		expect(opened).toHaveLength(3);
		expect(readiness()).toBe('ready');
		await vi.advanceTimersByTimeAsync(READY_CHECK_RETRY_MS * 3);
		expect(opened).toHaveLength(3);
	});

	it('stops trying once a shopper’s page made it ready, or once it is told to stop', async () => {
		vi.useFakeTimers();
		const opened: string[] = [];
		const answer = boot(async (path) => {
			opened.push(path);
			return { status: 500 };
		});
		await vi.advanceTimersByTimeAsync(0);
		answer(200, '<!doctype html>');
		await vi.advanceTimersByTimeAsync(READY_CHECK_RETRY_MS * 2);
		expect(opened).toHaveLength(1);

		resetReadiness();
		const stopped: string[] = [];
		boot(async (path) => {
			stopped.push(path);
			return { status: 500 };
		});
		startStopping();
		await vi.advanceTimersByTimeAsync(READY_CHECK_RETRY_MS * 2);
		expect(stopped).toEqual([]);
	});

	it('is ready at once where the server cannot open its own pages', () => {
		boot();
		expect(readiness()).toBe('ready');
	});
});
