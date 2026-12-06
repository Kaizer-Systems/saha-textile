import { type Signal, computed, inject } from '@angular/core';

import { injectQuery } from '@tanstack/angular-query-experimental';
import { firstValueFrom } from 'rxjs';

import { LOCATION_KEYS, LocationsGateway } from '@core/locations/locations.gateway';
import { STOCK_KEYS, StockGateway } from '@core/purchasing/stock.gateway';

import type { StockPlace } from '@saha-textile/contracts';

/**
 * The stock screens' locations (brief "Locations, refunds and money from abroad" §2–3, approved 2026-12-07): every
 * active location that holds stock, marked where the reader works, and the location the header is on. Read without
 * Settings rights (a Location manager has none), once, through the query cache.
 */
export function injectStockPlaces() {
	const gateway = inject(StockGateway);
	const locations = inject(LocationsGateway);
	const places = injectQuery(() => ({
		queryKey: STOCK_KEYS.places,
		queryFn: () => firstValueFrom(gateway.places()),
	}));
	// The header's location switch: the same query it reads.
	const chip = injectQuery(() => ({
		queryKey: LOCATION_KEYS.chip,
		queryFn: () => firstValueFrom(locations.chip()),
	}));
	return stockPlacesFrom(
		computed(() => places.data() ?? []),
		computed(() => chip.data()?.current?.id ?? null),
		computed(() => !places.isPending() && !chip.isPending()),
	);
}

/** The stock screens' view of the locations and the header's location. */
export function stockPlacesFrom(list: Signal<StockPlace[]>, current: Signal<string | null>, ready: Signal<boolean>) {
	return {
		list,
		/** Both reads answered: a screen that starts on the header's location waits for them. */
		ready,
		/** The locations the reader works at: theirs to change stock at. */
		mine: computed(() => list().filter((place) => place.inReach)),
		/** They work at every location: All locations is theirs too. */
		everywhere: computed(() => list().every((place) => place.inReach)),
		/** Where a stock screen starts: the header's location when it holds stock, else All locations (''). */
		start: computed(() => (list().some((place) => place.id === current()) ? (current() as string) : '')),
		/** A location's name ('' for one the list doesn't hold). */
		nameOf: (id: string | null | undefined) => list().find((place) => place.id === id)?.name ?? '',
	};
}

export type StockPlaces = ReturnType<typeof injectStockPlaces>;
