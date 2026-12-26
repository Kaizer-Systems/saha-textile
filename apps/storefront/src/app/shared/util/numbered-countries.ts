import { countriesFor, type CountryLists } from '@saha-textile/core-domain/countries';

import type { ICountry } from '@data-access/interfaces/country.interface';

/**
 * The older address pop-up keeps a country by the number its State list is filed under. Which countries it offers comes
 * from the server's one list, plus the country the saved address already has (`saved`, its two letters).
 */
export function numberedCountries(lists: CountryLists, numbered: readonly ICountry[], saved?: string): ICountry[] {
	const offered = new Set(countriesFor(lists, [saved]).map((row) => row.code));
	return numbered.filter((row) => offered.has(row.iso_3166_2));
}
