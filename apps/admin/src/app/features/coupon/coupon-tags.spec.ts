import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, Router } from '@angular/router';

import { TranslocoService } from '@jsverse/transloco';
import { QueryClient } from '@tanstack/angular-query-experimental';
import { of } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { CouponsGateway } from '@core/coupons/coupons.gateway';
import { OrdersGateway } from '@core/orders/orders.gateway';
import { NotificationService } from '@data-access/services/notification.service';
import { ProductService } from '@data-access/services/product.service';

import { CouponBuilder } from './coupon-builder';

/** A coupon for the products with chosen tags: picking the scope, its tags, and the plain words beside it. */

const h = vi.hoisted(() => ({ tags: undefined as { id: string; name: string }[] | undefined }));
vi.mock('@data-access/queries/product-tag.queries', async (original) => ({
	...(await original<object>()),
	injectProductTagOptionsQuery: () => ({ data: () => h.tags }),
}));
vi.mock('@data-access/queries/category.queries', () => ({
	injectCategoriesQuery: (params: () => unknown) => (params(), { data: () => ({ data: [] }) }),
}));
vi.mock('@core/coupons/coupons.gateway', async (original) => ({
	...(await original<object>()),
	injectCouponListQuery: (query: () => unknown) => (query(), { data: () => undefined }),
	injectWelcomeCouponQuery: () => ({ data: () => null }),
}));

function builder() {
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		providers: [
			{
				provide: ActivatedRoute,
				useValue: { snapshot: { paramMap: { get: () => null }, queryParamMap: { get: () => null } } },
			},
			{ provide: Router, useValue: { navigate: vi.fn(async () => true) } },
			{ provide: CouponsGateway, useValue: { get: vi.fn(), save: vi.fn(), tryIt: vi.fn() } },
			{ provide: OrdersGateway, useValue: {} },
			{ provide: ProductService, useValue: { getCatalogProducts: () => of({ items: [] }) } },
			{ provide: NotificationService, useValue: { showSuccess: vi.fn(), showError: vi.fn() } },
			{
				provide: TranslocoService,
				useValue: {
					translate: (key: string, params?: object) =>
						params ? `${key}(${Object.values(params).join('|')})` : key,
				},
			},
			{ provide: QueryClient, useValue: { invalidateQueries: vi.fn(async () => undefined) } },
		],
	});
	TestBed.overrideComponent(CouponBuilder, { set: { imports: [], template: '' } });
	return TestBed.createComponent(CouponBuilder).componentInstance;
}

beforeEach(() => {
	h.tags = [{ id: 'ptag_puja', name: 'Puja 2027' }];
});

describe('a coupon for tagged products', () => {
	it('starts with no tag, takes the ones picked, and lets them go with the scope', () => {
		const c = builder();
		expect(c.scopeTags()).toEqual([]);
		c.setScope('tags');
		expect(c.draft().scope).toEqual({ kind: 'tags', tagIds: [] });
		c.setScopeTags(['ptag_puja', 'ptag_new']);
		expect([c.scopeTags(), c.scopeIds()]).toEqual([['ptag_puja', 'ptag_new'], []]);
		c.setScope('wholeOrder');
		expect(c.scopeTags()).toEqual([]);
	});

	it('says in words which tags it is for: by name once the tags are read, by id before', () => {
		const said = () => {
			const c = builder();
			c.setScope('tags');
			c.setScopeTags(['ptag_puja']);
			return c.words()[1];
		};
		expect(said()).toBe('cpn_words_tags(Puja 2027)cpn_words_not_sale');
		h.tags = undefined;
		expect(said()).toBe('cpn_words_tags(ptag_puja)cpn_words_not_sale');
	});
});
