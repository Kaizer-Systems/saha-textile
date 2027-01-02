import { CurrencyPipe } from '@angular/common';
import { NO_ERRORS_SCHEMA } from '@angular/core';
import { TestBed } from '@angular/core/testing';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { CarouselModule } from 'ngx-owl-carousel-o';
import { of } from 'rxjs';
import { describe, expect, it } from 'vitest';

import { CartFacade } from '@core/state/cart/cart.facade';
import { SettingStore } from '@core/state/setting.store';
import { ProductService } from '@data-access/services/product.service';

import bn from '../../../../../../public/assets/i18n/bn.json';
import en from '../../../../../../public/assets/i18n/en.json';

import { ProductDetailModal } from './product-detail-modal';

/** The lines of the pop-up's facts, in the shop's own words of that language. */
const facts = (lang: 'en' | 'bn', stock_status: string): string[] => {
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		imports: [
			TranslocoTestingModule.forRoot({
				langs: { en, bn },
				translocoConfig: { availableLangs: ['en', 'bn'], defaultLang: lang },
				preloadLangs: true,
			}),
		],
		providers: [
			CurrencyPipe,
			{ provide: SettingStore, useValue: { selectedCurrency: () => null } },
			{ provide: CartFacade, useValue: { cartItems$: of([]) } },
			{ provide: ProductService, useValue: {} },
		],
	});
	// The picture slider measures the screen, which the test page has not got; the words stand beside it.
	TestBed.overrideComponent(ProductDetailModal, {
		remove: { imports: [CarouselModule] },
		add: { schemas: [NO_ERRORS_SCHEMA] },
	});
	const fixture = TestBed.createComponent(ProductDetailModal);
	fixture.componentRef.setInput('product', { id: 7, slug: 'silk', quantity: 0, rating_count: 4, stock_status });
	fixture.detectChanges();
	const popup = fixture.componentInstance.productDetailModal()!.createEmbeddedView({} as never);
	popup.detectChanges();
	const page = document.createElement('div');
	page.append(...(popup.rootNodes as Node[]));
	return [...page.querySelectorAll('.product-info-list li')].map((row) =>
		row.textContent.replace(/\s+/g, ' ').trim(),
	);
};

describe('ProductDetailModal in both languages', () => {
	it('says the stock in the reader’s language', () => {
		expect(facts('en', 'in_stock')).toEqual(['Stock Status: In Stock']);
		expect(facts('bn', 'in_stock')).toEqual(['স্টকের অবস্থা: স্টকে আছে']);
		expect(facts('bn', 'out_of_stock')).toEqual(['স্টকের অবস্থা: স্টকে নেই']);
	});
});
