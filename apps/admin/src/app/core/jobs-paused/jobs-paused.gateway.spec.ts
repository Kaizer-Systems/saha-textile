import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';

import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { describe, expect, it } from 'vitest';

import { runtimeConfig } from '@core/config/runtime-config';

import {
	JOBS_PAUSED_IDLE_MS,
	JOBS_PAUSED_KEY,
	JOBS_PAUSED_SHOWN_MS,
	JobsPausedGateway,
	injectJobsPausedQuery,
} from './jobs-paused.gateway';

/** The "background jobs paused" notice during a Redis move (round-7 brief part F). */

const url = `${runtimeConfig.apiUrl}/admin/jobs-paused`;
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('the jobs-paused gateway', () => {
	it('reads the notice from the admin address', () => {
		TestBed.resetTestingModule();
		TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
		const http = TestBed.inject(HttpTestingController);
		let got: unknown;
		TestBed.inject(JobsPausedGateway)
			.notice()
			.subscribe((notice) => (got = notice));
		http.expectOne((req) => req.method === 'GET' && req.urlWithParams === url).flush({
			pausedUntil: null,
			secondsLeft: 0,
		});
		expect(got).toEqual({ pausedUntil: null, secondsLeft: 0 });
		http.verify();
	});

	it('asks every 20 seconds while the jobs run and every 10 while they are paused, never retrying', async () => {
		TestBed.resetTestingModule();
		const queries = new QueryClient();
		TestBed.configureTestingModule({
			providers: [provideHttpClient(), provideHttpClientTesting(), provideTanStackQuery(queries)],
		});
		const http = TestBed.inject(HttpTestingController);
		const notice = TestBed.runInInjectionContext(() => injectJobsPausedQuery());
		TestBed.tick();
		await settle();
		http.expectOne(url).flush({ pausedUntil: '2026-12-07T10:01:00.000Z', secondsLeft: 60 });
		await settle();
		expect(notice.data()).toEqual({ pausedUntil: '2026-12-07T10:01:00.000Z', secondsLeft: 60 });
		const options = queries.getQueryCache().find({ queryKey: JOBS_PAUSED_KEY })?.options as {
			retry: unknown;
			refetchInterval: (query: { state: { data?: { secondsLeft: number } } }) => number;
		};
		expect(options.retry).toBe(false);
		expect(options.refetchInterval({ state: { data: { secondsLeft: 60 } } })).toBe(JOBS_PAUSED_SHOWN_MS);
		expect(options.refetchInterval({ state: { data: { secondsLeft: 0 } } })).toBe(JOBS_PAUSED_IDLE_MS);
		expect(options.refetchInterval({ state: {} })).toBe(JOBS_PAUSED_IDLE_MS);
		expect([JOBS_PAUSED_IDLE_MS, JOBS_PAUSED_SHOWN_MS]).toEqual([20_000, 10_000]);
		queries.clear();
		http.verify();
	});
});
