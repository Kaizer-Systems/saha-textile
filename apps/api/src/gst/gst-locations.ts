import { Inject, Injectable } from '@nestjs/common';
import type { Location } from '@saha-textile/contracts';
import {
	defaultStockLocation,
	locationsUnder,
	type CompanyRepository,
	type HomeRegistration,
	type LocationRepository,
	type ShopDetailsRepository,
} from '@saha-textile/core-domain';

import { COMPANY_REPOSITORY, LOCATION_REPOSITORY, SHOP_DETAILS_REPOSITORY } from '../infra/tokens';

/** Every location, and which of them fall under one GST registration. */
export interface GstPlaces {
	all: Location[];
	home: HomeRegistration | null;
	/** The locations under the registration asked for (core `locationsUnder`). */
	here: Set<string>;
}

/**
 * Audit V-02: the GST returns' inputs read a GSTIN's locations by the same rule its sales and transfers follow: a
 * location's own link, else the home registration (the default stock location's) for a location in its State.
 */
@Injectable()
export class GstLocations {
	constructor(
		@Inject(LOCATION_REPOSITORY) private readonly locations: Pick<LocationRepository, 'list'>,
		@Inject(SHOP_DETAILS_REPOSITORY) private readonly shop: Pick<ShopDetailsRepository, 'get'>,
		@Inject(COMPANY_REPOSITORY)
		private readonly company: Pick<CompanyRepository, 'getRegistration' | 'findRegistrationByGstin'>,
	) {}

	/**
	 * The shop's own registration, which locations without a link of their own fall under in its State: the one the
	 * default stock location is linked to, by its id, so editing a GSTIN's text never moves it (audit 2 B-05); only when
	 * that location has no link, the one whose GSTIN is on Shop details, as invoices fall back to.
	 */
	private async home(all: readonly Location[]): Promise<HomeRegistration | null> {
		const linked = all.find((l) => l.id === defaultStockLocation(all))?.gstRegistrationId;
		const gstin = linked ? null : (await this.shop.get())?.gstin?.trim();
		const registration = linked
			? await this.company.getRegistration(linked)
			: gstin
				? await this.company.findRegistrationByGstin(gstin)
				: null;
		return registration ? { id: registration.id, stateCode: registration.stateCode } : null;
	}

	async under(gstRegistrationId: string): Promise<GstPlaces> {
		const all = await this.locations.list();
		const home = await this.home(all);
		return { all, home, here: locationsUnder(gstRegistrationId, all, home) };
	}
}
