import { inject } from '@angular/core';

import { injectQuery } from '@tanstack/angular-query-experimental';
import { lastValueFrom } from 'rxjs';

import { CountriesNotOfferedGateway } from '@core/countries-not-offered/countries-not-offered.gateway';

export const COUNTRIES_NOT_OFFERED_QUERY_KEY = ['admin-countries-not-offered'] as const;

/** The countries and how much saved data uses them, counted each time the page opens. */
export function injectCountriesNotOfferedQuery() {
	const gateway = inject(CountriesNotOfferedGateway);
	return injectQuery(() => ({
		queryKey: COUNTRIES_NOT_OFFERED_QUERY_KEY,
		queryFn: () => lastValueFrom(gateway.page()),
	}));
}
