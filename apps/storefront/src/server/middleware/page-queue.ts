import { defineEventHandler, send, setResponseHeaders } from 'h3';

import { isPageRequest, logTurnedAway, pageQueue } from '../page-queue';

/**
 * Holds page draws to this copy's limit (`../page-queue.ts`): a page request past the limit waits its turn in a short
 * queue, and past the queue it is answered 503 with `Retry-After` and `no-store`. Health checks and file answers
 * never wait. Its turn ends when its answer is finished or its visitor leaves, whichever comes first; a visitor who
 * left while waiting gives up the place and no page is drawn for them.
 *
 * Named to run after the locale middleware, so a redirect never takes a turn. Keep this file free of
 * TypeScript-only syntax and answer with `true`, for the same reasons as the locale middleware.
 */
export default defineEventHandler(async (event) => {
	const queue = pageQueue();
	if (!queue) return;
	const req = event.node.req;
	const url = 'originalUrl' in req && typeof req.originalUrl === 'string' ? req.originalUrl : event.path;
	if (!isPageRequest(url)) return;

	const ticket = queue.enter();
	event.node.res.once('close', () => ticket.leave());
	const turn = await ticket.turn;
	if (turn === 'draw') return;
	if (turn === 'gone') return true;

	logTurnedAway(queue);
	setResponseHeaders(event, { 'Retry-After': String(queue.settings.retryAfterS), 'Cache-Control': 'no-store' });
	event.node.res.statusCode = 503;
	await send(event, 'The shop is busy. Please try again in a few seconds.', 'text/plain; charset=utf-8');
	return true;
});
