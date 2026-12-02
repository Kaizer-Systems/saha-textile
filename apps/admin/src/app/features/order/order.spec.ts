import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, convertToParamMap, Router } from '@angular/router';

import { TranslocoService } from '@jsverse/transloco';
import { of } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { Order, scopeOf } from './order';

import type { OrderListResponse } from '@saha-textile/contracts';

const data = signal<OrderListResponse | undefined>(undefined);
const asked: unknown[] = [];
vi.mock('@core/orders/orders.gateway', async (original) => ({
	...(await original<typeof import('@core/orders/orders.gateway')>()),
	injectAdminOrdersQuery: (query: () => unknown) => {
		asked.push(query);
		return { data };
	},
}));

const response = (over: Partial<OrderListResponse> = {}): OrderListResponse => ({
	items: [
		{
			id: 'ord_1',
			orderNumber: 'ST-2611-482190',
			createdAt: '2026-11-20T10:40:00.000Z',
			channel: 'admin',
			buyerName: 'Kavita Iyer',
			buyerKind: 'person',
			currency: 'INR',
			total: 15_800,
			totalINR: 15_800,
			status: 'awaiting_payment',
			paymentStatus: 'request_sent',
			paymentDetail: { kind: 'request', gateway: 'ccavenue', until: '2026-11-27T09:30:00.000Z' },
			deliveryCountry: 'IN',
			attention: [],
			attentionAt: {},
			open: null,
			parcels: null,
		},
	],
	total: 1,
	counts: { all: 1, awaitingPayment: 1 } as OrderListResponse['counts'],
	tiles: { needsAttention: 0, awaitingPayment: 1, toPack: 0, shippedNotDelivered: 0, attentionBy: {} },
	...over,
});

const render = (query: Record<string, string> = {}) => {
	const router = { navigate: vi.fn() };
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		providers: [
			{ provide: Router, useValue: router },
			{ provide: ActivatedRoute, useValue: { snapshot: { queryParamMap: convertToParamMap(query) } } },
			{
				provide: TranslocoService,
				useValue: {
					translate: (key: string, params?: Record<string, unknown>) =>
						params ? `${key}(${Object.values(params).join(',')})` : key,
					getActiveLang: () => 'en',
					langChanges$: of('en'),
				},
			},
		],
	});
	TestBed.overrideComponent(Order, { set: { imports: [], template: '' } });
	const fixture = TestBed.createComponent(Order);
	TestBed.tick();
	return { page: fixture.componentInstance, router };
};

describe('orders list page (ol02–ol04, oo01)', () => {
	it('fills the table, the tiles and the filter counts from the API', () => {
		const { page } = render();
		expect(page.tableConfig().data).toEqual([]);
		data.set(response());
		TestBed.tick();
		expect(page.tableConfig().total).toBe(1);
		expect(page.tableConfig().data?.[0]?.payment).toContain('ord_pay_request_sent');
		expect(page.tiles()?.awaitingPayment).toBe(1);
		expect(page.counts().awaitingPayment).toBe(1);
	});

	it('open orders switch to their own columns', () => {
		const { page } = render();
		data.set(response());
		page.setFilter('open');
		TestBed.tick();
		expect(page.tableConfig().columns?.map((column) => column.dataField)).toContain('openSince');
	});

	it('sends the filters, choices, search and date range to the server', () => {
		const { page } = render();
		page.setFilter('needsAttention');
		page.setPayment('paid');
		page.setBuyerKind('business');
		page.setChannel('shop');
		page.onTableChange({ page: 1, paginate: 15, search: '4821', start_date: '2026-11-1', end_date: '2026-11-20' });
		const query = (asked[asked.length - 1] as () => Record<string, unknown>)();
		expect(query).toMatchObject({
			filter: 'needsAttention',
			payment: 'paid',
			buyerKind: 'business',
			channel: 'shop',
			q: '4821',
			from: '2026-11-01',
			to: '2026-11-20',
		});
	});

	it('reads the dates, product and State from the address, sends them, and words a note with a way to clear them', () => {
		const { page } = render({
			from: '2026-11-01',
			to: '2026-11-30',
			productId: 'p_1',
			state: 'WB',
			label: 'Red Katan Silk',
		});
		const query = (asked[asked.length - 1] as () => Record<string, unknown>)();
		expect(query).toMatchObject({ from: '2026-11-01', to: '2026-11-30', productId: 'p_1', state: 'WB' });
		expect(page.scopeNote()).toBe(
			'ord_scope_dates(2026-11-01,2026-11-30) · ord_scope_product(Red Katan Silk) · ord_scope_state(Red Katan Silk)',
		);
		page.clearScope();
		expect(page.scope()).toEqual({});
		expect(page.scopeNote()).toBeNull();
	});

	it('words a note for one open end of the dates, and falls back to the id or State code without a label', () => {
		const { page } = render({ from: '2026-11-01', productId: 'p_1' });
		expect(page.scopeNote()).toBe('ord_scope_dates(2026-11-01,…) · ord_scope_product(p_1)');
		const other = render({ to: '2026-11-30', state: 'WB' });
		expect(other.page.scopeNote()).toBe('ord_scope_dates(…,2026-11-30) · ord_scope_state(WB)');
	});

	it('reads one kind of saree from the address, sends it, and names it by its label or its id', () => {
		const { page } = render({ from: '2026-10-01', to: '2026-10-31', kindId: 'cat_banarasi', label: 'Banarasi' });
		const query = (asked[asked.length - 1] as () => Record<string, unknown>)();
		expect(query).toMatchObject({ from: '2026-10-01', to: '2026-10-31', kindId: 'cat_banarasi' });
		expect(page.scopeNote()).toBe('ord_scope_dates(2026-10-01,2026-10-31) · ord_scope_kind(Banarasi)');
		expect(render({ kindId: 'cat_banarasi' }).page.scopeNote()).toBe('ord_scope_kind(cat_banarasi)');
	});

	it('reads the place the order globe opened the list for: countries, city or postal code', () => {
		const { page } = render({
			from: '2026-11-01',
			to: '2026-11-30',
			country: 'IN',
			postalCode: '700026',
			city: 'Kolkata',
		});
		const query = (asked[asked.length - 1] as () => Record<string, unknown>)();
		expect(query).toMatchObject({ country: 'IN', postalCode: '700026', city: 'Kolkata' });
		expect(page.scopeNote()).toBe('ord_scope_dates(2026-11-01,2026-11-30) · ins_globe_orders_scope(700026, IN)');
		expect(render({ country: 'GB,IN', city: 'London' }).page.scopeNote()).toBe(
			'ins_globe_orders_scope(London, GB,IN)',
		);
		expect(render({ country: 'AE' }).page.scopeNote()).toBe('ins_globe_orders_scope(AE)');
		expect(scopeOf(convertToParamMap({ country: 'india', city: ' ', postalCode: '' }))).toEqual({});
	});

	it('ignores a day that is not YYYY-MM-DD and empty words', () => {
		expect(
			scopeOf(convertToParamMap({ from: '01/11/2026', to: '2026-11-30', productId: '  ', state: 'WB' })),
		).toEqual({
			to: '2026-11-30',
			state: 'WB',
		});
		expect(scopeOf(convertToParamMap({}))).toEqual({});
	});

	it('words the Needs attention tile from its reasons, or "Waiting on staff" (ol02)', () => {
		const { page } = render();
		data.set(response());
		expect(page.attentionLine()).toBeNull();
		data.set(
			response({
				tiles: {
					needsAttention: 3,
					awaitingPayment: 2,
					toPack: 5,
					shippedNotDelivered: 4,
					attentionBy: { invoiceAddressNeeded: 1, requestExpiredUnpaid: 1, pendingAtBank: 1 },
				},
			}),
		);
		expect(page.attentionLine()).toBe(
			'ord_tile_part_invoiceAddressNeeded_one(1) · ord_tile_part_requestExpiredUnpaid_one(1) · ord_tile_part_pendingAtBank_one(1)',
		);
	});

	it('says how many orders a search found, and names the SMS form of a number (ol04)', () => {
		const { page } = render();
		data.set(response());
		expect(page.searchLine()).toBeNull();
		page.onTableChange({ page: 1, paginate: 15, search: '4821390761' });
		expect(page.searchLine()).toBe('ord_search_matches_one(1,4821390761) ord_search_sms_form.');
		page.onTableChange({ page: 1, paginate: 15, search: 'Arjun' });
		expect(page.searchLine()).toBe('ord_search_matches_one(1,Arjun).');
	});

	it('opens an order by its id', () => {
		const { page, router } = render();
		page.onAction({ actionToPerform: 'view', data: { id: 'ord_1' } } as never);
		expect(router.navigate).toHaveBeenCalledWith(['/order/details', 'ord_1']);
	});
});
