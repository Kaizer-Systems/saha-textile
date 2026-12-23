import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';

import { firstValueFrom, type Observable } from 'rxjs';
import { describe, expect, it } from 'vitest';

import { QUIET_ERRORS } from '@core/interceptors/global-error-handler.interceptor';

import { DELIVERY_BILL_KEYS, DeliveryBillsGateway } from './delivery-bills.gateway';

describe('delivery bills gateway (DB1, DB2, MS1)', () => {
	it('calls each route with its method, and keeps the changes’ refusals for the card to explain', async () => {
		TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
		const gateway = TestBed.inject(DeliveryBillsGateway);
		const http = TestBed.inject(HttpTestingController);
		const cases: [Observable<unknown>, string, string, boolean][] = [
			[gateway.parcels('eb/1'), 'GET', '/admin/expense-bills/eb%2F1/parcels', false],
			[gateway.candidates('eb/1'), 'GET', '/admin/expense-bills/eb%2F1/parcels/candidates', false],
			[gateway.upload('eb_1', {} as never), 'POST', '/admin/expense-bills/eb_1/parcels/upload', true],
			[gateway.pick('eb_1', {} as never), 'POST', '/admin/expense-bills/eb_1/parcels/pick', true],
			[gateway.reason('eb_1', {} as never), 'POST', '/admin/expense-bills/eb_1/parcels/reason', true],
			[gateway.mode('eb_1', {} as never), 'POST', '/admin/expense-bills/eb_1/parcels/mode', true],
			[gateway.month('2026-11'), 'GET', '/admin/accounts/shipping-month', false],
		];
		for (const [call, method, path, quiet] of cases) {
			const done = firstValueFrom(call);
			const req = http.expectOne((r) => r.url.endsWith(path) && r.method === method);
			expect(req.request.context.get(QUIET_ERRORS)).toBe(quiet);
			if (path.endsWith('shipping-month')) expect(req.request.params.get('month')).toBe('2026-11');
			req.flush({});
			await done;
		}
		http.verify();
		expect(DELIVERY_BILL_KEYS.parcels('eb_1')).toEqual(['expense-bills', 'eb_1', 'parcels']);
		expect(DELIVERY_BILL_KEYS.candidates('eb_1')).toEqual(['expense-bills', 'eb_1', 'parcels', 'candidates']);
		expect(DELIVERY_BILL_KEYS.month('2026-11')).toEqual(['accounts', 'shipping-month', '2026-11']);
	});
});
