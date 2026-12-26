import { randomUUID } from 'node:crypto';

import { Logger } from '@nestjs/common';
import { afterAll, describe, expect, it, vi } from 'vitest';

import { RedisCounterStore, SharedLimit } from '../src/infra/cluster/shared-limit';
import { OpsTokenGuard } from '../src/ops/ops-token.guard';

/**
 * Shared limits on a real Redis (N-13, A-07): two API copies, each with its own client, count in one window, so the
 * 61st use of a 60-a-minute limit is refused whichever copy it reaches; with Redis away, uses are let through. On the
 * operations address each server has a count of its own once its key has matched, and a stranger has none. Runs
 * when `RUN_REDIS_IT=1` (the local Redis asks for `REDIS_PASSWORD`; database 15 is the tests' own):
 *
 *   RUN_REDIS_IT=1 pnpm --filter @saha-textile/api exec vitest run test/shared-limit-redis.test.ts
 */
describe.runIf(process.env.RUN_REDIS_IT === '1')('shared limits on a real Redis', () => {
	const redis = {
		host: process.env.REDIS_HOST || '127.0.0.1',
		port: Number(process.env.REDIS_PORT || 6379),
		db: 15,
		...(process.env.REDIS_PASSWORD ? { password: process.env.REDIS_PASSWORD } : {}),
	};
	const stores: RedisCounterStore[] = [];
	const copy = async () => {
		const store = RedisCounterStore.connect(redis);
		stores.push(store);
		const limit = new SharedLimit(store, Date.now, true);
		limit.onApplicationBootstrap();
		const client = (store as unknown as { client: { status: string } }).client;
		await vi.waitFor(() => expect(client.status).toBe('ready'), { timeout: 5_000 });
		return limit;
	};

	afterAll(async () => {
		await Promise.all(stores.map((store) => store.close()));
	});

	it('refuses the 61st use in a window across two copies', async () => {
		const [a, b] = [await copy(), await copy()];
		const key = `ops:it-${randomUUID()}`;
		const answers = [];
		for (let index = 0; index < 61; index += 1) answers.push(await (index % 2 ? b : a).take(key, 60, 60_000));
		expect(answers.slice(0, 60).every((answer) => answer.allowed)).toBe(true);
		expect(answers[59]).toMatchObject({ allowed: true, remaining: 0 });
		expect(answers[60]).toMatchObject({ allowed: false, remaining: 0 });
		expect(answers[60]?.retryAfterMs).toBeGreaterThan(0);
		expect(answers[60]?.retryAfterMs).toBeLessThanOrEqual(60_000);
	}, 30_000);

	it('counts three servers at one private address apart, at the same moment on two copies, and a stranger by address', async () => {
		const token = 'o'.repeat(64);
		const guards = [await copy(), await copy()].map((limit) => new OpsTokenGuard({ ops: { token } }, limit));
		const run = randomUUID();
		const call = (index: number, ip: string, server: string, key: string) =>
			(guards[index % 2] as OpsTokenGuard)
				.canActivate({
					getHandler: () => () => undefined,
					getClass: () => Object,
					switchToHttp: () => ({
						getRequest: () => ({ ip, headers: { authorization: `Bearer ${key}`, 'x-ops-server': server } }),
					}),
				} as never)
				.then(
					() => 200,
					(error: { getStatus(): number }) => error.getStatus(),
				);
		const servers = ['a', 'b', 'c'].map((letter) => `${letter}-${run.slice(0, 8)}`);
		// 66 calls of a minute, three at a time from one address, as the three scalers send them.
		const minute: number[] = [];
		for (let index = 0; index < 22; index += 1)
			minute.push(...(await Promise.all(servers.map((server) => call(index, `scalers-${run}`, server, token)))));
		expect(minute).toEqual(Array(66).fill(200));
		// A stranger who types a new server's name each time is refused, and past 60 is not even looked at.
		const stranger: number[] = [];
		for (let index = 0; index < 62; index += 1)
			stranger.push(await call(index, `stranger-${run}`, `web-${index}`, 'made-up'));
		expect(stranger).toEqual([...Array(60).fill(401), 429, 429]);
		expect(await call(0, `stranger-${run}`, servers[0] as string, token)).toBe(429);
	}, 30_000);

	it('lets uses through, warning once, when Redis cannot be reached', async () => {
		const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
		const store = RedisCounterStore.connect({ ...redis, host: '127.0.0.1', port: 1 });
		stores.push(store);
		const limit = new SharedLimit(store, Date.now, true);
		limit.onApplicationBootstrap();
		for (let index = 0; index < 3; index += 1)
			await expect(limit.take('ops:away', 1, 60_000)).resolves.toMatchObject({ allowed: true });
		expect(warn).toHaveBeenCalledOnce();
		warn.mockRestore();
	}, 30_000);
});
