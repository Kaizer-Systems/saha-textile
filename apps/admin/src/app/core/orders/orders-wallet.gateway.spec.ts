import { HttpClient } from '@angular/common/http';
import { TestBed } from '@angular/core/testing';

import { of } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { runtimeConfig } from '@core/config/runtime-config';

import { OrdersGateway, WALLET_PAGE_SIZE, WALLET_STATEMENT_PAGE_SIZE } from './orders.gateway';

/** Wallet brief W8/W19/W21: one read for a person's wallet and a business account's. */
describe('the wallet card’s read', () => {
	it('asks the customer’s or the business account’s wallet, a page at a time', () => {
		const get = vi.fn(() => of({}));
		TestBed.resetTestingModule();
		TestBed.configureTestingModule({ providers: [OrdersGateway, { provide: HttpClient, useValue: { get } }] });
		const gateway = TestBed.inject(OrdersGateway);
		gateway.wallet({ kind: 'customer', id: 'cus 1' }).subscribe();
		gateway.wallet({ kind: 'business', id: 'biz_1' }, 3).subscribe();
		gateway.wallet({ kind: 'business', id: 'biz_1' }, 1, { from: '2026-04-01', to: '2026-11-30' }).subscribe();
		gateway.owed({ kind: 'customer', id: 'cus_1' }).subscribe();
		gateway.owed({ kind: 'business', id: 'biz_1' }).subscribe();
		expect(get.mock.calls.slice(-2)).toEqual([
			[`${runtimeConfig.apiUrl}/admin/customers/cus_1/owed`],
			[`${runtimeConfig.apiUrl}/admin/businesses/biz_1/owed`],
		]);
		get.mock.calls.splice(-2, 2);
		expect(get.mock.calls).toEqual([
			[
				`${runtimeConfig.apiUrl}/admin/customers/cus%201/wallet`,
				{ params: { page: 1, pageSize: WALLET_PAGE_SIZE } },
			],
			[
				`${runtimeConfig.apiUrl}/admin/businesses/biz_1/wallet`,
				{ params: { page: 3, pageSize: WALLET_PAGE_SIZE } },
			],
			[
				`${runtimeConfig.apiUrl}/admin/businesses/biz_1/wallet`,
				{ params: { page: 1, pageSize: WALLET_STATEMENT_PAGE_SIZE, from: '2026-04-01', to: '2026-11-30' } },
			],
		]);
	});
});

/** Wallet brief v5 (Q21 A): a payment back's receipt as a PDF. */
describe('a payment back’s receipt', () => {
	it('asks for the dispute’s payment back by its place, as a file', () => {
		const get = vi.fn(() => of(new Blob()));
		TestBed.resetTestingModule();
		TestBed.configureTestingModule({ providers: [OrdersGateway, { provide: HttpClient, useValue: { get } }] });
		TestBed.inject(OrdersGateway).disputeReceiptPdf('pdp 1', 2).subscribe();
		expect(get).toHaveBeenCalledWith(`${runtimeConfig.apiUrl}/admin/disputes/pdp%201/recoveries/2/receipt`, {
			responseType: 'blob',
		});
	});
});
