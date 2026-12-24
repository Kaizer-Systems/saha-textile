import { OUTSIDE_INDIA_STATE } from '../company/gst-identity';
import { shippingZoneFor } from './price-cart';

/**
 * The country an address is in when it is outside the company's own country, else null. An address with no country is at
 * home, as for its invoice and its export. An older address may hold the country's name in place of its code.
 */
export function countryAbroad(
	address: { countryCode?: string | null; country?: string | null } | null | undefined,
	homeCountry: string,
): string | null {
	const kept = (address?.countryCode || address?.country || '').trim();
	if (!kept || shippingZoneFor(kept, homeCountry) === 'domestic') return null;
	const homeName = new Intl.DisplayNames(['en'], { type: 'region' }).of(homeCountry.trim().toUpperCase());
	return kept.toLowerCase() === homeName?.toLowerCase() ? null : kept;
}

/**
 * The GST place of supply of goods delivered to an address (goods are supplied where delivery ends): its State's code, or
 * GST's one code for every other country. Null when the address keeps no State code.
 */
export function placeOfSupplyCode(
	address: { countryCode?: string | null; country?: string | null; gstStateCode?: string | null } | null | undefined,
	homeCountry: string,
): string | null {
	return countryAbroad(address, homeCountry) ? OUTSIDE_INDIA_STATE : (address?.gstStateCode ?? null);
}
