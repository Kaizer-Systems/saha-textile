import { Component, inject, input } from '@angular/core';

import { TranslocoModule } from '@jsverse/transloco';
import {
	NgbDropdown,
	NgbDropdownButtonItem,
	NgbDropdownItem,
	NgbDropdownMenu,
	NgbDropdownToggle,
} from '@ng-bootstrap/ng-bootstrap';
import { injectQuery, QueryClient } from '@tanstack/angular-query-experimental';
import { firstValueFrom } from 'rxjs';

import { LOCATION_KEYS, LocationsGateway } from '@core/locations/locations.gateway';

/**
 * The header's location chip (accounts brief L2, L3; owner-approved 2026-11-23). Owners and admins switch the
 * location or pick All locations, and every list follows (the API enforces it); staff see a fixed chip with a lock.
 * Every other active location is listed too (brief "Locations, refunds and money from abroad" §3, approved
 * 2026-12-07): greyed with a lock and never picked, its hover saying the reader has no access there.
 * Built from ngbDropdown, as the language switch is; no styles of its own.
 *
 * Users and Roles round 3 (as decided 23 Dec 2026): the pill moves for anyone with two or more locations, and never
 * decides what the server allows. Its list is in parts: the locations the person works at, then the ones they can
 * only look at, each with an eye. A look-only location is listed and not picked: the server does not move the pill
 * there (`PUT /admin/me/location` takes a Works here location, or every location for those who have it).
 */
@Component({
	selector: 'app-location-chip',
	imports: [TranslocoModule, NgbDropdown, NgbDropdownToggle, NgbDropdownMenu, NgbDropdownItem, NgbDropdownButtonItem],
	templateUrl: './location-chip.html',
})
export class LocationChipComponent {
	/**
	 * The short form for the top bar of a tablet or a phone: the pin with the location's short code, opening the same
	 * list. Below desktop width there was no way to see or change the location at all (Users and Roles round 3).
	 */
	readonly compact = input(false);

	private readonly gateway = inject(LocationsGateway);
	private readonly queryClient = inject(QueryClient);
	readonly query = injectQuery(() => ({
		queryKey: LOCATION_KEYS.chip,
		queryFn: () => firstValueFrom(this.gateway.chip()),
	}));

	async pick(locationId: string | null): Promise<void> {
		const chip = await firstValueFrom(this.gateway.switchTo(locationId));
		this.queryClient.setQueryData(LOCATION_KEYS.chip, chip);
		// Every list follows the chip: refetch whatever is on screen.
		await this.queryClient.invalidateQueries({ predicate: (q) => q.queryKey[0] !== 'locations' });
	}
}
