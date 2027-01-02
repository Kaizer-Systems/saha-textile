import type { RedisOptions } from 'bullmq';
import { Redis, type RedisOptions as RedisClientOptions, SentinelConnector } from 'ioredis';
import { z } from 'zod';

/**
 * The one place a Redis connection is described for every queue (media, documents, gift cards, the counts read by the
 * operations address). With one Redis it is exactly today's connection: the host, port, database and password. Once
 * the layout lists Sentinels (three servers, owner pick R3-D a), the same config follows whichever Redis the Sentinels
 * name as the main one, so a standby that takes over is found without a restart.
 */

const PORT = z.coerce.number().int().min(1).max(65_535);

/** One Sentinel, as the layout writes it. */
export const redisSentinelSchema = z.object({
	host: z.string().min(1),
	port: PORT,
});
export type RedisSentinel = z.infer<typeof redisSentinelSchema>;

/**
 * What the API and the worker know about Redis. `sentinels` and `masterName` come together or not at all: without
 * them `host` and `port` name the one Redis; with them `host` and `port` are not used.
 */
export const redisConnectionConfigSchema = z
	.object({
		host: z.string().min(1),
		port: PORT,
		password: z.string().optional(),
		db: z.coerce.number().int().nonnegative(),
		sentinels: z.array(redisSentinelSchema).optional(),
		masterName: z.string().min(1).optional(),
		/** The Sentinels' own password, when they ask for one (absent: they are reached without one). */
		sentinelPassword: z.string().optional(),
	})
	.refine((config) => !config.sentinels?.length || !!config.masterName, {
		message: 'Redis Sentinels are listed without the name of the main Redis they watch (REDIS_MASTER_NAME).',
		path: ['masterName'],
	})
	.refine((config) => !!config.sentinels?.length || !config.masterName, {
		message: 'The name of the main Redis is set without any Sentinel to ask for it (REDIS_SENTINELS).',
		path: ['sentinels'],
	});

export type RedisConnectionConfig = z.input<typeof redisConnectionConfigSchema>;

/** `host:port`, or `[ipv6]:port`. */
const SENTINEL_ENTRY = /^(?:\[([^\]]+)\]|([^:\s[\]]+)):(\d+)$/;

const readSentinel = (entry: string): RedisSentinel | null => {
	const match = SENTINEL_ENTRY.exec(entry);
	if (!match) return null;
	const parsed = redisSentinelSchema.safeParse({ host: match[1] ?? match[2], port: match[3] });
	return parsed.success ? parsed.data : null;
};

/**
 * Reads the layout's Sentinel list (`REDIS_SENTINELS`, comma-separated `host:port`). Empty or absent means one
 * Redis, so the connection stays exactly as it is today.
 */
export const redisSentinelListSchema = z
	.string()
	.optional()
	.transform((value, context) => {
		const entries = (value ?? '')
			.split(',')
			.map((entry) => entry.trim())
			.filter(Boolean);
		if (entries.length === 0) return undefined;
		const parsed: RedisSentinel[] = [];
		for (const entry of entries) {
			const sentinel = readSentinel(entry);
			if (!sentinel) {
				context.addIssue({ code: 'custom', message: `"${entry}" is not a Sentinel address (host:port).` });
				return z.NEVER;
			}
			parsed.push(sentinel);
		}
		return parsed;
	});

/**
 * How long a connection may stay silent while an answer is due before it is closed and opened again. A frozen server or
 * a cut network keeps the connection open and says nothing; without a limit it stayed so until TCP tried again by
 * itself, two and a half minutes after the network was back. Longer than any wait we ask Redis for (a BullMQ worker's
 * 10 seconds for the next job).
 */
export const REDIS_SILENT_MS = 15_000;

/** How long one Sentinel may take to name the main Redis before the next one is asked: it may be on a frozen server. */
const SENTINEL_ANSWER_MS = 2_000;

/**
 * How long a connection to the main Redis may take to open. A server that is gone answers nothing, and until this ends
 * the client can't ask the Sentinels again, though they name a standby a few seconds after the main one is lost.
 * A healthy one opens within milliseconds, or within a second when its first packet is lost. One that takes longer is
 * tried again at once by the client, and by BullMQ after a second; what was asked meanwhile waits, without an error.
 */
const MAIN_OPENS_MS = 3_000;

/** A main Redis turned standby answers writes with READONLY: the connection is opened again to the new main. */
export const reconnectWhenReadOnly = (error: Error): boolean => error.message.startsWith('READONLY');

/**
 * Asks the Sentinels for the main Redis, with one repair. The word that another Redis is the main one now closes the
 * client's connection, so that it asks again. While a client was already asking, because its Redis had just stopped, it
 * took that word for a wish to close and never connected again: an API copy was never ready and a worker took no job
 * until it was started again. A client that begins to ask stops listening here, and listens again once it is connected.
 */
export class MainRedisConnector extends SentinelConnector {
	override connect(...asked: Parameters<SentinelConnector['connect']>): ReturnType<SentinelConnector['connect']> {
		this.disconnect();
		return super.connect(...asked);
	}
}

/**
 * The connection options every queue, worker and count passes to BullMQ. `maxRetriesPerRequest: null` is required by
 * BullMQ workers: a blocking command must wait for Redis, not give up. An invalid config stops here with the reason.
 */
export function redisConnectionOptions(input: RedisConnectionConfig): RedisOptions {
	const config = redisConnectionConfigSchema.parse(input);
	const password = config.password ? { password: config.password } : {};
	if (!config.sentinels?.length) {
		return { host: config.host, port: config.port, db: config.db, ...password, maxRetriesPerRequest: null };
	}
	return {
		Connector: MainRedisConnector,
		sentinels: config.sentinels,
		name: config.masterName,
		db: config.db,
		...password,
		...(config.sentinelPassword ? { sentinelPassword: config.sentinelPassword } : {}),
		// Told by the Sentinels the moment a standby is promoted, instead of waiting for the old main to fail.
		failoverDetector: true,
		connectTimeout: MAIN_OPENS_MS,
		sentinelCommandTimeout: SENTINEL_ANSWER_MS,
		socketTimeout: REDIS_SILENT_MS,
		reconnectOnError: reconnectWhenReadOnly,
		maxRetriesPerRequest: null,
	};
}

/** What a caller may change on its own client: never where Redis is or how it signs in. */
export type RedisClientOverrides = Omit<
	RedisClientOptions,
	'host' | 'port' | 'path' | 'db' | 'username' | 'password' | 'sentinels' | 'name' | 'sentinelPassword'
>;

const PURPOSE = z.string().regex(/^[a-z][a-z0-9-]*$/, 'A Redis client purpose is a kebab-case word.');

/**
 * A plain Redis client for work outside BullMQ (the shared request limits), on the same connection as the queues:
 * one Redis, or the main one the Sentinels name. `purpose` names the connection in Redis's client list
 * (`saha-textile-<purpose>`). A caller that must fail fast passes, for example, `enableOfflineQueue: false` and
 * `maxRetriesPerRequest: 1`; without overrides it waits for Redis as the queues do.
 */
export function createRedisClient(
	config: RedisConnectionConfig,
	purpose: string,
	overrides: RedisClientOverrides = {},
): Redis {
	return new Redis({
		...redisConnectionOptions(config),
		connectionName: `saha-textile-${PURPOSE.parse(purpose)}`,
		...overrides,
	});
}
