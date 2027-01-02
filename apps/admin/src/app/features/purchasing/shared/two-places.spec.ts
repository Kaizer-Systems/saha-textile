import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { firstValueFrom } from 'rxjs';
import { afterEach, describe, expect, it } from 'vitest';

import { speak } from '@core/accounts/cash-short.testing';
import { runtimeConfig } from '@core/config/runtime-config';
import { setDateLanguage } from '@core/i18n/date-language';
import { NO_PAGE_COVER } from '@core/interceptors/loader.interceptor';
import { QUIET_ERRORS } from '@core/interceptors/request-flags';
import { PurchasingGateway } from '@core/purchasing/purchasing.gateway';

import { TwoPlaces } from './two-places';

import type { PurchaseTwoPlaces } from '@saha-textile/contracts';

/** The two small lines of a supplier's bill (developer, 26 Dec 2026), in the words of the approved picture. */

const LATE: PurchaseTwoPlaces = {
	booksOn: '2026-04-29',
	booksOpen: true,
	creditIn: '2026-05',
	filedMonth: '2026-04',
};

function lines(places: PurchaseTwoPlaces, lang: 'en' | 'bn' = 'en'): string[] {
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({ imports: [TwoPlaces, TranslocoTestingModule.forRoot({ langs: {} })] });
	speak(lang);
	const fixture = TestBed.createComponent(TwoPlaces);
	fixture.componentRef.setInput('places', places);
	fixture.detectChanges();
	return [...(fixture.nativeElement as HTMLElement).querySelectorAll('p')].map((p) => p.textContent?.trim() ?? '');
}

afterEach(() => setDateLanguage('en'));

describe('where a supplier’s bill goes', () => {
	it('says the day in the books and the return of the credit, and why it is a later one', () => {
		expect(lines(LATE)).toEqual([
			"Books: 29 Apr 2026, the day the goods came (April 2026's accounts are open).",
			"GST credit: May 2026's GSTR-3B, because April 2026's GSTR-3B is already filed.",
		]);
		expect(lines({ ...LATE, creditIn: '2026-04', filedMonth: null })[1]).toBe("GST credit: April 2026's GSTR-3B.");
	});

	it('says it in Bengali', () => {
		expect(lines(LATE, 'bn')).toEqual([
			'খাতায়: 29 এপ্রিল 2026, মাল যেদিন এসেছে (এপ্রিল 2026-এর খাতা খোলা আছে)।',
			'GST ক্রেডিট: মে 2026-এর GSTR-3B, কারণ এপ্রিল 2026-এর GSTR-3B আগেই ফাইল হয়ে গেছে।',
		]);
		expect(lines({ ...LATE, creditIn: '2026-04', filedMonth: null }, 'bn')[1]).toBe(
			'GST ক্রেডিট: এপ্রিল 2026-এর GSTR-3B।',
		);
	});

	it('doesn’t call a month open that was shut since', () => {
		expect(lines({ ...LATE, booksOpen: false })[0]).toBe('Books: 29 Apr 2026, the day the goods came.');
		expect(lines({ ...LATE, booksOpen: false }, 'bn')[0]).toBe('খাতায়: 29 এপ্রিল 2026, মাল যেদিন এসেছে।');
	});

	it('leaves out the line that has nothing to say', () => {
		expect(lines({ ...LATE, booksOn: null, booksOpen: false })).toHaveLength(1);
		expect(lines({ ...LATE, creditIn: null, filedMonth: null })).toHaveLength(1);
	});

	it('is asked of the API without covering the form, and in silence when it fails', async () => {
		TestBed.resetTestingModule();
		TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
		const http = TestBed.inject(HttpTestingController);
		const answer = firstValueFrom(
			TestBed.inject(PurchasingGateway).twoPlaces({ billDate: '2026-04-28', goodsReceivedOn: '2026-04-29' }),
		);
		const call = http.expectOne(
			`${runtimeConfig.apiUrl}/admin/purchases/entries/two-places?billDate=2026-04-28&goodsReceivedOn=2026-04-29`,
		);
		expect([call.request.context.get(NO_PAGE_COVER), call.request.context.get(QUIET_ERRORS)]).toEqual([true, true]);
		call.flush(LATE);
		expect(await answer).toEqual(LATE);
	});
});
