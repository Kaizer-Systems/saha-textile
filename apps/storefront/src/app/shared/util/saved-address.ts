import { IUserAddress } from '@data-access/interfaces/user.interface';

import { countryNameOf } from './country-rows';

import type { CountryListResponse } from '@saha-textile/contracts';

/**
 * A saved address as its card shows it, in one line: only the parts it has (many countries have no State), and the
 * country by its name in the page's language, never its code. An old row that holds only a country's name keeps it.
 */
export function savedAddressLine(address: IUserAddress, lang: string, list: CountryListResponse): string {
	const country = countryNameOf(address.country.iso_3166_2, lang, list) ?? address.country.name;
	return [address.street, address.city, address.state.name, country]
		.map((part) => part.trim())
		.filter(Boolean)
		.join(', ');
}
