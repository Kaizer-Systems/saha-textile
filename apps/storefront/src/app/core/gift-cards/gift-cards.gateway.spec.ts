import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';

import { firstValueFrom } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { runtimeConfig } from '@core/config/runtime-config';

import {
	GiftCardsGateway,
	injectGiftCardPageQuery,
	injectGiftCardStatementQuery,
	injectMyGiftCardsQuery,
} from './gift-cards.gateway';

interface Options {
	queryKey: unknown[];
	queryFn: () => Promise<unknown>;
	enabled?: boolean;
	staleTime?: number;
}

vi.mock('@tanstack/angular-query-experimental', () => ({ injectQuery: (options: () => Options) => options() }));

const setup = () => {
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
	return { gateway: TestBed.inject(GiftCardsGateway), http: TestBed.inject(HttpTestingController) };
};

const api = (path: string) => `${runtimeConfig.apiUrl}${path}`;

describe('GiftCardsGateway: the gift card calls to the API', () => {
	it('asks each route, quietly and with the session', async () => {
		const { gateway, http } = setup();
		const choice = { designId: 'gcd_1', amount: 5000 } as never;
		const calls: Array<[Promise<unknown>, string, string]> = [
			[firstValueFrom(gateway.page('bn')), 'GET', '/storefront/gift-cards/page?locale=bn'],
			[firstValueFrom(gateway.addToBag(choice)), 'POST', '/cart/current/lines'],
			[firstValueFrom(gateway.mine('en')), 'GET', '/storefront/gift-cards?locale=en'],
			[firstValueFrom(gateway.add({ code: 'K9TM-4WQ2' })), 'POST', '/storefront/gift-cards/add'],
			[
				firstValueFrom(gateway.statement('gc_1')),
				'GET',
				'/storefront/gift-cards/statement?page=1&pageSize=100&cardId=gc_1',
			],
			[firstValueFrom(gateway.statement(null, 25)), 'GET', '/storefront/gift-cards/statement?page=1&pageSize=25'],
			[firstValueFrom(gateway.link('ab.cd', 'en')), 'GET', '/storefront/gift-cards/link/ab.cd?locale=en'],
		];
		for (const [, method, path] of calls) {
			const request = http.expectOne({ method, url: api(path) });
			expect(request.request.withCredentials).toBe(true);
			if (path === '/cart/current/lines')
				expect(request.request.body).toEqual({
					productId: 'gift-card',
					variationId: 'gcd_1',
					quantity: 1,
					giftCard: choice,
				});
			request.flush({});
		}
		await Promise.all(calls.map(([done]) => done));
		const pdf = firstValueFrom(gateway.statementFile('pdf', 'gc_1'));
		http.expectOne(api('/storefront/gift-cards/statement/pdf?cardId=gc_1')).flush(new Blob(['%PDF']));
		await pdf;
		const xlsx = firstValueFrom(gateway.statementFile('xlsx', null));
		const request = http.expectOne(api('/storefront/gift-cards/statement/xlsx'));
		expect(request.request.responseType).toBe('blob');
		request.flush(new Blob(['x']));
		await xlsx;
		http.verify();
	});

	it('keys each query and reads through the gateway', async () => {
		const { http } = setup();
		const page = TestBed.runInInjectionContext(() => injectGiftCardPageQuery(() => 'en')) as unknown as Options;
		expect(page.queryKey).toEqual(['gift-cards', 'page', 'en']);
		expect(page.staleTime).toBe(60_000);
		const mine = TestBed.runInInjectionContext(() => injectMyGiftCardsQuery(() => 'bn')) as unknown as Options;
		expect(mine).toMatchObject({ queryKey: ['gift-cards', 'mine', 'bn'], enabled: true });
		const off = TestBed.runInInjectionContext(() =>
			injectMyGiftCardsQuery(
				() => 'en',
				() => false,
			),
		) as unknown as Options;
		expect(off.enabled).toBe(false);
		const statement = TestBed.runInInjectionContext(() =>
			injectGiftCardStatementQuery(() => 'gc_1'),
		) as unknown as Options;
		expect(statement).toMatchObject({ queryKey: ['gift-cards', 'statement', 'gc_1'], enabled: true });
		const closed = TestBed.runInInjectionContext(() =>
			injectGiftCardStatementQuery(
				() => null,
				() => false,
			),
		) as unknown as Options;
		expect(closed.enabled).toBe(false);

		const reads = [page.queryFn(), mine.queryFn(), statement.queryFn()];
		http.expectOne(api('/storefront/gift-cards/page?locale=en')).flush({ onSale: true });
		http.expectOne(api('/storefront/gift-cards?locale=bn')).flush({ balanceINR: 0 });
		http.expectOne(api('/storefront/gift-cards/statement?page=1&pageSize=100&cardId=gc_1')).flush({ entries: [] });
		expect(await Promise.all(reads)).toEqual([{ onSale: true }, { balanceINR: 0 }, { entries: [] }]);
		http.verify();
	});
});
