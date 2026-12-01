import { HttpErrorResponse } from '@angular/common/http';

import { QueryClient } from '@tanstack/angular-query-experimental';
import { describe, expect, it, vi } from 'vitest';

import { serverDown, warnOnLoadFailures } from './load-failures';

/** A list that can't be fetched is said to be so once, not shown as empty without a word (browser check, 2 Dec). */
describe('warning when a page can’t be fetched', () => {
	const down = new HttpErrorResponse({ status: 0 });
	const broken = new HttpErrorResponse({ status: 503 });
	const refused = new HttpErrorResponse({ status: 403 });

	it('counts no connection and a server failure, never a refusal or anything else', () => {
		expect([down, broken, refused, new HttpErrorResponse({ status: 401 }), new Error('x')].map(serverDown)).toEqual(
			[true, true, false, false, false],
		);
	});

	it('warns once a list fails, not again until it loads, and once for many failing together', async () => {
		const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
		const warn = vi.fn();
		let clock = 0;
		const stop = warnOnLoadFailures(client, warn, () => clock);
		const read = (key: string, answer: () => Promise<unknown>) =>
			client.fetchQuery({ queryKey: [key], queryFn: answer, staleTime: 0 }).catch(() => null);
		await read('locations', () => Promise.reject(down));
		expect(warn).toHaveBeenCalledTimes(1);
		// The same list failing again says nothing more; others failing within ten seconds neither.
		await read('locations', () => Promise.reject(down));
		await read('orders', () => Promise.reject(broken));
		expect(warn).toHaveBeenCalledTimes(1);
		// A refusal is the page's own business.
		clock = 60_000;
		await read('reports', () => Promise.reject(refused));
		expect(warn).toHaveBeenCalledTimes(1);
		// Once a list loads again, a later failure is said again.
		await read('locations', () => Promise.resolve([]));
		await read('locations', () => Promise.reject(down));
		expect(warn).toHaveBeenCalledTimes(2);
		stop();
		clock = 120_000;
		await read('stock', () => Promise.reject(down));
		expect(warn).toHaveBeenCalledTimes(2);
	});
});
