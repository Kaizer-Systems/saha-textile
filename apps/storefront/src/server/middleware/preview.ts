import {
	defineEventHandler,
	getCookie,
	getRequestURL,
	send,
	sendRedirect,
	setCookie,
	setResponseHeaders,
	setResponseStatus,
} from 'h3';

import { previewAdminOrigin } from '../admin-origin';
import { serverApiUrl } from '../api-url';

/**
 * The builder's preview address, `/{locale}/__preview/{pageType}` (Page Builder step 6, FX-5).
 *
 * The builder opens it with a one-time code (`?code=`, a minute). This middleware swaps the code with the API for a
 * session, keeps the session in a cookie limited to this language's preview path (an hour; never readable by
 * scripts), and sends the browser to the same address without the code, so no pass stays in an address that
 * history, logs or the Referer header keep. Without a live session the address is a plain 404. Every preview answer
 * is kept out of search engines and caches, sends no referrer, and may be framed only by the admin (admin-origin.ts).
 *
 * Keep this file free of TypeScript-only syntax: the dev server loads middleware without compiling it.
 */
const PREVIEW_PATH = /^\/([a-z]{2,3}(?:-[a-z]{2})?)\/__preview\/[a-z_]+\/?$/;
export const PREVIEW_COOKIE = 'st_preview';

export default defineEventHandler(async (event) => {
	const req = event.node.req;
	const full = 'originalUrl' in req && typeof req.originalUrl === 'string' ? req.originalUrl : event.path;
	const [path, query] = full.split('?');
	const match = PREVIEW_PATH.exec(path);
	if (!match) return;

	setResponseHeaders(event, {
		'X-Robots-Tag': 'noindex, nofollow',
		'Cache-Control': 'no-store',
		'Referrer-Policy': 'no-referrer',
		'Content-Security-Policy': `frame-ancestors ${previewAdminOrigin() || "'none'"}`,
	});

	// The answer the built server gives a thrown 404, word for word: never framed, no script. It is sent here and not
	// thrown, because the development server does not catch what a middleware throws, and the whole server stops.
	const noSuchPreview = async () => {
		const words = 'No such preview';
		const { href } = getRequestURL(event, { xForwardedHost: true, xForwardedProto: true });
		setResponseStatus(event, 404, words);
		setResponseHeaders(event, {
			'X-Content-Type-Options': 'nosniff',
			'X-Frame-Options': 'DENY',
			'Content-Security-Policy': "script-src 'none'; frame-ancestors 'none';",
		});
		const answer = { error: true, url: href, statusCode: 404, statusMessage: words, message: words };
		await send(event, JSON.stringify(answer, null, 2), 'application/json');
		return true;
	};

	// Read from the address the visitor asked for: Vite's own middleware has turned `event.path` into `/index.html` by
	// now, without the code.
	const code = new URLSearchParams(query).get('code');
	if (code && code.length >= 32) {
		const answer = await fetch(`${serverApiUrl()}/storefront/preview/exchange`, {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ code }),
		}).catch(() => null);
		if (!answer || !answer.ok) return noSuchPreview();
		const session = await answer.json();
		setCookie(event, PREVIEW_COOKIE, session.token, {
			path: `/${match[1]}/__preview`,
			httpOnly: true,
			secure: true,
			sameSite: 'none',
			maxAge: 3600,
		});
		await sendRedirect(event, path, 302);
		return true;
	}

	return getCookie(event, PREVIEW_COOKIE) ? undefined : noSuchPreview();
});
