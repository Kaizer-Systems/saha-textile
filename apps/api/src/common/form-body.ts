import type { FastifyInstance } from 'fastify';

/**
 * Reads form-encoded bodies (`application/x-www-form-urlencoded`) as plain fields. A mail app's one-click Unsubscribe
 * (RFC 8058) posts `List-Unsubscribe=One-Click` that way; without a reader the request would be refused before reaching
 * its route. Any other route still validates its body with zod, so a form body there is refused as before, now as a
 * validation failure.
 */
export function acceptFormBodies(instance: Pick<FastifyInstance, 'addContentTypeParser'>): void {
	instance.addContentTypeParser(
		'application/x-www-form-urlencoded',
		{ parseAs: 'string' },
		(_request, body, done) => {
			done(null, Object.fromEntries(new URLSearchParams(String(body))));
		},
	);
}
