import { HTTP_INTERCEPTORS, HttpClient, provideHttpClient, withInterceptorsFromDi } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { Component, inject } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter, Router } from '@angular/router';

import { NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { OnceKey } from '@saha-textile/contracts';
import { ONCE_KEY_HEADER_NAME } from '@saha-textile/http-transport';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { runtimeConfig } from '@core/config/runtime-config';

import { OnceKeyInterceptor } from './once-key.interceptor';

@Component({ template: '' })
class PageComponent {}

const questions = `${runtimeConfig.apiUrl}/catalog/questions`;

/** The shop with two pages; one of them asks before it lets the shopper leave. */
function shop() {
	const leave = vi.fn(() => true);
	TestBed.configureTestingModule({
		providers: [
			provideRouter([
				{ path: 'contact-us', component: PageComponent, canDeactivate: [leave] },
				{ path: 'product/red-saree', component: PageComponent },
			]),
			provideHttpClient(withInterceptorsFromDi()),
			provideHttpClientTesting(),
			{ provide: HTTP_INTERCEPTORS, useClass: OnceKeyInterceptor, multi: true },
		],
	});
	return TestBed.runInInjectionContext(() => {
		const [http, api, router, popups] = [
			inject(HttpClient),
			inject(HttpTestingController),
			inject(Router),
			inject(NgbModal),
		];
		/** Sends a save and gives the key it carries, with what the API answers it. */
		const save = (body: unknown = { question: 'Is it silk?' }) => {
			http.post(questions, body).subscribe({ error: () => undefined });
			const sent = api.expectOne(questions);
			return {
				key: sent.request.headers.get(ONCE_KEY_HEADER_NAME),
				done: () => sent.flush({ status: 'pending' }),
				refused: () => sent.flush({}, { status: 400, statusText: 'Bad Request' }),
				lost: () => sent.error(new ProgressEvent('error')),
			};
		};
		return { http, api, router, popups, save, leave };
	});
}

afterEach(() => vi.useRealTimers());

describe('OnceKeyInterceptor of the shop', () => {
	it('gives every POST to our API a key, in the shape the API takes, and nothing else one', () => {
		const { save, http, api } = shop();
		expect(OnceKey.safeParse(save().key)).toMatchObject({ success: true });
		http.get(questions).subscribe();
		http.put(`${questions}/q_1`, {}).subscribe();
		http.post('https://storage.example.test/upload', {}).subscribe();
		const sent = api.match(() => true);
		expect(sent.map(({ request }) => request.headers.has(ONCE_KEY_HEADER_NAME))).toEqual([false, false, false]);
	});

	it('sends the same key again after a refusal, a lost answer and a second press, and a new one after them', () => {
		vi.useFakeTimers({ toFake: ['Date'] });
		const { save } = shop();
		const first = save({ question: '' });
		first.refused();
		const corrected = save();
		corrected.lost();
		const again = save();
		again.done();
		const pressedTwice = save();
		expect(new Set([first, corrected, again, pressedTwice].map(({ key }) => key)).size).toBe(1);
		pressedTwice.done();
		vi.setSystemTime(Date.now() + 3_000);
		expect(save().key).not.toBe(first.key);
	});

	it('takes a call without contents as the same one, and a photo as a new one once it is done', () => {
		const { save } = shop();
		const empty = save(null);
		empty.done();
		expect(save(null).key).toBe(empty.key);
		const photo = save(new FormData());
		photo.done();
		expect(save(new FormData()).key).not.toBe(photo.key);
	});

	it('begins anew on another page, and not for a page the shopper stayed on', async () => {
		const { save, router, leave } = shop();
		await router.navigateByUrl('/contact-us');
		const { key } = save();
		leave.mockReturnValueOnce(false);
		await router.navigateByUrl('/product/red-saree');
		expect(save().key).toBe(key);
		await router.navigateByUrl('/contact-us?from=footer');
		expect(save().key).toBe(key);
		await router.navigateByUrl('/product/red-saree');
		expect(save().key).not.toBe(key);
	});

	it('gives a popup a key of its own each time it is opened', async () => {
		const { save, popups } = shop();
		const page = save().key;
		const keys: (string | null)[] = [];
		while (keys.length < 2) {
			const popup = popups.open(PageComponent, { animation: false });
			keys.push(save().key);
			popup.close();
			await popup.result;
		}
		expect(new Set([page, ...keys]).size).toBe(3);
		expect(save().key).toBe(page);
	});
});
