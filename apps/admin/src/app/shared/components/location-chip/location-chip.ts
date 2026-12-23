import { Component, inject, input } from '@angular/core';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import {
	NgbDropdown,
	NgbDropdownButtonItem,
	NgbDropdownItem,
	NgbDropdownMenu,
	NgbDropdownToggle,
} from '@ng-bootstrap/ng-bootstrap';
import { injectQuery, QueryClient } from '@tanstack/angular-query-experimental';
import { firstValueFrom } from 'rxjs';

import { refusalKey } from '@core/admin-users/refusals';
import { LOCATION_KEYS, LocationsGateway } from '@core/locations/locations.gateway';
import { NotificationService } from '@data-access/services/notification.service';

import type { LocationChip } from '@saha-textile/contracts';

/**
 * The header's location chip (accounts brief L2, L3; owner-approved 2026-11-23). Owners and admins switch the
 * location or pick All locations, and every list follows (the API enforces it); staff see a fixed chip with a lock.
 * Every other active location is listed too (brief "Locations, refunds and money from abroad" §3, approved
 * 2026-12-07): greyed with a lock and never picked, its hover saying the reader has no access there.
 * Built from ngbDropdown, as the language switch is; no styles of its own.
 *
 * Users and Roles round 3 (as decided 23 Dec 2026): the pill moves for anyone with two or more locations, and never
 * decides what the server allows: it only narrows what the lists show. Its list starts with "All my locations" ("All
 * locations" for someone who has every one), then the locations the person works at (their Home marked), then the
 * ones they can only look at, each with an eye. A look-only location can be picked too: the pill then wears the eye
 * and says nothing can be changed there. A refused move says why in words.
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
	private readonly notifier = inject(NotificationService);
	private readonly transloco = inject(TranslocoService);
	private readonly queryClient = inject(QueryClient);
	readonly query = injectQuery(() => ({
		queryKey: LOCATION_KEYS.chip,
		queryFn: () => firstValueFrom(this.gateway.chip()),
	}));

	/** The pill sits on a location the person can only look at. */
	isLookOnly(chip: LocationChip): boolean {
		return !!chip.current && (chip.lookOnly ?? []).some((place) => place.id === chip.current?.id);
	}

	async pick(locationId: string | null): Promise<void> {
		let chip: LocationChip;
		try {
			chip = await firstValueFrom(this.gateway.switchTo(locationId));
		} catch (error) {
			// The move was refused (the location is no longer one of theirs): say so, and read the pill again.
			const key = refusalKey(error);
			this.notifier.showError(this.transloco.translate(key ?? 'ur_refused_location_switch_refused'));
			await this.queryClient.invalidateQueries({ queryKey: LOCATION_KEYS.chip });
			return;
		}
		this.queryClient.setQueryData(LOCATION_KEYS.chip, chip);
		// Every list follows the chip: refetch whatever is on screen.
		await this.queryClient.invalidateQueries({ predicate: (q) => q.queryKey[0] !== 'locations' });
	}
}
