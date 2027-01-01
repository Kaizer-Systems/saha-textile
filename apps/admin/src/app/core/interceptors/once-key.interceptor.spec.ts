import {
	HttpClient,
	HttpContext,
	HTTP_INTERCEPTORS,
	provideHttpClient,
	withInterceptorsFromDi,
} from '@angular/common/http';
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
import { eachOnce, onceStep } from './once-saves';

@Component({ template: '' })
class PageComponent {}

const suppliers = `${runtimeConfig.apiUrl}/admin/suppliers`;

/** The admin with three pages; one of them asks before it lets the person leave. */
function admin() {
	const leave = vi.fn(() => true);
	TestBed.configureTestingModule({
		providers: [
			provideRouter([
				{ path: 'suppliers/new', component: PageComponent, canDeactivate: [leave] },
				{ path: 'suppliers', component: PageComponent },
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
		const save = (
			body: unknown = { name: 'Tant House' },
			{
				method = 'POST',
				url = suppliers,
				context,
			}: { method?: string; url?: string; context?: HttpContext } = {},
		) => {
			http.request(method, url, { body, ...(context ? { context } : {}) }).subscribe({ error: () => undefined });
			const sent = api.expectOne({ method, url });
			return {
				key: sent.request.headers.get(ONCE_KEY_HEADER_NAME),
				done: () => sent.flush({ id: 'sup_1' }),
				refused: () => sent.flush({}, { status: 400, statusText: 'Bad Request' }),
				lost: () => sent.error(new ProgressEvent('error')),
			};
		};
		return { http, api, router, popups, save, leave };
	});
}

afterEach(() => vi.useRealTimers());

describe('OnceKeyInterceptor', () => {
	it('gives every POST and PUT to our API a key, in the shape the API takes', () => {
		const { save } = admin();
		for (const method of ['POST', 'PUT'])
			expect(OnceKey.safeParse(save({}, { method }).key)).toMatchObject({ success: true });
	});

	it('keeps the key of a PUT until it is saved, apart from a POST to the same address', () => {
		const { save } = admin();
		const put = save({ name: 'Counter' }, { method: 'PUT' });
		put.lost();
		expect(save({ name: 'Counter' }).key).not.toBe(put.key);
		expect(save({ name: 'Counter' }, { method: 'PUT' }).key).toBe(put.key);
	});

	it('leaves a read, a change of a part, a removal and another address alone', () => {
		const { http, api } = admin();
		http.get(suppliers).subscribe();
		http.patch(`${suppliers}/sup_1`, {}).subscribe();
		http.delete(`${suppliers}/sup_1`).subscribe();
		http.post('https://storage.example.test/upload', {}).subscribe();
		const sent = api.match(() => true);
		expect(sent.map(({ request }) => request.headers.has(ONCE_KEY_HEADER_NAME))).toEqual([
			false,
			false,
			false,
			false,
		]);
	});

	it('sends the same key again after a refusal, a lost answer and a second press, and a new one after them', () => {
		vi.useFakeTimers({ toFake: ['Date'] });
		const { save } = admin();
		const first = save({ gstin: 'wrong' });
		first.refused();
		const corrected = save({ gstin: 'right' });
		corrected.lost();
		const again = save({ gstin: 'right' });
		again.done();
		const pressedTwice = save({ gstin: 'right' });
		expect(new Set([first, corrected, again, pressedTwice].map(({ key }) => key)).size).toBe(1);
		pressedTwice.done();
		vi.setSystemTime(Date.now() + 3_000);
		expect(save({ gstin: 'right' }).key).not.toBe(first.key);
	});

	it('takes a save without contents as the same one, and an upload as a new one once it is done', () => {
		const { save } = admin();
		const copy = save(null, { url: `${suppliers}/copy` });
		copy.done();
		expect(save(null, { url: `${suppliers}/copy` }).key).toBe(copy.key);
		const upload = () => save(new FormData(), { url: `${suppliers}/import` });
		const file = upload();
		expect(upload().key).toBe(file.key);
		file.done();
		expect(upload().key).not.toBe(file.key);
	});

	it('sends the one of several saves that failed again under its own key, side by side with nothing else', () => {
		const { save } = admin();
		const url = `${runtimeConfig.apiUrl}/admin/transfers`;
		const send = (stores: string[]) =>
			eachOnce(
				stores,
				(store) => store,
				(_, context) => save({ qty: 1 }, { url, context }),
			);
		const [barasat, howrah] = send(['barasat', 'howrah']);
		expect(howrah?.key).not.toBe(barasat?.key);
		barasat?.done();
		howrah?.lost();
		expect(send(['howrah'])[0]?.key).toBe(howrah?.key);
	});

	it('sends every step again under its first key when a later one failed, until the form is left', async () => {
		vi.useFakeTimers({ toFake: ['Date'] });
		const { save, router } = admin();
		const steps = () => [
			save({ name: 'Asha' }, { context: onceStep() }),
			...eachOnce(
				['home', 'shop'],
				(row) => row,
				(row, context) => save({ row }, { url: `${suppliers}/addresses`, context: onceStep(context) }),
			),
		];
		const first = steps();
		first[0]?.done();
		first[1]?.done();
		first[2]?.lost();
		vi.setSystemTime(Date.now() + 60_000);
		expect(steps().map(({ key }) => key)).toEqual(first.map(({ key }) => key));
		await router.navigateByUrl('/suppliers');
		expect(save({ name: 'Asha' }, { context: onceStep() }).key).not.toBe(first[0]?.key);
	});

	it('begins anew on another page, and not for another filter of the same one or a page the person stayed on', async () => {
		const { save, router, leave } = admin();
		await router.navigateByUrl('/suppliers/new');
		const { key } = save();
		await router.navigateByUrl('/suppliers/new?tab=bank');
		expect(save().key).toBe(key);
		leave.mockReturnValueOnce(false);
		await router.navigateByUrl('/suppliers');
		expect(save().key).toBe(key);
		await router.navigateByUrl('/suppliers');
		expect(save().key).not.toBe(key);
	});

	it('gives a popup a key of its own, and the form below keeps the one it had', async () => {
		const { save, popups } = admin();
		const page = save().key;
		const popup = popups.open(PageComponent, { animation: false });
		const inPopup = save().key;
		expect(inPopup).not.toBe(page);
		expect(save().key).toBe(inPopup);
		popup.close();
		await popup.result;
		expect(save().key).toBe(page);
	});
});
