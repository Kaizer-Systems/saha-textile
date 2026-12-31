import { HttpErrorResponse, type HttpHeaders } from '@angular/common/http';

import { REQUEST_LIMIT_HEADERS } from '@saha-textile/contracts/values';

export const MINUTE_MS = 60_000;

/** What an answer says under that name; not a number when it says nothing of it. */
export const told = (headers: HttpHeaders, name: string): number => Number.parseFloat(headers.get(name) ?? '');

/**
 * How long the API's "too many calls" (429) asks to wait before the same call is made again: as long as the answer says,
 * else a minute. Null for every other failure, which waiting doesn't help.
 */
export function waitAsked(error: unknown): number | null {
	if (!(error instanceof HttpErrorResponse) || error.status !== 429) return null;
	const again = told(error.headers, REQUEST_LIMIT_HEADERS.retryAfter) * 1000;
	return again >= 0 ? again : MINUTE_MS;
}

/** Done when that long has passed. */
export const waited = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
