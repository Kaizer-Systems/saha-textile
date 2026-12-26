import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';

import { provideTanStackQuery, QueryClient } from '@tanstack/angular-query-experimental';
import { of, type Observable } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { injectAccountMoneyQuery, injectPartyOpeningsQuery, PartyOpeningsGateway } from './party-openings.gateway';

describe('opening balances gateway', () => {
	it('calls each route with its method and body', () => {
		TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
		const gateway = TestBed.inject(PartyOpeningsGateway);
		const http = TestBed.inject(HttpTestingController);
		const biz = '/admin/businesses/b%2F1';
		const body = { requestKey: 'k' } as never;
		const cases: [Observable<unknown>, string, string, unknown][] = [
			[gateway.list('b/1'), 'GET', `${biz}/openings`, null],
			[gateway.add('b/1', body), 'POST', `${biz}/openings`, body],
			[gateway.undo('b/1', 'o1', 'Wrong'), 'POST', `${biz}/openings/o1/undo`, { reason: 'Wrong' }],
			[gateway.pay('b/1', 'o1', body), 'POST', `${biz}/openings/o1/pay`, body],
			[gateway.accountMoney('b/1'), 'GET', `${biz}/account-money`, null],
			[gateway.useAccountMoney('b/1', body), 'POST', `${biz}/account-money`, body],
			[
				gateway.undoAccountMoney('b/1', 'use_1', 'Wrong'),
				'POST',
				`${biz}/account-money/use_1/undo`,
				{ reason: 'Wrong' },
			],
			[gateway.useAdvance('s1', body), 'POST', '/admin/suppliers/s1/advance-uses', body],
			[
				gateway.undoAdvanceUse('s1', 'adv_1', 'Wrong'),
				'POST',
				'/admin/suppliers/s1/advance-uses/adv_1/undo',
				{ reason: 'Wrong' },
			],
		];
		for (const [call, method, path, sent] of cases) {
			call.subscribe();
			const request = http.expectOne((each) => each.method === method && each.url.endsWith(path));
			expect(request.request.body).toEqual(sent);
			request.flush({});
		}
		http.verify();
	});

	it('reads each only for a business there is, and for those who may', async () => {
		const gateway = { list: vi.fn(() => of({ items: [] })), accountMoney: vi.fn(() => of({ unspentINR: 5 })) };
		TestBed.configureTestingModule({
			providers: [
				provideTanStackQuery(new QueryClient({ defaultOptions: { queries: { retry: false } } })),
				{ provide: PartyOpeningsGateway, useValue: gateway },
			],
		});
		const read = (id: string | null, may: boolean) =>
			TestBed.runInInjectionContext(() => [
				injectPartyOpeningsQuery(
					() => id,
					() => may,
				),
				injectAccountMoneyQuery(
					() => id,
					() => may,
				),
			]);
		read(null, true);
		read('b1', false);
		TestBed.tick();
		expect(gateway.list).not.toHaveBeenCalled();
		expect(gateway.accountMoney).not.toHaveBeenCalled();
		read('b1', true);
		TestBed.tick();
		await vi.waitFor(() => expect(gateway.list).toHaveBeenCalledWith('b1'));
		expect(gateway.accountMoney).toHaveBeenCalledWith('b1');
	});
});
