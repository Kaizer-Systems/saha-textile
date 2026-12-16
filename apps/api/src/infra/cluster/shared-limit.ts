import { Inject, Injectable, Logger, type OnApplicationShutdown } from '@nestjs/common';
import { createRedisClient, type RedisConnectionConfig } from '@saha-textile/adapters-queue-bullmq';
import { z } from 'zod';

import { errorText } from './cluster-config';
import { SHARED_COUNTER_STORE } from './cluster-tokens';

export interface SharedLimitResult {
	readonly allowed: boolean;
	readonly remaining: number;
	/** 0 when allowed; otherwise how long until the window starts again. */
	readonly retryAfterMs: number;
}

/** A fixed-window counter every copy shares. */
export interface SharedCounterStore {
	/** Adds 1 to `key` in a window of `windowMs` and answers the count and the window's time left. */
	hit(key: string, windowMs: number): Promise<{ count: number; resetInMs: number }>;
	close?(): Promise<void>;
}

export const SHARED_LIMIT_PREFIX = 'saha-textile:limit:';
/** One warning a minute at most while Redis is away. */
const WARN_EVERY_MS = 60_000;

/**
 * Counts that limit are shared (droplet brief round 3, principle 6): a limit of 60 a minute is 60 across every copy,
 * not 60 per copy. Counted in Redis; when Redis cannot answer, the request is let through and a warning is logged at
 * most once a minute, so a Redis outage never blocks the shop.
 */
@Injectable()
export class SharedLimit implements OnApplicationShutdown {
	private readonly logger = new Logger('SharedLimit');
	private warnedAt = Number.NEGATIVE_INFINITY;

	constructor(
		@Inject(SHARED_COUNTER_STORE) private readonly store: SharedCounterStore,
		private readonly now: () => number = Date.now,
	) {}

	/** Counts one use of `key` against `max` uses per `windowMs`. */
	async take(key: string, max: number, windowMs: number): Promise<SharedLimitResult> {
		try {
			const { count, resetInMs } = await this.store.hit(`${SHARED_LIMIT_PREFIX}${key}`, windowMs);
			const allowed = count <= max;
			return { allowed, remaining: Math.max(0, max - count), retryAfterMs: allowed ? 0 : resetInMs };
		} catch (error) {
			if (this.now() - this.warnedAt >= WARN_EVERY_MS) {
				this.warnedAt = this.now();
				this.logger.warn(
					`Shared limits are not being counted (${errorText(error)}); requests are let through.`,
				);
			}
			return { allowed: true, remaining: max, retryAfterMs: 0 };
		}
	}

	async onApplicationShutdown(): Promise<void> {
		await this.store.close?.();
	}
}

/** One round trip: add 1, start the window on the first hit (or a key that lost its expiry), read the time left. */
const HIT = `local n = redis.call('INCR', KEYS[1])
if n == 1 or redis.call('PTTL', KEYS[1]) < 0 then redis.call('PEXPIRE', KEYS[1], ARGV[1]) end
return {n, redis.call('PTTL', KEYS[1])}`;

const HitReply = z.tuple([z.number().int(), z.number().int()]);

/** The Redis commands the counter uses. */
export interface CounterClient {
	eval(script: string, keys: number, ...args: (string | number)[]): Promise<unknown>;
	quit(): Promise<unknown>;
}

/** The shared counter in Redis. */
export class RedisCounterStore implements SharedCounterStore {
	constructor(private readonly client: CounterClient) {}

	/**
	 * On the queues' own Redis connection (B4's builder: one Redis, or the Sentinels' main), failing fast: no queue of
	 * commands while Redis is away, one try, a short time limit; it connects on first use.
	 */
	static connect(config: RedisConnectionConfig): RedisCounterStore {
		const client = createRedisClient(config, 'shared-limit', {
			enableOfflineQueue: false,
			maxRetriesPerRequest: 1,
			commandTimeout: 500,
			lazyConnect: true,
		});
		// Each failed count is reported by SharedLimit; the client's own error events would only repeat it.
		client.on('error', () => undefined);
		return new RedisCounterStore(client);
	}

	async hit(key: string, windowMs: number): Promise<{ count: number; resetInMs: number }> {
		const [count, ttl] = HitReply.parse(await this.client.eval(HIT, 1, key, windowMs));
		return { count, resetInMs: ttl < 0 ? windowMs : ttl };
	}

	async close(): Promise<void> {
		await this.client.quit().catch(() => undefined);
	}
}
