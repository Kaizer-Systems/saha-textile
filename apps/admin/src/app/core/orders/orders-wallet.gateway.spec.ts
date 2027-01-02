import { HttpClient } from '@angular/common/http';
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';

import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { of } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { runtimeConfig } from '@core/config/runtime-config';

import {
	injectMoneyHeldQuery,
	OrdersGateway,
	WALLET_PAGE_SIZE,
	WALLET_STATEMENT_PAGE_SIZE,
	type WalletOwnerRef,
} from './orders.gateway';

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

/** Date rules, QD: the day a customer asked to wait for. */
describe('ship on or after', () => {
	it('is put on the order over the revision read, and null clears it', () => {
		const put = vi.fn(() => of({}));
		TestBed.resetTestingModule();
		TestBed.configureTestingModule({ providers: [OrdersGateway, { provide: HttpClient, useValue: { put } }] });
		const gateway = TestBed.inject(OrdersGateway);
		gateway.setShipOnOrAfter('ord 1', { day: '2027-01-05', revision: 3 }).subscribe();
		gateway.setShipOnOrAfter('ord 1', { day: null, revision: 4 }).subscribe();
		const url = `${runtimeConfig.apiUrl}/admin/orders/ord%201/ship-on-or-after`;
		expect(put.mock.calls).toEqual([
			[url, { day: '2027-01-05', revision: 3 }, expect.anything()],
			[url, { day: null, revision: 4 }, expect.anything()],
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

describe('a draft dispute discarded', () => {
	it('sends the copy it was read from and the reason to the dispute’s own address', () => {
		const post = vi.fn(() => of({}));
		TestBed.resetTestingModule();
		TestBed.configureTestingModule({ providers: [OrdersGateway, { provide: HttpClient, useValue: { post } }] });
		const write = { version: 2, reason: 'Not our payment' };
		TestBed.inject(OrdersGateway).discardDispute('pdp 1', write).subscribe();
		const url = `${runtimeConfig.apiUrl}/admin/disputes/pdp%201/discard`;
		expect(post).toHaveBeenCalledWith(url, write, expect.anything());
	});
});

/** Order to Invoice round 4 (pictures 29, 31): one read for a customer's and a business account's held money. */
describe('the held money read', () => {
	it('asks the customer’s or the business account’s held money', () => {
		const get = vi.fn(() => of([]));
		TestBed.resetTestingModule();
		TestBed.configureTestingModule({ providers: [OrdersGateway, { provide: HttpClient, useValue: { get } }] });
		const gateway = TestBed.inject(OrdersGateway);
		gateway.moneyHeld({ kind: 'customer', id: 'cus 1' }).subscribe();
		gateway.moneyHeld({ kind: 'business', id: 'biz_1' }).subscribe();
		expect(get.mock.calls).toEqual([
			[`${runtimeConfig.apiUrl}/admin/customers/cus%201/money-held`],
			[`${runtimeConfig.apiUrl}/admin/businesses/biz_1/money-held`],
		]);
	});

	it('reads only once there is an owner', async () => {
		const moneyHeld = vi.fn(() => of([{ orderId: 'ord_1' }]));
		TestBed.resetTestingModule();
		TestBed.configureTestingModule({
			providers: [
				provideTanStackQuery(new QueryClient({ defaultOptions: { queries: { retry: false } } })),
				{ provide: OrdersGateway, useValue: { moneyHeld } },
			],
		});
		const owner = signal<WalletOwnerRef | null>(null);
		const query = TestBed.runInInjectionContext(() => injectMoneyHeldQuery(() => owner()));
		TestBed.tick();
		expect(moneyHeld).not.toHaveBeenCalled();
		owner.set({ kind: 'customer', id: 'cus_1' });
		TestBed.tick();
		await vi.waitFor(() => expect(query.data()).toEqual([{ orderId: 'ord_1' }]));
		expect(moneyHeld).toHaveBeenCalledWith({ kind: 'customer', id: 'cus_1' });
	});
});

/** Owner, 25 Dec 2026: "Switch to ₹" on an unpaid order. */
describe('switching an order to rupees', () => {
	it('asks for the order by its id, with the revision the screen showed', () => {
		const post = vi.fn(() => of({}));
		TestBed.resetTestingModule();
		TestBed.configureTestingModule({ providers: [OrdersGateway, { provide: HttpClient, useValue: { post } }] });
		TestBed.inject(OrdersGateway).switchToRupees('ord 1', { revision: 4 }).subscribe();
		expect(post).toHaveBeenCalledWith(
			`${runtimeConfig.apiUrl}/admin/orders/ord%201/switch-to-rupees`,
			{ revision: 4 },
			expect.anything(),
		);
	});
});
