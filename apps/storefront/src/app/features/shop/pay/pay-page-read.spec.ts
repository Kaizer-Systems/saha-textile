import { HttpErrorResponse } from '@angular/common/http';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, convertToParamMap } from '@angular/router';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { defer, type Observable, of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { CheckoutGateway } from '@core/checkout/checkout.gateway';
import { QUERY_CLIENT } from '@core/query/query-client';

import { PayPage } from './pay-page';
import bn from '../../../../../public/assets/i18n/bn.json';
import en from '../../../../../public/assets/i18n/en.json';

/** Reading the link with the shop's own query client: what is tried again, and when the page says the link doesn't exist. */

const answered = (status: number, code: string) =>
	new HttpErrorResponse({ status, error: { error: { code, message: 'x', issues: [] } } });
const LOST = new HttpErrorResponse({ status: 0 });
const PAID = { state: 'paid', orderNumber: 'ST-2701-100001' };

function open(answers: (HttpErrorResponse | object)[], lang: 'en' | 'bn' = 'en') {
	const inTurn = (rest: (HttpErrorResponse | object)[]) =>
		vi.fn((): Observable<unknown> =>
			defer(() => {
				const next = rest.length > 1 ? rest.shift() : rest[0];
				return next instanceof HttpErrorResponse ? throwError(() => next) : of(next);
			}),
		);
	const payPage = inTurn([...answers]);
	const payPageWallet = inTurn(answers.map((a) => (a instanceof HttpErrorResponse ? a : { wallet: null })));
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		imports: [
			PayPage,
			TranslocoTestingModule.forRoot({
				langs: { en, bn },
				translocoConfig: { availableLangs: ['en', 'bn'], defaultLang: lang },
				preloadLangs: true,
			}),
		],
		providers: [
			provideTanStackQuery(QUERY_CLIENT),
			{ provide: ActivatedRoute, useValue: { paramMap: of(convertToParamMap({ token: 'tok-1' })) } },
			{ provide: CheckoutGateway, useValue: { payPage, payPageWallet } },
			{ provide: NgbModal, useValue: {} },
		],
	});
	// The shop's rule for what is tried again, without its pauses of one, two and four seconds.
	const client = TestBed.inject(QUERY_CLIENT);
	const { queries } = client.getDefaultOptions();
	client.setDefaultOptions({ queries: { ...queries, retryDelay: 0 } });
	const fixture = TestBed.createComponent(PayPage);
	fixture.detectChanges();
	const settled = () =>
		vi.waitFor(() => {
			fixture.detectChanges();
			expect([fixture.componentInstance.view.isPending(), client.isFetching()]).toEqual([false, 0]);
		});
	const words = () => (fixture.nativeElement as HTMLElement).textContent?.trim();
	return { payPage, payPageWallet, settled, words };
}

describe('PayPage: reading the link', () => {
	it.each([
		['en', 'This payment link doesn’t exist. Please check the link, or ask us for a new one.'],
		['bn', 'এই পেমেন্ট লিংকটি নেই। লিংকটা দেখে নিন, বা আমাদের কাছে নতুন লিংক চান।'],
	] as const)('says a link doesn’t exist when the API answers so, asked once: %s', async (lang, said) => {
		const { payPage, settled, words } = open([answered(404, 'not_found')], lang);
		await settled();
		expect(words()).toBe(said);
		expect(payPage).toHaveBeenCalledOnce();
	});

	it.each([
		['a lost connection', LOST],
		['a fault on our side', answered(500, 'internal')],
		['a time-out on the way', new HttpErrorResponse({ status: 504, error: '<html></html>' })],
	])('tries again by itself after %s, the wallet step too, and shows the page', async (_what, failure) => {
		const { payPage, payPageWallet, settled, words } = open([failure, failure, failure, PAID]);
		await settled();
		expect(words()).toContain('ST-2701-100001');
		expect([payPage.mock.calls.length, payPageWallet.mock.calls.length]).toEqual([4, 4]);
	});

	it.each([
		['a lost connection', LOST, 4],
		['a fault on our side', answered(500, 'internal'), 4],
		['too many tries from this network', answered(429, 'rate_limited'), 1],
		['a page of another server', new HttpErrorResponse({ status: 404, error: '<html></html>' }), 1],
	])(
		'says to try again, and blames nothing on the link, when it could not be read: %s',
		async (_what, failure, tries) => {
			const { payPage, settled, words } = open([failure]);
			await settled();
			expect(words()).toBe('Something went wrong. Please try again.');
			expect(payPage).toHaveBeenCalledTimes(tries);
		},
	);

	it('says it in Bengali too', async () => {
		const { settled, words } = open([answered(429, 'rate_limited')], 'bn');
		await settled();
		expect(words()).toBe('কিছু একটা সমস্যা হয়েছে। অনুগ্রহ করে আবার চেষ্টা করুন।');
	});

	it('says nothing while the link is still being tried', () => {
		const { words } = open([LOST]);
		expect(words()).toBe('');
	});
});
