import { CurrencyPipe } from '@angular/common';
import { PLATFORM_ID, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { describe, expect, it } from 'vitest';

import { CompareStore } from '@core/state/compare/compare.store';
import { SettingStore } from '@core/state/setting.store';
import { Breadcrumb } from '@shared/ui/breadcrumb/breadcrumb';

import bn from '../../../../../public/assets/i18n/bn.json';
import en from '../../../../../public/assets/i18n/en.json';

import { Compare } from './compare';

const items = [
	{ slug: 'silk', name: 'Silk', stock_status: 'in_stock', saree_length_m: 5.5, blouse_piece_m: 0.8 },
	{ slug: 'shawl', name: 'Shawl', stock_status: 'out_of_stock' },
];

/** The length, blouse and availability cells of each column, in the shop's own words of that language. */
const cells = async (lang: 'en' | 'bn'): Promise<string[][]> => {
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
			provideRouter([]),
			CurrencyPipe,
			{ provide: SettingStore, useValue: { selectedCurrency: () => null } },
			{ provide: CompareStore, useValue: { items: signal(items), loadPage: () => Promise.resolve() } },
			{ provide: PLATFORM_ID, useValue: 'browser' },
		],
	});
	TestBed.overrideComponent(Breadcrumb, { set: { imports: [], template: '' } });
	const fixture = TestBed.createComponent(Compare);
	await Promise.resolve();
	fixture.detectChanges();
	const columns = (fixture.nativeElement as HTMLElement).querySelectorAll('.compare-part');
	// Every column has the same rows: price, length, blouse piece, availability, rating.
	return [...columns].map((column) =>
		[...column.querySelectorAll('.inner-detail > p')].slice(1, 4).map((cell) => cell.textContent.trim()),
	);
};

describe('Compare in both languages', () => {
	it('says lengths and availability in English', async () => {
		expect(await cells('en')).toEqual([
			['5.5 m', '0.8 m', 'In Stock'],
			['-', '-', 'Out of Stock'],
		]);
	});

	it('says them in Bengali, with English digits', async () => {
		expect(await cells('bn')).toEqual([
			['5.5 মি.', '0.8 মি.', 'স্টকে আছে'],
			['-', '-', 'স্টকে নেই'],
		]);
	});
});
