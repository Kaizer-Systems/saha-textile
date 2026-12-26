import { countriesFor, type CountryLists } from '@saha-textile/core-domain/countries';

import type { ICountry } from '@data-access/interfaces/country.interface';

/**
 * The theme's older pop-ups keep a country by the number its State list is filed under. Which countries they offer
 * comes from the server's one list, plus the country the record already has (`saved`, its two letters).
 */
export function numberedCountries(lists: CountryLists, numbered: readonly ICountry[], saved?: string): ICountry[] {
	const offered = new Set(countriesFor(lists, [saved]).map((row) => row.code));
	return numbered.filter((row) => offered.has(row.iso_3166_2));
}
