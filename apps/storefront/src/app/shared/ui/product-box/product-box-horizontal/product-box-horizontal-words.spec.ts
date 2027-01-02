import { CurrencyPipe } from '@angular/common';
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { of } from 'rxjs';
import { describe, expect, it } from 'vitest';

import { CartFacade } from '@core/state/cart/cart.facade';
import { CompareStore } from '@core/state/compare/compare.store';
import { SettingStore } from '@core/state/setting.store';
import { WishlistStore } from '@core/state/wishlist/wishlist.store';

import bn from '../../../../../../public/assets/i18n/bn.json';
import en from '../../../../../../public/assets/i18n/en.json';

import { ProductBoxHorizontal } from './product-box-horizontal';

/** The word beside the stars of a card, in the shop's own words of that language; null when the card says none. */
const stockWord = (lang: 'en' | 'bn', stock_status: string): string | null => {
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		imports: [
			ProductBoxHorizontal,
			TranslocoTestingModule.forRoot({
				langs: { en, bn },
				translocoConfig: { availableLangs: ['en', 'bn'], defaultLang: lang },
				preloadLangs: true,
			}),
		],
		providers: [
			provideRouter([]),
			CurrencyPipe,
			{ provide: SettingStore, useValue: { selectedCurrency: () => null } },
			{ provide: CartFacade, useValue: { cartItems$: of([]) } },
			{ provide: WishlistStore, useValue: { saved: signal(new Set()) } },
			{ provide: CompareStore, useValue: { chosen: signal(new Set()) } },
		],
	});
	const fixture = TestBed.createComponent(ProductBoxHorizontal);
	fixture.componentRef.setInput('product', {
		id: 1,
		slug: 'silk',
		name: 'Silk',
		type: 'simple',
		price: 900,
		sale_price: 900,
		quantity: 3,
		rating_count: 4,
		stock_status,
	});
	fixture.detectChanges();
	const word = (fixture.nativeElement as HTMLElement).querySelector('.product-rating .theme-color');
	return word ? word.textContent.trim() : null;
};

describe('ProductBoxHorizontal in both languages', () => {
	it('says In Stock in the reader’s language, and nothing when it is sold out', () => {
		expect(stockWord('en', 'in_stock')).toBe('In Stock');
		expect(stockWord('bn', 'in_stock')).toBe('স্টকে আছে');
		expect(stockWord('bn', 'out_of_stock')).toBeNull();
	});
});
