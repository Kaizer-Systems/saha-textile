import { createServer } from 'node:net';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { BullMqQueueStats } from '../src/bullmq-queue-stats.js';
import { createRedisClient, REDIS_SILENT_MS } from '../src/redis-connection.js';
import { redisAndSentinel } from './redis-and-sentinel.js';

const after: Array<() => void> = [];
afterEach(() => {
	vi.useRealTimers();
	for (const undo of after.splice(0).reverse()) undo();
});

const started = async () => {
	const redis = await redisAndSentinel();
	after.push(redis.stop);
	return redis;
};

/**
 * The operations address reads the counts every 30 seconds. A client told to quit leaves its listeners on the
 * Sentinels open, so each read left connections behind until the links between the servers were full.
 */
it('leaves no connection open after reading the counts through the Sentinels', async () => {
	const redis = await started();
	const stats = new BullMqQueueStats(redis.config());
	for (let read = 0; read < 3; read += 1) {
		expect(await stats.counts()).toMatchObject([
			{ queue: 'saha-textile-media', waiting: 2, completed: 40 },
			{ queue: 'saha-textile-documents', waiting: 2, completed: 40 },
			{ queue: 'saha-textile-long-documents', waiting: 2, completed: 40 },
		]);
	}
	expect(redis.opened()).toBeGreaterThanOrEqual(6);
	await vi.waitFor(() => expect(redis.open()).toBe(0), { timeout: 2_000 });
});

/** A frozen server, or a network that was cut, keeps a connection open and never answers on it. */
describe('a Redis that keeps its connections open and says nothing', () => {
	it('is left after 15 seconds, and what waited is answered on a new connection', async () => {
		const redis = await started();
		const client = createRedisClient(redis.config(), 'shared-limit');
		after.push(() => client.disconnect());
		client.on('error', () => undefined);
		await client.ping();
		redis.fallSilent();
		vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
		let answered = false;
		const waiting = client.ping().then(() => (answered = true));
		await vi.advanceTimersByTimeAsync(REDIS_SILENT_MS - 1);
		expect(answered).toBe(false);
		await vi.advanceTimersByTimeAsync(1);
		// What is left is the short pause before the new connection, on real time.
		vi.useRealTimers();
		await vi.waitFor(() => expect(client.status).not.toBe('ready'));
		await client.connect().catch(() => undefined);
		await waiting;
		expect(answered).toBe(true);
	});

	it('is passed over when it is a Sentinel: the next one is asked', async () => {
		const redis = await started();
		const silentSentinel = createServer(() => undefined);
		await new Promise<void>((ready) => silentSentinel.listen(0, '127.0.0.1', ready));
		after.push(() => silentSentinel.close());
		const address = silentSentinel.address();
		const silentPort = typeof address === 'object' && address ? address.port : 0;
		const client = createRedisClient(redis.config([silentPort, redis.port]), 'shared-limit');
		after.push(() => client.disconnect());
		client.on('error', () => undefined);
		expect(await client.ping()).toBe('OK');
	}, 5_000);
});
