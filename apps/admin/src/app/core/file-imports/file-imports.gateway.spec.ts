import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';

import { provideTanStackQuery, QueryClient } from '@tanstack/angular-query-experimental';
import { firstValueFrom, type Observable } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { NO_PAGE_COVER } from '@core/interceptors/loader.interceptor';
import { QUIET_ERRORS } from '@core/interceptors/request-flags';

import { FILE_IMPORT_KEYS, FileImportsGateway, injectImportsToTellQuery } from './file-imports.gateway';
import { madeImport } from './made-import.testing';

/** A file that is brought in, asked of the API. */
describe('the gateway of files that are brought in', () => {
	beforeEach(() => {
		TestBed.configureTestingModule({
			providers: [
				provideHttpClient(),
				provideHttpClientTesting(),
				provideTanStackQuery(new QueryClient({ defaultOptions: { queries: { retry: false } } })),
			],
		});
	});

	it('calls each route, keeps every refusal for the page, and covers the page for a press only', async () => {
		const gateway = TestBed.inject(FileImportsGateway);
		const http = TestBed.inject(HttpTestingController);
		const one = '/admin/file-imports/imp%2F1';
		const cases: [Observable<unknown>, string, string, unknown, boolean][] = [
			[gateway.toTell(), 'GET', '/admin/file-imports', null, true],
			[gateway.view('imp/1'), 'GET', one, null, true],
			[gateway.rows('imp/1', 3, 'open'), 'GET', `${one}/rows`, null, true],
			[gateway.parts('imp/1', [1, 2]), 'POST', `${one}/parts`, { numbers: [1, 2] }, true],
			[gateway.fileFinished('imp/1'), 'POST', `${one}/file-finished`, {}, true],
			[gateway.pickColumns('imp/1', { amount: 2 }), 'POST', `${one}/columns`, { columns: { amount: 2 } }, false],
			[
				gateway.answer('imp/1', 7, { says: { amountINR: 96 }, expectedUpdatedAt: null }),
				'POST',
				`${one}/rows/7/answer`,
				{ says: { amountINR: 96 }, expectedUpdatedAt: null },
				false,
			],
			[gateway.bringIn('imp/1', 4), 'POST', `${one}/bring-in`, { choices: 4 }, false],
			[gateway.chooseAgain('imp/1'), 'POST', `${one}/choose-again`, {}, false],
			[gateway.giveUp('imp/1'), 'POST', `${one}/give-up`, {}, false],
		];
		for (const [call, method, path, body, behind] of cases) {
			const answered = firstValueFrom(call);
			const sent = http.expectOne((r) => r.url.endsWith(path) && r.method === method);
			const { request } = sent;
			expect(request.body, path).toEqual(body);
			expect([request.context.get(QUIET_ERRORS), request.context.get(NO_PAGE_COVER)], path).toEqual([
				true,
				behind,
			]);
			if (path.endsWith('/rows')) expect(request.params.toString()).toBe('page=3&show=open');
			sent.flush({});
			await answered;
		}
		http.verify();
		expect(FILE_IMPORT_KEYS.rows('imp_1')).toEqual(['file-imports', 'imp_1', 'rows']);
	});

	it('asks what the bell tells only for whoever may bring in a file', async () => {
		const http = TestBed.inject(HttpTestingController);
		const may = signal(false);
		const told = TestBed.runInInjectionContext(() => injectImportsToTellQuery(may));
		TestBed.tick();
		http.expectNone(() => true);
		may.set(true);
		TestBed.tick();
		const read = await vi.waitFor(() => http.expectOne((r) => r.url.endsWith('/admin/file-imports')));
		read.flush([madeImport()]);
		await vi.waitFor(() => expect(told.data()).toEqual([madeImport()]));
	});
});
