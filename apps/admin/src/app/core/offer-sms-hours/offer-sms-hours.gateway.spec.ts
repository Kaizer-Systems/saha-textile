import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';

import { firstValueFrom, type Observable } from 'rxjs';
import { describe, expect, it } from 'vitest';

import { QUIET_ERRORS } from '@core/interceptors/request-flags';

import { OFFER_SMS_HOURS_KEYS, OfferSmsHoursGateway } from './offer-sms-hours.gateway';

import type { OfferSmsHoursWrite } from '@saha-textile/contracts';

const write: OfferSmsHoursWrite = {
	country: 'CO',
	from: '2027-01-01',
	to: null,
	windows: [{ days: [1], startMinute: 480, endMinute: 1140 }],
	noPublicHolidays: true,
	changes: null,
	basis: 'law',
	source: 'Ley 2300 de 2023',
	link: null,
};

describe('Offer SMS hours gateway', () => {
	it('reads the page and a country’s day, and sends typed hours, new hours and a zone', async () => {
		TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
		const gateway = TestBed.inject(OfferSmsHoursGateway);
		const http = TestBed.inject(HttpTestingController);
		const call = async (sent: Observable<unknown>, method: string, path: string, quiet: boolean, body: unknown) => {
			const answer = firstValueFrom(sent);
			const request = http.expectOne((one) => one.method === method && one.urlWithParams.endsWith(path));
			expect(request.request.context.get(QUIET_ERRORS)).toBe(quiet);
			expect(request.request.body).toEqual(body);
			request.flush({ ok: path });
			expect(await answer).toEqual({ ok: path });
		};
		const root = '/admin/offer-sms-hours';
		await call(gateway.page(), 'GET', root, false, null);
		await call(gateway.when('US', '2026-12-24'), 'GET', `${root}/when?country=US&day=2026-12-24`, false, null);
		await call(gateway.preview(write), 'POST', `${root}/preview`, true, write);
		await call(gateway.add(write), 'POST', root, true, write);
		const zone = { country: 'XK', zone: 'Europe/Belgrade' };
		await call(gateway.setZone(zone), 'PUT', `${root}/zone`, true, zone);
		http.verify();
	});

	it('keeps the page, each country’s day and each draft under keys of their own', () => {
		expect(OFFER_SMS_HOURS_KEYS.page).toEqual(['offer-sms-hours', 'page']);
		expect(OFFER_SMS_HOURS_KEYS.when('US', '2026-12-24')).toEqual(['offer-sms-hours', 'when', 'US', '2026-12-24']);
		expect(OFFER_SMS_HOURS_KEYS.preview(null)).toEqual(['offer-sms-hours', 'preview', null]);
	});
});
