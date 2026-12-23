import { defineEventHandler, send, setResponseHeaders } from 'h3';

import { readiness } from '../readiness';

/**
 * The copy's health checks. Neither draws a page nor waits in the page queue, so both answer while a crowd fills it.
 *
 * - `/health/live`: the copy is up and answering.
 * - `/health/ready`: whether to send it shoppers. 200 `ready` once it has drawn its first page; 503 `starting` before
 *   that, and 503 `stopping` from the moment it is told to stop (`../readiness.ts`). Never 503 for a full queue.
 *
 * Keep this file free of TypeScript-only syntax and answer with `true`, for the same reasons as the locale middleware.
 */
export default defineEventHandler(async (event) => {
	if (event.method !== 'GET' && event.method !== 'HEAD') return;
	const req = event.node.req;
	const url = 'originalUrl' in req && typeof req.originalUrl === 'string' ? req.originalUrl : event.path;
	const path = url.split('?')[0];
	if (path !== '/health/live' && path !== '/health/ready') return;
	setResponseHeaders(event, { 'Cache-Control': 'no-store' });
	if (path === '/health/live') {
		await send(event, 'ok', 'text/plain; charset=utf-8');
		return true;
	}
	const state = readiness();
	event.node.res.statusCode = state === 'ready' ? 200 : 503;
	await send(event, state, 'text/plain; charset=utf-8');
	return true;
});
