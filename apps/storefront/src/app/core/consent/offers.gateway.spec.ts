import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';

import { firstValueFrom } from 'rxjs';
import { describe, expect, it } from 'vitest';

import { runtimeConfig } from '@core/config/runtime-config';
import { BACKGROUND_REQUEST } from '@core/interceptors/background-request';

import { OffersGateway } from './offers.gateway';

const api = (path: string) => `${runtimeConfig.apiUrl}${path}`;

describe('OffersGateway: the offers calls to the API', () => {
	it('asks each route quietly, with the session, and passes the body through', async () => {
		TestBed.resetTestingModule();
		TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
		const gateway = TestBed.inject(OffersGateway);
		const http = TestBed.inject(HttpTestingController);
		const stop = { token: 'k'.repeat(12), scope: 'all' as const };
		const calls: Array<[Promise<unknown>, string, string, unknown]> = [
			[firstValueFrom(gateway.accountOffers()), 'GET', '/storefront/account/offers', null],
			[
				firstValueFrom(gateway.setAccountOffer({ channel: 'sms', on: false }, 'bn')),
				'PUT',
				'/storefront/account/offers?locale=bn',
				{ channel: 'sms', on: false },
			],
			[
				firstValueFrom(gateway.setAccountOffer({ channel: 'email', on: true })),
				'PUT',
				'/storefront/account/offers',
				{ channel: 'email', on: true },
			],
			[firstValueFrom(gateway.readLink('k1')), 'POST', '/offers/link', { token: 'k1' }],
			[firstValueFrom(gateway.stop(stop)), 'POST', '/offers/stop', stop],
			[firstValueFrom(gateway.undo({ undoToken: 'u1' })), 'POST', '/offers/undo', { undoToken: 'u1' }],
			[firstValueFrom(gateway.resume({ token: 'k1' })), 'POST', '/offers/resume', { token: 'k1' }],
			[
				firstValueFrom(gateway.subscribe({ email: 'riya@example.test' })),
				'POST',
				'/newsletter/subscribe',
				{ email: 'riya@example.test' },
			],
			[firstValueFrom(gateway.confirmNewsletter('c1')), 'POST', '/newsletter/confirm', { token: 'c1' }],
		];
		for (const [, method, path, body] of calls) {
			const request = http.expectOne({ method, url: api(path) });
			expect(request.request.withCredentials).toBe(true);
			expect(request.request.context.get(BACKGROUND_REQUEST)).toBe(true);
			expect(request.request.body).toEqual(body);
			request.flush({ ok: true });
		}
		for (const [promise] of calls) await expect(promise).resolves.toEqual({ ok: true });
		http.verify();
	});
});
