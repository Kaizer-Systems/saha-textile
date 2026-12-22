import { defineEventHandler, send, setResponseHeaders } from 'h3';

import { PAGE_QUEUE_DEFAULTS, isPageRequest, logTurnedAway, pageQueue, waitForTurn } from '../page-queue';
import { isStopping, markServedWhenDrawn } from '../readiness';

/**
 * Holds page draws to this copy's limit (`../page-queue.ts`): a page request past the limit waits its turn in a short
 * queue, and past the queue it is answered 503 with `Retry-After` and `no-store`. Health checks and file answers
 * never wait. Its turn ends when its answer is finished or its visitor leaves, whichever comes first; a visitor who
 * left while waiting gives up the place and no page is drawn for them. Once the copy is told to stop
 * (`../readiness.ts`) it takes no new page requests: they get the same 503, while the ones already in hand finish.
 *
 * Named to run after the locale middleware, so a redirect never takes a turn. Keep this file free of
 * TypeScript-only syntax and answer with `true`, for the same reasons as the locale middleware.
 */
export default defineEventHandler(async (event) => {
	const req = event.node.req;
	const url = 'originalUrl' in req && typeof req.originalUrl === 'string' ? req.originalUrl : event.path;
	if (!isPageRequest(url)) return;
	// The first page drawn makes the copy ready, seen from the middleware's side too (`../readiness.ts`).
	markServedWhenDrawn(event.node.res);
	const stopping = isStopping();
	const queue = pageQueue();
	if (!queue && !stopping) return;

	const turn = stopping || !queue ? 'busy' : await waitForTurn(queue, event.node.res);
	if (turn === 'draw') return;
	if (turn === 'gone') return true;

	if (queue && !stopping) logTurnedAway(queue);
	const retryAfterS = (queue ? queue.settings : PAGE_QUEUE_DEFAULTS).retryAfterS;
	setResponseHeaders(event, { 'Retry-After': String(retryAfterS), 'Cache-Control': 'no-store' });
	event.node.res.statusCode = 503;
	await send(event, 'The shop is busy. Please try again in a few seconds.', 'text/plain; charset=utf-8');
	return true;
});
