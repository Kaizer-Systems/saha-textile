import { type Signal, computed, inject } from '@angular/core';

import { placeAddress } from '@saha-textile/core-domain/company';
import { injectQuery } from '@tanstack/angular-query-experimental';
import { firstValueFrom } from 'rxjs';

import { LOCATION_KEYS, LocationsGateway } from '@core/locations/locations.gateway';
import { PURCHASING_KEYS, PurchasingGateway } from '@core/purchasing/purchasing.gateway';

import type { PurchasePlace, PurchaseTaxType } from '@saha-textile/contracts';

/**
 * Purchases tied to a location (brief "Locations, refunds and money from abroad" §1, approved 2026-12-07): the
 * reader's active locations that hold stock, the choices for Deliver to, Received at and Sent from, and the location
 * the header is on. Read once and shared through the query cache.
 */
export function injectPurchasePlaces() {
	const gateway = inject(PurchasingGateway);
	const locations = inject(LocationsGateway);
	const places = injectQuery(() => ({
		queryKey: PURCHASING_KEYS.places,
		queryFn: () => firstValueFrom(gateway.places()),
	}));
	// The header's location chip: the same query it reads.
	const chip = injectQuery(() => ({
		queryKey: LOCATION_KEYS.chip,
		queryFn: () => firstValueFrom(locations.chip()),
	}));
	return purchasePlacesFrom(
		computed(() => places.data() ?? []),
		computed(() => chip.data()?.current?.id ?? null),
	);
}

/** The purchase forms' view of the reader's locations and the header's location. */
export function purchasePlacesFrom(list: Signal<PurchasePlace[]>, current: Signal<string | null>) {
	const byId = (id: string | null | undefined) => list().find((place) => place.id === id) ?? null;
	return {
		list,
		/** With one location, it is filled in and fixed. */
		fixed: computed(() => list().length === 1),
		/** The location picked in the header; none on All locations. */
		current,
		/** The default stock location, when the reader may pick it. */
		home: computed(() => list().find((place) => place.isDefault)?.id ?? null),
		byId,
		/** A location's name, or a dash for one the reader can't pick (closed, or before locations). */
		nameOf: (id: string | null | undefined) => byId(id)?.name ?? '—',
		/** The address printed for a location, as the purchase order prints Deliver to. */
		addressOf: (id: string | null | undefined) => {
			const place = byId(id);
			return place ? placeAddress(place) : '';
		},
		/** The first of `preferred` the reader may pick, else their first location; '' while there is none. */
		pick: (...preferred: ReadonlyArray<string | null | undefined>) =>
			preferred.find((id) => !!byId(id)) ?? list()[0]?.id ?? '',
	};
}

export type PurchasePlaces = ReturnType<typeof injectPurchasePlaces>;

/**
 * §1: a bill's GST follows the State of the GSTIN that receives the goods: a location's own registration
 * (Agartala, Tripura), else the company's, which the supplier's own tax type already reflects.
 */
export function receivingTaxType(
	supplier: { kind: string; stateCode: string; taxType: PurchaseTaxType } | null,
	place: Pick<PurchasePlace, 'ownGstin' | 'stateCode'> | null,
): PurchaseTaxType | null {
	if (!supplier) return null;
	if (!place?.ownGstin) return supplier.taxType;
	if (supplier.kind !== 'regular') return 'none';
	return supplier.stateCode === place.stateCode ? 'intra_state' : 'inter_state';
}
