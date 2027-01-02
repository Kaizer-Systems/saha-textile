import { afterEach, describe, expect, it, vi } from 'vitest';

import { LayoutSettle, SETTLE_MS } from './layout-settle.js';

/** The watcher over saved layouts: each outcome becomes one push, through the events' quiet hours. */

const out = (id: string, state: 'settled' | 'failed', words: string) => ({
	id,
	state,
	project: 'saha-textile',
	label: 'Production',
	words,
	url: '/p/saha-textile/r/saha-textile/layout',
});

afterEach(() => {
	vi.useRealTimers();
});

describe('watching saved layouts’ deploys', () => {
	it('pushes each layout that settled or failed, and nothing for one still waiting', async () => {
		const rows = [
			{ id: 'a', json: '{}' },
			{ id: 'b', json: '{}' },
			{ id: 'c', json: '{}' },
			{ id: 'd', json: '{}' },
			{ id: 'e', json: '{}' },
		];
		const results: Record<string, unknown> = {
			a: out('a', 'settled', "web-1's firewall holds only this layout's rules"),
			b: out('b', 'failed', 'Not settled: DigitalOcean answered 500.'),
			c: null,
			e: out('e', 'settled', ''),
		};
		const layouts = {
			waitingFollowUps: vi.fn(() => rows),
			followUp: vi.fn(async (row: { id: string }, tell: (out: unknown) => void) => {
				if (row.id === 'd') throw new Error('odd');
				if (results[row.id]) tell(results[row.id]);
			}),
		};
		const events = { note: vi.fn() };
		const watch = new LayoutSettle(layouts as never, events as never);
		await watch.tick(5);
		expect(events.note.mock.calls).toEqual([
			[
				{
					id: 'a',
					kind: 'layout-settled',
					where: 'Production',
					body: "The layout's deploy finished: web-1's firewall holds only this layout's rules.",
					url: '/p/saha-textile/r/saha-textile/layout',
				},
				5,
			],
			[
				{
					id: 'b',
					kind: 'layout-failed',
					where: 'Production',
					body: "The layout's deploy finished, but Not settled: DigitalOcean answered 500.",
					url: '/p/saha-textile/r/saha-textile/layout',
				},
				5,
			],
			[expect.objectContaining({ body: "The layout's deploy finished: nothing left to change." }), 5],
		]);
	});

	it('runs once a minute, one look at a time, and stops with the console', async () => {
		vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
		let release: () => void = () => undefined;
		const layouts = {
			waitingFollowUps: vi.fn(() => [{ id: 'a', json: '{}' }]),
			followUp: vi.fn(() => new Promise((done) => (release = () => done(null)))),
		};
		const watch = new LayoutSettle(layouts as never, { note: vi.fn() } as never);
		watch.onModuleInit();
		await vi.advanceTimersByTimeAsync(SETTLE_MS);
		expect(layouts.followUp).toHaveBeenCalledTimes(1);
		// A look still running is not started again.
		await vi.advanceTimersByTimeAsync(SETTLE_MS);
		expect(layouts.followUp).toHaveBeenCalledTimes(1);
		release();
		await vi.advanceTimersByTimeAsync(SETTLE_MS);
		expect(layouts.followUp).toHaveBeenCalledTimes(2);
		watch.onModuleDestroy();
		watch.onModuleDestroy();
		await vi.advanceTimersByTimeAsync(SETTLE_MS * 3);
		expect(layouts.followUp).toHaveBeenCalledTimes(2);
		const none = { waitingFollowUps: () => [], followUp: vi.fn() };
		await new LayoutSettle(none as never, { note: vi.fn() } as never).tick();
		expect(none.followUp).not.toHaveBeenCalled();
	});
});
