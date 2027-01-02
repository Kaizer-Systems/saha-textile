import net, { type NetConnectOpts, type TcpNetConnectOpts } from 'node:net';

import { Queue } from 'bullmq';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { BullMqMediaJobQueue } from '../src/bullmq-media-queue.js';
import { createRedisClient, redisConnectionOptions } from '../src/redis-connection.js';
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

/** The next connection to that port opens only after so long, as on a network that loses the first words; later ones at once. */
const opensAfter = (port: number, wait: number) => {
	const open = net.createConnection;
	let slow = true;
	const spy = vi.spyOn(net, 'createConnection').mockImplementation(((to: NetConnectOpts) => {
		if (!slow || !('port' in to) || to.port !== port) return open(to);
		slow = false;
		const lookup: TcpNetConnectOpts['lookup'] = (_name, options, found) => {
			setTimeout(
				() => (options.all ? found(null, [{ address: '127.0.0.1', family: 4 }]) : found(null, '127.0.0.1', 4)),
				wait,
			);
		};
		return open({ ...to, host: 'main-redis.test', lookup });
	}) as typeof net.createConnection);
	after.push(() => spy.mockRestore());
};

/** A healthy Redis behind a slow network: whoever asks waits, and is never told of a connection that was given up. */
describe('a main Redis whose connection is slow to open', () => {
	/** Two Sentinels: the second is asked after a connection was given up. */
	const slowToOpen = async (wait: number) => {
		const [sentinel, main] = [await started(), await started()];
		sentinel.name(main.port);
		opensAfter(main.port, wait);
		return { main, config: sentinel.config([sentinel.port, sentinel.port]) };
	};

	it.each([
		{ wait: 2_500, givenUp: [] },
		{ wait: 20_000, givenUp: ['connect ETIMEDOUT'] },
	])(
		'answers a client of our own when it takes $wait ms',
		async ({ wait, givenUp }) => {
			const { main, config } = await slowToOpen(wait);
			const errors: string[] = [];
			const client = createRedisClient(config, 'shared-limit');
			after.push(() => client.disconnect());
			client.on('error', (error: Error) => errors.push(error.message));

			expect(await Promise.all([client.ping(), client.ping()])).toEqual(['OK', 'OK']);
			expect(errors).toEqual(givenUp);
			expect(main.opened()).toBe(1);
		},
		10_000,
	);

	it('answers a queue on the next try, a second later', async () => {
		const { config } = await slowToOpen(20_000);
		const errors: string[] = [];
		const queue = new Queue('media', { connection: redisConnectionOptions(config) });
		after.push(() => queue.close());
		queue.on('error', (error) => errors.push(error.message));

		expect(await queue.getJobCounts('waiting', 'active')).toMatchObject({ waiting: 2, active: 1 });
		expect(errors).toEqual(['connect ETIMEDOUT']);
	}, 10_000);
});
