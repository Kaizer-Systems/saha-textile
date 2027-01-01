import { describe, expect, it, vi } from 'vitest';

import { BullMqQueueStats, SCHEDULES_WAIT_MS } from '../src/bullmq-queue-stats.js';

const redis = { host: 'localhost', port: 6379, db: 0 };

const queue = vi.hoisted(() => ({
	open: vi.fn(),
	getJobCounts: vi.fn<() => Promise<Record<string, number>>>(),
	getJobSchedulers: vi.fn<() => Promise<Array<{ key: string; next?: number }>>>(),
	close: vi.fn(async () => undefined),
}));

vi.mock('bullmq', () => ({
	Queue: class {
		getJobCounts = queue.getJobCounts;
		getJobSchedulers = queue.getJobSchedulers;
		close = queue.close;
		constructor(...args: unknown[]) {
			queue.open(...args);
		}
	},
}));

describe('BullMqQueueStats', () => {
	it('reads each queue’s counts and leaves out one Redis cannot answer for', async () => {
		const stats = new BullMqQueueStats(redis, ['saha-textile-media', 'saha-textile-documents'], async (name) => {
			if (name === 'saha-textile-documents') throw new Error('no answer');
			return { waiting: 2, active: 1, failed: 3, completed: 40 };
		});
		expect(await stats.counts()).toEqual([
			{ queue: 'saha-textile-media', waiting: 2, active: 1, delayed: 0, failed: 3, completed: 40 },
		]);
	});

	it('serves the media queue and both document queues by default', async () => {
		const asked: string[] = [];
		await new BullMqQueueStats(redis, undefined, async (name) => {
			asked.push(name);
			return {};
		}).counts();
		expect(asked).toEqual(['saha-textile-media', 'saha-textile-documents', 'saha-textile-long-documents']);
	});

	it.each([undefined, 'test-redis-value'])(
		'closes each connection after reading Redis (password %s)',
		async (password) => {
			vi.clearAllMocks();
			queue.getJobCounts.mockResolvedValueOnce({ delayed: 3 }).mockRejectedValueOnce(new Error('no answer'));
			const stats = new BullMqQueueStats({ ...redis, password }, ['available', 'unavailable']);
			expect(await stats.counts()).toEqual([
				{ queue: 'available', waiting: 0, active: 0, delayed: 3, failed: 0, completed: 0 },
			]);
			const connection = { ...redis, ...(password ? { password } : {}), maxRetriesPerRequest: null };
			expect(queue.open).toHaveBeenNthCalledWith(1, 'available', { connection });
			expect(queue.open).toHaveBeenNthCalledWith(2, 'unavailable', { connection });
			expect(queue.getJobCounts).toHaveBeenCalledWith('waiting', 'active', 'delayed', 'failed', 'completed');
			expect(queue.close).toHaveBeenCalledTimes(2);
		},
	);

	it('reads when each recurring job of the worker is next due, and closes the connection', async () => {
		vi.clearAllMocks();
		queue.getJobSchedulers.mockResolvedValueOnce([
			{ key: 'media-gc', next: Date.UTC(2026, 11, 22, 22) },
			{ key: 'never-planned' },
		]);
		expect(await new BullMqQueueStats(redis).schedules()).toEqual([
			{ scheduler: 'media-gc', nextAt: new Date('2026-12-22T22:00:00.000Z') },
		]);
		expect(queue.open).toHaveBeenCalledWith('saha-textile-media', expect.anything());
		expect(queue.getJobSchedulers).toHaveBeenCalledWith(0, -1);
		expect(queue.close).toHaveBeenCalledTimes(1);
	});

	it('answers no schedules when Redis refuses, or does not answer in time', async () => {
		queue.getJobSchedulers.mockRejectedValueOnce(new Error('refused'));
		expect(await new BullMqQueueStats(redis).schedules()).toEqual([]);
		vi.useFakeTimers();
		try {
			queue.getJobSchedulers.mockReturnValueOnce(new Promise(() => undefined));
			const waiting = new BullMqQueueStats(redis).schedules();
			await vi.advanceTimersByTimeAsync(SCHEDULES_WAIT_MS);
			expect(await waiting).toEqual([]);
		} finally {
			vi.useRealTimers();
		}
	});
});
