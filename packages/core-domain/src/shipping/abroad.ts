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
