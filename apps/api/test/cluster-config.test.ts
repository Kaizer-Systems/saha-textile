import { describe, expect, it } from 'vitest';

import { loadConfig } from '../src/config/app-config';

const baseEnv = {
	JWT_ACCESS_SECRET: 'a'.repeat(32),
	JWT_REFRESH_SECRET: 'b'.repeat(32),
};

const load = (overrides: Record<string, string | undefined> = {}) =>
	loadConfig({ ...baseEnv, ...overrides } as NodeJS.ProcessEnv);

describe('Redis Sentinels in the configuration (R3-D a)', () => {
	it('is the one Redis, exactly as before, when no Sentinel is listed', () => {
		expect(load().redis).toEqual({
			host: '127.0.0.1',
			port: 6379,
			db: 0,
			sentinels: undefined,
			masterName: undefined,
			sentinelPassword: undefined,
		});
	});

	it('reads the Sentinel list, the main Redis name and the Sentinels’ password', () => {
		const redis = load({
			REDIS_SENTINELS: 'redis-a:26379, [fd00::2]:26379',
			REDIS_MASTER_NAME: 'saha-textile-main',
			REDIS_SENTINEL_PASSWORD: 'not-a-real-password',
		}).redis;
		expect(redis.sentinels).toEqual([
			{ host: 'redis-a', port: 26379 },
			{ host: 'fd00::2', port: 26379 },
		]);
		expect(redis).toMatchObject({ masterName: 'saha-textile-main', sentinelPassword: 'not-a-real-password' });
	});

	it('refuses a Sentinel list without its main Redis name, and the name without a list', () => {
		expect(() => load({ REDIS_SENTINELS: 'redis-a:26379' })).toThrow('set together or not at all');
		expect(() => load({ REDIS_MASTER_NAME: 'saha-textile-main' })).toThrow('set together or not at all');
		expect(() => load({ REDIS_SENTINELS: 'redis-a', REDIS_MASTER_NAME: 'm' })).toThrow('is not a Sentinel address');
	});
});

describe('cluster settings', () => {
	it('defaults to normal speed and no drain delay', () => {
		expect(load().cluster).toEqual({ jobSpeed: 1, drainDelayMs: 0 });
	});

	it('reads JOB_SPEED and DRAIN_DELAY_MS, within their bounds', () => {
		expect(load({ JOB_SPEED: '60', DRAIN_DELAY_MS: '5000' }).cluster).toEqual({ jobSpeed: 60, drainDelayMs: 5000 });
		expect(() => load({ JOB_SPEED: '0' })).toThrow();
		expect(() => load({ DRAIN_DELAY_MS: '60000' })).toThrow();
	});
});
