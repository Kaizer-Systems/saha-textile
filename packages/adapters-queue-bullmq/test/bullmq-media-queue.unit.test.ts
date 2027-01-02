import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
	BullMqMediaJobQueue,
	MEDIA_QUEUE_NAME,
	MEDIA_SCHEDULES,
	startMediaWorker,
	type MediaJobHandlers,
} from '../src/index.js';

const { queueCalls, queueApi, workerCalls, workerOn } = vi.hoisted(() => ({
	queueCalls: [] as unknown[][],
	queueApi: {
		add: vi.fn(async () => undefined),
		getJob: vi.fn(async (_id: string): Promise<unknown> => undefined),
		upsertJobScheduler: vi.fn(async () => undefined),
		getJobScheduler: vi.fn(async (_id: string): Promise<unknown> => undefined),
		count: vi.fn(async () => 0),
		getWorkersCount: vi.fn(async () => 2),
		close: vi.fn(async () => undefined),
	},
	workerCalls: [] as unknown[][],
	workerOn: vi.fn(),
}));

vi.mock('bullmq', () => ({
	Queue: class {
		add = queueApi.add;
		getJob = queueApi.getJob;
		upsertJobScheduler = queueApi.upsertJobScheduler;
		getJobScheduler = queueApi.getJobScheduler;
		count = queueApi.count;
		getWorkersCount = queueApi.getWorkersCount;
		close = queueApi.close;
		constructor(...args: unknown[]) {
			queueCalls.push(args);
		}
	},
	Worker: class {
		on = workerOn;
		constructor(...args: unknown[]) {
			workerCalls.push(args);
		}
	},
}));

const connection = { host: '127.0.0.1', port: 6379, db: 3 };

beforeEach(() => {
	queueCalls.length = 0;
	workerCalls.length = 0;
	vi.clearAllMocks();
});

describe('BullMqMediaJobQueue', () => {
	it('opens no connection until the queue is used, then reuses one', async () => {
		const queue = new BullMqMediaJobQueue(connection);
		expect(queueCalls).toHaveLength(0);
		await queue.ping();
		await queue.ping();
		expect(queueCalls).toHaveLength(1);
		expect(queueCalls[0]?.[0]).toBe(MEDIA_QUEUE_NAME);
		expect(queueCalls[0]?.[1]).toMatchObject({
			connection: { host: '127.0.0.1', port: 6379, db: 3, maxRetriesPerRequest: null },
		});
		expect((queueCalls[0]?.[1] as { connection: object }).connection).not.toHaveProperty('password');
	});

	it('passes the Redis password only when there is one', async () => {
		await new BullMqMediaJobQueue({ ...connection, password: 'test-redis-value' }).ping();
		expect(queueCalls[0]?.[1]).toMatchObject({ connection: { password: 'test-redis-value' } });
	});

	it('collapses repeat work on one asset with a stable job id', async () => {
		const queue = new BullMqMediaJobQueue(connection);
		await queue.enqueue({ type: 'process', assetId: 'a1' });
		await queue.enqueue({ type: 'reprocess', assetId: 'a1', reason: 'ladder' });
		expect(queueApi.add).toHaveBeenNthCalledWith(1, 'process', expect.anything(), { jobId: 'process-a1' });
		expect(queueApi.add).toHaveBeenNthCalledWith(2, 'reprocess', expect.anything(), {
			jobId: 'reprocess-a1-ladder',
		});
	});

	it('clears a finished or failed reprocess of the same picture, and leaves a waiting one to absorb the new request', async () => {
		const queue = new BullMqMediaJobQueue(connection);
		const job = (completed: boolean, failed: boolean) => ({
			isCompleted: async () => completed,
			isFailed: async () => failed,
			remove: vi.fn(async () => undefined),
		});
		for (const [earlier, removed] of [
			[job(true, false), true],
			[job(false, true), true],
			[job(false, false), false],
		] as const) {
			queueApi.getJob.mockResolvedValueOnce(earlier);
			await queue.enqueue({ type: 'reprocess', assetId: 'a2', reason: 'manual' });
			expect(queueApi.getJob).toHaveBeenLastCalledWith('reprocess-a2-manual');
			expect(earlier.remove).toHaveBeenCalledTimes(removed ? 1 : 0);
		}
	});

	describe('while Redis is away', () => {
		const job = { type: 'reprocess', assetId: 'a1', reason: 'primary' } as const;
		const never = () => new Promise<never>(() => undefined);
		beforeEach(() => void vi.useFakeTimers());
		afterEach(() => void vi.useRealTimers());

		it('refuses a job that Redis has not taken in time, where somebody waits for an answer', async () => {
			queueApi.getJob.mockImplementationOnce(never);
			const queue = new BullMqMediaJobQueue(connection, { answerWithinMs: 2_000 });
			const asked = expect(queue.enqueue(job)).rejects.toThrow('Redis did not answer within 2000 ms');
			await vi.advanceTimersByTimeAsync(2_000);
			await asked;
			// It was slow for once: it has answered since. What it answers is never cut short, and no timer is left behind.
			await queue.enqueue(job);
			expect(queueApi.add).toHaveBeenCalledTimes(1);
			expect(vi.getTimerCount()).toBe(0);
		});

		it.each([
			['answers', (over: { answer: (count: number) => void }) => over.answer(0)],
			[
				'has ended the connection',
				(over: { refuse: (error: Error) => void }) => over.refuse(new Error('closed')),
			],
		])('refuses every next job at once, until Redis %s', async (_what, ends) => {
			let over!: { answer: (count: number) => void; refuse: (error: Error) => void };
			queueApi.getJob.mockImplementationOnce(never).mockImplementationOnce(never);
			queueApi.count.mockImplementationOnce(
				() => new Promise<number>((answer, refuse) => (over = { answer, refuse })),
			);
			const queue = new BullMqMediaJobQueue(connection, { answerWithinMs: 2_000 });
			// Two at the same moment wait together, and Redis is asked one question.
			const first = Promise.allSettled([queue.enqueue(job), queue.enqueue(job)]);
			await vi.advanceTimersByTimeAsync(2_000);
			expect((await first).map(({ status }) => status)).toEqual(['rejected', 'rejected']);
			for (let photo = 0; photo < 100; photo += 1)
				await expect(queue.enqueue(job)).rejects.toThrow('Redis has not answered');
			expect(vi.getTimerCount()).toBe(0);
			expect([queueApi.add, queueApi.count].map((call) => call.mock.calls.length)).toEqual([0, 1]);
			ends(over);
			await vi.advanceTimersByTimeAsync(0);
			await queue.enqueue(job);
			expect(queueApi.add).toHaveBeenCalledTimes(1);
		});

		it('passes on what Redis itself refuses, and goes on asking', async () => {
			queueApi.add.mockRejectedValueOnce(new Error('OOM command not allowed'));
			const queue = new BullMqMediaJobQueue(connection, { answerWithinMs: 2_000 });
			await expect(queue.enqueue(job)).rejects.toThrow('OOM command not allowed');
			await queue.enqueue(job);
			expect(queueApi.count).not.toHaveBeenCalled();
		});

		it('waits for Redis as long as it takes in the worker', async () => {
			let answer!: (found: undefined) => void;
			queueApi.getJob.mockImplementationOnce(() => new Promise((found) => (answer = found)));
			const asked = new BullMqMediaJobQueue(connection).enqueue(job);
			await vi.advanceTimersByTimeAsync(3_600_000);
			expect(queueApi.add).not.toHaveBeenCalled();
			answer(undefined);
			await asked;
			expect(queueApi.add).toHaveBeenCalledTimes(1);
		});
	});

	it('leaves other jobs without an id and honours a delay', async () => {
		const queue = new BullMqMediaJobQueue(connection);
		const job = { type: 'purge' as const, urls: ['https://cdn.test/a.webp'] };
		await queue.enqueue(job);
		await queue.enqueue(job, { delayMs: 500 });
		expect(queueApi.add).toHaveBeenNthCalledWith(1, 'purge', job, {});
		expect(queueApi.add).toHaveBeenNthCalledWith(2, 'purge', job, { delay: 500 });
	});

	it('keeps one warm per page and switch moment, delayed to just after it (Page Builder FX-8)', async () => {
		const queue = new BullMqMediaJobQueue(connection);
		const job = { type: 'page-warm' as const, pageType: 'home', at: '2026-11-18T04:30:00.000Z' };
		await queue.enqueue(job, { delayMs: 60_000 });
		expect(queueApi.add).toHaveBeenLastCalledWith('page-warm', job, {
			jobId: `page-warm-home-${Date.parse(job.at)}`,
			delay: 60_000,
		});
	});

	it('registers every recurring job', async () => {
		await new BullMqMediaJobQueue(connection).registerSchedules();
		expect(queueApi.upsertJobScheduler.mock.calls.map((call: unknown[]) => call[0])).toEqual([
			'media-gc',
			'youtube-refresh',
			'reprocess-stale',
			'stock-alerts',
			'product-videos-check',
			'search-outbox',
			'attribute-changes',
			'search-check',
			'trash-purge',
			'upload-sweep',
			'cut-sweep',
			'kept-files-sweep',
			'spaces-check',
			'zip-sweep',
			'weekly-insight',
			'page-go-live-waiting',
			'page-builder-nightly',
			'fx-fetch-due',
			'insights-refresh',
			'insights-nightly',
			'balance-check',
		]);
		expect(queueApi.upsertJobScheduler).toHaveBeenNthCalledWith(
			1,
			'media-gc',
			{ pattern: '30 3 * * *', tz: 'Asia/Kolkata' },
			{ name: 'gc', data: { type: 'gc' } },
		);
		expect(queueApi.upsertJobScheduler).toHaveBeenNthCalledWith(
			6,
			'search-outbox',
			{ every: 30_000 },
			{ name: 'search-outbox', data: { type: 'search-outbox' } },
		);
		expect(MEDIA_SCHEDULES.map((schedule) => schedule.scheduler)).toEqual(
			queueApi.upsertJobScheduler.mock.calls.map((call: unknown[]) => call[0]),
		);
	});

	it('runs every interval JOB_SPEED times faster, keeping clock times, and refuses a speed that cannot work', async () => {
		await new BullMqMediaJobQueue(connection).registerSchedules({ speed: 60 });
		const asked = new Map(queueApi.upsertJobScheduler.mock.calls.map((call: unknown[]) => [call[0], call[1]]));
		expect(asked.get('search-outbox')).toEqual({ every: 500 });
		expect(asked.get('insights-refresh')).toEqual({ every: 2_000 });
		expect(asked.get('media-gc')).toEqual({ pattern: '30 3 * * *', tz: 'Asia/Kolkata' });
		vi.clearAllMocks();
		await new BullMqMediaJobQueue(connection).registerSchedules({ speed: 3_600 });
		expect(queueApi.upsertJobScheduler).toHaveBeenCalledWith('search-outbox', { every: 8 }, expect.anything());
		await expect(new BullMqMediaJobQueue(connection).registerSchedules({ speed: 0 })).rejects.toThrow();
		await expect(new BullMqMediaJobQueue(connection).registerSchedules({ speed: 1.5 })).rejects.toThrow();
	});

	it('leaves a run whose clock time has passed to run, and puts every other schedule in again', async () => {
		const due = Date.now() - 60 * 60_000;
		const weekly = { pattern: '0 4 * * 1', tz: 'Asia/Kolkata', next: due };
		const registered = async (held: unknown, state: string | null) => {
			vi.clearAllMocks();
			queueApi.getJobScheduler.mockImplementation(async (id) => (id === 'weekly-insight' ? held : undefined));
			queueApi.getJob.mockImplementation(async (id) =>
				state && id === `repeat:weekly-insight:${due}`
					? { getState: async () => state, timestamp: due }
					: undefined,
			);
			await new BullMqMediaJobQueue(connection).registerSchedules();
			const names = queueApi.upsertJobScheduler.mock.calls.map((call: unknown[]) => call[0]);
			expect(names.length).toBe(MEDIA_SCHEDULES.length - (names.includes('weekly-insight') ? 0 : 1));
			return names.includes('weekly-insight');
		};
		// The worker was off, or busy, at 04:00 on Monday: the run still waits.
		expect(await registered(weekly, 'delayed')).toBe(false);
		expect(await registered(weekly, 'waiting')).toBe(false);
		// Lost with Redis, or over: only a new entry brings the next one.
		expect(await registered(weekly, null)).toBe(true);
		expect(await registered(weekly, 'completed')).toBe(true);
		// Another time or zone is set for it now, or its time is still to come.
		expect(await registered({ ...weekly, pattern: '0 5 * * 1' }, 'delayed')).toBe(true);
		expect(await registered({ ...weekly, tz: 'UTC' }, 'delayed')).toBe(true);
		expect(await registered({ ...weekly, next: Date.now() + 60_000 }, 'delayed')).toBe(true);
		expect(await registered({ ...weekly, next: null }, 'delayed')).toBe(true);
		queueApi.getJobScheduler.mockResolvedValue(undefined);
		queueApi.getJob.mockResolvedValue(undefined);
	});

	it('reports Redis as down when a queue read fails', async () => {
		const queue = new BullMqMediaJobQueue(connection);
		expect(await queue.ping()).toBe(true);
		queueApi.count.mockRejectedValueOnce(new Error('connection refused'));
		expect(await queue.ping()).toBe(false);
	});

	it('counts workers', async () => {
		expect(await new BullMqMediaJobQueue(connection).workerCount()).toBe(2);
	});

	it('closes the open queue, and closing twice is harmless', async () => {
		const queue = new BullMqMediaJobQueue(connection);
		await queue.close();
		expect(queueApi.close).not.toHaveBeenCalled();
		await queue.ping();
		await queue.close();
		await queue.close();
		expect(queueApi.close).toHaveBeenCalledTimes(1);
	});
});

describe('BullMqMediaJobQueue keys and the safety net', () => {
	const held = (state: string, over: Record<string, unknown> = {}) => ({
		isCompleted: async () => state === 'completed',
		isFailed: async () => state === 'failed',
		isActive: async () => state === 'active',
		getState: async () => state,
		remove: vi.fn(async () => undefined),
		timestamp: Date.parse('2026-12-16T09:00:00.000Z'),
		...over,
	});

	it('keys Replaces, cuts and .zip downloads by their record', async () => {
		const queue = new BullMqMediaJobQueue(connection);
		await queue.enqueue({ type: 'replace', assetId: 'a1' });
		await queue.enqueue({ type: 'cut', assetId: 'c1' });
		await queue.enqueue({ type: 'zip', zipId: 'z1' });
		expect(queueApi.add.mock.calls.map((call: unknown[]) => call[2])).toEqual([
			{ jobId: 'replace-a1' },
			{ jobId: 'cut-c1' },
			{ jobId: 'zip-z1' },
		]);
		expect(queueApi.getJob.mock.calls).toEqual([['replace-a1'], ['cut-c1']]);
	});

	it('clears a finished Replace or cut so the next one runs, and lets a waiting one absorb the request', async () => {
		const queue = new BullMqMediaJobQueue(connection);
		const done = held('completed');
		queueApi.getJob.mockResolvedValueOnce(done).mockResolvedValueOnce(held('waiting'));
		await queue.enqueue({ type: 'replace', assetId: 'a1' });
		await queue.enqueue({ type: 'cut', assetId: 'c1' });
		expect(done.remove).toHaveBeenCalledTimes(1);
		expect(queueApi.add).toHaveBeenLastCalledWith('cut', { type: 'cut', assetId: 'c1' }, { jobId: 'cut-c1' });
	});

	it('runs a cut, or versions, asked for during its running job after it, under an id of its own', async () => {
		vi.spyOn(Date, 'now').mockReturnValueOnce(1_700_000_000_000);
		const queue = new BullMqMediaJobQueue(connection);
		queueApi.getJob.mockResolvedValueOnce(held('active'));
		await queue.enqueue({ type: 'cut', assetId: 'c1' });
		expect(queueApi.add).toHaveBeenLastCalledWith(
			'cut',
			{ type: 'cut', assetId: 'c1' },
			{ jobId: 'cut-c1-1700000000000' },
		);
		// Versions asked for while a run makes the ones asked for before: that run took its list when it began.
		vi.spyOn(Date, 'now').mockReturnValueOnce(1_700_000_000_001);
		const versions = { type: 'reprocess', assetId: 'a1', reason: 'versions' } as const;
		queueApi.getJob.mockResolvedValueOnce(held('active'));
		await queue.enqueue(versions);
		expect(queueApi.add).toHaveBeenLastCalledWith('reprocess', versions, {
			jobId: 'reprocess-a1-versions-1700000000001',
		});
		// A first photo asked for while such a run only marks it, another run having the photo.
		vi.spyOn(Date, 'now').mockReturnValueOnce(1_700_000_000_002);
		const primary = { type: 'reprocess', assetId: 'a1', reason: 'primary' } as const;
		queueApi.getJob.mockResolvedValueOnce(held('active'));
		await queue.enqueue(primary);
		expect(queueApi.add).toHaveBeenLastCalledWith('reprocess', primary, {
			jobId: 'reprocess-a1-primary-1700000000002',
		});
		// A second new web file name, saved when the run for the first one has just written its last file.
		vi.spyOn(Date, 'now').mockReturnValueOnce(1_700_000_000_003);
		const slug = { type: 'reprocess', assetId: 'a1', reason: 'slug' } as const;
		queueApi.getJob.mockResolvedValueOnce(held('active'));
		await queue.enqueue(slug);
		expect(queueApi.add).toHaveBeenLastCalledWith('reprocess', slug, { jobId: 'reprocess-a1-slug-1700000000003' });
		// Any other reprocess of a running one makes the same files, so it folds into it.
		const manual = { type: 'reprocess', assetId: 'a1', reason: 'manual' } as const;
		queueApi.getJob.mockResolvedValueOnce(held('active'));
		await queue.enqueue(manual);
		expect(queueApi.add).toHaveBeenLastCalledWith('reprocess', manual, { jobId: 'reprocess-a1-manual' });
		// A running Replace is never doubled: the API refuses a second Replace while one is in progress.
		queueApi.getJob.mockResolvedValueOnce(held('active'));
		await queue.enqueue({ type: 'replace', assetId: 'a1' });
		expect(queueApi.add).toHaveBeenLastCalledWith(
			'replace',
			{ type: 'replace', assetId: 'a1' },
			{ jobId: 'replace-a1' },
		);
	});

	it('deletes the same photos once, drops the job when it is done and tries for nearly two days', async () => {
		const queue = new BullMqMediaJobQueue(connection);
		const deletion = (...ids: string[]) => ({
			type: 'delete-media' as const,
			photos: ids.map((id) => ({
				id,
				trashedAt: '2026-12-20T00:00:00.000Z',
				keys: [`media/${id}/a.jpg`],
				urls: [],
				emailPictures: [],
			})),
		});
		const options = { attempts: 15, removeOnComplete: true };
		await queue.enqueue(deletion('m1', 'm2'));
		await queue.enqueue(deletion('m1', 'm2'));
		await queue.enqueue(deletion('m1', 'm3'));
		const ids = queueApi.add.mock.calls.map((call: unknown[]) => (call[2] as { jobId: string }).jobId);
		expect(ids[0]).toMatch(/^delete-media-[0-9a-f]{32}$/);
		expect([ids[1] === ids[0], ids[2] === ids[0]]).toEqual([true, false]);
		expect(queueApi.add).toHaveBeenLastCalledWith('delete-media', deletion('m1', 'm3'), {
			...options,
			jobId: ids[2],
		});
		// One that failed for good is cleared, and one that runs now has asked already what is still there.
		const failed = held('failed');
		queueApi.getJob.mockResolvedValueOnce(failed).mockResolvedValueOnce(held('active'));
		await queue.enqueue(deletion('m1', 'm2'));
		expect(failed.remove).toHaveBeenCalledTimes(1);
		vi.spyOn(Date, 'now').mockReturnValueOnce(1_700_000_000_002);
		await queue.enqueue(deletion('m1', 'm2'));
		expect(queueApi.add).toHaveBeenLastCalledWith('delete-media', deletion('m1', 'm2'), {
			...options,
			jobId: `${ids[0]}-1700000000002`,
		});
		// Put back, changed and deleted anew while the first job waits: it has a job of its own.
		const [anew, changed] = [deletion('m1', 'm2'), deletion('m1', 'm2')];
		for (const photo of anew.photos) photo.trashedAt = '2026-12-31T00:00:00.000Z';
		for (const photo of changed.photos) photo.keys = ['media/other.jpg'];
		await queue.enqueue(anew);
		await queue.enqueue(changed);
		const own = queueApi.add.mock.calls.slice(-2).map((call: unknown[]) => (call[2] as { jobId: string }).jobId);
		expect(new Set([ids[0], ...own]).size).toBe(3);
		// Other files that go need no key, but leave the queue as soon.
		const files = { type: 'delete-objects' as const, keys: ['media/a'], urls: [] };
		await queue.enqueue(files);
		expect(queueApi.add).toHaveBeenLastCalledWith('delete-objects', files, options);
	});

	it('keeps one job for one request that has a row, and clears a finished one when it is asked for again', async () => {
		const queue = new BullMqMediaJobQueue(connection);
		const files = (request: string) => ({
			type: 'delete-objects' as const,
			keys: ['media/a'],
			urls: [],
			waits: { id: 'media_job:delete-objects:1', request },
		});
		await queue.enqueue(files('one'));
		await queue.enqueue(files('one'));
		await queue.enqueue(files('two'));
		const ids = queueApi.add.mock.calls.map((call: unknown[]) => (call[2] as { jobId: string }).jobId);
		expect(ids[0]).toMatch(/^row-[0-9a-f]{32}$/);
		expect([ids[1] === ids[0], ids[2] === ids[0]]).toEqual([true, false]);
		const failed = held('failed');
		queueApi.getJob.mockResolvedValueOnce(failed).mockResolvedValueOnce(held('active'));
		await queue.enqueue(files('one'));
		expect(failed.remove).toHaveBeenCalledTimes(1);
		// The one that runs now does this request: no second job beside it.
		await queue.enqueue(files('one'));
		expect(queueApi.add).toHaveBeenLastCalledWith('delete-objects', files('one'), {
			attempts: 15,
			removeOnComplete: true,
			jobId: ids[0],
		});
	});

	it('keeps the key of a photo’s run, by which the safety net finds it, also for one with a row', async () => {
		const queue = new BullMqMediaJobQueue(connection);
		const waits = { id: 'media_job:primary:med_1', request: 'one' };
		const sizes = { type: 'reprocess' as const, assetId: 'med_1', reason: 'primary' as const, waits };
		await queue.enqueue(sizes);
		expect(queueApi.add).toHaveBeenLastCalledWith('reprocess', sizes, { jobId: 'reprocess-med_1-primary' });
		// A page's warm that ended stands in the history for a day: its row asks for it anew.
		const done = held('completed');
		queueApi.getJob.mockResolvedValueOnce(done);
		const at = '2026-11-18T04:30:00.000Z';
		await queue.enqueue({
			type: 'page-warm',
			pageType: 'home',
			at,
			waits: { id: 'media_job:page-warm', request: at },
		});
		expect(done.remove).toHaveBeenCalledTimes(1);
	});

	it('tells the safety net what the queue holds under a job’s key', async () => {
		const queue = new BullMqMediaJobQueue(connection);
		const job = { type: 'process' as const, assetId: 'a1' };
		expect(await queue.jobState(job)).toEqual({ state: 'missing' });
		expect(queueApi.getJob).toHaveBeenLastCalledWith('process-a1');
		for (const state of ['waiting', 'delayed', 'active', 'prioritized', 'waiting-children']) {
			queueApi.getJob.mockResolvedValueOnce(held(state));
			expect(await queue.jobState(job)).toEqual({ state: 'live' });
		}
		queueApi.getJob.mockResolvedValueOnce(held('unknown'));
		expect(await queue.jobState(job)).toEqual({ state: 'missing' });
		queueApi.getJob.mockResolvedValueOnce(
			held('completed', { finishedOn: Date.parse('2026-12-16T09:30:00.000Z') }),
		);
		expect(await queue.jobState(job)).toEqual({ state: 'finished', finishedAt: '2026-12-16T09:30:00.000Z' });
		queueApi.getJob.mockResolvedValueOnce(held('failed'));
		expect(await queue.jobState(job)).toEqual({ state: 'finished', finishedAt: '2026-12-16T09:00:00.000Z' });
	});

	it('queues a job again under its key, clearing a finished one first', async () => {
		const queue = new BullMqMediaJobQueue(connection);
		const failed = held('failed');
		queueApi.getJob.mockResolvedValueOnce(failed);
		await queue.remake({ type: 'process', assetId: 'a1' });
		expect(failed.remove).toHaveBeenCalledTimes(1);
		expect(queueApi.add).toHaveBeenLastCalledWith(
			'process',
			{ type: 'process', assetId: 'a1' },
			{ jobId: 'process-a1' },
		);
		await queue.remake({ type: 'zip', zipId: 'z1' });
		expect(queueApi.add).toHaveBeenLastCalledWith('zip', { type: 'zip', zipId: 'z1' }, { jobId: 'zip-z1' });
	});

	it('refuses to look for a job that has no key', async () => {
		const queue = new BullMqMediaJobQueue(connection);
		const purge = { type: 'purge' as const, urls: [] };
		await expect(queue.jobState(purge)).rejects.toThrow('A purge job has no key');
		await expect(queue.remake(purge)).rejects.toThrow('A purge job has no key');
	});
});

describe('startMediaWorker', () => {
	const handlers = { gc: vi.fn(async () => 'collected') } as unknown as MediaJobHandlers;

	it('routes each job to the handler for its type', async () => {
		startMediaWorker({ connection, handlers, concurrency: 2 });
		const processor = workerCalls[0]?.[1] as (job: { data: { type: string } }) => Promise<unknown>;
		expect(await processor({ data: { type: 'gc' } })).toBe('collected');
		expect(workerCalls[0]?.[2]).toMatchObject({ concurrency: 2 });
	});

	it('listens for failures only when asked', () => {
		startMediaWorker({ connection, handlers, concurrency: 1 });
		expect(workerOn).not.toHaveBeenCalled();
		const onFailed = vi.fn();
		startMediaWorker({ connection, handlers, concurrency: 1, onFailed });
		expect(workerOn).toHaveBeenCalledWith('failed', onFailed);
	});
});

describe('BullMqMediaJobQueue.isReachable', () => {
	const queue = () => new BullMqMediaJobQueue({ host: 'redis', port: 6379, db: 0 });

	it('is true when Redis answers', async () => {
		queueApi.count.mockResolvedValueOnce(0);
		await expect(queue().isReachable()).resolves.toBe(true);
	});

	it('is false on a failed connection', async () => {
		queueApi.count.mockRejectedValueOnce(new Error('down'));
		await expect(queue().isReachable()).resolves.toBe(false);
	});

	it('gives up when Redis never answers', async () => {
		queueApi.count.mockReturnValueOnce(new Promise(() => undefined));
		await expect(queue().isReachable(5)).resolves.toBe(false);
	});
});
