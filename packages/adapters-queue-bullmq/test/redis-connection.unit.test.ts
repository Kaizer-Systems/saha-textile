import { describe, expect, it, vi } from 'vitest';

import {
	createRedisClient,
	MainRedisConnector,
	reconnectWhenReadOnly,
	redisConnectionConfigSchema,
	redisConnectionOptions,
	redisSentinelListSchema,
} from '../src/redis-connection.js';

const opened = vi.hoisted(() => [] as unknown[]);
vi.mock('ioredis', async (original) => ({
	...(await original<typeof import('ioredis')>()),
	Redis: class {
		constructor(options: unknown) {
			opened.push(options);
		}
	},
}));

const one = { host: '127.0.0.1', port: 6379, db: 0 };
const sentinels = [
	{ host: '10.0.0.1', port: 26379 },
	{ host: '10.0.0.2', port: 26379 },
	{ host: '10.0.0.3', port: 26379 },
];

describe('redisConnectionOptions', () => {
	it('is exactly today’s connection with one Redis and no password', () => {
		expect(redisConnectionOptions(one)).toEqual({ ...one, maxRetriesPerRequest: null });
	});

	it('passes the password only when there is one (an empty one counts as none)', () => {
		expect(redisConnectionOptions({ ...one, password: 'test-redis-value' })).toEqual({
			...one,
			password: 'test-redis-value',
			maxRetriesPerRequest: null,
		});
		expect(redisConnectionOptions({ ...one, password: '' })).not.toHaveProperty('password');
	});

	it('treats an empty Sentinel list as one Redis', () => {
		expect(redisConnectionOptions({ ...one, sentinels: [] })).toEqual({ ...one, maxRetriesPerRequest: null });
	});

	it('follows the main Redis the Sentinels name when they are listed', () => {
		const options = redisConnectionOptions({ ...one, db: 2, sentinels, masterName: 'saha-textile-redis' });
		expect(options).toEqual({
			Connector: MainRedisConnector,
			sentinels,
			name: 'saha-textile-redis',
			db: 2,
			failoverDetector: true,
			connectTimeout: 3_000,
			sentinelCommandTimeout: 2_000,
			socketTimeout: 15_000,
			reconnectOnError: reconnectWhenReadOnly,
			maxRetriesPerRequest: null,
		});
		expect(options).not.toHaveProperty('host');
		expect(options).not.toHaveProperty('port');
	});

	it('passes the Redis and Sentinel passwords separately, each only when set', () => {
		const options = redisConnectionOptions({
			...one,
			password: 'test-redis-value',
			sentinels,
			masterName: 'saha-textile-redis',
			sentinelPassword: 'test-sentinel-value',
		});
		expect(options).toMatchObject({ password: 'test-redis-value', sentinelPassword: 'test-sentinel-value' });
		expect(
			redisConnectionOptions({ ...one, sentinels, masterName: 'saha-textile-redis', sentinelPassword: '' }),
		).not.toHaveProperty('sentinelPassword');
	});

	it('stops with the reason on a config that cannot work', () => {
		expect(() => redisConnectionOptions({ ...one, sentinels })).toThrow(/REDIS_MASTER_NAME/);
		expect(() => redisConnectionOptions({ ...one, masterName: 'saha-textile-redis' })).toThrow(/REDIS_SENTINELS/);
		expect(() => redisConnectionOptions({ ...one, port: 0 })).toThrow();
		expect(() => redisConnectionOptions({ ...one, host: '' })).toThrow();
	});
});

describe('reconnectWhenReadOnly', () => {
	it('opens the connection again only when a demoted main refuses a write', () => {
		expect(reconnectWhenReadOnly(new Error("READONLY You can't write against a read only replica."))).toBe(true);
		expect(reconnectWhenReadOnly(new Error('ECONNRESET'))).toBe(false);
	});
});

describe('redisSentinelListSchema', () => {
	it('reads absent or blank as one Redis', () => {
		expect(redisSentinelListSchema.parse(undefined)).toBeUndefined();
		expect(redisSentinelListSchema.parse('')).toBeUndefined();
		expect(redisSentinelListSchema.parse(' , ')).toBeUndefined();
	});

	it('reads host:port entries, IPv6 in brackets, with spaces around them', () => {
		expect(
			redisSentinelListSchema.parse('10.0.0.1:26379, sentinel-b.redis.internal:26380 ,[fd00::3]:26379'),
		).toEqual([
			{ host: '10.0.0.1', port: 26379 },
			{ host: 'sentinel-b.redis.internal', port: 26380 },
			{ host: 'fd00::3', port: 26379 },
		]);
	});

	it.each(['10.0.0.1', '10.0.0.1:', ':26379', '10.0.0.1:70000', '10.0.0.1:0', 'fd00::3:26379'])(
		'refuses "%s"',
		(entry) => {
			const read = redisSentinelListSchema.safeParse(`10.0.0.9:26379,${entry}`);
			expect(read.success).toBe(false);
			expect(read.error?.issues[0]?.message).toContain('is not a Sentinel address');
		},
	);

	it('feeds the connection config', () => {
		const config = redisConnectionConfigSchema.parse({
			...one,
			sentinels: redisSentinelListSchema.parse('10.0.0.1:26379'),
			masterName: 'saha-textile-redis',
		});
		expect(config.sentinels).toEqual([{ host: '10.0.0.1', port: 26379 }]);
	});
});

describe('createRedisClient', () => {
	it('opens a client on the queues’ connection, named for its purpose', () => {
		opened.length = 0;
		createRedisClient(one, 'shared-limit');
		expect(opened[0]).toEqual({ ...one, maxRetriesPerRequest: null, connectionName: 'saha-textile-shared-limit' });
	});

	it('lets the caller fail fast, and follows the Sentinels like the queues', () => {
		opened.length = 0;
		createRedisClient({ ...one, sentinels, masterName: 'saha-textile-redis' }, 'shared-limit', {
			enableOfflineQueue: false,
			maxRetriesPerRequest: 1,
		});
		expect(opened[0]).toMatchObject({
			sentinels,
			name: 'saha-textile-redis',
			enableOfflineQueue: false,
			maxRetriesPerRequest: 1,
			connectionName: 'saha-textile-shared-limit',
		});
	});

	it('refuses a purpose that is not a kebab-case word', () => {
		expect(() => createRedisClient(one, 'Shared Limit')).toThrow(/kebab-case/);
	});
});
