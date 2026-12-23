import { createHash } from 'node:crypto';

import { CallHandler, ExecutionContext, Injectable, NestInterceptor } from '@nestjs/common';
import { map, type Observable } from 'rxjs';

/** Content hash of a public JSON body. A later save changes the body, so the tag changes. */
export function catalogEtag(body: unknown): string {
	return `"${createHash('sha1').update(JSON.stringify(body)).digest('hex')}"`;
}

/**
 * Tags of bodies already hashed. A list kept in memory (the old-address lists) is the same object on every answer
 * until it is rebuilt, so its tag is worked out once, not on every request.
 */
const tags = new WeakMap<object, string>();

function tagOf(body: unknown): string {
	if (typeof body !== 'object' || body === null) return catalogEtag(body);
	const known = tags.get(body);
	if (known) return known;
	const tag = catalogEtag(body);
	tags.set(body, tag);
	return tag;
}

/**
 * Whether an `If-None-Match` header names this tag. It may list several, and a compressing proxy (Nginx's gzip)
 * weakens a strong tag to `W/"…"` on the way, so a weak tag counts as the same.
 */
export function etagMatches(header: string | undefined, etag: string): boolean {
	if (!header) return false;
	return header.split(',').some((each) => {
		const tag = each.trim();
		return tag === '*' || tag.replace(/^W\//, '') === etag;
	});
}

@Injectable()
export class CatalogEtagInterceptor implements NestInterceptor {
	intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
		return next.handle().pipe(
			map((body: unknown) => {
				const reply = context.switchToHttp().getResponse<{
					header: (name: string, value: string) => void;
					status: (code: number) => void;
				}>();
				const request = context.switchToHttp().getRequest<{ headers: Record<string, string | undefined> }>();
				const etag = tagOf(body);
				reply.header('etag', etag);
				if (etagMatches(request.headers['if-none-match'], etag)) reply.status(304);
				return body;
			}),
		);
	}
}
