import type { GstRegistration, Location, Order, OrderLine, ShippingSettings } from '@saha-textile/contracts';

import { termsOn } from '../company/company-rules';
import { registrationOfLocation } from '../gst/location-gstin';
import { lutInForce } from '../invoicing/export-invoice';
import { defaultStockLocation } from '../locations/stock-location';
import { lineFrom } from '../orders/places';
import { countryAbroad } from '../shipping/abroad';
import { isExport } from '../shipping/export';

/**
 * The GST inside a sale that has no tax invoice yet, by the rules its invoice will be made under. Once the invoice is
 * issued its own line says the tax, and none of this is read.
 */
export interface SaleTaxSetup {
	/** The registration a location's sales are billed under, as `GstLocations.registrationIdAt` answers it. */
	registrationAt(locationId: string | null): Pick<GstRegistration, 'terms' | 'lut'> | null;
	/** Settings › Shipping; null while they have never been saved, when export is off. */
	shipping: Pick<ShippingSettings, 'abroadPolicy' | 'homeCountry'> | null;
}

export type SaleTaxLocation = Pick<
	Location,
	'id' | 'stateCode' | 'gstRegistrationId' | 'active' | 'warehouse' | 'shipsOnline' | 'createdAt'
>;
export type SaleTaxRegistration = Pick<GstRegistration, 'id' | 'gstin' | 'stateCode' | 'terms' | 'lut'>;

/** The set-up as the shop has it now, from what the invoice reads: its locations, registrations, GSTIN and shipping. */
export function saleTaxSetup(input: {
	locations: readonly SaleTaxLocation[];
	registrations: readonly SaleTaxRegistration[];
	/** The GSTIN on Settings › Shop details, which names the home registration. */
	shopGstin: string | null | undefined;
	shipping: SaleTaxSetup['shipping'];
}): SaleTaxSetup {
	const gstin = input.shopGstin?.trim();
	const home = input.registrations.find((registration) => registration.gstin === gstin) ?? null;
	const fallback = defaultStockLocation(input.locations);
	return {
		registrationAt: (locationId) => {
			const location = input.locations.find((place) => place.id === (locationId ?? fallback));
			const id = location ? registrationOfLocation(location, home) : null;
			return input.registrations.find((registration) => registration.id === id) ?? home;
		},
		shipping: input.shipping,
	};
}

/**
 * Whether the tax invoice of a line will charge no GST: a seller under composition issues a bill of supply, and goods
 * going abroad while export is on leave under a letter of undertaking in force that day. With export off, or with no
 * letter, a sale to a buyer abroad is taxed like any other.
 */
export function chargesNoGst(
	order: Pick<Order, 'shipsFromLocationId' | 'addresses'>,
	line: Pick<OrderLine, 'fromLocationId'>,
	day: string,
	setup: SaleTaxSetup,
): boolean {
	const registration = setup.registrationAt(lineFrom(order, line));
	if (!registration) return false;
	if (termsOn(registration, day)?.kind === 'composition') return true;
	if (!setup.shipping || !lutInForce(registration.lut, day)) return false;
	const { abroadPolicy, homeCountry } = setup.shipping;
	return isExport(abroadPolicy, homeCountry, countryAbroad(order.addresses?.delivery, homeCountry));
}
