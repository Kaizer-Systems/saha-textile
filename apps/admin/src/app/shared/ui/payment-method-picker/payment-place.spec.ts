import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { of, throwError } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { LocationsGateway } from '@core/locations/locations.gateway';
import { choose, chosenIn, nameOf, optionsOf } from '@shared/ui/select/select.testing';

import { NOT_AT_A_STORE, PAYMENT_PLACE_KEY, PaymentPlaceComponent } from './payment-place';

/** Brief 26 revision 11 (Q-b, K3): "Where was this payment taken?", asked only on All locations. */

@Component({
	imports: [PaymentPlaceComponent],
	template: `
		<app-payment-place
			idPrefix="pay"
			[fixed]="fixed()"
			[(place)]="place"
		/>
	`,
})
class Host {
	readonly fixed = signal<string | null | undefined>(undefined);
	readonly place = signal<string | null | undefined>(undefined);
}

const STORES = [
	{ id: 'loc_b', name: 'Behala store', active: true, store: true },
	{ id: 'loc_w', name: 'Warehouse', active: true, store: false },
	{ id: 'loc_x', name: 'Closed store', active: false, store: true },
	{ id: 'loc_g', name: 'Gariahat store', active: true, store: true },
];

function setup(options: { chip?: unknown; list?: unknown[] | 'fails'; fixed?: string | null } = {}) {
	const locations = {
		chip: vi.fn(() => (options.chip === undefined ? throwError(() => new Error('down')) : of(options.chip))),
		list: vi.fn(() =>
			options.list === 'fails' ? throwError(() => new Error('down')) : of(options.list ?? STORES),
		),
	};
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		imports: [Host, TranslocoTestingModule.forRoot({ langs: { en: {} } })],
		providers: [{ provide: LocationsGateway, useValue: locations }],
	});
	const fixture = TestBed.createComponent(Host);
	const host = fixture.componentInstance;
	if (options.fixed !== undefined) host.fixed.set(options.fixed);
	const settle = async () => {
		for (let i = 0; i < 3; i++) {
			fixture.detectChanges();
			await fixture.whenStable();
			// The gateways answer through a few promise turns; a macrotask lets them all land.
			await new Promise((done) => setTimeout(done));
		}
		fixture.detectChanges();
	};
	const place = () => fixture.debugElement.children[0]?.componentInstance as PaymentPlaceComponent;
	return { fixture, host, locations, settle, place, element: fixture.nativeElement as HTMLElement };
}

afterEach(() => {
	localStorage.clear();
	vi.restoreAllMocks();
});

describe('where a payment was taken', () => {
	it('uses a place the screen already knows, and never asks', async () => {
		const counter = setup({ fixed: 'loc_b' });
		await counter.settle();
		expect([counter.host.place(), counter.place().asking()]).toEqual(['loc_b', false]);
		expect(counter.locations.chip).not.toHaveBeenCalled();
		expect(counter.element.querySelector('app-payment-place')?.classList.contains('d-none')).toBe(true);
		const online = setup({ fixed: null });
		await online.settle();
		expect(online.host.place()).toBeNull();
	});

	it('uses the header chip’s store unasked', async () => {
		const { host, locations, settle } = setup({
			chip: { allLocations: false, current: { id: 'loc_g', name: 'Gariahat store', shortCode: 'G' } },
		});
		await settle();
		expect(host.place()).toBe('loc_g');
		expect(locations.list).not.toHaveBeenCalled();
	});

	it('asks on All locations, with the open stores and “Not at a store”, and remembers the answer here', async () => {
		const { host, place, settle, element } = setup({ chip: { allLocations: true, current: null } });
		await settle();
		expect(place().asking()).toBe(true);
		expect(place().stores()).toEqual([
			{ id: 'loc_b', name: 'Behala store' },
			{ id: 'loc_g', name: 'Gariahat store' },
		]);
		expect(host.place()).toBeUndefined();
		const list = element.querySelector('#pay_place');
		expect(optionsOf(list)).toHaveLength(4);
		// Its own label names it (this language has no words, so the key stands after its code).
		expect([chosenIn(list), nameOf(list)]).toEqual(['', 'en.pm_place_label']);
		expect(element.querySelector('app-payment-place')?.classList.contains('col-12')).toBe(true);
		choose(list, 'loc_g');
		await settle();
		expect(host.place()).toBe('loc_g');
		expect(localStorage.getItem(PAYMENT_PLACE_KEY)).toBe('loc_g');
		place().choose(NOT_AT_A_STORE);
		expect(host.place()).toBeNull();
		place().choose('');
		expect([host.place(), localStorage.getItem(PAYMENT_PLACE_KEY)]).toEqual([undefined, NOT_AT_A_STORE]);
	});

	it('starts from the last answer here when it is still a choice', async () => {
		for (const [kept, expected] of [
			[NOT_AT_A_STORE, null],
			['loc_b', 'loc_b'],
			['loc_x', undefined],
		] as const) {
			localStorage.setItem(PAYMENT_PLACE_KEY, kept);
			const { host, settle } = setup({ chip: { allLocations: true, current: null } });
			await settle();
			expect(host.place()).toBe(expected);
		}
	});

	it('asks with no stores when the chip and the list can’t be read, and works on in a window that keeps nothing', async () => {
		vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
			throw new Error('private window');
		});
		vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
			throw new Error('private window');
		});
		const { host, place, settle } = setup({ list: 'fails' });
		await settle();
		expect([place().asking(), place().stores()]).toEqual([true, []]);
		place().choose(NOT_AT_A_STORE);
		expect(host.place()).toBeNull();
	});

	it('works the place out once, and follows a place the screen sets later', async () => {
		const { host, locations, place, settle } = setup({ chip: { allLocations: true, current: null } });
		await settle();
		host.fixed.set('loc_b');
		await settle();
		expect([host.place(), place().asking()]).toEqual(['loc_b', false]);
		host.fixed.set(undefined);
		await settle();
		expect(locations.chip).toHaveBeenCalledTimes(1);
	});
});
