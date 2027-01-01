import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';

import { provideTanStackQuery, QueryClient } from '@tanstack/angular-query-experimental';
import { of, type Observable } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import {
	BusinessesGateway,
	injectBusinessBalancesQuery,
	injectBusinessesQuery,
	injectBusinessLedgerQuery,
	injectBusinessQuery,
	injectSetOffSwitchQuery,
	injectZoneChoicesQuery,
} from './businesses.gateway';

describe('businesses gateway (bz01–bz06, so01–so04)', () => {
	it('calls each route with its method', () => {
		TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
		const gateway = TestBed.inject(BusinessesGateway);
		const http = TestBed.inject(HttpTestingController);
		const base = '/admin/businesses';
		const body = {} as never;
		const cases: [Observable<unknown>, string, string][] = [
			[gateway.list({ q: 'roy' }), 'GET', base],
			[gateway.get('b/1'), 'GET', `${base}/b%2F1`],
			[gateway.save(null, body), 'POST', base],
			[gateway.save('b1', body), 'PUT', `${base}/b1`],
			[gateway.setStanding('b1', body), 'POST', `${base}/b1/standing`],
			[gateway.setZone('b1', body), 'POST', `${base}/b1/zone`],
			[gateway.ledger('b1', { side: 'payable' }), 'GET', `${base}/b1/ledger`],
			[gateway.addAddress('b1', body), 'POST', `${base}/b1/addresses`],
			[gateway.replaceAddress('b1', 'a1', body), 'PUT', `${base}/b1/addresses/a1`],
			[gateway.removeAddress('b1', 'a1', 4), 'DELETE', `${base}/b1/addresses/a1?revision=4`],
			[gateway.openOrders('b1'), 'GET', `${base}/b1/open-orders`],
			[gateway.recordReceipt('b1', body), 'POST', `${base}/b1/receipts`],
			[gateway.setSetOff('b1', body), 'POST', `${base}/b1/set-off-setting`],
			[gateway.documentPdf('b1', 'd1'), 'GET', `${base}/b1/documents/d1/pdf`],
			[gateway.receiptBounced('b1', 'r1', body), 'POST', `${base}/b1/receipts/r1/bounced`],
			[gateway.receiptEnteredWrongly('b1', 'r1', 'Twice'), 'POST', `${base}/b1/receipts/r1/entered-wrongly`],
			[gateway.reverseSetOff('b1', 'so1', body), 'POST', `${base}/b1/set-offs/so1/reverse`],
			[gateway.balances('b1'), 'GET', `${base}/b1/balances`],
			[gateway.setOffSwitch(), 'GET', `${base}/set-off-switch`],
			[gateway.setOffChoices('b1', '2026-12-25'), 'GET', `${base}/b1/set-off-choices`],
			[gateway.recordSetOff('b1', body), 'POST', `${base}/b1/set-offs`],
			[gateway.zones(), 'GET', '/admin/zones'],
		];
		for (const [call, method, path] of cases) {
			call.subscribe();
			const sent = http.expectOne((request) => request.method === method && request.url.endsWith(path));
			if (path.endsWith('/set-off-choices')) expect(sent.request.params.get('on')).toBe('2026-12-25');
			sent.flush(sent.request.responseType === 'blob' ? new Blob() : {});
		}
		http.verify();
	});

	it('reads each query once there is a business to read, and the switch only for those who may settle', async () => {
		const gateway = {
			list: vi.fn(() => of({ total: 1 })),
			get: vi.fn(() => of({ id: 'b1' })),
			ledger: vi.fn(() => of({ rows: [] })),
			zones: vi.fn(() => of([])),
			balances: vi.fn(() => of({ setOffOpen: true })),
			setOffSwitch: vi.fn(() => of({ on: true })),
		};
		const read = (id: string | null, may: boolean) => {
			TestBed.resetTestingModule();
			TestBed.configureTestingModule({
				providers: [provideTanStackQuery(new QueryClient()), { provide: BusinessesGateway, useValue: gateway }],
			});
			return TestBed.runInInjectionContext(() => ({
				list: injectBusinessesQuery(() => ({ page: 1 })),
				one: injectBusinessQuery(() => id),
				ledger: injectBusinessLedgerQuery(
					() => id,
					() => 'receivable',
				),
				zones: injectZoneChoicesQuery(),
				balances: injectBusinessBalancesQuery(() => id),
				allowed: injectSetOffSwitchQuery(() => may),
			}));
		};
		const all = read('b1', true);
		TestBed.tick();
		await vi.waitFor(() => {
			TestBed.tick();
			expect(all.allowed.data()).toEqual({ on: true });
			expect(all.balances.data()).toEqual({ setOffOpen: true });
			expect([all.list.data(), all.one.data(), all.ledger.data(), all.zones.data()]).toEqual([
				{ total: 1 },
				{ id: 'b1' },
				{ rows: [] },
				[],
			]);
		});
		expect(gateway.ledger).toHaveBeenCalledWith('b1', { side: 'receivable', pageSize: 200 });
		for (const call of Object.values(gateway)) call.mockClear();
		read(null, false);
		TestBed.tick();
		await vi.waitFor(() => expect(gateway.zones).toHaveBeenCalled());
		expect([gateway.get, gateway.ledger, gateway.balances, gateway.setOffSwitch].map((f) => f.mock.calls)).toEqual([
			[],
			[],
			[],
			[],
		]);
	});
});
