import type { CompanyProfile, GstRegistration, Location, ShopDetails } from '@saha-textile/contracts';

import { registrationOfLocation } from '../gst/location-gstin';

/*
 * Each detail of the business is typed in one place ("When a detail changes", approved 31 Dec 2026): its names and PAN
 * under Settings › Company, its GSTIN under GST registrations, its address under Locations. Settings › Shop details types the
 * phone and the email, and shows the rest from there. What Shop details kept of its own before that is read only where
 * the place it is typed in now has nothing.
 */

type Registration = Pick<GstRegistration, 'id' | 'gstin' | 'stateCode' | 'active' | 'createdAt'>;
type Place = Pick<
	Location,
	'id' | 'address' | 'city' | 'pin' | 'stateCode' | 'gstRegistrationId' | 'active' | 'createdAt'
>;

export interface ShopSources {
	company: Pick<CompanyProfile, 'legalName' | 'tradeName' | 'pan'> | null;
	registrations: readonly Registration[];
	locations: readonly Place[];
}

const inUse = <Row extends { id: string; active: boolean; createdAt: string }>(rows: readonly Row[]): Row[] =>
	rows.filter((row) => row.active).sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));

/**
 * The home registration: the one named on the record, else the one whose GSTIN was typed there; the oldest in use where
 * that one is switched off, as when the business moved to another State, or where no GSTIN was ever typed. A typed GSTIN
 * that no registration has stays the shop's until one is saved: nothing moves the home State by itself.
 */
export function homeRegistrationOf(
	kept: Pick<ShopDetails, 'registrationId' | 'gstin'>,
	registrations: readonly Registration[],
): Registration | null {
	const gstin = kept.gstin?.trim();
	const named =
		registrations.find(({ id }) => id === kept.registrationId) ?? registrations.find((one) => one.gstin === gstin);
	if (named?.active || (!named && gstin)) return named ?? null;
	return inUse(registrations)[0] ?? named ?? null;
}

/**
 * The principal place of business: a location in use under the home registration, or in the State of the GSTIN that has
 * none yet; any for a business without a GSTIN. The one named on the record, else the one with the PIN code that was
 * typed there, else the oldest.
 */
export function principalPlaceOf(
	kept: Pick<ShopDetails, 'locationId' | 'pin' | 'gstin'>,
	home: Registration | null,
	locations: readonly Place[],
): Place | null {
	const at = home ?? (kept.gstin ? { id: '', stateCode: kept.gstin.slice(0, 2) } : null);
	const under = inUse(locations).filter((place) => !at || registrationOfLocation(place, at) === at.id);
	return (
		under.find(({ id }) => id === kept.locationId) ??
		under.find(({ pin }) => !!pin && pin === kept.pin) ??
		under[0] ??
		null
	);
}

/** The shop's details, each from the place it is typed in. */
export function shopDetailsNow(kept: ShopDetails, { company, registrations, locations }: ShopSources): ShopDetails {
	const home = homeRegistrationOf(kept, registrations);
	const place = principalPlaceOf(kept, home, locations);
	return {
		...kept,
		...(company?.legalName ? { legalName: company.legalName, tradeName: company.tradeName } : {}),
		...(company?.pan ? { pan: company.pan } : {}),
		...(home ? { gstin: home.gstin } : {}),
		...(place?.address ? { address: place.address, city: place.city, pin: place.pin } : {}),
		registrationId: home?.id ?? null,
		locationId: place?.id ?? null,
	};
}
