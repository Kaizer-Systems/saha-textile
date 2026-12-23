import { beforeEach, describe, expect, it, vi } from 'vitest';

import { BullMqGiftCardSendQueue, giftCardJobId } from '../src/bullmq-gift-card-queue.js';
import {
	reconnectWhenReadOnly,
	redisConnectionConfigSchema,
	redisConnectionOptions,
	redisSentinelListSchema,
} from '../src/redis-connection.js';

const queue = vi.hoisted(() => ({
	opened: vi.fn(),
	add: vi.fn(async () => undefined),
	remove: vi.fn(async () => 1),
	getJob: vi.fn(async (_jobId: string): Promise<unknown> => undefined),
	close: vi.fn(async () => undefined),
}));

vi.mock('bullmq', () => ({
	Queue: class {
		add = queue.add;
		remove = queue.remove;
		getJob = queue.getJob;
		close = queue.close;
		constructor(...args: unknown[]) {
			queue.opened(...args);
		}
	},
	Worker: class {},
}));

beforeEach(() => vi.clearAllMocks());

const one = { host: '127.0.0.1', port: 6379, db: 0 };

describe('Redis connection edge values', () => {
	it('reads port and database written as text, as the environment gives them', () => {
		expect(
			redisConnectionOptions({ host: 'redis', port: '6380' as unknown as number, db: '2' as unknown as number }),
		).toEqual({
			host: 'redis',
			port: 6380,
			db: 2,
			maxRetriesPerRequest: null,
		});
	});

	it.each([
		['port 0', { ...one, port: 0 }],
		['port 65536', { ...one, port: 65_536 }],
		['a fractional port', { ...one, port: 6379.5 }],
		['a negative database', { ...one, db: -1 }],
		['a fractional database', { ...one, db: 1.5 }],
		['an empty host', { ...one, host: '' }],
		['an empty main Redis name', { ...one, sentinels: [{ host: 's1', port: 26_379 }], masterName: '' }],
	])('refuses %s', (_label, config) => {
		expect(redisConnectionConfigSchema.safeParse(config).success).toBe(false);
	});

	it('names the missing piece when Sentinels and the main Redis name do not come together', () => {
		const noName = redisConnectionConfigSchema.safeParse({ ...one, sentinels: [{ host: 's1', port: 26_379 }] });
		expect(noName.success).toBe(false);
		expect(noName.error?.issues[0]?.path).toEqual(['masterName']);
		const noSentinels = redisConnectionConfigSchema.safeParse({ ...one, masterName: 'main' });
		expect(noSentinels.success).toBe(false);
		expect(noSentinels.error?.issues[0]?.path).toEqual(['sentinels']);
		const emptyList = redisConnectionConfigSchema.safeParse({ ...one, sentinels: [], masterName: 'main' });
		expect(emptyList.success).toBe(false);
	});

	it('with Sentinels, never sends the single Redis host and port', () => {
		const options = redisConnectionOptions({
			...one,
			sentinels: [{ host: 's1', port: 26_379 }],
			masterName: 'main',
		}) as Record<string, unknown>;
		expect(options).not.toHaveProperty('host');
		expect(options).not.toHaveProperty('port');
		expect(options).toMatchObject({ name: 'main', failoverDetector: true, maxRetriesPerRequest: null });
		expect(options).not.toHaveProperty('sentinelPassword');
	});

	it('leaves an empty Sentinel password out', () => {
		const options = redisConnectionOptions({
			...one,
			sentinels: [{ host: 's1', port: 26_379 }],
			masterName: 'main',
			sentinelPassword: '',
		}) as Record<string, unknown>;
		expect(options).not.toHaveProperty('sentinelPassword');
	});

	it('reconnects only on a READONLY refusal at the start of the message', () => {
		expect(reconnectWhenReadOnly(new Error("READONLY You can't write against a read only replica."))).toBe(true);
		expect(reconnectWhenReadOnly(new Error('ERR something READONLY later'))).toBe(false);
		expect(reconnectWhenReadOnly(new Error('readonly'))).toBe(false);
	});

	it('reads trailing and doubled commas in the Sentinel list as nothing', () => {
		expect(redisSentinelListSchema.parse('s1:26379,,s2:26380,')).toEqual([
			{ host: 's1', port: 26_379 },
			{ host: 's2', port: 26_380 },
		]);
		expect(redisSentinelListSchema.parse(' , ,')).toBeUndefined();
	});

	it.each(['s1:26379:1', 's1 :26379', '[fd00::3]', '[]:26379', 's1:abc'])(
		'refuses the Sentinel entry %s',
		(entry) => {
			expect(redisSentinelListSchema.safeParse(entry).success).toBe(false);
		},
	);
});

describe('gift card send retries and job ids', () => {
	it('retries five times with an exponential back-off from one minute and keeps failures a week', async () => {
		const sends = new BullMqGiftCardSendQueue(one);
		await sends.schedule('card-1', new Date(Date.now() + 60_000));
		const options = queue.opened.mock.calls[0]?.[1] as Record<string, unknown>;
		expect(options['defaultJobOptions']).toEqual({
			attempts: 5,
			backoff: { type: 'exponential', delay: 60_000 },
			removeOnComplete: true,
			removeOnFail: { age: 604_800 },
		});
	});

	it('a moment already past is sent at once, never with a negative delay', async () => {
		const sends = new BullMqGiftCardSendQueue(one);
		await sends.schedule('card-1', new Date(Date.now() - 3_600_000));
		expect(queue.add).toHaveBeenCalledWith('send', { cardId: 'card-1' }, { jobId: 'send-card-1', delay: 0 });
	});

	it('moves the waiting job to the new moment under the same id, never removing it first', async () => {
		const sends = new BullMqGiftCardSendQueue(one);
		await sends.schedule('card-2', new Date(Date.now() + 1000));
		const waiting = { isDelayed: vi.fn(async () => true), changeDelay: vi.fn(async (_delay: number) => undefined) };
		queue.getJob.mockResolvedValueOnce(waiting);
		await sends.schedule('card-2', new Date(Date.now() + 2000));
		expect(queue.getJob).toHaveBeenNthCalledWith(1, giftCardJobId('card-2'));
		expect(queue.getJob).toHaveBeenNthCalledWith(2, giftCardJobId('card-2'));
		expect(queue.add).toHaveBeenCalledTimes(1);
		expect(waiting.changeDelay).toHaveBeenCalledTimes(1);
		expect(queue.remove).not.toHaveBeenCalled();
		expect(queue.opened).toHaveBeenCalledTimes(1);
	});

	it('gives distinct cards distinct job ids', () => {
		expect(giftCardJobId('a')).not.toBe(giftCardJobId('b'));
		expect(giftCardJobId('a')).toBe('send-a');
	});

	it('closing before anything was set opens nothing', async () => {
		await new BullMqGiftCardSendQueue(one).close();
		expect(queue.opened).not.toHaveBeenCalled();
		expect(queue.close).not.toHaveBeenCalled();
	});

	it('refuses a broken Redis config when the first card is set', async () => {
		const sends = new BullMqGiftCardSendQueue({ ...one, port: 0 });
		await expect(sends.schedule('card-1', new Date())).rejects.toThrow();
		expect(queue.add).not.toHaveBeenCalled();
	});
});
