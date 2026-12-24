import { HttpClient, HttpContext } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';

import { Observable } from 'rxjs';

import { runtimeConfig } from '@core/config/runtime-config';
import { QUIET_ERRORS } from '@core/interceptors/request-flags';

import {
	CountriesNotOfferedGateway,
	type CountriesNotOfferedResponse,
	type CountryNotOfferedWrite,
} from './countries-not-offered.gateway';

/** Changes are quiet: the page names each refusal itself. */
const quiet = () => ({ context: new HttpContext().set(QUIET_ERRORS, true) });

@Injectable({ providedIn: 'root' })
export class HttpCountriesNotOfferedGateway extends CountriesNotOfferedGateway {
	private readonly http = inject(HttpClient);
	/** Read per call: the runtime config loads after the app starts. */
	private url(code = ''): string {
		return `${runtimeConfig.apiUrl}/admin/countries-not-offered${code && `/${encodeURIComponent(code)}`}`;
	}

	override page(): Observable<CountriesNotOfferedResponse> {
		return this.http.get<CountriesNotOfferedResponse>(this.url());
	}

	override add(write: CountryNotOfferedWrite): Observable<CountriesNotOfferedResponse> {
		return this.http.post<CountriesNotOfferedResponse>(this.url(), write, quiet());
	}

	override change(code: string, write: CountryNotOfferedWrite): Observable<CountriesNotOfferedResponse> {
		return this.http.put<CountriesNotOfferedResponse>(this.url(code), write, quiet());
	}

	override remove(code: string): Observable<CountriesNotOfferedResponse> {
		return this.http.delete<CountriesNotOfferedResponse>(this.url(code), quiet());
	}
}
