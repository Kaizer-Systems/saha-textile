import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';

import { describe, expect, it } from 'vitest';

import { runtimeConfig } from '@core/config/runtime-config';
import { ONCE_STEP, QUIET_ERRORS } from '@core/interceptors/request-flags';

import { LocationsGateway } from './locations.gateway';

import type { LocationWrite } from '@saha-textile/contracts';

describe('a new location', () => {
	it('is one save with the bank accounts ticked on its form, and the form says a refusal itself', () => {
		TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
		const banks = { ticked: ['bank_1'], unticked: [] };
		const location = { name: 'Barasat store', shortCode: 'BST', banks } as Partial<LocationWrite> as LocationWrite;
		TestBed.inject(LocationsGateway).create(location).subscribe();
		const { request } = TestBed.inject(HttpTestingController).expectOne(`${runtimeConfig.apiUrl}/admin/locations`);
		expect(request).toMatchObject({ method: 'POST', body: location });
		expect([request.context.get(ONCE_STEP), request.context.get(QUIET_ERRORS)]).toEqual([false, true]);
	});
});
