import { EventEmitter } from 'node:events';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import health from './middleware/health';
import pageQueueMiddleware from './middleware/page-queue';
import {
	BUSY_LOG_EVERY_MS,
	PAGE_QUEUE_DEFAULTS,
	PageQueue,
	isPageRequest,
	logTurnedAway,
	pageQueue,
	pageQueueSettings,
	resetPageQueue,
	waitForTurn,
} from './page-queue';
import pageQueueStartCheck from './plugins/page-queue';
import { markServed, resetReadiness, startStopping } from './readiness';

const h3 = vi.hoisted(() => ({
	send: vi.fn(async () => undefined),
	setResponseHeaders: vi.fn(),
}));

vi.mock('h3', () => ({ ...h3, defineEventHandler: (handler: unknown) => handler }));

const SETTINGS = { atOnce: 2, length: 1, waitMs: 1000, retryAfterS: 7 };
const ENV_NAMES = [
	'ST_PAGE_QUEUE',
	'ST_PAGE_DRAWS_AT_ONCE',
	'ST_PAGE_QUEUE_LENGTH',
	'ST_PAGE_QUEUE_WAIT_MS',
	'ST_PAGE_RETRY_AFTER_S',
];

beforeEach(() => {
	vi.clearAllMocks();
	resetPageQueue();
	resetReadiness();
});

afterEach(() => {
	vi.useRealTimers();
	for (const name of ENV_NAMES) delete process.env[name];
	resetPageQueue();
});

describe('the page queue settings', () => {
	it('take the written-down defaults when nothing is set, or a variable is empty', () => {
		expect(pageQueueSettings({})).toEqual(PAGE_QUEUE_DEFAULTS);
		expect(pageQueueSettings({ ST_PAGE_QUEUE: '', ST_PAGE_DRAWS_AT_ONCE: '' })).toEqual(PAGE_QUEUE_DEFAULTS);
	});

	it('read each limit from the environment', () => {
		expect(
			pageQueueSettings({
				ST_PAGE_QUEUE: 'on',
				ST_PAGE_DRAWS_AT_ONCE: '3',
				ST_PAGE_QUEUE_LENGTH: '0',
				ST_PAGE_QUEUE_WAIT_MS: '2500',
				ST_PAGE_RETRY_AFTER_S: '9',
			}),
		).toEqual({ atOnce: 3, length: 0, waitMs: 2500, retryAfterS: 9 });
	});

	it('switch the queue off', () => {
		expect(pageQueueSettings({ ST_PAGE_QUEUE: 'off' })).toBeNull();
	});

	it('stop the start on a wrong value, naming it', () => {
		expect(() => pageQueueSettings({ ST_PAGE_DRAWS_AT_ONCE: 'lots' })).toThrow(/ST_PAGE_DRAWS_AT_ONCE/);
		expect(() => pageQueueSettings({ ST_PAGE_DRAWS_AT_ONCE: '0' })).toThrow(/Page queue settings are wrong/);
		expect(() => pageQueueSettings({ ST_PAGE_QUEUE_WAIT_MS: '1.5' })).toThrow(/ST_PAGE_QUEUE_WAIT_MS/);
		expect(() => pageQueueSettings({ ST_PAGE_QUEUE: 'maybe' })).toThrow(/ST_PAGE_QUEUE/);
	});

	it('come from this process environment by default', () => {
		process.env['ST_PAGE_DRAWS_AT_ONCE'] = '4';
		expect(pageQueueSettings()?.atOnce).toBe(4);
	});
});

describe('the page queue', () => {
	it('draws up to its limit at once, then queues, then turns away', async () => {
		const queue = new PageQueue(SETTINGS);
		const first = queue.enter();
		const second = queue.enter();
		const third = queue.enter();
		const fourth = queue.enter();
		await expect(first.turn).resolves.toBe('draw');
		await expect(second.turn).resolves.toBe('draw');
		await expect(fourth.turn).resolves.toBe('busy');
		expect(queue.counts()).toEqual({ drawing: 2, waiting: 1, turnedAway: 1 });
		// A finished page hands its turn to the request that waited longest.
		first.leave();
		await expect(third.turn).resolves.toBe('draw');
		expect(queue.counts()).toEqual({ drawing: 2, waiting: 0, turnedAway: 1 });
		second.leave();
		third.leave();
		expect(queue.counts().drawing).toBe(0);
	});

	it('gives every turn back once, however often a request leaves', async () => {
		const queue = new PageQueue(SETTINGS);
		const ticket = queue.enter();
		await ticket.turn;
		ticket.leave();
		ticket.leave();
		expect(queue.counts().drawing).toBe(0);
		// A turned-away request has no turn to give back.
		const full = new PageQueue({ ...SETTINGS, atOnce: 1, length: 0 });
		full.enter();
		const away = full.enter();
		await expect(away.turn).resolves.toBe('busy');
		away.leave();
		expect(full.counts()).toEqual({ drawing: 1, waiting: 0, turnedAway: 1 });
	});

	it('turns a request away when it has waited its longest', async () => {
		vi.useFakeTimers();
		const queue = new PageQueue({ ...SETTINGS, atOnce: 1 });
		queue.enter();
		const waiting = queue.enter();
		vi.advanceTimersByTime(SETTINGS.waitMs);
		await expect(waiting.turn).resolves.toBe('busy');
		expect(queue.counts()).toEqual({ drawing: 1, waiting: 0, turnedAway: 1 });
		waiting.leave();
		expect(queue.counts().drawing).toBe(1);
	});

	it('frees the place of a visitor who left while waiting, and draws nothing for them', async () => {
		vi.useFakeTimers();
		const queue = new PageQueue({ ...SETTINGS, atOnce: 1 });
		const drawing = queue.enter();
		const waiting = queue.enter();
		waiting.leave();
		await expect(waiting.turn).resolves.toBe('gone');
		expect(queue.counts()).toEqual({ drawing: 1, waiting: 0, turnedAway: 0 });
		// Its timer is gone too, and the next finished page frees the turn for nobody.
		vi.advanceTimersByTime(SETTINGS.waitMs);
		drawing.leave();
		expect(queue.counts().drawing).toBe(0);
	});
});

describe('which requests draw a page', () => {
	it('is every page address', () => {
		for (const url of ['/', '/en/', '/en/product/silk-saree', '/bn/collections/sarees?page=2', '/en/old.html']) {
			expect(isPageRequest(url)).toBe(true);
		}
	});

	it('is never a health check, a file or a server route', () => {
		for (const url of [
			'/health/live',
			'/health',
			'/assets/data/setting.json',
			'/api/anything',
			'/sitemap.xml',
			'/robots.txt',
			'/sw.js',
			'/manifest.webmanifest?lang=bn',
			'/gift-cards/card/abc.def.png',
		]) {
			expect(isPageRequest(url)).toBe(false);
		}
	});
});

describe('the start-up check', () => {
	it('reads the settings when the copy starts, and stops the start on a wrong value', () => {
		expect(() => pageQueueStartCheck()).not.toThrow();
		expect(pageQueue()?.settings).toEqual(PAGE_QUEUE_DEFAULTS);
		resetPageQueue();
		process.env['ST_PAGE_QUEUE_LENGTH'] = '-1';
		expect(() => pageQueueStartCheck()).toThrow(/ST_PAGE_QUEUE_LENGTH/);
	});
});

describe('the shared queue and its log', () => {
	it('is made once from the environment, or not at all when switched off', () => {
		const queue = pageQueue();
		expect(queue?.settings).toEqual(PAGE_QUEUE_DEFAULTS);
		expect(pageQueue()).toBe(queue);
		resetPageQueue();
		process.env['ST_PAGE_QUEUE'] = 'off';
		expect(pageQueue()).toBeNull();
	});

	it('reports turned-away requests at most once per period', () => {
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
		const queue = new PageQueue({ ...SETTINGS, atOnce: 1, length: 0 });
		queue.enter();
		queue.enter();
		const start = 1_000_000_000_000;
		logTurnedAway(queue, start);
		logTurnedAway(queue, start + 1);
		queue.enter();
		logTurnedAway(queue, start + BUSY_LOG_EVERY_MS);
		expect(warn.mock.calls.map((call) => call[0])).toEqual([
			'page queue: 1 page request(s) answered 503 since the last report (drawing 1 of 1, waiting 0 of 0)',
			'page queue: 1 page request(s) answered 503 since the last report (drawing 1 of 1, waiting 0 of 0)',
		]);
		warn.mockRestore();
	});
});

type Handler = (event: unknown) => Promise<unknown>;

const event = (path: string, overrides: Record<string, unknown> = {}, method = 'GET') => {
	const res = Object.assign(new EventEmitter(), { statusCode: 200 });
	return { method, path, node: { req: { url: path, ...overrides }, res } };
};

describe('the page queue middleware', () => {
	const run = (input: unknown) => (pageQueueMiddleware as unknown as Handler)(input);

	it('lets a page through and frees its turn when the answer closes', async () => {
		process.env['ST_PAGE_DRAWS_AT_ONCE'] = '1';
		const page = event('/en/product/x');
		await expect(run(page)).resolves.toBeUndefined();
		// The middleware's side sees the page drawn too, so development's health check turns ready (`readiness.ts`).
		expect(page.node.res.listenerCount('finish')).toBe(1);
		expect(pageQueue()?.counts().drawing).toBe(1);
		page.node.res.emit('close');
		expect(pageQueue()?.counts().drawing).toBe(0);
	});

	it('answers 503 with Retry-After and no-store once the queue is full', async () => {
		process.env['ST_PAGE_DRAWS_AT_ONCE'] = '1';
		process.env['ST_PAGE_QUEUE_LENGTH'] = '0';
		process.env['ST_PAGE_RETRY_AFTER_S'] = '11';
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
		await run(event('/en/'));
		const busy = event('/en/collections/sarees');
		await expect(run(busy)).resolves.toBe(true);
		expect(busy.node.res.statusCode).toBe(503);
		expect(h3.setResponseHeaders).toHaveBeenCalledWith(busy, { 'Retry-After': '11', 'Cache-Control': 'no-store' });
		expect(h3.send).toHaveBeenCalledWith(
			busy,
			'The shop is busy. Please try again in a few seconds.',
			'text/plain; charset=utf-8',
		);
		warn.mockRestore();
	});

	it('draws nothing for a visitor who left while waiting', async () => {
		process.env['ST_PAGE_DRAWS_AT_ONCE'] = '1';
		await run(event('/en/'));
		const waiting = event('/en/product/y', { originalUrl: '/en/product/y' });
		const answer = run(waiting);
		waiting.node.res.emit('close');
		await expect(answer).resolves.toBe(true);
		expect(h3.send).not.toHaveBeenCalled();
	});

	it('takes no new page once the copy is told to stop, while the pages in hand finish', async () => {
		process.env['ST_PAGE_DRAWS_AT_ONCE'] = '1';
		process.env['ST_PAGE_RETRY_AFTER_S'] = '9';
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
		const drawing = event('/en/');
		await run(drawing);
		const waiting = event('/en/product/w');
		const waited = run(waiting);
		startStopping();
		const late = event('/en/product/z');
		await expect(run(late)).resolves.toBe(true);
		expect(late.node.res.statusCode).toBe(503);
		expect(h3.setResponseHeaders).toHaveBeenCalledWith(late, { 'Retry-After': '9', 'Cache-Control': 'no-store' });
		// The request already waiting still gets its turn when the page in progress is done; nothing is logged as busy.
		drawing.node.res.emit('close');
		await expect(waited).resolves.toBeUndefined();
		expect(warn).not.toHaveBeenCalled();
		// With the queue switched off, a stopping copy turns new pages away all the same.
		resetPageQueue();
		process.env['ST_PAGE_QUEUE'] = 'off';
		const unqueued = event('/en/');
		await expect(run(unqueued)).resolves.toBe(true);
		expect(h3.setResponseHeaders).toHaveBeenLastCalledWith(unqueued, {
			'Retry-After': String(PAGE_QUEUE_DEFAULTS.retryAfterS),
			'Cache-Control': 'no-store',
		});
		warn.mockRestore();
	});

	it('gives up a place when the answer closes', async () => {
		const queue = new PageQueue({ ...SETTINGS, atOnce: 1 });
		const res = new EventEmitter();
		await expect(waitForTurn(queue, res)).resolves.toBe('draw');
		res.emit('close');
		expect(queue.counts().drawing).toBe(0);
	});

	it('lets files and health checks pass without a turn, and does nothing when switched off', async () => {
		await expect(run(event('/sitemap.xml'))).resolves.toBeUndefined();
		expect(pageQueue()?.counts().drawing).toBe(0);
		resetPageQueue();
		process.env['ST_PAGE_QUEUE'] = 'off';
		await expect(run(event('/en/'))).resolves.toBeUndefined();
	});
});

describe('the health check', () => {
	const run = (input: unknown) => (health as unknown as Handler)(input);

	it('answers ok, never cached, for GET and HEAD', async () => {
		for (const method of ['GET', 'HEAD']) {
			const check = event('/health/live?x=1', {}, method);
			await expect(run(check)).resolves.toBe(true);
			expect(h3.setResponseHeaders).toHaveBeenLastCalledWith(check, { 'Cache-Control': 'no-store' });
		}
		expect(h3.send).toHaveBeenCalledWith(expect.anything(), 'ok', 'text/plain; charset=utf-8');
	});

	it('says ready only once the copy has drawn a page, and not from the moment it is told to stop', async () => {
		const ask = async () => {
			const check = event('/health/ready');
			await expect(run(check)).resolves.toBe(true);
			return [check.node.res.statusCode, (h3.send.mock.lastCall as unknown[] | undefined)?.[1]];
		};
		expect(await ask()).toEqual([503, 'starting']);
		markServed();
		expect(await ask()).toEqual([200, 'ready']);
		// A full page queue is busy, not unready.
		process.env['ST_PAGE_DRAWS_AT_ONCE'] = '1';
		process.env['ST_PAGE_QUEUE_LENGTH'] = '0';
		pageQueue()?.enter();
		pageQueue()?.enter();
		expect(await ask()).toEqual([200, 'ready']);
		startStopping();
		expect(await ask()).toEqual([503, 'stopping']);
		expect(h3.setResponseHeaders).toHaveBeenLastCalledWith(expect.anything(), { 'Cache-Control': 'no-store' });
	});

	it('leaves every other request alone', async () => {
		await expect(run(event('/health/live', {}, 'POST'))).resolves.toBeUndefined();
		await expect(run(event('/en/', { originalUrl: '/en/' }))).resolves.toBeUndefined();
		expect(h3.send).not.toHaveBeenCalled();
	});
});
