import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
	BullMqGiftCardSendQueue,
	GIFT_CARD_QUEUE_NAME,
	giftCardJobId,
	startGiftCardSendWorker,
} from '../src/bullmq-gift-card-queue.js';

const queue = vi.hoisted(() => ({
	opened: vi.fn(),
	add: vi.fn(async () => undefined),
	remove: vi.fn(async () => 1),
	close: vi.fn(async () => undefined),
	worker: vi.fn(),
}));

vi.mock('bullmq', () => ({
	Queue: class {
		add = queue.add;
		remove = queue.remove;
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

beforeEach(() => vi.clearAllMocks());

/** Gift cards sent at a chosen moment (owner, 7 Dec 2026). */
describe('BullMqGiftCardSendQueue', () => {
	it('opens nothing until a card is set, then keeps one delayed job per card, replaced when the moment changes', async () => {
		const sends = new BullMqGiftCardSendQueue({ ...redis, password: 'test-redis-value' });
		await sends.close();
		expect(queue.opened).not.toHaveBeenCalled();
		vi.useFakeTimers({ now: new Date('2026-12-07T00:00:00.000Z') });
		await sends.schedule('gc_1', new Date('2026-12-07T02:30:00.000Z'));
		await sends.schedule('gc_1', new Date('2026-12-06T00:00:00.000Z'));
		vi.useRealTimers();
		expect(queue.opened).toHaveBeenCalledExactlyOnceWith(
			GIFT_CARD_QUEUE_NAME,
			expect.objectContaining({
				connection: { ...redis, password: 'test-redis-value', maxRetriesPerRequest: null },
				defaultJobOptions: expect.objectContaining({ attempts: 5, removeOnComplete: true }),
			}),
		);
		expect(queue.remove).toHaveBeenNthCalledWith(1, 'send-gc_1');
		expect(queue.add).toHaveBeenNthCalledWith(
			1,
			'send',
			{ cardId: 'gc_1' },
			{ jobId: 'send-gc_1', delay: 9_000_000 },
		);
		expect(queue.add).toHaveBeenNthCalledWith(2, 'send', { cardId: 'gc_1' }, { jobId: 'send-gc_1', delay: 0 });
		await sends.cancel('gc_1');
		expect(queue.remove).toHaveBeenLastCalledWith(giftCardJobId('gc_1'));
		await sends.close();
		expect(queue.close).toHaveBeenCalledTimes(1);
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
