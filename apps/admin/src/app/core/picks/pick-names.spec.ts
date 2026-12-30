import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';

import { TranslocoService } from '@jsverse/transloco';
import { LIST_IDS_MAX } from '@saha-textile/contracts/values';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { QUIET_ERRORS } from '@core/interceptors/request-flags';

import { type PickKind, PickNames, type PickRow } from './pick-names';

/** The names of a form's saved picks: read by their ids, together and once, and in words when there is no name. */
describe('the names of a form’s saved picks', () => {
	let names: PickNames;
	let http: HttpTestingController;

	beforeEach(() => {
		TestBed.configureTestingModule({
			providers: [
				PickNames,
				provideHttpClient(),
				provideHttpClientTesting(),
				{ provide: TranslocoService, useValue: { translate: (key: string) => `[${key}]` } },
			],
		});
		names = TestBed.inject(PickNames);
		http = TestBed.inject(HttpTestingController);
	});
	afterEach(() => http.verify());

	/** The read by ids now waiting for an answer. */
	const readOf = (path: string) => http.expectOne((req) => req.url.endsWith(path) && req.params.has('ids'));
	const product = (id: string, title: string, sku = '') => ({ id, title, sku, thumbnailUrl: null });

	it('are read in one request, whatever number of boxes asks, and each only once', async () => {
		names.need('product', ['p1', 'p2']);
		names.need('product', ['p2', 'p3']);
		expect(names.nameOf('product', 'p1')).toBe('[loading]');
		await Promise.resolve();
		const read = readOf('/catalog/products');
		expect(read.request.params.get('ids')).toBe('p1,p2,p3');
		expect(read.request.params.get('pageSize')).toBe(String(LIST_IDS_MAX));
		expect(read.request.context.get(QUIET_ERRORS)).toBe(true);
		read.flush({ items: [product('p1', 'Katan silk', 'ST-1'), product('p2', 'Tant cotton')] });

		expect(names.nameOf('product', 'p1')).toBe('Katan silk · ST-1');
		expect(names.nameOf('product', 'p1', true)).toBe('Katan silk');
		expect(names.nameOf('product', 'p2')).toBe('Tant cotton');
		expect(names.nameOf('product', 'p3')).toBe('[scm_pick_gone_product]');
		expect(names.rowOf('product', 'p1')?.product?.sku).toBe('ST-1');
		expect(names.anyUnread('product', ['p1', 'p3'])).toBe(false);
		names.need('product', ['p1', 'p2', 'p3']);
		await Promise.resolve();
	});

	it('are read in as many requests as the list’s own limit asks for', async () => {
		names.need(
			'product',
			Array.from({ length: LIST_IDS_MAX + 1 }, (_, at) => `p${at}`),
		);
		await Promise.resolve();
		const reads = http.match((req) => req.params.has('ids'));
		expect(reads.map((read) => read.request.params.get('ids')?.split(',').length)).toEqual([LIST_IDS_MAX, 1]);
		for (const read of reads) read.flush({ items: [] });
	});

	it.each([
		['customer', '/orders/customers', '[pick_gone_customer]'],
		['business', '/businesses/buyers', '[pick_gone_business]'],
	] as const)(
		'of a %s come from the buyers’ own search, by ids and with the name alone',
		async (kind, path, gone) => {
			names.need(kind, ['b1', 'b2']);
			await Promise.resolve();
			const read = readOf(path);
			expect(read.request.params.has('pageSize')).toBe(false);
			read.flush([{ id: 'b1', name: 'Asha Sen' }]);
			expect(names.nameOf(kind, 'b1')).toBe('Asha Sen');
			expect(names.nameOf(kind, 'b2')).toBe(gone);
		},
	);

	it('that could not be read say so, and are not asked for again', async () => {
		names.need('customer', ['b1']);
		await Promise.resolve();
		readOf('/orders/customers').flush(null, { status: 403, statusText: 'Forbidden' });
		expect(names.nameOf('customer', 'b1')).toBe('[scm_pick_name_unread]');
		expect(names.anyUnread('customer', ['b1'])).toBe(true);
		expect(names.anyUnread('customer', [])).toBe(false);
		names.need('customer', ['b1']);
		await Promise.resolve();
	});

	it('that a search shows later are known from then on', async () => {
		names.leaveNameless('product', ['p1'], 'unread');
		names.leaveNameless('product', [], 'unread');
		names.search('product', ' silk ', 15).subscribe();
		const search = http.expectOne((req) => req.params.get('search') === 'silk');
		expect(search.request.params.get('pageSize')).toBe('15');
		search.flush({ items: [product('p1', 'Katan silk', 'ST-1')] });
		expect(names.nameOf('product', 'p1')).toBe('Katan silk · ST-1');
		expect(names.anyUnread('product', ['p1'])).toBe(false);
	});

	describe('a search', () => {
		const found = (kind: PickKind, text: string, size = 15) => {
			const heard = vi.fn<(rows: PickRow[]) => void>();
			names.search(kind, text, size).subscribe({ next: heard, error: () => heard([]) });
			return heard;
		};

		it('lists the first few once for every box that shows the same', () => {
			const [one, other] = [found('product', ''), found('product', ' ')];
			http.expectOne((req) => req.url.endsWith('/catalog/products')).flush({ items: [product('p1', 'Silk')] });
			expect(one.mock.calls).toEqual(other.mock.calls);
			expect(one.mock.calls[0]?.[0].map((row) => row.id)).toEqual(['p1']);
		});

		it('asks again for the first few once they were refused', () => {
			found('product', '');
			http.expectOne((req) => req.url.endsWith('/catalog/products')).flush(null, {
				status: 500,
				statusText: 'Down',
			});
			const again = found('product', '');
			http.expectOne((req) => req.url.endsWith('/catalog/products')).flush({ items: [] });
			expect(again).toHaveBeenCalledWith([]);
		});

		it('of the sale events asks for sales only', () => {
			const heard = found('saleEvent', 'puja');
			const search = http.expectOne((req) => req.url.endsWith('/events'));
			expect(search.request.params.get('type')).toBe('sale');
			search.flush({ items: [{ id: 'ev_1', name: 'Puja sale' }] });
			expect(heard.mock.calls[0]?.[0][0]).toMatchObject({ id: 'ev_1', name: 'Puja sale' });
		});

		it('of buyers starts when something is typed, and lists no more than that search gives', () => {
			expect(found('customer', ' ')).toHaveBeenCalledWith([]);
			const customers = found('customer', 'asha', 100);
			const search = http.expectOne((req) => req.url.endsWith('/orders/customers'));
			expect(search.request.params.get('q')).toBe('asha');
			expect(search.request.params.get('limit')).toBe('25');
			search.flush([{ id: 'c1', name: 'Asha Sen' }]);
			expect(customers.mock.calls[0]?.[0].map((row) => row.name)).toEqual(['Asha Sen']);

			const businesses = found('business', 'rang');
			http.expectOne((req) => req.url.endsWith('/businesses/buyers')).flush([
				{ id: 'b1', tradeName: 'Rang Mahal', legalName: 'Rang Mahal Private Limited' },
				{ id: 'b2', tradeName: null, legalName: 'Loom House' },
			]);
			expect(businesses.mock.calls[0]?.[0].map((row) => row.name)).toEqual(['Rang Mahal', 'Loom House']);
		});
	});
});
