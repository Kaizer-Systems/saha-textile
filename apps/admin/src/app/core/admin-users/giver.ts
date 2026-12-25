import { computed, inject, type Signal } from '@angular/core';

import { placeReach } from '@saha-textile/core-domain/access';
import { injectQuery } from '@tanstack/angular-query-experimental';
import { firstValueFrom } from 'rxjs';

import { LOCATION_KEYS, LocationsGateway } from '@core/locations/locations.gateway';
import { AuthStore } from '@core/state/auth.store';

import type { Giver, PlaceReach } from '@saha-textile/core-domain';

/**
 * The signed-in person as a giver of access (Users and Roles, the grant rules): what they hold, their level, whether
 * they are an Administrator, and where they may look and act. The Users and Roles screens put it through the SAME
 * pure rules the server applies (`mayGiveRole`, `mayGivePermissions`, `placesRefusal` in core), so a screen offers
 * only what the server will accept. The server still decides: this only keeps a refusal from being offered.
 *
 * "Administrator" is the sign-in answer's own word (`/auth/admin/me`, the server's one resolver), kept with the
 * session; it is never read from the level, which a Store manager shares, and needs no right to see users.
 */
export interface SignedInGiver extends Giver {
	userId: string;
	/** Null until the person's own locations are read (they need "See Settings pages"); then where they may give. */
	reach: PlaceReach | null;
	/** True once every read this answer leans on has come back. */
	ready: boolean;
}

export function injectGiver(): Signal<SignedInGiver> {
	const auth = inject(AuthStore);
	const locations = inject(LocationsGateway);
	const userId = computed(() => auth.user()?.id ?? '');
	const mayReadLocations = computed(() => auth.permissions().includes('setting.index'));

	const ownPlaces = injectQuery(() => ({
		queryKey: LOCATION_KEYS.user(userId()),
		queryFn: () => firstValueFrom(locations.adminUserLocations(userId())),
		enabled: !!userId() && mayReadLocations(),
	}));
	const allLocations = injectQuery(() => ({
		queryKey: LOCATION_KEYS.list,
		queryFn: () => firstValueFrom(locations.list()),
		enabled: mayReadLocations(),
	}));

	return computed<SignedInGiver>(() => {
		const administrator = auth.administrator();
		const places = ownPlaces.data();
		const list = allLocations.data();
		const reach =
			mayReadLocations() && places && list
				? placeReach(places, { administrator, activeIds: list.filter((l) => l.active).map((l) => l.id) })
				: null;
		return {
			userId: userId(),
			administrator,
			level: auth.user()?.role === 'admin' ? 'admin' : 'staff',
			permissions: auth.permissions(),
			reach,
			ready: !mayReadLocations() || reach !== null,
		};
	});
}
