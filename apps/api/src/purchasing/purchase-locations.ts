import { type BadRequestException, Inject, Injectable } from '@nestjs/common';
import type { GstRegistration, Location, PurchasePlace, StockPlace } from '@saha-textile/contracts';
import {
	type CompanyRepository,
	type LocationRepository,
	type ShopDetailsRepository,
	type StockMovementRefusedError,
	type StockPlaceFilter,
	defaultStockLocation,
	termsOn,
} from '@saha-textile/core-domain';

import type { AuthenticatedPrincipal } from '../auth/session.guard';
import { GstLocations } from '../gst/gst-locations';
import { COMPANY_REPOSITORY, LOCATION_REPOSITORY, SHOP_DETAILS_REPOSITORY } from '../infra/tokens';
import { listReach, seeListOr } from '../locations/location-reach.guard';
import { LocationsService } from '../locations/locations.service';
import { refuse, stockShortHere } from './purchasing-support';

/**
 * Purchases tied to a location (brief "Locations, refunds and money from abroad" §1, approved 2026-12-07): a purchase
 * order's Deliver to, a purchase entry's Received at, a return's Sent from and a stock adjustment's place are each one
 * of the business's active locations that hold stock, in the person's reach (V-19). The goods' GST follows the
 * registration the receiving location falls under by the books' one rule (audit V-02, review P2; `GstLocations`): its
 * own registration when it has one (Agartala is in Tripura), else the home registration, whose GSTIN is on Shop
 * details, for a location in the home registration's State. A location in another State with no registration of its
 * own falls under none by that rule; until the owner decides V-02 (refuse business there, or require a link on every
 * location) its purchases still follow the home registration, as before, so nothing new is refused.
 */
@Injectable()
export class PurchaseLocations {
	private readonly gst: GstLocations;

	constructor(
		@Inject(LOCATION_REPOSITORY) private readonly locations: Pick<LocationRepository, 'list'>,
		@Inject(LocationsService) private readonly reach: Pick<LocationsService, 'scope'>,
		@Inject(COMPANY_REPOSITORY)
		private readonly company: Pick<CompanyRepository, 'getRegistration' | 'findRegistrationByGstin'>,
		@Inject(SHOP_DETAILS_REPOSITORY) shop: Pick<ShopDetailsRepository, 'get'>,
	) {
		this.gst = new GstLocations(locations, shop, company);
	}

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

	/**
	 * The stock screens' locations (brief "Locations, refunds and money from abroad" §2–3, approved 2026-12-07): every
	 * active location that holds stock, marked where the reader works. Quantities everywhere are open to anyone who
	 * may see stock; cost and changes only where they work.
	 */
	async forStock(principal: AuthenticatedPrincipal | undefined): Promise<StockPlace[]> {
		const [scope, all] = await Promise.all([this.reach.scope(principal), this.locations.list()]);
		const home = defaultStockLocation(all);
		return all
			.filter((l) => l.active && l.warehouse)
			.map((l) => ({
				id: l.id,
				name: l.name,
				shortCode: l.shortCode,
				inReach: scope.ids.includes(l.id),
				isDefault: l.id === home,
			}));
	}

	/**
	 * §2–3: what All Stock shows this reader, for one location or (null) All locations. A location must be an active
	 * one that holds stock; `at` reads it (the default location also holds stock and cost placed before locations).
	 * `inReach`: they work there (on All, anywhere), so they may change its stock and see its cost; `everywhere`: they
	 * work at every location, so All locations shows them its cost; `reach` and `home` place a cost layer.
	 */
	async stockView(
		locationId: string | null,
		principal: AuthenticatedPrincipal | undefined,
	): Promise<{
		at: StockPlaceFilter | null;
		inReach: boolean;
		everywhere: boolean;
		reach: string[];
		home: string | null;
	}> {
		const [scope, all] = await Promise.all([this.reach.scope(principal), this.locations.list()]);
		const places = all.filter((l) => l.active && l.warehouse);
		const reach = places.filter((l) => scope.ids.includes(l.id)).map((l) => l.id);
		const home = defaultStockLocation(all);
		const everywhere = reach.length === places.length;
		if (!locationId) return { at: null, inReach: reach.length > 0, everywhere, reach, home };
		if (!places.some((l) => l.id === locationId))
			throw refuse('location_unknown', 'Pick a location that holds stock.', 'locationId');
		return {
			at: { locationId, orUnplaced: locationId === home },
			inReach: reach.includes(locationId),
			everywhere,
			reach,
			home,
		};
	}

	/**
	 * V-19 and Users and Roles round 3: the location ids a list shows this person, or null for every location: the
	 * locations they may see (look-only ones included) from the place guard, else the ones they work at.
	 */
	async listReach(principal: AuthenticatedPrincipal | undefined): Promise<string[] | null> {
		return seeListOr(principal, listReach(await this.reach.scope(principal)));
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
				throw refuse('location_out_of_scope', 'You do not work at that location.', field);
		}
		return location;
	}

	/** A location's name, for a refusal's words; null when it is not known. */
	async placeName(id: string | null | undefined): Promise<string | null> {
		if (!id) return null;
		return (await this.locations.list()).find((location) => location.id === id)?.name ?? null;
	}

	/**
	 * The refusal for a move its place could not cover, saying how many are there now; null when the error is not a
	 * place's own refusal (the caller then says what it always said).
	 */
	async shortHere(
		error: StockMovementRefusedError,
		of: { sku: string; soldBy: 'piece' | 'metre' } | undefined,
	): Promise<BadRequestException | null> {
		if (!error.here || !of) return null;
		return stockShortHere({ ...of, place: await this.placeName(error.here.locationId), here: error.here });
	}

	/**
	 * V-02 (P2): the id of the registration a location falls under (see the class note), or null with none
	 * (`GstLocations.registrationIdAt`). A purchase return's debit note and delivery challan are numbered in that
	 * registration's series (owner, 23 Dec 2026: one DC series, then one DN series).
	 */
	async registrationIdAt(location: Pick<Location, 'id'>): Promise<string | null> {
		return this.gst.registrationIdAt(location.id);
	}

	/** V-02 (P2): the registration goods received at a location fall under (see the class note), or null with none. */
	private async registrationAt(location: Pick<Location, 'id'>): Promise<GstRegistration | null> {
		const id = await this.registrationIdAt(location);
		return id ? this.company.getRegistration(id) : null;
	}

	/**
	 * The State a bill's GST follows: the State of the registration the receiving location falls under, or null when it
	 * falls under none that can be read (the bill then waits for the shop's GSTIN, MC-05).
	 */
	async ownState(location: Pick<Location, 'id'>): Promise<string | null> {
		return (await this.registrationAt(location))?.stateCode ?? null;
	}

	/** G2: whether the GSTIN receiving the goods is under composition on a day (no input credit then). */
	async underComposition(location: Pick<Location, 'id'>, day: string): Promise<boolean> {
		const registration = await this.registrationAt(location);
		return !!registration && termsOn(registration, day)?.kind === 'composition';
	}
}
