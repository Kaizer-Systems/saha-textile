import { TestBed } from '@angular/core/testing';

import { of } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { CouponsGateway, injectSwitchedOnCouponsQuery } from './coupons.gateway';

vi.mock('@tanstack/angular-query-experimental', async (original) => ({
	...(await original<object>()),
	injectQuery: (options: () => unknown) => options(),
}));

describe('the coupons one can combine with', () => {
	it('are every switched-on coupon, however many pages they take', async () => {
		const list = vi.fn(({ page }: { page: number }) => of({ items: [{ id: `cpn_${page}` }], total: 2 }));
		TestBed.configureTestingModule({ providers: [{ provide: CouponsGateway, useValue: { list } }] });
		const query = TestBed.runInInjectionContext(() => injectSwitchedOnCouponsQuery()) as unknown as {
			queryFn: () => Promise<unknown>;
		};
		expect(await query.queryFn()).toEqual([{ id: 'cpn_1' }, { id: 'cpn_2' }]);
		expect(list.mock.calls).toEqual([
			[{ filter: 'on', page: 1, pageSize: 100 }],
			[{ filter: 'on', page: 2, pageSize: 100 }],
		]);
	});
});
