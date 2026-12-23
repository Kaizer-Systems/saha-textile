import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';

import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { of } from 'rxjs';
import { describe, expect, it } from 'vitest';

import { LocationsGateway } from '@core/locations/locations.gateway';
import { PurchasingGateway } from '@core/purchasing/purchasing.gateway';

import { injectPurchasePlaces, purchasePlacesFrom, receivingTaxType } from './purchase-places';

import type { PurchasePlace } from '@saha-textile/contracts';

/** Purchases tied to a location (brief "Locations, refunds and money from abroad" §1, approved 7 Dec 2026). */
const place = (over: Partial<PurchasePlace> = {}): PurchasePlace => ({
	id: 'loc_mad',
	name: 'Madhyamgram store (test)',
	shortCode: 'MAD',
	address: '12 Jessore Road',
	city: 'Madhyamgram',
	stateCode: '19',
	pin: '700129',
	ownGstin: false,
	isDefault: false,
	...over,
});
const AGA = place({
	id: 'loc_aga',
	name: 'Agartala store',
	address: 'Colonel Chowmuhani',
	city: 'Agartala',
	stateCode: '16',
	pin: '799001',
	ownGstin: true,
});

describe('the purchase forms’ locations', () => {
	it('reads the reader’s locations and the header’s location through the query cache', async () => {
		TestBed.resetTestingModule();
		TestBed.configureTestingModule({
			providers: [
				provideTanStackQuery(new QueryClient({ defaultOptions: { queries: { retry: false } } })),
				{ provide: PurchasingGateway, useValue: { places: () => of([place(), AGA]) } },
				{ provide: LocationsGateway, useValue: { chip: () => of({ current: { id: 'loc_aga' } }) } },
			],
		});
		const places = TestBed.runInInjectionContext(() => injectPurchasePlaces());
		expect([places.list(), places.current()]).toEqual([[], null]);
		TestBed.tick();
		await new Promise((resolve) => setTimeout(resolve, 0));
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(places.list().map((row) => row.id)).toEqual(['loc_mad', 'loc_aga']);
		expect(places.current()).toBe('loc_aga');
	});

	it('names, addresses and picks a location; one location is fixed', () => {
		const list = signal([place(), AGA]);
		const places = purchasePlacesFrom(list, signal(null));
		expect([places.nameOf('loc_aga'), places.nameOf('loc_gone'), places.nameOf(null)]).toEqual([
			'Agartala store',
			'—',
			'—',
		]);
		expect(places.addressOf('loc_mad')).toBe('12 Jessore Road, Madhyamgram, West Bengal 700129');
		expect(places.addressOf('loc_gone')).toBe('');
		expect(places.pick('loc_gone', null, 'loc_aga')).toBe('loc_aga');
		expect(places.pick(undefined)).toBe('loc_mad');
		expect(places.fixed()).toBe(false);
		expect(places.home()).toBeNull();
		list.set([place({ isDefault: true }), AGA]);
		expect(places.home()).toBe('loc_mad');
		list.set([AGA]);
		expect(places.fixed()).toBe(true);
		list.set([]);
		expect(places.pick('loc_aga')).toBe('');
	});

	it('works the bill’s GST out on the receiving location’s own GSTIN, else the supplier’s own tax type', () => {
		const supplier = { kind: 'regular', stateCode: '19', taxType: 'intra_state' as const };
		expect(receivingTaxType(null, AGA)).toBeNull();
		expect(receivingTaxType(supplier, null)).toBe('intra_state');
		expect(receivingTaxType(supplier, place())).toBe('intra_state');
		expect(receivingTaxType(supplier, AGA)).toBe('inter_state');
		expect(receivingTaxType({ ...supplier, stateCode: '16', taxType: 'inter_state' }, AGA)).toBe('intra_state');
		expect(receivingTaxType({ ...supplier, kind: 'composition', taxType: 'none' }, AGA)).toBe('none');
	});
});
