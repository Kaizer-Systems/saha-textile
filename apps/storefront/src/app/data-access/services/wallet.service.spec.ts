import { HttpClient } from '@angular/common/http';
import { TestBed } from '@angular/core/testing';

import { firstValueFrom, of } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { WalletService } from './wallet.service';

const setup = () => {
	const http = { get: vi.fn((_url: string, _options?: unknown) => of({ balanceINR: 9080 })) };
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({ providers: [{ provide: HttpClient, useValue: http }] });
	return { service: TestBed.inject(WalletService), http };
};

describe('WalletService.view (wallet brief W7)', () => {
	it("asks the API for the signed-in shopper's own wallet, one page at a time", async () => {
		const { service, http } = setup();
		expect(await firstValueFrom(service.view(2, 10))).toEqual({ balanceINR: 9080 });
		expect(http.get.mock.lastCall?.[0]).toMatch(/\/storefront\/wallet$/);
		expect(http.get.mock.lastCall?.[1]).toEqual({ params: { page: 2, pageSize: 10 } });
	});
});

vi.mock('@tanstack/angular-query-experimental', async (original) => ({
	...(await original<object>()),
	injectQuery: (build: () => unknown) => build,
}));

describe('injectWalletTransactionsQuery', () => {
	it("asks for the filter's page and page size", async () => {
		const { injectWalletTransactionsQuery } = await import('@data-access/queries/wallet.queries');
		const view = vi.fn((_page: number, _pageSize: number) => of({ total: 0 }));
		TestBed.resetTestingModule();
		TestBed.configureTestingModule({ providers: [{ provide: WalletService, useValue: { view } }] });
		const options = (
			TestBed.runInInjectionContext(() =>
				injectWalletTransactionsQuery(() => ({ page: 3, paginate: 5 })),
			) as unknown as () => {
				queryKey: unknown[];
				queryFn: () => Promise<unknown>;
			}
		)();
		expect(options.queryKey).toEqual(['wallet-transactions', { page: 3, paginate: 5 }]);
		await expect(options.queryFn()).resolves.toEqual({ total: 0 });
		expect(view).toHaveBeenCalledWith(3, 5);
	});
});
