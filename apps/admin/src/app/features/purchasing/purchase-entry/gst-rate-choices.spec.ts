import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';

import { firstValueFrom } from 'rxjs';
import { describe, expect, it } from 'vitest';

import { runtimeConfig } from '@core/config/runtime-config';
import { ExpenseBillsGateway } from '@core/purchasing/expense-bills.gateway';
import { PurchasingGateway } from '@core/purchasing/purchasing.gateway';

import { rateChoices } from './entry-lines';

/**
 * Owner lock 12 Dec 2026: a bill line's GST rate choices come from the API (RS-GST, by the supplier's bill date); the
 * admin keeps no list. A rate a line already holds stays a choice, so a saved bill never shows blank.
 */
describe('a bill line’s GST rate choices', () => {
	it('are the rates in force with any a line holds, lowest first, once each', () => {
		expect(rateChoices([0, 5, 18, 40], [12, 5])).toEqual([0, 5, 12, 18, 40]);
		expect(rateChoices(undefined, [18])).toEqual([18]);
		// A line still without a rate adds nothing.
		expect(rateChoices([5], [null, 12])).toEqual([5, 12]);
	});

	it('are read from the rates route by both purchase forms’ gateways, for the bill’s date', async () => {
		TestBed.resetTestingModule();
		TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
		const http = TestBed.inject(HttpTestingController);
		const url = `${runtimeConfig.apiUrl}/admin/accounts/gst/rates?on=2025-09-22`;
		for (const call of [
			() => TestBed.inject(PurchasingGateway).gstRates('2025-09-22'),
			() => TestBed.inject(ExpenseBillsGateway).gstRates('2025-09-22'),
		]) {
			const answer = firstValueFrom(call());
			http.expectOne(url).flush({ rates: [0, 5, 18, 40] });
			expect(await answer).toEqual({ rates: [0, 5, 18, 40] });
		}
		http.verify();
	});

	it('take their default from RS-HSN-RATES of the bill’s date, read by both purchase forms’ gateways', async () => {
		TestBed.resetTestingModule();
		TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
		const http = TestBed.inject(HttpTestingController);
		const url = `${runtimeConfig.apiUrl}/admin/accounts/gst/hsn-rates?on=2025-09-22`;
		for (const call of [
			() => TestBed.inject(PurchasingGateway).hsnRates('2025-09-22'),
			() => TestBed.inject(ExpenseBillsGateway).hsnRates('2025-09-22'),
		]) {
			const answer = firstValueFrom(call());
			http.expectOne(url).flush({ entries: [] });
			expect(await answer).toEqual({ entries: [] });
		}
		http.verify();
	});
});
