import { HttpErrorResponse } from '@angular/common/http';

import type { QueryClient } from '@tanstack/angular-query-experimental';

/** A read that failed because the server couldn't be reached or broke, not a refusal the page or sign-in handles. */
export function serverDown(error: unknown): boolean {
	return error instanceof HttpErrorResponse && (error.status === 0 || error.status >= 500);
}

/**
 * A list whose data can't be fetched shows its empty row as if there were nothing ("No locations yet", browser check of
 * 2 Dec 2026). So one warning says the server couldn't be reached: once for each list until it loads again, and no more
 * than one every ten seconds when many fail together. Refusals (an ended sign-in, no permission, not found) stay with
 * the sign-in flow and the page. Returns the way to stop watching.
 */
export function warnOnLoadFailures(
	client: Pick<QueryClient, 'getQueryCache'>,
	warn: () => void,
	now: () => number = Date.now,
): () => void {
	const failing = new Set<string>();
	let last = Number.NEGATIVE_INFINITY;
	return client.getQueryCache().subscribe((event) => {
		if (event.type !== 'updated') return;
		const key = event.query.queryHash;
		if (event.action.type === 'success') {
			failing.delete(key);
			return;
		}
		if (event.action.type !== 'error' || !serverDown(event.action.error) || failing.has(key)) return;
		failing.add(key);
		if (now() - last < 10_000) return;
		last = now();
		warn();
	});
}
