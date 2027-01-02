import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
	BullMqGiftCardSendQueue,
	GIFT_CARD_QUEUE_NAME,
	startGiftCardSendWorker,
} from '../src/bullmq-gift-card-queue.js';

const queue = vi.hoisted(() => ({
	opened: vi.fn(),
	add: vi.fn(async (..._args: unknown[]): Promise<unknown> => undefined),
	remove: vi.fn(async (_jobId: string) => 1),
	getJob: vi.fn(async (_jobId: string): Promise<unknown> => undefined),
	count: vi.fn(async () => 0),
	close: vi.fn(async () => undefined),
	worker: vi.fn(),
}));

vi.mock('bullmq', () => ({
	Queue: class {
		add = queue.add;
		remove = queue.remove;
		getJob = queue.getJob;
		count = queue.count;
		close = queue.close;
		constructor(...args: unknown[]) {
			queue.opened(...args);
		}
	},
	Worker: class {
		constructor(...args: unknown[]) {
			queue.worker(...args);
		}
	},
}));

const redis = { host: '127.0.0.1', port: 6379, db: 3 };

/** A card's job as BullMQ reads it back: waiting for its moment (delayed), or due, running or failed. */
const delayedJob = (delayed = true) => ({
	isDelayed: vi.fn(async () => delayed),
	changeDelay: vi.fn(async (_delay: number) => undefined),
});

beforeEach(() => vi.clearAllMocks());

/** Gift cards sent at a chosen moment (owner, 7 Dec 2026). */
describe('BullMqGiftCardSendQueue', () => {
	it('opens nothing until a card is set, then keeps one delayed job per card, moved when the moment changes', async () => {
		const sends = new BullMqGiftCardSendQueue({ ...redis, password: 'test-redis-value' });
		await sends.close();
		expect(queue.opened).not.toHaveBeenCalled();
		vi.useFakeTimers({ now: new Date('2026-12-07T00:00:00.000Z') });
		await sends.schedule('gc_1', new Date('2026-12-07T02:30:00.000Z'));
		const waiting = delayedJob();
		queue.getJob.mockResolvedValueOnce(waiting);
		await sends.schedule('gc_1', new Date('2026-12-06T00:00:00.000Z'));
		vi.useRealTimers();
		expect(queue.opened).toHaveBeenCalledExactlyOnceWith(
			GIFT_CARD_QUEUE_NAME,
			expect.objectContaining({
				connection: { ...redis, password: 'test-redis-value', maxRetriesPerRequest: null },
				defaultJobOptions: expect.objectContaining({ attempts: 5, removeOnComplete: true }),
			}),
		);
		expect(queue.getJob).toHaveBeenNthCalledWith(1, 'send-gc_1');
		expect(queue.add).toHaveBeenCalledExactlyOnceWith(
			'send',
			{ cardId: 'gc_1' },
			{ jobId: 'send-gc_1', delay: 9_000_000 },
		);
		// The second moment has passed: the waiting job moves to now, in place.
		expect(waiting.changeDelay).toHaveBeenCalledExactlyOnceWith(0);
		expect(queue.remove).not.toHaveBeenCalled();
		await sends.close();
		expect(queue.close).toHaveBeenCalledTimes(1);
	});

	it('moves a waiting job to the new moment without removing it or adding another', async () => {
		vi.useFakeTimers({ now: new Date('2026-12-07T00:00:00.000Z') });
		const waiting = delayedJob();
		queue.getJob.mockResolvedValueOnce(waiting);
		await new BullMqGiftCardSendQueue(redis).schedule('gc_2', new Date('2026-12-08T00:00:00.000Z'));
		vi.useRealTimers();
		expect(waiting.changeDelay).toHaveBeenCalledExactlyOnceWith(86_400_000);
		expect(queue.remove).not.toHaveBeenCalled();
		expect(queue.add).not.toHaveBeenCalled();
	});

	it('leaves the old moment in place when the move fails', async () => {
		const waiting = delayedJob();
		waiting.changeDelay.mockRejectedValueOnce(new Error('Redis went away'));
		queue.getJob.mockResolvedValueOnce(waiting);
		await expect(
			new BullMqGiftCardSendQueue(redis).schedule('gc_3', new Date(Date.now() + 60_000)),
		).rejects.toThrow('Redis went away');
		// Nothing was removed, so the card still goes at its old moment.
		expect(queue.remove).not.toHaveBeenCalled();
		expect(queue.add).not.toHaveBeenCalled();
	});

	it('leaves the old moment in place when the job cannot be read', async () => {
		queue.getJob.mockRejectedValueOnce(new Error('Redis went away'));
		await expect(
			new BullMqGiftCardSendQueue(redis).schedule('gc_4', new Date(Date.now() + 60_000)),
		).rejects.toThrow('Redis went away');
		expect(queue.remove).not.toHaveBeenCalled();
		expect(queue.add).not.toHaveBeenCalled();
	});

	it('clears a job that can no longer send at a future moment, then adds the new one', async () => {
		const failed = delayedJob(false);
		queue.getJob.mockResolvedValueOnce(failed);
		await new BullMqGiftCardSendQueue(redis).schedule('gc_5', new Date(Date.now() + 60_000));
		expect(failed.changeDelay).not.toHaveBeenCalled();
		expect(queue.remove).toHaveBeenCalledExactlyOnceWith('send-gc_5');
		expect(queue.add).toHaveBeenCalledExactlyOnceWith(
			'send',
			{ cardId: 'gc_5' },
			{ jobId: 'send-gc_5', delay: expect.any(Number) },
		);
		expect(queue.remove.mock.invocationCallOrder[0]).toBeLessThan(queue.add.mock.invocationCallOrder[0] ?? 0);
	});

	it('adds nothing else when the first add fails, and says so', async () => {
		queue.add.mockRejectedValueOnce(new Error('Redis went away'));
		await expect(
			new BullMqGiftCardSendQueue(redis).schedule('gc_6', new Date(Date.now() + 60_000)),
		).rejects.toThrow('Redis went away');
		expect(queue.remove).not.toHaveBeenCalled();
	});

	it('keeps nobody waiting for a Redis that is away', async () => {
		vi.useFakeTimers();
		queue.getJob.mockImplementationOnce(() => new Promise(() => undefined));
		const sends = new BullMqGiftCardSendQueue(redis, { answerWithinMs: 2_000 });
		const asked = expect(sends.schedule('gc_7', new Date(0))).rejects.toThrow('Redis did not answer');
		await vi.advanceTimersByTimeAsync(2_000);
		await asked;
		expect(queue.count).toHaveBeenCalledTimes(1);
		await sends.schedule('gc_8', new Date(0));
		vi.useRealTimers();
		expect(queue.add).toHaveBeenCalledExactlyOnceWith('send', { cardId: 'gc_8' }, { jobId: 'send-gc_8', delay: 0 });
	});

	it('runs each due job through the handler', async () => {
		const send = vi.fn(async () => undefined);
		startGiftCardSendWorker(redis, send);
		const [name, run, options] = queue.worker.mock.calls[0] as [string, (job: unknown) => Promise<void>, unknown];
		expect(name).toBe(GIFT_CARD_QUEUE_NAME);
		expect(options).toMatchObject({ concurrency: 2, connection: { ...redis, maxRetriesPerRequest: null } });
		await run({ data: { cardId: 'gc_9' } });
		expect(send).toHaveBeenCalledWith('gc_9');
	});
});
