import { HTTP_INTERCEPTORS, provideHttpClient, withInterceptorsFromDi } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';

import { firstValueFrom } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { runtimeConfig } from '@core/config/runtime-config';
import { BACKGROUND_REQUEST } from '@core/interceptors/background-request';
import { GlobalErrorHandlerInterceptor } from '@core/interceptors/global-error-handler.interceptor';
import { NotificationService } from '@data-access/services/notification.service';

import { CheckoutGateway, followHandoff } from './checkout.gateway';

const setup = () => {
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
	return { gateway: TestBed.inject(CheckoutGateway), http: TestBed.inject(HttpTestingController) };
};

const api = (path: string) => `${runtimeConfig.apiUrl}${path}`;

describe('CheckoutGateway: the shop checkout’s calls to the API', () => {
	it('asks each route with the shopper’s own data', async () => {
		const { gateway, http } = setup();
		const body = { currency: 'INR' } as never;
		const calls: Array<[Promise<unknown>, string, string]> = [
			[firstValueFrom(gateway.cart()), 'GET', '/cart/current'],
			[firstValueFrom(gateway.quote(body)), 'POST', '/storefront/checkout/quote'],
			[firstValueFrom(gateway.place(body)), 'POST', '/storefront/checkout/place'],
			[firstValueFrom(gateway.attempt('ST2611482190-1')), 'GET', '/storefront/checkout/attempts/ST2611482190-1'],
			[
				firstValueFrom(gateway.confirm('ST2611482190-1', { cancelled: false })),
				'POST',
				'/storefront/checkout/attempts/ST2611482190-1/confirm',
			],
			[firstValueFrom(gateway.saveAddress(null, body)), 'POST', '/storefront/account/address-book'],
			[firstValueFrom(gateway.saveAddress('adr 1', body)), 'PUT', '/storefront/account/address-book/adr%201'],
			[firstValueFrom(gateway.currencies()), 'GET', '/currency'],
			[firstValueFrom(gateway.payPage('t/1')), 'GET', '/storefront/pay/t%2F1'],
			[firstValueFrom(gateway.payPageWallet('t/1')), 'GET', '/storefront/pay/t%2F1/wallet'],
			[firstValueFrom(gateway.payWithWallet('t/1', body)), 'POST', '/storefront/pay/t%2F1/wallet'],
		];
		const saidByThePage: string[] = [];
		for (const [, method, path] of calls) {
			const call = http.expectOne({ method, url: api(path) });
			if (call.request.context.get(BACKGROUND_REQUEST)) saidByThePage.push(path);
			call.flush({});
		}
		// The page or the pop-up says why these were refused; a notice beside it would say the same a second time.
		expect(saidByThePage).toEqual([
			'/storefront/checkout/quote',
			'/storefront/checkout/place',
			'/storefront/account/address-book',
			'/storefront/account/address-book/adr%201',
		]);
		await Promise.all(calls.map(([done]) => done));
		http.verify();
	});

	it('leaves a refused Pay to the page: no notice says the line above Pay a second time', async () => {
		const showError = vi.fn();
		TestBed.resetTestingModule();
		TestBed.configureTestingModule({
			providers: [
				provideHttpClient(withInterceptorsFromDi()),
				provideHttpClientTesting(),
				{ provide: HTTP_INTERCEPTORS, useClass: GlobalErrorHandlerInterceptor, multi: true },
				{ provide: NotificationService, useValue: { showError } },
			],
		});
		const placed = firstValueFrom(TestBed.inject(CheckoutGateway).place({ currency: 'INR' } as never));
		const gone = { error: { code: 'bad_request', message: 'x', issues: [{ code: 'address_missing' }] } };
		TestBed.inject(HttpTestingController)
			.expectOne(api('/storefront/checkout/place'))
			.flush(gone, { status: 400, statusText: 'Bad Request' });
		// The page still gets the refusal, which it says where it belongs.
		await expect(placed).rejects.toMatchObject({ status: 400, error: gone });
		expect(showError).not.toHaveBeenCalled();
	});
});

describe('followHandoff: the browser goes to the gateway', () => {
	it('stays put when there is no gateway step (the wallet paid it all)', () => {
		const assign = vi.fn();
		const createElement = vi.fn();
		followHandoff({ kind: 'none' } as never, { location: { assign }, createElement } as never);
		expect([assign.mock.calls.length, createElement.mock.calls.length]).toEqual([0, 0]);
	});

	it('follows a plain redirect', () => {
		const assign = vi.fn();
		followHandoff({ kind: 'redirect', url: 'https://pay.example/approve' }, { location: { assign } } as never);
		expect(assign).toHaveBeenCalledWith('https://pay.example/approve');
	});

	it('posts CCAvenue’s signed form with every field hidden', () => {
		const submit = vi.spyOn(HTMLFormElement.prototype, 'submit').mockImplementation(() => undefined);
		followHandoff(
			{
				kind: 'form-post',
				url: 'https://secure.example/transaction',
				fields: { encRequest: 'abc', access_code: 'AC' },
			},
			document,
		);
		const form = document.body.querySelector('form') as HTMLFormElement;
		expect(form.method.toUpperCase()).toBe('POST');
		expect(form.action).toBe('https://secure.example/transaction');
		expect([...form.querySelectorAll('input')].map((input) => [input.type, input.name, input.value])).toEqual([
			['hidden', 'encRequest', 'abc'],
			['hidden', 'access_code', 'AC'],
		]);
		expect(submit).toHaveBeenCalledOnce();
		form.remove();
		submit.mockRestore();
	});
});
