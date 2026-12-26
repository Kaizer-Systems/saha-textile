import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';

import { describe, expect, it } from 'vitest';

import { ReportsGateway } from '@core/accounts/reports.gateway';
import { QUIET_ERRORS } from '@core/interceptors/request-flags';

import { PurchasingGateway } from './purchasing.gateway';

describe('the last legal day to pay small suppliers, read from the API', () => {
	const at = () => {
		TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
		return TestBed.inject(HttpTestingController);
	};

	it('reads one supplier’s bills beside the page, so a failure shows no message', () => {
		const http = at();
		TestBed.inject(PurchasingGateway).payByLaw('s/1').subscribe();
		const { request } = http.expectOne((each) => each.url.endsWith('/admin/suppliers/s%2F1/pay-by-law'));
		expect([request.method, request.context.get(QUIET_ERRORS)]).toEqual(['GET', true]);
	});

	it('reads the year-end list of the year picked', () => {
		const http = at();
		TestBed.inject(ReportsGateway).smallSupplierDues('2026-27').subscribe();
		const { request } = http.expectOne((each) => each.url.endsWith('/small-supplier-dues'));
		expect([request.method, request.params.get('year')]).toEqual(['GET', '2026-27']);
	});
});
