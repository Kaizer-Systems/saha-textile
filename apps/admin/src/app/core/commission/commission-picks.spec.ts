import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';

import { TranslocoService } from '@jsverse/transloco';
import { of, throwError } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AuthStore } from '@core/state/auth.store';
import { ProductService } from '@data-access/services/product.service';
import { ShopEventService } from '@data-access/services/shop-event.service';

import { CommissionPicks, commissionPicksIn } from './commission-picks';

import type { CommissionConditionGroup, CommissionNode, CommissionRuleSetBody } from '@saha-textile/contracts';

/** The products and sale events a commission rule names: picked by name, never by a typed id (picture c2). */

const condition = (field: string | null, value: unknown) => ({ kind: 'condition', id: 'c', field, op: 'is', value });
const group = (...items: unknown[]) =>
	({ kind: 'group', id: 'g', match: 'all', items }) as unknown as CommissionConditionGroup;
const RESULT = { kind: 'result', id: 'r', result: { kind: 'none' } } as unknown as CommissionNode;
const when = (of: CommissionConditionGroup, then: CommissionNode | null = RESULT, otherwise = null as typeof then) =>
	({ kind: 'if', id: 'i', when: of, then, otherwise }) as CommissionNode;
const bands = (...thens: (CommissionNode | null)[]) =>
	({
		kind: 'bands',
		id: 'b',
		field: 'line.net',
		bands: thens.map((then, at) => ({ id: `b${at}`, from: null, to: null, then })),
		otherwise: null,
	}) as unknown as CommissionNode;
const body = (...nodes: (CommissionNode | null)[]) =>
	({
		steps: nodes.map((node, at) => ({ id: `s${at}`, scope: 'eachLine', node })),
	}) as unknown as CommissionRuleSetBody;
/** A rule set whose one condition names these. */
const naming = (field: string, ...ids: string[]) => body(when(group(condition(field, ids))));

describe('what a rule set’s blocks name', () => {
	it('is every product and sale event of every condition, each once, however deep', () => {
		const inner = when(group(condition('line.saleEvent', 'ev_puja')), null, RESULT);
		const picked = commissionPicksIn(
			body(
				when(
					group(
						condition('line.product', ['p_1', 'p_2', '', 7]),
						group(condition('line.product', 'p_3'), condition('line.product', 'p_1')),
						condition('line.category', 'cat_silk'),
						condition(null, null),
					),
					bands(inner, null),
				),
				null,
			),
		);
		expect(picked).toEqual({ product: ['p_1', 'p_2', 'p_3'], saleEvent: ['ev_puja'] });
	});
});

describe('picking a product or a sale event', () => {
	beforeEach(() => void vi.useFakeTimers());
	afterEach(() => void vi.useRealTimers());

	function open(permissions: string[] = ['payroll.edit']) {
		const products = {
			getCatalogProducts: vi.fn(
				() => of({ items: [{ id: 'p_1', title: 'Katan silk', sku: 'ST-1' }] }) as unknown,
			),
		};
		const events = { list: vi.fn(() => of({ data: [{ id: 'ev_puja', name: 'Puja sale' }], total: 1 })) };
		TestBed.resetTestingModule();
		TestBed.configureTestingModule({
			providers: [
				CommissionPicks,
				provideHttpClient(),
				provideHttpClientTesting(),
				{ provide: ProductService, useValue: products },
				{ provide: ShopEventService, useValue: events },
				{ provide: AuthStore, useValue: { permissions: signal(permissions) } },
				{ provide: TranslocoService, useValue: { translate: (key: string) => key } },
			],
		});
		const picks = TestBed.inject(CommissionPicks);
		const http = TestBed.inject(HttpTestingController);
		/** The one read of names that is waiting on a list, and the ids it asks for. */
		const read = (path: string) => http.expectOne((r) => r.url.endsWith(path));
		const idsOf = (path: string) =>
			http.match((r) => r.url.endsWith(path)).map((r) => r.request.params.get('ids')?.split(',') ?? []);
		return { picks, http, products, events, read, idsOf };
	}

	it('lists the first few before anything is typed, then what the search finds once typing stops', () => {
		const { picks, products, events } = open();
		expect(picks.options('product')).toEqual([]);
		vi.advanceTimersByTime(250);
		expect(products.getCatalogProducts).toHaveBeenCalledWith({ search: '', pageSize: 15 });
		expect(events.list).toHaveBeenCalledWith({ type: 'sale', search: '', paginate: 15 });
		expect(picks.options('product')).toEqual([{ value: 'p_1', label: 'Katan silk · ST-1' }]);
		expect(picks.options('saleEvent')).toEqual([{ value: 'ev_puja', label: 'Puja sale' }]);
		picks.ask('product', 'ta');
		picks.ask('product', ' tant ');
		vi.advanceTimersByTime(250);
		expect(products.getCatalogProducts).toHaveBeenCalledTimes(2);
		expect(products.getCatalogProducts).toHaveBeenLastCalledWith({ search: 'tant', pageSize: 15 });
		// A search that fails finds nothing, and the next one still asks.
		products.getCatalogProducts.mockReturnValueOnce(throwError(() => new Error('down')));
		picks.ask('product', 'silk');
		vi.advanceTimersByTime(250);
		expect(picks.options('product')).toEqual([]);
		picks.ask('product', '');
		vi.advanceTimersByTime(250);
		expect(picks.options('product')).toHaveLength(1);
	});

	it('gives no list to a reader who may open neither, and one to whoever may see that list', () => {
		const reader = open(['payroll.index']);
		reader.picks.ask('product', 'silk');
		vi.advanceTimersByTime(250);
		expect([reader.picks.options('product'), reader.picks.options('saleEvent')]).toEqual([null, null]);
		expect(reader.products.getCatalogProducts).not.toHaveBeenCalled();
		reader.picks.follow(naming('line.product', 'p_9'));
		expect(reader.picks.nameOf('p_9')).toBe('scm_pick_name_unread');
		reader.http.verify();
		const products = open(['product.index']).picks;
		expect([products.options('product'), products.options('saleEvent')]).toEqual([[], null]);
	});

	it('knows which condition fields are picked here', () => {
		const { picks } = open();
		expect(['line.product', 'line.saleEvent', 'line.category', null].map((f) => picks.kindOf(f))).toEqual([
			'product',
			'saleEvent',
			null,
			null,
		]);
	});

	it('keeps what the rule set names in the list under its name, read once, and says when one is gone', () => {
		const { picks, http, read } = open();
		vi.advanceTimersByTime(250);
		const named = naming('line.product', 'p_1', 'p_8', 'p_gone');
		picks.follow(named);
		expect(picks.nameOf('p_8')).toBe('loading');
		const asked = read('/admin/catalog/products');
		// The search already taught p_1's name.
		expect(asked.request.params.get('ids')).toBe('p_8,p_gone');
		asked.flush({ items: [{ id: 'p_8', title: 'Tant cotton', sku: 'ST-8' }] });
		expect(picks.options('product')).toEqual([
			{ value: 'p_8', label: 'Tant cotton · ST-8' },
			{ value: 'p_gone', label: 'scm_pick_gone_product' },
			{ value: 'p_1', label: 'Katan silk · ST-1' },
		]);
		const before = picks.options('product');
		picks.follow(named);
		expect(picks.options('product')).toBe(before);
		http.verify();
	});

	it('reads a sale event’s name too, and says when it is gone or could not be read', () => {
		const { picks, read } = open();
		picks.follow(naming('line.saleEvent', 'ev_puja', 'ev_old'));
		read('/admin/events').flush({ items: [{ id: 'ev_puja', name: 'Puja sale' }] });
		expect([picks.nameOf('ev_puja'), picks.nameOf('ev_old')]).toEqual(['Puja sale', 'scm_pick_gone_sale_event']);
		picks.follow(naming('line.saleEvent', 'ev_new'));
		read('/admin/events').flush('down', { status: 500, statusText: 'Down' });
		expect(picks.nameOf('ev_new')).toBe('scm_pick_name_unread');
	});

	it('asks for many names a part at a time', () => {
		const { picks, idsOf } = open();
		const ids = Array.from({ length: 51 }, (_, at) => `p_${at}`);
		picks.follow(naming('line.product', ...ids));
		const asked = idsOf('/admin/catalog/products');
		expect(asked.map((part) => part.length)).toEqual([50, 1]);
		expect(asked.flat()).toEqual(ids);
	});
});
