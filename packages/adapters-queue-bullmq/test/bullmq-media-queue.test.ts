import { Queue } from 'bullmq';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import {
	BullMqMediaJobQueue,
	BullMqQueueStats,
	MEDIA_SCHEDULES,
	startMediaWorker,
	type MediaJobHandlers,
	type MediaQueueJob,
} from '../src/index.js';

/**
 * Runs against a real Redis when `RUN_REDIS_IT=1` (the mode-3 stack or `pnpm redis:up`; the local Redis asks for
 * `REDIS_PASSWORD`); skipped otherwise, like the Mongo integration suites. Database 15 is the tests' own.
 */
const connection = {
	host: process.env.REDIS_HOST ?? '127.0.0.1',
	port: Number(process.env.REDIS_PORT ?? 6379),
	db: 15,
	...(process.env.REDIS_PASSWORD ? { password: process.env.REDIS_PASSWORD } : {}),
};

describe.runIf(process.env.RUN_REDIS_IT === '1')('BullMQ media queue (integration)', () => {
	afterEach(() => void vi.useRealTimers());

	it('delivers an enqueued job to the matching handler, once per asset', { timeout: 20_000 }, async () => {
		const queue = new BullMqMediaJobQueue(connection);
		const seen: MediaQueueJob[] = [];
		let worker: ReturnType<typeof startMediaWorker> | undefined;
		const done = new Promise<void>((resolve) => {
			worker = startMediaWorker({
				connection,
				concurrency: 1,
				handlers: {
					process: async (job) => {
						seen.push(job);
						resolve();
					},
					reprocess: async () => {},
					'delete-media': async () => {},
					'delete-objects': async () => {},
					purge: async () => {},
					gc: async () => {},
					'youtube-refresh': async () => {},
					'reprocess-stale': async () => {},
					'weekly-insight': async () => {},
					'stock-alerts': async () => {},
					'product-videos-check': async () => {},
					'search-outbox': async () => {},
					'attribute-changes': async () => {},
					'search-check': async () => {},
					'trash-purge': async () => {},
					'upload-sweep': async () => {},
					'cut-sweep': async () => {},
					cut: async () => {},
					'drop-cut': async () => {},
					replace: async () => {},
					'kept-files-sweep': async () => {},
					'spaces-check': async () => {},
					'zip-sweep': async () => {},
					zip: async () => {},
					'page-go-live-waiting': async () => {},
					'word-spots': async () => {},
					'page-builder-nightly': async () => {},
					'page-warm': async () => {},
					'fx-fetch-due': async () => {},
					'insights-refresh': async () => {},
					'insights-nightly': async () => {},
					'balance-check': async () => {},
				},
			});
		});
		const assetId = `it-${Date.now()}`;
		await queue.enqueue({ type: 'process', assetId });
		await queue.enqueue({ type: 'process', assetId });
		await done;
		// Closing from inside a handler would wait on itself; close once the job has run.
		await new Promise((settle) => setTimeout(settle, 300));
		await worker?.close();
		expect(seen).toEqual([{ type: 'process', assetId }]);
		expect(await queue.ping()).toBe(true);
		await queue.close();
	});

	it('runs a second reprocess of the same picture once the first has finished', { timeout: 20_000 }, async () => {
		const queue = new BullMqMediaJobQueue(connection);
		const assetId = `it-again-${Date.now()}`;
		let runs = 0;
		let release: () => void = () => {};
		const idle = async () => {};
		const worker = startMediaWorker({
			connection,
			concurrency: 1,
			handlers: {
				process: idle,
				reprocess: async () => {
					runs += 1;
					release();
				},
				'delete-media': idle,
				'delete-objects': idle,
				purge: idle,
				gc: idle,
				'youtube-refresh': idle,
				'reprocess-stale': idle,
				'weekly-insight': idle,
				'stock-alerts': idle,
				'product-videos-check': idle,
				'search-outbox': idle,
				'attribute-changes': idle,
				'search-check': idle,
				'trash-purge': idle,
				'upload-sweep': idle,
				'cut-sweep': idle,
				cut: idle,
				'drop-cut': idle,
				replace: idle,
				'kept-files-sweep': idle,
				'spaces-check': idle,
				'zip-sweep': idle,
				zip: idle,
				'page-go-live-waiting': idle,
				'word-spots': idle,
				'page-builder-nightly': idle,
				'page-warm': idle,
				'fx-fetch-due': idle,
				'insights-refresh': idle,
				'insights-nightly': idle,
				'balance-check': idle,
			},
		});
		const ran = () => new Promise<void>((resolve) => (release = resolve));
		let next = ran();
		await queue.enqueue({ type: 'reprocess', assetId, reason: 'manual' });
		await next;
		await new Promise((settle) => setTimeout(settle, 300));
		next = ran();
		await queue.enqueue({ type: 'reprocess', assetId, reason: 'manual' });
		await next;
		await new Promise((settle) => setTimeout(settle, 300));
		await worker.close();
		expect(runs).toBe(2);
		await queue.close();
	});

	it(
		'tells when each recurring job is next due (the Release Console’s Schedules page)',
		{ timeout: 20_000 },
		async () => {
			const queue = new BullMqMediaJobQueue(connection);
			await queue.registerSchedules();
			const asked = Date.now();
			const due = new Map(
				(await new BullMqQueueStats(connection).schedules()).map(({ scheduler, nextAt }) => [
					scheduler,
					nextAt,
				]),
			);
			expect([...due.keys()].sort()).toEqual(MEDIA_SCHEDULES.map(({ scheduler }) => scheduler).sort());
			for (const { scheduler, when } of MEDIA_SCHEDULES) {
				const wait = (due.get(scheduler) as Date).getTime() - asked;
				expect(wait, scheduler).toBeGreaterThan(-1_000);
				expect(wait, scheduler).toBeLessThanOrEqual(
					'every' in when ? when.every + 1_000 : 7 * 24 * 60 * 60_000,
				);
				if ('every' in when) continue;
				const [minute, hour] = when.pattern.split(' ');
				const india = new Intl.DateTimeFormat('en-GB', {
					timeZone: 'Asia/Kolkata',
					hour: '2-digit',
					minute: '2-digit',
				});
				expect(india.format(due.get(scheduler)), scheduler).toBe(
					`${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`,
				);
			}
			await queue.close();
		},
	);

	it('runs the night a worker was off as soon as one is there, once', { timeout: 20_000 }, async () => {
		const queue = new BullMqMediaJobQueue(connection);
		const dueAt = async (scheduler: string) =>
			(await new BullMqQueueStats(connection).schedules()).find((held) => held.scheduler === scheduler)?.nextAt;
		// Registered two days ago; every worker has been off since.
		vi.useFakeTimers({ now: Date.now() - 2 * 24 * 60 * 60_000, toFake: ['Date'] });
		await queue.registerSchedules();
		vi.useRealTimers();
		const missed = (await dueAt('media-gc')) as Date;
		expect(missed.getTime()).toBeLessThan(Date.now());
		await queue.registerSchedules();
		expect(await dueAt('media-gc')).toEqual(missed);
		let runs = 0;
		const handlers = new Proxy({} as MediaJobHandlers, {
			get: (_target, type) => async () => void (type === 'gc' && (runs += 1)),
		});
		const worker = startMediaWorker({ connection, handlers, concurrency: 2 });
		await vi.waitFor(() => expect(runs).toBe(1), { timeout: 10_000 });
		await queue.registerSchedules();
		await new Promise((settle) => setTimeout(settle, 500));
		await worker.close();
		expect(runs).toBe(1);
		expect(((await dueAt('media-gc')) as Date).getTime()).toBeGreaterThan(Date.now());
		await queue.close();
	});

	it(
		'queues a lost job again once, under its key, and again after it ran (safety net)',
		{ timeout: 20_000 },
		async () => {
			const queue = new BullMqMediaJobQueue(connection);
			const job = { type: 'process' as const, assetId: `it-lost-${Date.now()}` };
			expect(await queue.jobState(job)).toEqual({ state: 'missing' });
			await queue.remake(job);
			await queue.remake(job);
			expect(await queue.jobState(job)).toEqual({ state: 'live' });
			let runs = 0;
			let ran: () => void = () => {};
			const idle = async () => {};
			const handlers = new Proxy({} as MediaJobHandlers, {
				get: (_target, type) =>
					type === 'process'
						? async () => {
								runs += 1;
								ran();
							}
						: idle,
			});
			const next = () => new Promise<void>((resolve) => (ran = resolve));
			let done = next();
			const worker = startMediaWorker({ connection, handlers, concurrency: 1 });
			await done;
			await new Promise((settle) => setTimeout(settle, 300));
			expect(await queue.jobState(job)).toMatchObject({ state: 'finished' });
			done = next();
			await queue.remake(job);
			await done;
			await new Promise((settle) => setTimeout(settle, 300));
			await worker.close();
			expect(runs).toBe(2);
			await queue.close();
		},
	);

	describe('deleting photos for good', () => {
		const photos = (trashedAt: string) => ({
			type: 'delete-media' as const,
			photos: ['a', 'b'].map((name) => ({
				id: `it-deleted-${started}-${name}`,
				trashedAt,
				keys: [`media/${started}/${name}.webp`],
				urls: [`https://cdn.test/media/${started}/${name}.webp`],
				emailPictures: [],
			})),
		});
		const started = Date.now();
		let inRedis: Queue;
		const kept = async () =>
			(await inRedis.getJobs(['waiting', 'prioritized', 'active', 'delayed', 'completed', 'failed'])).filter(
				(job) => job.name === 'delete-media',
			);
		const workerFor = (deletion: MediaJobHandlers['delete-media']) =>
			startMediaWorker({
				connection,
				concurrency: 1,
				handlers: new Proxy({} as MediaJobHandlers, {
					get: (_target, type) => (type === 'delete-media' ? deletion : async () => {}),
				}),
			});

		// Opened only when these tests run: skipped ones reach for no Redis.
		beforeAll(() => {
			inRedis = new Queue('saha-textile-media', { connection });
		});
		afterEach(async () => {
			for (const job of await kept()) await job.remove();
		});
		afterAll(() => inRedis.close());

		it(
			'deletes the same photos once, and once more when asked for again meanwhile',
			{ timeout: 20_000 },
			async () => {
				const queue = new BullMqMediaJobQueue(connection);
				const [first, anew] = [photos('2026-12-30T10:00:00.000Z'), photos('2026-12-31T10:00:00.000Z')];
				await queue.enqueue(first);
				await queue.enqueue(first);
				expect(await kept()).toHaveLength(1);
				// Put back, then deleted anew: another day in Trash, so a job of its own.
				await queue.enqueue(anew);
				expect(await kept()).toHaveLength(2);
				const runs: string[] = [];
				const worker = workerFor(async ({ photos: deleted }) => {
					runs.push(String(deleted[0]?.trashedAt));
					// Asked for again while this very deletion is under way.
					if (runs.length === 1) await queue.enqueue(first);
				});
				await vi.waitFor(() => expect(runs).toHaveLength(3), { timeout: 10_000 });
				// A deletion that is done leaves the queue at once.
				await vi.waitFor(async () => expect(await kept()).toEqual([]), { timeout: 5_000 });
				await worker.close();
				const [day, other] = [first, anew].map((job) => job.photos[0]?.trashedAt);
				expect([...runs].sort()).toEqual([day, day, other]);
				await queue.close();
			},
		);

		it('comes again by itself when the storage was away, for nearly two days', { timeout: 20_000 }, async () => {
			const queue = new BullMqMediaJobQueue(connection);
			await queue.enqueue(photos('2026-12-30T10:00:00.000Z'));
			const worker = workerFor(async () => Promise.reject(new Error('the storage is away')));
			await vi.waitFor(async () => expect((await kept())[0]?.attemptsMade).toBe(1), { timeout: 10_000 });
			await worker.close();
			const [waiting] = await kept();
			expect(await waiting?.getState()).toBe('delayed');
			expect(waiting?.opts).toMatchObject({ attempts: 15, backoff: { type: 'exponential', delay: 10_000 } });
			await queue.close();
		});
	});
});
