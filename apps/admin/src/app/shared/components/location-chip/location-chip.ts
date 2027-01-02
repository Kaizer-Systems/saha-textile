import { afterNextRender, Component, type ElementRef, inject, Injector, input, signal, viewChild } from '@angular/core';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import {
	NgbDropdown,
	NgbDropdownButtonItem,
	NgbDropdownItem,
	NgbDropdownMenu,
	NgbDropdownToggle,
} from '@ng-bootstrap/ng-bootstrap';
import { lostCodeOf } from '@saha-textile/http-transport';
import { injectQuery, QueryClient } from '@tanstack/angular-query-experimental';
import { firstValueFrom } from 'rxjs';

import { refusalKey } from '@core/admin-users/refusals';
import { LOCATION_KEYS, LocationsGateway } from '@core/locations/locations.gateway';
import { NotificationService } from '@data-access/services/notification.service';

import type { LocationChip } from '@saha-textile/contracts';

/** Past this many locations the open list gets a search box (brief "Dropdowns, alerts and screen polish", header). */
const SEARCH_PAST = 10;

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
 *
 * The open list is about eight rows tall and scrolls; with more than ten locations it has a search box, which finds a
 * location by its name or its short code.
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

	/** What is typed in the list's search box. */
	readonly words = signal('');
	private readonly find = viewChild<ElementRef<HTMLInputElement>>('find');

	private readonly injector = inject(Injector);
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

	/** The locations the open list shows: each one, or the ones the typed words are in. */
	matching(chip: LocationChip) {
		const lookOnly = chip.lookOnly ?? [];
		const total = chip.choices.length + lookOnly.length + chip.elsewhere.length;
		const words = this.words().trim().toLowerCase();
		const found = <T extends { name: string; shortCode: string }>(places: readonly T[]) =>
			places.filter((place) => `${place.name} ${place.shortCode}`.toLowerCase().includes(words));
		const shown = {
			choices: found(chip.choices),
			lookOnly: found(lookOnly),
			elsewhere: found(chip.elsewhere),
		};
		return {
			...shown,
			total,
			searched: total > SEARCH_PAST,
			none: !!words && !shown.choices.length && !shown.lookOnly.length && !shown.elsewhere.length,
		};
	}

	/** Each opening starts with the whole list, ready to type in the search box where there is one. */
	opened(open: boolean): void {
		if (!open) return;
		this.words.set('');
		afterNextRender({ read: () => this.find()?.nativeElement.focus() }, { injector: this.injector });
	}

	async pick(locationId: string | null): Promise<void> {
		let chip: LocationChip;
		try {
			chip = await firstValueFrom(this.gateway.switchTo(locationId));
		} catch (error) {
			// No answer came, or the location is no longer one of theirs: say so, and read the pill again.
			const key = lostCodeOf(error) ?? refusalKey(error);
			this.notifier.showError(this.transloco.translate(key ?? 'ur_refused_location_switch_refused'));
			await this.queryClient.invalidateQueries({ queryKey: LOCATION_KEYS.chip });
			return;
		}
		this.queryClient.setQueryData(LOCATION_KEYS.chip, chip);
		// Every list follows the chip: refetch whatever is on screen.
		await this.queryClient.invalidateQueries({ predicate: (q) => q.queryKey[0] !== 'locations' });
	}
}
