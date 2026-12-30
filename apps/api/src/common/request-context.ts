import { trace } from '@opentelemetry/api';
import { AsyncLocalStorage } from 'node:async_hooks';

import type { FastifyInstance, FastifyRequest } from 'fastify';

import type { AppConfig } from '../config/app-config';

/** Header carrying the correlation id in and out of the API. */
export const REQUEST_ID_HEADER = 'x-request-id';

/** Accepts only a sane correlation id so a hostile value cannot poison logs. */
const SAFE_REQUEST_ID = /^[A-Za-z0-9._-]{8,128}$/;

/**
 * Resolves the correlation id for a request.
 *
 * An inbound `x-request-id` is honoured ONLY when the proxy chain is trusted — otherwise
 * any client could set it, collide with another request's id, or inject control
 * characters into the log stream. Untrusted or malformed values are replaced.
 */
export function resolveRequestId(headerValue: unknown, trustProxy: boolean, fallback: string): string {
	if (!trustProxy) return fallback;
	const candidate = Array.isArray(headerValue) ? headerValue[0] : headerValue;
	return typeof candidate === 'string' && SAFE_REQUEST_ID.test(candidate) ? candidate : fallback;
}

/**
 * The real client IP.
 *
 * Behind Cloudflare → Nginx, `request.ip` is the proxy. The configured header
 * (`cf-connecting-ip`) is read ONLY when `TRUST_PROXY` is on: honouring it otherwise
 * would let any caller spoof their address and walk straight through the rate limiter.
 */
export function resolveClientIp(request: FastifyRequest, config: AppConfig): string {
	if (config.trustProxy && config.clientIpHeader) {
		const header = request.headers[config.clientIpHeader.toLowerCase()];
		const value = Array.isArray(header) ? header[0] : header;
		if (typeof value === 'string' && value.trim()) return value.trim().split(',')[0]!.trim();
	}
	return request.ip;
}

/** The request being handled, so every log line written for it can name it. */
const requestContext = new AsyncLocalStorage<{ requestId: string; request?: FastifyRequest }>();

/** The id of the request whose work is running now, if any. */
export function currentRequestId(): string | undefined {
	return requestContext.getStore()?.requestId;
}

/**
 * The HTTP request whose work is running now, if any: a job or a queue's worker has none. For a rule that every way in
 * passes, deep below the handlers, and that needs the person or an answer they sent along (cash entered for a closed
 * sheet's day). The session guard puts the person on it.
 */
export function currentRequest(): FastifyRequest | undefined {
	return requestContext.getStore()?.request;
}

/** Runs `work` as the work of this request. */
export function runWithRequest<T>(request: FastifyRequest, work: () => T): T {
	return requestContext.run({ requestId: request.id, request }, work);
}

/** Runs `work` as part of a request, for jobs and tests that are not HTTP requests. */
export function runWithRequestId<T>(requestId: string, work: () => T): T {
	return requestContext.run({ requestId }, work);
}

/**
 * Carries the request id through everything a request does. `run` wraps the rest of the
 * Fastify pipeline (guards, handler, services), so a service's log line can name its request
 * without the id being passed down by hand.
 */
export function attachRequestContext(instance: Pick<FastifyInstance, 'addHook'>): void {
	instance.addHook('onRequest', (request, _reply, done) => {
		// The same id on the request's trace (when tracing is on), so a waterfall leads to its log lines.
		trace.getActiveSpan()?.setAttribute('saha_textile.request_id', request.id);
		runWithRequest(request, done);
	});
}
