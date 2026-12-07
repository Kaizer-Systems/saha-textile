import { defineEventHandler, send, setResponseHeaders } from 'h3';

import { serverApiUrl } from '../api-url';

/** `/gift-cards/card/<card's own link>.png` or `.pdf`: the link is the card's id and its 32-character signature. */
const CARD_FILE = /^\/gift-cards\/card\/([A-Za-z0-9_-]{1,80}\.[A-Za-z0-9_-]{32})\.(png|pdf)$/;

/**
 * A sent gift card's picture and printable card, at the shop's own addresses the gift card email links to (brief
 * § the image pipeline). They carry the card's code, so the API makes them behind the card's signed link and they are
 * answered private, never cached and kept out of search. Middleware for the same reasons as `seo-files` (Analog puts
 * every route under `/api`), named to run before the locale middleware: no TypeScript-only syntax, and answer `true`.
 */
export default defineEventHandler(async (event) => {
	if (event.method !== 'GET' && event.method !== 'HEAD') return;
	const req = event.node.req;
	const url = 'originalUrl' in req && typeof req.originalUrl === 'string' ? req.originalUrl : event.path;
	const match = CARD_FILE.exec(url.split('?')[0]);
	if (!match) return;
	const link = match[1];
	const kind = match[2];

	setResponseHeaders(event, { 'Cache-Control': 'private, no-store', 'X-Robots-Tag': 'noindex, nofollow' });
	let response = null;
	try {
		response = await fetch(`${serverApiUrl()}/gift-cards/card/${link}.${kind}`, {
			signal: AbortSignal.timeout(15000),
		});
	} catch {
		response = null;
	}
	if (!response || !response.ok) {
		event.node.res.statusCode = response && response.status < 500 ? 404 : 503;
		await send(event, 'This gift card is not available.', 'text/plain; charset=utf-8');
		return true;
	}
	await send(event, Buffer.from(await response.arrayBuffer()), kind === 'pdf' ? 'application/pdf' : 'image/png');
	return true;
});
