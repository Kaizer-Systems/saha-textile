// The popup's own words are marked for $localize, which the app loads in main.ts.
import '@angular/localize/init';
import {
	HTTP_INTERCEPTORS,
	HttpClient,
	type HttpErrorResponse,
	provideHttpClient,
	withInterceptorsFromDi,
} from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import type { ClassProvider } from '@angular/core';
import { TestBed } from '@angular/core/testing';

import { TranslocoService, TranslocoTestingModule } from '@jsverse/transloco';
import { NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { CASH_SHEET_REASON_HEADER } from '@saha-textile/contracts/values';
import { firstValueFrom } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { refused, speak } from '@core/accounts/cash-short.testing';
import { setDateLanguage } from '@core/i18n/date-language';
import { apiIssues } from '@core/purchasing/purchasing-format';
import { ErrorService } from '@data-access/services/error.service';
import { LoggingService } from '@data-access/services/logging.service';
import { NotificationService } from '@data-access/services/notification.service';

import { CashSheetReasonInterceptor } from './cash-sheet-reason.interceptor';
import { GlobalErrorHandlerInterceptor } from './global-error-handler.interceptor';
import { LoaderInterceptor } from './loader.interceptor';
import { appConfig } from '../../app.config';

import type { ReasonAsk } from '@features/purchasing/shared/reason-popup';

/** Cash of a day whose sheet is closed, that doesn't fit it: a manager goes on with a reason (developer, 26 Dec 2026). */

const REASON = 'বিলটা ড্রয়ারে ছিল';
/** ₹500 paid out of a box whose sheet closed ₹300 short leaves it ₹200 over. */
const shut = (values: Record<string, string | number> = {}) =>
	refused('cash_sheet_shut', {
		day: '2026-12-20',
		way: 'out',
		amountINR: 500,
		beforeINR: -300,
		afterINR: 200,
		...values,
	}).error;
const showError = vi.fn();
/** What the manager writes in the popup; null closes it. */
let written: string | null;
let asked: ReasonAsk[];

/** Sends a payment; answers with what the page is given, a refusal included. */
function pay(): Promise<unknown> {
	return firstValueFrom(TestBed.inject(HttpClient).post('/payments', { amountINR: 500 })).catch(
		(error: HttpErrorResponse) => error,
	);
}
/** The next request on its way to the API, once it is sent. */
const sent = () => vi.waitFor(() => TestBed.inject(HttpTestingController).expectOne('/payments'));

describe('cash that does not fit a closed sheet', () => {
	beforeEach(() => {
		showError.mockReset();
		written = REASON;
		asked = [];
		vi.spyOn(console, 'error').mockImplementation(() => undefined);
		const open = vi.fn(() => {
			let done: (answer: unknown) => void;
			let closed: (why: unknown) => void;
			const result = new Promise((resolve, reject) => {
				done = resolve;
				closed = reject;
			});
			const start = async (ask: ReasonAsk) => {
				asked.push(ask);
				if (written === null) closed('closed');
				else done(await ask.act(written));
			};
			return { componentInstance: { start }, result };
		});
		TestBed.configureTestingModule({
			imports: [TranslocoTestingModule.forRoot({ langs: { en: {} }, translocoConfig: { defaultLang: 'en' } })],
			providers: [
				provideHttpClient(withInterceptorsFromDi()),
				provideHttpClientTesting(),
				{ provide: HTTP_INTERCEPTORS, useClass: GlobalErrorHandlerInterceptor, multi: true },
				{ provide: HTTP_INTERCEPTORS, useClass: CashSheetReasonInterceptor, multi: true },
				{ provide: NgbModal, useValue: { open } },
				{
					provide: ErrorService,
					useValue: { getClientErrorMessage: (e: unknown) => apiIssues(e)[0]?.code ?? 'no reason' },
				},
				{ provide: LoggingService, useValue: { logError: vi.fn() } },
				{ provide: NotificationService, useValue: { showError } },
			],
		});
	});
	afterEach(() => {
		TestBed.inject(HttpTestingController).verify();
		setDateLanguage('en');
	});

	it('goes on with the reason, in the same request, and the page never learns that it was refused', async () => {
		const answer = pay();
		const first = await sent();
		expect(first.request.headers.has(CASH_SHEET_REASON_HEADER)).toBe(false);
		first.flush(shut(), { status: 409, statusText: 'Conflict' });
		const again = await sent();
		expect(decodeURIComponent(String(again.request.headers.get(CASH_SHEET_REASON_HEADER)))).toBe(REASON);
		expect(again.request.body).toEqual({ amountINR: 500 });
		again.flush({ id: 'v1' });
		expect(await answer).toEqual({ id: 'v1' });
		expect(showError).not.toHaveBeenCalled();
	});

	it('gives the page its refusal when the window is closed', async () => {
		written = null;
		const answer = pay();
		(await sent()).flush(shut(), { status: 409, statusText: 'Conflict' });
		expect(apiIssues(await answer)[0]?.code).toBe('cash_sheet_shut');
		expect(showError.mock.calls).toEqual([['cash_sheet_shut']]);
	});

	it('asks once: a request refused again with its reason goes to the page', async () => {
		const answer = pay();
		(await sent()).flush(shut(), { status: 409, statusText: 'Conflict' });
		(await sent()).flush(shut({ beforeINR: -100 }), { status: 409, statusText: 'Conflict' });
		expect(apiIssues(await answer)[0]?.code).toBe('cash_sheet_shut');
		expect(asked).toHaveLength(1);
	});

	it('leaves every other refusal as it is, one for staff included', async () => {
		for (const code of ['cash_sheet_shut_ask', 'cash_box_below_zero']) {
			const answer = pay();
			(await sent()).flush(refused(code).error, { status: 409, statusText: 'Conflict' });
			expect(apiIssues(await answer)[0]?.code).toBe(code);
		}
		expect(asked).toEqual([]);
	});

	it.each([
		[
			'a payment that turns short into over',
			{},
			'The cash sheet of 20 Dec 2026 closed ₹300 short. With this payment of ₹500 it would be ₹200 over. The counted cash stays as it is, and what is left stays open until someone settles it.',
			'20 ডিসেঃ 2026-এর ক্যাশ শিট ₹300 কম নিয়ে বন্ধ হয়েছে। এই ₹500 পেমেন্ট ধরলে ₹200 বেশি হবে। গোনা ক্যাশ যেমন ছিল তেমনই থাকবে, আর যা বাকি থাকবে তা কেউ না মেটানো পর্যন্ত খোলা থাকবে।',
			'Kept with the payment and shown on the cash sheet.',
		],
		[
			'money received that turns over into short',
			{ way: 'in', beforeINR: 100, afterINR: -400 },
			'The cash sheet of 20 Dec 2026 closed ₹100 over. With this ₹500 received it would be ₹400 short. The counted cash stays as it is, and what is left stays open until someone settles it.',
			'20 ডিসেঃ 2026-এর ক্যাশ শিট ₹100 বেশি নিয়ে বন্ধ হয়েছে। এই ₹500 জমা ধরলে ₹400 কম হবে। গোনা ক্যাশ যেমন ছিল তেমনই থাকবে, আর যা বাকি থাকবে তা কেউ না মেটানো পর্যন্ত খোলা থাকবে।',
			'Kept with the receipt and shown on the cash sheet.',
		],
		[
			'a payment of a day that was even',
			{ beforeINR: 0, afterINR: 500 },
			'The cash sheet of 20 Dec 2026 closed with nothing short or over. With this payment of ₹500 it would be ₹500 over. The counted cash stays as it is, and what is left stays open until someone settles it.',
			'20 ডিসেঃ 2026-এর ক্যাশ শিট কোনো কম-বেশি ছাড়াই বন্ধ হয়েছে। এই ₹500 পেমেন্ট ধরলে ₹500 বেশি হবে। গোনা ক্যাশ যেমন ছিল তেমনই থাকবে, আর যা বাকি থাকবে তা কেউ না মেটানো পর্যন্ত খোলা থাকবে।',
			'Kept with the payment and shown on the cash sheet.',
		],
	])('says what the entry does to the closed sheet: %s', async (_case, values, en, bn, help) => {
		written = null;
		const said: string[] = [];
		for (const lang of ['en', 'bn'] as const) {
			const words = speak(lang);
			const answer = pay();
			(await sent()).flush(shut(values), { status: 409, statusText: 'Conflict' });
			await answer;
			const ask = asked.at(-1) as ReasonAsk;
			expect(words[ask.title] && words[ask.confirm] && words[ask.label]).toBeTruthy();
			said.push(TestBed.inject(TranslocoService).translate(ask.body as string, ask.params));
			if (lang === 'en') expect(words[ask.help as string]).toBe(help);
		}
		expect(said).toEqual([en, bn]);
	});

	it('stands below the notices, which would show the refusal first, and above the page’s cover', () => {
		const order = appConfig.providers.flatMap((one) =>
			'provide' in one && one.provide === HTTP_INTERCEPTORS ? [(one as ClassProvider).useClass] : [],
		);
		const at = order.indexOf(CashSheetReasonInterceptor);
		expect(order.slice(at - 1, at + 2)).toEqual([
			GlobalErrorHandlerInterceptor,
			CashSheetReasonInterceptor,
			LoaderInterceptor,
		]);
	});
});
