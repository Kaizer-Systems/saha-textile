import { TestBed } from '@angular/core/testing';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { describe, expect, it } from 'vitest';

import bn from '../../../../../../../public/assets/i18n/bn.json';
import en from '../../../../../../../public/assets/i18n/en.json';

import { ProductInformation } from './product-information';

/** The box as the page shows it, one line of text for each fact, in the shop's own words of that language. */
const facts = (lang: 'en' | 'bn', product: unknown, variation: unknown = null): string[] => {
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		imports: [
			ProductInformation,
			TranslocoTestingModule.forRoot({
				langs: { en, bn },
				translocoConfig: { availableLangs: ['en', 'bn'], defaultLang: lang },
				preloadLangs: true,
			}),
		],
	});
	const fixture = TestBed.createComponent(ProductInformation);
	fixture.componentRef.setInput('product', product);
	fixture.componentRef.setInput('variation', variation);
	fixture.detectChanges();
	const rows = (fixture.nativeElement as HTMLElement).querySelectorAll('li');
	return [...rows].map((row) => row.textContent.replace(/\s+/g, ' ').trim());
};

const saree = { stock_status: 'in_stock', saree_length_m: 5.5, blouse_piece_m: 0.8, quantity: 0 };

describe('ProductInformation in both languages', () => {
	it('says the stock and the lengths in English', () => {
		expect(facts('en', saree)).toEqual(['Saree length: 5.5 m', 'Blouse piece: 0.8 m', 'Stock Status: In Stock']);
		expect(facts('en', { stock_status: 'out_of_stock', quantity: 0 })).toEqual(['Stock Status: Out of Stock']);
	});

	it('says them in Bengali, with English digits', () => {
		expect(facts('bn', saree)).toEqual([
			'শাড়ির দৈর্ঘ্য: 5.5 মি.',
			'ব্লাউজ পিস: 0.8 মি.',
			'স্টকের অবস্থা: স্টকে আছে',
		]);
	});

	it('says the chosen variation’s stock before the product’s', () => {
		expect(facts('bn', { stock_status: 'in_stock', quantity: 0 }, { stock_status: 'out_of_stock' })).toEqual([
			'স্টকের অবস্থা: স্টকে নেই',
		]);
	});
});
