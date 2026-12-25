import { CUSTOM_ELEMENTS_SCHEMA } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { Select2 } from 'ng-select2-component';
import { describe, expect, it, vi } from 'vitest';

import { CouponsGateway } from '@core/coupons/coupons.gateway';
import { OrdersGateway } from '@core/orders/orders.gateway';
import { NotificationService } from '@data-access/services/notification.service';
import { ProductService } from '@data-access/services/product.service';
import { TagBox } from '@features/tag/tag-box/tag-box';

import { CouponBuilder } from './coupon-builder';

import type { CouponTryResult } from '@saha-textile/contracts';

vi.mock('@data-access/queries/product-tag.queries', async (original) => ({
	...(await original<object>()),
	injectProductTagOptionsQuery: () => ({ data: () => [] }),
}));
vi.mock('@data-access/queries/category.queries', () => ({
	injectCategoriesQuery: () => ({ data: () => ({ data: [] }) }),
}));
vi.mock('@core/coupons/coupons.gateway', async (original) => ({
	...(await original<object>()),
	injectCouponListQuery: () => ({ data: () => ({ items: [] }) }),
	injectWelcomeCouponQuery: () => ({ data: () => null }),
}));

/** Try it on the coupon builder: each line shows what it comes to, as the coupon was worked on it. */
describe('a coupon tried on cloth', () => {
	it('shows the line’s own total, not the price of a metre times the tenths of a metre', () => {
		TestBed.configureTestingModule({
			imports: [
				CouponBuilder,
				TranslocoTestingModule.forRoot({
					langs: { en: {} },
					translocoConfig: { availableLangs: ['en'], defaultLang: 'en' },
					preloadLangs: true,
				}),
			],
			providers: [
				provideRouter([]),
				provideTanStackQuery(new QueryClient()),
				...[CouponsGateway, OrdersGateway, ProductService, NotificationService].map((provide) => ({
					provide,
					useValue: {},
				})),
			],
		});
		TestBed.overrideComponent(CouponBuilder, {
			remove: { imports: [Select2, TagBox] },
			add: { schemas: [CUSTOM_ELEMENTS_SCHEMA] },
		});
		const fixture = TestBed.createComponent(CouponBuilder);
		// 2.3 m at ₹200 a metre is ₹460, and 10% of it ₹46.
		const cloth = {
			lineId: 'line_1',
			title: 'Cotton cloth',
			unitPriceINR: 200,
			quantity: 23,
			lineTotalINR: 460,
			onSale: false,
			reason: 'applied',
			amountINR: 46,
			byCoupon: [],
		};
		const tried = {
			lines: [cloth],
			used: [],
			deliveryINR: 0,
			deliveryOff: null,
			totalBeforeINR: 460,
			totalAfterINR: 414,
		};
		fixture.componentInstance.tryResult.set(tried as unknown as CouponTryResult);
		fixture.detectChanges();
		const lines = [...(fixture.nativeElement as HTMLElement).querySelectorAll('li')].map((item) =>
			(item.textContent ?? '').replace(/\s+/g, ' ').trim(),
		);
		const line = lines.find((text) => text.includes('Cotton cloth'));
		expect(line).toContain('₹460');
		expect(line).toContain('−₹46');
		expect(line).not.toContain('₹4,600');
	});
});
