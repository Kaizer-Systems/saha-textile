import { Inject, Injectable } from '@nestjs/common';
import type { Location } from '@saha-textile/contracts';
import {
	locationsUnder,
	registrationOfLocation,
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
 * Audit V-02: the one place that says which GST registration a location's business falls under (core
 * `registrationOfLocation`): its own link, else the home registration for a location in the home registration's State,
 * else none. The GST returns read every GSTIN's locations through it; `registrationOf` is the resolver sales, purchases,
 * expense bills and transfers are to call (review R P2), so every part of the books uses one rule.
 */
@Injectable()
export class GstLocations {
	constructor(
		@Inject(LOCATION_REPOSITORY) private readonly locations: Pick<LocationRepository, 'list'>,
		@Inject(SHOP_DETAILS_REPOSITORY) private readonly shop: Pick<ShopDetailsRepository, 'get'>,
		@Inject(COMPANY_REPOSITORY) private readonly company: Pick<CompanyRepository, 'findRegistrationByGstin'>,
	) {}

	/**
	 * The home registration: the one whose GSTIN is on Settings › Shop details, the principal place of business that
	 * invoices and printed documents already name for a location with no registration of its own. Null without one.
	 */
	async home(): Promise<HomeRegistration | null> {
		const gstin = (await this.shop.get())?.gstin?.trim();
		const registration = gstin ? await this.company.findRegistrationByGstin(gstin) : null;
		return registration ? { id: registration.id, stateCode: registration.stateCode } : null;
	}

	/** Read one after the other: a transfer's or an invoice's step asks too, and a step takes one read at a time. */
	private async read(): Promise<Pick<GstPlaces, 'all' | 'home'>> {
		const all = await this.locations.list();
		return { all, home: await this.home() };
	}

	/** Every location and which of them fall under a registration. */
	async under(gstRegistrationId: string): Promise<GstPlaces> {
		const { all, home } = await this.read();
		return { all, home, here: locationsUnder(gstRegistrationId, all, home) };
	}

	/** The registration a location's business falls under, or null when it falls under none (or is unknown). */
	async registrationOf(locationId: string): Promise<string | null> {
		const { all, home } = await this.read();
		const location = all.find((l) => l.id === locationId);
		return location ? registrationOfLocation(location, home) : null;
	}

	/**
	 * The registration a location's documents are issued and numbered under: the one it falls under by
	 * `registrationOf`, else the home registration (a location in another State with no registration of its own, or
	 * one no longer listed, until the owner decides V-02), else null with no home. Sales invoices, purchases, a purchase
	 * return's debit note and challan and a stock transfer's challan all take it, so each GSTIN keeps one series of each
	 * document (owner, 23 Dec 2026: one DC series, one DN series).
	 */
	async registrationIdAt(locationId: string): Promise<string | null> {
		const { all, home } = await this.read();
		const location = all.find((l) => l.id === locationId);
		return (location ? registrationOfLocation(location, home) : null) ?? home?.id ?? null;
	}
}
