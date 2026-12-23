import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';

import { describe, expect, it } from 'vitest';

import { runtimeConfig } from '@core/config/runtime-config';
import { NO_PAGE_COVER } from '@core/interceptors/loader.interceptor';

import { InsightsGlobeGateway } from './insights-globe.gateway';

/** The order globe reads `admin/insights/globe/places` and `.../orders`. */
describe('InsightsGlobeGateway', () => {
	it('asks for a level and for a place, with the query as parameters', async () => {
		TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
		const gateway = TestBed.inject(InsightsGlobeGateway);
		const http = TestBed.inject(HttpTestingController);
		const places = gateway.places({
			preset: 'last_30_days',
			level: 'country',
			atContinent: 'Asia',
			atCountry: undefined,
		});
		const placesCall = http.expectOne(
			`${runtimeConfig.apiUrl}/admin/insights/globe/places?preset=last_30_days&level=country&atContinent=Asia`,
		);
		expect(placesCall.request.context.get(NO_PAGE_COVER)).toBe(true);
		placesCall.flush({ level: 'country', places: [] });
		expect(await places).toEqual({ level: 'country', places: [] });
		const orders = gateway.orders({ atPostal: '700026', limit: 40 });
		const ordersCall = http.expectOne(
			`${runtimeConfig.apiUrl}/admin/insights/globe/orders?atPostal=700026&limit=40`,
		);
		// A number's panel loads in place: covering the page made it flash under a resting pointer (5 Dec).
		expect(ordersCall.request.context.get(NO_PAGE_COVER)).toBe(true);
		ordersCall.flush({ total: 0 });
		expect(await orders).toEqual({ total: 0 });
		http.verify();
	});
});
