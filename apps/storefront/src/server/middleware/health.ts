import { defineEventHandler, send, setResponseHeaders } from 'h3';

/**
 * `/health/live`: the copy is up and answering. It draws no page and never waits in the page queue, so a health check
 * still answers while a crowd fills the queue. Keep this file free of TypeScript-only syntax and answer with `true`,
 * for the same reasons as the locale middleware.
 */
export default defineEventHandler(async (event) => {
	if (event.method !== 'GET' && event.method !== 'HEAD') return;
	const req = event.node.req;
	const url = 'originalUrl' in req && typeof req.originalUrl === 'string' ? req.originalUrl : event.path;
	if (url.split('?')[0] !== '/health/live') return;
	setResponseHeaders(event, { 'Cache-Control': 'no-store' });
	await send(event, 'ok', 'text/plain; charset=utf-8');
	return true;
});
