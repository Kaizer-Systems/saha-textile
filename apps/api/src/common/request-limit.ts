import type { RateLimitPluginOptions } from '@fastify/rate-limit';
import { HttpException, HttpStatus, Logger } from '@nestjs/common';
import { createRedisClient } from '@saha-textile/adapters-queue-bullmq';
import type { FastifyInstance, FastifyRequest } from 'fastify';

import type { AppConfig } from '../config/app-config';
import { READINESS_PATH } from '../infra/cluster/draining';
import { COUNT_WITHIN_MS } from '../infra/cluster/shared-limit';
import { OpsKeys } from '../ops/ops-key';
import { isPublicRead } from './public-read';
import { resolveClientIp } from './request-context';

/** The Redis client the general request limit counts in. */
export type RequestLimitStore = ReturnType<typeof createRedisClient>;

/** Every copy's counts share these keys in Redis. */
export const REQUEST_LIMIT_NAMESPACE = 'saha-textile:rate-limit:';
/** A Redis that stays away is reported once a minute, not on every reconnect. */
const STORE_WARNING_EVERY_MS = 60_000;

/**
 * The general request limit's store (N-06): one Redis count shared by every API copy, so the limit is the configured
 * one, not one per copy. The client connects once the server is ready (`attachRequestLimitStore`) and gives up at
 * once while Redis is away (`enableOfflineQueue: false`, one try), and after half a second when Redis is connected but
 * silent (a frozen server): the limiter then lets the request through (`skipOnError`), so a Redis outage never blocks
 * shoppers. A count given up on is not sent again on the next connection: after a cut network, minutes of them came at
 * once and used up the limit. Sign-in, one-time code and catalogue limits stay in MongoDB.
 */
export function requestLimitStore(
	config: Pick<AppConfig, 'redis'>,
	logger = new Logger('RequestLimit'),
	now: () => number = Date.now,
): RequestLimitStore {
	const store = createRedisClient(config.redis, 'rate-limit', {
		enableOfflineQueue: false,
		maxRetriesPerRequest: 1,
		commandTimeout: COUNT_WITHIN_MS,
		autoResendUnfulfilledCommands: false,
		lazyConnect: true,
	});
	let warnedAt = Number.NEGATIVE_INFINITY;
	store.on('error', (error: Error) => {
		if (now() - warnedAt < STORE_WARNING_EVERY_MS) return;
		warnedAt = now();
		logger.warn(`The request limit's Redis is unreachable; requests are let through uncounted (${error.name}).`);
	});
	return store;
}

/**
 * Opens the store's connection when the server is ready, without holding the start-up for it (counts before it is
 * open are let through), and closes it with the server.
 */
export function attachRequestLimitStore(server: FastifyInstance, store: RequestLimitStore): void {
	server.addHook('onReady', (done) => {
		store.connect().catch(() => undefined);
		done();
	});
	server.addHook('onClose', (_server, done) => {
		store.disconnect();
		done();
	});
}

/**
 * The delivery-report addresses count their own calls (`DeliveryReportTokenGuard`): as tight as this limit without the
 * right key, with a budget of their own when they carry it. Only their exact addresses are left to them; any other
 * spelling is counted here as well.
 */
const COUNTS_ITSELF = /^\/notifications\/delivery-reports\/(email|sms)(\?|$)/;

const OPERATIONS = /^\/ops(\/|\?|$)/;
/** What the edge writes on everything it passes on (docker/production/nginx/proxy.conf). */
const WRITTEN_BY_THE_EDGE = ['x-forwarded-proto', 'x-forwarded-for'];

/**
 * The servers' own calls, which leave the general limit (owner, 25 Dec 2026): every server's scaler and watcher reach
 * the API from one private address, so three healthy servers used up one visitor's share between them.
 *
 * - A call of the operations address that carries one of its keys: `OpsTokenGuard` counts it, for each server or
 *   address on its own. A caller without a key is counted there and here, as any visitor.
 * - The readiness check on the private network, which never passes the edge. What the edge passes on carries its headers,
 *   whatever the visitor sent, so a check from outside is counted; so is every check while no proxy is trusted.
 */
function serversOwnCalls(config: AppConfig): (request: FastifyRequest) => boolean {
	const keys = new OpsKeys(config.ops);
	return ({ method, url, headers }) =>
		OPERATIONS.test(url)
			? keys.holder(headers.authorization) !== null
			: method === 'GET' &&
				url === READINESS_PATH &&
				config.trustProxy &&
				WRITTEN_BY_THE_EDGE.every((name) => headers[name] === undefined);
}

/**
 * `@fastify/rate-limit` options for the general limit. The caller adds `redis: requestLimitStore(config)` beside them,
 * where the registration shows it (`pnpm check:single-copy` looks for the shared store there).
 */
export function requestLimitOptions(config: AppConfig): Omit<RateLimitPluginOptions, 'redis'> {
	const isServersOwn = serversOwnCalls(config);
	return {
		max: config.rateLimitMax,
		timeWindow: config.rateLimitWindow,
		nameSpace: REQUEST_LIMIT_NAMESPACE,
		skipOnError: true,
		// Key on the REAL client IP; behind a proxy every request otherwise shares the
		// proxy's address and one caller can exhaust the limit for everyone.
		keyGenerator: (request) => resolveClientIp(request, config),
		// Public reads answer from the CDN in production and server-rendered pages all arrive
		// from one address, so counting them would take the shop down for everyone. Search and
		// every write keep their limits.
		allowList: (request) =>
			isPublicRead(request.method, request.url) ||
			(request.method === 'POST' && COUNTS_ITSELF.test(request.url)) ||
			isServersOwn(request),
		// The plugin's own error is not an HttpException, so it would be reported as a 500.
		errorResponseBuilder: () => new HttpException('Too many requests', HttpStatus.TOO_MANY_REQUESTS),
	};
}
