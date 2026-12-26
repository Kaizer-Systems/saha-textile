import { isPlatformBrowser } from '@angular/common';
import { HttpClient } from '@angular/common/http';
import { computed, inject, Injectable, PLATFORM_ID, type Signal } from '@angular/core';

import { injectQuery } from '@tanstack/angular-query-experimental';
import { firstValueFrom, Observable } from 'rxjs';

import { runtimeConfig } from '@core/config/runtime-config';
import { backgroundRequest } from '@core/interceptors/background-request';

import type { CountryListResponse, GeoCountryDetail, PinLookup } from '@saha-textile/contracts';

/** Country data hardly changes; one read per screen visit is plenty. */
const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Country, State, phone and PIN data for address forms (`DEC-ADDRESS`): the country list once, then
 * only the chosen country's States, and one PIN at a time. Never the whole data set.
 */
@Injectable({ providedIn: 'root' })
export class GeoGateway {
	private readonly http = inject(HttpClient);
	private readonly api = (path: string) => `${runtimeConfig.apiUrl}/geo${path}`;

	/** The one list of countries behind every country and phone-code list. A form works without it, so no toast. */
	countries(): Observable<CountryListResponse> {
		return this.http.get<CountryListResponse>(this.api('/countries'), { context: backgroundRequest() });
	}

	country(code: string): Observable<GeoCountryDetail> {
		return this.http.get<GeoCountryDetail>(this.api(`/countries/${encodeURIComponent(code.toUpperCase())}`));
	}

	pin(pin: string): Observable<PinLookup | null> {
		return this.http.get<PinLookup | null>(this.api(`/pin/${encodeURIComponent(pin)}`));
	}
}

/** A page load always asks (the answer is `no-cache`); inside one visit the list is asked for again after a minute. */
const LIST_FRESH_MS = 60 * 1000;

const NO_LIST: CountryListResponse = { version: '', countries: [], notOffered: [] };

export const COUNTRY_LIST_KEY = ['geo', 'countries'] as const;

/**
 * The server's one list (Settings, Countries we don't offer; owner, 24 Dec 2026): what a new entry can pick, and the
 * countries we don't offer, for the saved entries that have one. Empty until the answer comes, and on the server, which draws no list; the
 * forms keep the country and code they already hold.
 */
export function injectCountryList(): Signal<CountryListResponse> {
	const gateway = inject(GeoGateway);
	const browser = isPlatformBrowser(inject(PLATFORM_ID));
	const query = injectQuery(() => ({
		queryKey: COUNTRY_LIST_KEY,
		queryFn: () => firstValueFrom(gateway.countries()),
		enabled: browser,
		staleTime: LIST_FRESH_MS,
	}));
	return computed(() => query.data() ?? NO_LIST);
}

export function injectGeoCountryQuery(code: () => string | null) {
	const gateway = inject(GeoGateway);
	return injectQuery(() => ({
		queryKey: ['geo', 'country', code()],
		queryFn: () => firstValueFrom(gateway.country(code() as string)),
		enabled: !!code(),
		staleTime: DAY_MS,
	}));
}
