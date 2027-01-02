import { inject } from '@angular/core';

import { injectQuery } from '@tanstack/angular-query-experimental';
import { firstValueFrom } from 'rxjs';

import { askAgain } from '@core/state/opened-record';
import { Params } from '@data-access/interfaces/core.interface';
import { SearchTermService } from '@data-access/services/search-term.service';

/** Search words for the admin table, any status, latest change first. */
export function injectSearchTermsQuery(params: () => Params) {
	const service = inject(SearchTermService);
	return injectQuery(() => ({
		queryKey: ['search-terms', params()],
		queryFn: () => firstValueFrom(service.list(params())),
	}));
}

/** One search word with its tagged products, for the form. */
export function injectSearchTermQuery(id: () => string | undefined) {
	const service = inject(SearchTermService);
	return injectQuery(() => ({
		queryKey: ['search-term', id()],
		// The form loads once: never from a copy kept since an earlier visit, whose save would be refused as old.
		gcTime: 0,
		enabled: !!id(),
		queryFn: () => firstValueFrom(service.get(id() as string)),
		retry: askAgain,
	}));
}

/** Store Front › Storefront settings, its three tabs in one reading. */
export function injectStorefrontSettingsQuery() {
	const service = inject(SearchTermService);
	return injectQuery(() => ({
		queryKey: ['storefront-settings'],
		queryFn: () => firstValueFrom(service.storefrontSettings()),
	}));
}
