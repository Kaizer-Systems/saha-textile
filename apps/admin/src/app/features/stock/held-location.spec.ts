import { type Type } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, Router, convertToParamMap } from '@angular/router';

import { TranslocoService } from '@jsverse/transloco';
import { NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { QueryClient } from '@tanstack/angular-query-experimental';
import { of } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { LocationsGateway } from '@core/locations/locations.gateway';
import { StockGateway } from '@core/purchasing/stock.gateway';
import { AuthStore } from '@core/state/auth.store';
import { CategoryService } from '@data-access/services/category.service';
import { NotificationService } from '@data-access/services/notification.service';

import { Held } from './held';
import { StockList } from './stock-list';

/** Part 7 (locations brief §8, 8.2): held stock per location, and a stock link naming its location. */

const h = vi.hoisted(() => ({
	data: new Map<string, unknown>(),
	options: [] as Array<() => { queryKey: readonly unknown[]; queryFn: () => unknown; enabled?: boolean }>,
	bump: (): void => undefined,
}));
const keyOf = (queryKey: readonly unknown[]) => queryKey.slice(0, 2).join('/');
vi.mock('@tanstack/angular-query-experimental', async (original) => {
	const actual = await original<typeof import('@tanstack/angular-query-experimental')>();
	const { computed, signal } = await import('@angular/core');
	const version = signal(0);
	h.bump = () => version.update((value) => value + 1);
	return {
		...actual,
		injectQuery: (options: (typeof h.options)[number]) => {
			h.options.push(options);
			return {
				data: computed(() => {
					version();
					return h.data.get(keyOf(options().queryKey));
				}),
				isPending: () => false,
			};
		},
	};
});
vi.mock('@data-access/queries/admin-users.queries', () => ({
	injectAdminUsersQuery: () => ({ data: () => undefined }),
}));

const t = (key: string, params?: Record<string, unknown>) =>
	params && Object.keys(params).length ? `${key}(${Object.values(params).join('|')})` : key;
const put = (key: string, value: unknown) => {
	h.data.set(key, value);
	h.bump();
};

const gateway = {
	places: vi.fn(() => of([])),
	held: vi.fn((_query: unknown) => of({})),
	list: vi.fn((_query: unknown) => of({ items: [], total: 0 })),
};

function make<T>(type: Type<T>, location: string | null = null) {
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		providers: [
			{ provide: StockGateway, useValue: gateway },
			{ provide: LocationsGateway, useValue: { chip: vi.fn(() => of({})) } },
			{ provide: TranslocoService, useValue: { translate: t, getActiveLang: () => 'en' } },
			{ provide: NgbModal, useValue: { open: vi.fn() } },
			{ provide: QueryClient, useValue: { invalidateQueries: vi.fn() } },
			{ provide: NotificationService, useValue: { showSuccess: vi.fn(), showError: vi.fn() } },
			{ provide: Router, useValue: { navigate: vi.fn() } },
			{ provide: AuthStore, useValue: { permissions: () => ['stock.adjust'] } },
			{ provide: CategoryService, useValue: { getCategoryRows: vi.fn(() => of([])) } },
			{
				provide: ActivatedRoute,
				useValue: {
					snapshot: { queryParamMap: convertToParamMap(location ? { location } : {}) },
					queryParamMap: of(convertToParamMap(location ? { location } : {})),
				},
			},
		],
	});
	TestBed.overrideComponent(type, { set: { imports: [], template: '' } });
	const fixture = TestBed.createComponent(type);
	fixture.detectChanges();
	return { c: fixture.componentInstance, fixture };
}

/** The query a screen made with `firstKey/secondKey`, run now. */
function run(key: string) {
	const options = [...h.options].reverse().find((o) => keyOf(o().queryKey) === key);
	if (!options) throw new Error(`no query ${key}`);
	return options();
}

beforeEach(() => {
	h.data.clear();
	h.options.length = 0;
	vi.clearAllMocks();
	put('stock/places', [
		{ id: 'mad', name: 'Madhyamgram', inReach: true },
		{ id: 'bar', name: 'Barasat <warehouse>', inReach: false },
	]);
	put('locations/chip', { current: { id: 'mad' } });
});

describe('held stock per location (8.2)', () => {
	it('starts on the header’s location, waits for it, and reads that location’s holds', () => {
		const { c } = make(Held);
		expect(c.locationId()).toBe('mad');
		const options = run('stock/held');
		expect(options.enabled).toBe(true);
		expect(options.queryKey).toEqual(['stock', 'held', 'mad', null, 1]);
		void options.queryFn();
		expect(gateway.held).toHaveBeenLastCalledWith({ locationId: 'mad', page: 1, pageSize: 15 });
	});

	it('changes location on this page only, back to page one, and All reads every location', () => {
		const { c } = make(Held);
		c.page.set(3);
		c.setLocation('bar');
		expect(c.locationId()).toBe('bar');
		expect(c.page()).toBe(1);
		c.setReason('damaged');
		void run('stock/held').queryFn();
		expect(gateway.held).toHaveBeenLastCalledWith({ locationId: 'bar', reason: 'damaged', page: 1, pageSize: 15 });
		c.setLocation('');
		void run('stock/held').queryFn();
		expect(gateway.held).toHaveBeenLastCalledWith({ reason: 'damaged', page: 1, pageSize: 15 });
	});

	it('is view only at a location the reader doesn’t work at, naming it', () => {
		const { c } = make(Held);
		expect(c.viewOnly()).toBe(false);
		put('stock/held', { items: [], total: 0, counts: {}, reminderDays: 30 });
		expect(c.viewOnly()).toBe(false);
		put('stock/held', {
			items: [],
			total: 0,
			counts: {},
			reminderDays: 30,
			scope: { locationId: 'mad', inReach: true },
		});
		expect(c.viewOnly()).toBe(false);
		put('stock/held', {
			items: [],
			total: 0,
			counts: {},
			reminderDays: 30,
			scope: { locationId: 'bar', inReach: false },
		});
		expect(c.viewOnly()).toBe(true);
		expect(c.viewOnlyNote()).toBe('stock_view_only(Barasat &lt;warehouse&gt;|<b>tr_request_stock</b>)');
		put('stock/held', undefined);
		expect(c.viewOnlyNote()).toBe('stock_view_only(|<b>tr_request_stock</b>)');
	});
});

describe('All Stock opened by a link that names a location (§8)', () => {
	it('starts on the linked location instead of the header’s', () => {
		const linked = make(StockList, 'bar');
		expect(linked.c.locationId()).toBe('bar');
		const plain = make(StockList);
		expect(plain.c.locationId()).toBe('mad');
	});
});
