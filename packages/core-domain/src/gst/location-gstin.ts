/**
 * Audit V-02: one rule for which GST registration a location's business falls under, so sales, transfers and the GST
 * returns' inputs agree. One registration covers every place of business in its State (s.25(2)): a location linked to a
 * registration is that registration's; a location with no link falls under the shop's own registration (the GSTIN on
 * Shop details, the one its invoices already fall back to) when it is in that registration's State, and under none
 * otherwise, since a place in another State needs its own registration (s.22, s.25(1)).
 */

export interface GstPlace {
	id: string;
	stateCode: string;
	gstRegistrationId: string | null;
}

/** The shop's own registration: its id and its State. */
export interface HomeRegistration {
	id: string;
	stateCode: string;
}

/** The registration a location falls under, or null when it falls under none. */
export function registrationOfLocation(location: GstPlace, home: HomeRegistration | null): string | null {
	if (location.gstRegistrationId) return location.gstRegistrationId;
	return home && location.stateCode === home.stateCode ? home.id : null;
}

/** The ids of the locations that fall under a registration. */
export function locationsUnder(
	gstRegistrationId: string,
	locations: readonly GstPlace[],
	home: HomeRegistration | null,
): Set<string> {
	return new Set(locations.filter((l) => registrationOfLocation(l, home) === gstRegistrationId).map((l) => l.id));
}
