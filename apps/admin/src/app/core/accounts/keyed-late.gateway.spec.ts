import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';

import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { firstValueFrom } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { NO_PAGE_COVER } from '@core/interceptors/loader.interceptor';
import { QUIET_ERRORS } from '@core/interceptors/request-flags';

import { injectKeyedLateWaitingQuery, KeyedLateGateway } from './keyed-late.gateway';

/** Accounts › Keyed late, asked of the API. */

const setup = () => {
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		providers: [
			provideHttpClient(),
			provideHttpClientTesting(),
			provideTanStackQuery(new QueryClient({ defaultOptions: { queries: { retry: false } } })),
		],
	});
	return { gateway: TestBed.inject(KeyedLateGateway), http: TestBed.inject(HttpTestingController) };
};

describe('the gateway of Keyed late', () => {
	it('asks for the list by what is chosen, and keeps a refusal of Seen for the page to explain', async () => {
		const { gateway, http } = setup();
		const list = firstValueFrom(
			gateway.list({
				from: '2026-11-27',
				to: '2026-12-26',
				chip: 'money',
				page: 2,
				pageSize: 30,
				location: null,
			}),
		);
		const read = http.expectOne((r) => r.url.endsWith('/admin/accounts/keyed-late'));
		// No place chosen is left out, never sent as a word.
		expect(read.request.params.toString()).toBe('from=2026-11-27&to=2026-12-26&chip=money&page=2&pageSize=30');
		read.flush({ items: [], total: 0, counts: {} });
		await list;
		const seen = firstValueFrom(gateway.seen(['aud_1', 'aud_2']));
		const sent = http.expectOne((r) => r.url.endsWith('/admin/accounts/keyed-late/seen'));
		expect([sent.request.method, sent.request.body]).toEqual(['POST', { ids: ['aud_1', 'aud_2'] }]);
		expect(sent.request.context.get(QUIET_ERRORS)).toBe(true);
		sent.flush({ marked: 2 });
		expect(await seen).toEqual({ marked: 2 });
	});

	it('reads the menu’s number without covering the page, only for whoever may see the books', async () => {
		const { http } = setup();
		const may = signal(false);
		const waiting = TestBed.runInInjectionContext(() => injectKeyedLateWaitingQuery(may));
		TestBed.tick();
		http.expectNone((r) => r.url.endsWith('/waiting'));
		may.set(true);
		TestBed.tick();
		const read = await vi.waitFor(() =>
			http.expectOne((r) => r.url.endsWith('/admin/accounts/keyed-late/waiting')),
		);
		expect(read.request.context.get(NO_PAGE_COVER)).toBe(true);
		read.flush({ count: 6 });
		await vi.waitFor(() => expect(waiting.data()).toEqual({ count: 6 }));
	});
});
