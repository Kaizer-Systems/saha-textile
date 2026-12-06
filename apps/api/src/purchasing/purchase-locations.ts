import { Inject, Injectable } from '@nestjs/common';
import type { Location, PurchasePlace } from '@saha-textile/contracts';
import {
	type CompanyRepository,
	type LocationRepository,
	defaultStockLocation,
	termsOn,
} from '@saha-textile/core-domain';

import type { AuthenticatedPrincipal } from '../auth/session.guard';
import { COMPANY_REPOSITORY, LOCATION_REPOSITORY } from '../infra/tokens';
import { listReach } from '../locations/location-reach.guard';
import { LocationsService } from '../locations/locations.service';
import { PurchasingSupport, refuse } from './purchasing-support';

/**
 * Purchases tied to a location (brief "Locations, refunds and money from abroad" §1, approved 2026-12-07): a purchase
 * order's Deliver to, a purchase entry's Received at, a return's Sent from and a stock adjustment's place are each one
 * of the business's active locations that hold stock, in the person's reach (V-19). The goods' GST follows the
 * receiving location's own registration when it has one (Agartala is in Tripura), else the company's.
 */
@Injectable()
export class PurchaseLocations {
	constructor(
		@Inject(LOCATION_REPOSITORY) private readonly locations: Pick<LocationRepository, 'list'>,
		@Inject(LocationsService) private readonly reach: Pick<LocationsService, 'scope'>,
		@Inject(COMPANY_REPOSITORY) private readonly company: Pick<CompanyRepository, 'getRegistration'>,
		@Inject(PurchasingSupport) private readonly support: Pick<PurchasingSupport, 'buyerUnderComposition'>,
	) {}

	/** The active locations that hold stock. */
	private async stockPlaces(): Promise<Location[]> {
		return (await this.locations.list()).filter((location) => location.active && location.warehouse);
	}

	/** The default stock location (the first warehouse that ships online), or null while there is none. */
	async defaultId(): Promise<string | null> {
		return defaultStockLocation(await this.locations.list());
	}

	/** The locations a purchase form offers this person: the active ones that hold stock, in their reach. */
	async forReader(principal: AuthenticatedPrincipal | undefined): Promise<PurchasePlace[]> {
		const [scope, all] = await Promise.all([this.reach.scope(principal), this.locations.list()]);
		const home = defaultStockLocation(all);
		return all
			.filter((l) => l.active && l.warehouse && (scope.all || scope.ids.includes(l.id)))
			.map((l) => ({
				id: l.id,
				name: l.name,
				shortCode: l.shortCode,
				address: l.address,
				city: l.city,
				stateCode: l.stateCode,
				pin: l.pin,
				ownGstin: !!l.gstRegistrationId,
				isDefault: l.id === home,
			}));
	}

	/** V-19: the location ids a list shows this person, or null for every location. */
	async listReach(principal: AuthenticatedPrincipal | undefined): Promise<string[] | null> {
		return listReach(await this.reach.scope(principal));
	}

	/**
	 * The location a purchase names, checked: it must be an active location that holds stock and, when a person
	 * chose it, one in their reach. A step the system takes (a copy, the reorder list) passes no person.
	 */
	async place(id: string, principal: AuthenticatedPrincipal | null | undefined, field: string): Promise<Location> {
		const location = (await this.stockPlaces()).find((row) => row.id === id);
		if (!location) throw refuse('location_unknown', 'Pick one of your locations that holds stock.', field);
		if (principal) {
			const scope = await this.reach.scope(principal);
			if (!scope.all && !scope.ids.includes(id))
				throw refuse('location_out_of_reach', 'You do not work at that location.', field);
		}
		return location;
	}

	/**
	 * Where a person's stock change happens when the screen names no place: the location picked in the header, else
	 * their first location that holds stock, else (for someone who sees every location) the default stock location.
	 */
	async forPerson(principal: AuthenticatedPrincipal | undefined): Promise<string | null> {
		const [scope, places] = await Promise.all([this.reach.scope(principal), this.stockPlaces()]);
		const held = (id: string | null) => places.find((place) => place.id === id)?.id;
		const first = scope.all ? undefined : places.find((place) => scope.ids.includes(place.id))?.id;
		return held(scope.current) ?? first ?? defaultStockLocation(places);
	}

	/** The State a bill's GST follows: the receiving location's own registration's, or null for the company's. */
	async ownState(location: Pick<Location, 'gstRegistrationId'>): Promise<string | null> {
		if (!location.gstRegistrationId) return null;
		return (await this.company.getRegistration(location.gstRegistrationId))?.stateCode ?? null;
	}

	/** G2: whether the GSTIN receiving the goods is under composition on a day (no input credit then). */
	async underComposition(location: Pick<Location, 'gstRegistrationId'>, day: string): Promise<boolean> {
		if (!location.gstRegistrationId) return this.support.buyerUnderComposition(day);
		const registration = await this.company.getRegistration(location.gstRegistrationId);
		return !!registration && termsOn(registration, day)?.kind === 'composition';
	}
}
