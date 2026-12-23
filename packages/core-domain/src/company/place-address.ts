import { gstStateName } from './gst-identity';

/** A place with a postal address: a location, a shop. */
export interface AddressedPlace {
	address: string;
	city: string;
	stateCode: string;
	pin: string;
}

/**
 * One line for a place's address, as a purchase order prints Deliver to (brief "Locations, refunds and money from
 * abroad" §1, approved 2026-12-07): the street address, then the city and the State where the address doesn't already
 * name them, then the PIN ("11/1A, K.B. Bose Road, Barasat, North 24 Parganas, West Bengal 700124").
 */
export function placeAddress(place: AddressedPlace): string {
	const address = place.address.trim();
	const named = (part: string) => address.toLowerCase().includes(part.toLowerCase());
	const city = place.city.trim();
	const state = gstStateName(place.stateCode) ?? '';
	const parts = [address, city && !named(city) ? city : '', state && !named(state) ? state : ''].filter(Boolean);
	return [parts.join(', '), place.pin.trim()].filter(Boolean).join(' ');
}
