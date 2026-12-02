import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';

import { describe, expect, it } from 'vitest';

import { runtimeConfig } from '@core/config/runtime-config';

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
		placesCall.flush({ level: 'country', places: [] });
		expect(await places).toEqual({ level: 'country', places: [] });
		const orders = gateway.orders({ atPostal: '700026', limit: 40 });
		http.expectOne(`${runtimeConfig.apiUrl}/admin/insights/globe/orders?atPostal=700026&limit=40`).flush({
			total: 0,
		});
		expect(await orders).toEqual({ total: 0 });
		http.verify();
	});
});
