import { afterEach, describe, expect, it, vi } from 'vitest';

import { BullMqMediaJobQueue } from '../src/bullmq-media-queue.js';
import { createRedisClient } from '../src/redis-connection.js';
import { redisAndSentinel } from './redis-and-sentinel.js';

const after: Array<() => unknown> = [];
afterEach(async () => {
	for (const undo of after.splice(0).reverse()) await undo();
});

const started = async () => {
	const redis = await redisAndSentinel();
	after.push(redis.stop);
	return redis;
};

/** A Sentinel, the main Redis it names, and the standby that takes over. */
const three = async () => {
	const [sentinel, main, standby] = [await started(), await started(), await started()];
	sentinel.name(main.port);
	return { sentinel, main, standby };
};

/**
 * The main Redis stops, and the Sentinels say that a standby took over at the very moment a client asks one of them
 * which Redis is the main one. That client then gave up for good: an API copy was never ready again and a worker took
 * no more jobs, until somebody started them again.
 */
describe('a standby that takes over while a client asks which Redis is the main one', () => {
	it('is found by a client of our own', async () => {
		const { sentinel, main, standby } = await three();
		const client = createRedisClient(sentinel.config(), 'shared-limit');
		after.push(() => client.disconnect());
		client.on('error', () => undefined);
		await client.ping();
		await vi.waitFor(() => expect(sentinel.open()).toBe(1));

		const say = sentinel.hold();
		main.stop();
		await vi.waitFor(() => expect(sentinel.held()).toBe(1));
		sentinel.name(standby.port);
		sentinel.announce();
		await new Promise((soon) => setTimeout(soon, 50));
		say();

		await vi.waitFor(() => expect(client.status).toBe('ready'));
		expect(standby.open()).toBe(1);
		expect(await client.ping()).toBe('OK');
	});

	it('is found by a queue, so the API copy is ready again', async () => {
		const { sentinel, main, standby } = await three();
		const queue = new BullMqMediaJobQueue(sentinel.config());
		after.push(() => queue.close());
		expect(await queue.isReachable()).toBe(true);
		await vi.waitFor(() => expect(sentinel.open()).toBe(1));

		const say = sentinel.hold();
		main.stop();
		await vi.waitFor(() => expect(sentinel.held()).toBe(1), { timeout: 3_000 });
		sentinel.name(standby.port);
		sentinel.announce();
		await new Promise((soon) => setTimeout(soon, 50));
		say();

		await vi.waitFor(async () => expect(await queue.isReachable()).toBe(true), { timeout: 5_000 });
	}, 10_000);
});
