import { HttpClient, HttpContext } from '@angular/common/http';
import { inject, Injectable } from '@angular/core';

import { runtimeConfig } from '@core/config/runtime-config';
import { onceStep } from '@core/interceptors/once-saves';
import { QUIET_ERRORS } from '@core/interceptors/request-flags';

import { QUIET } from '../purchasing/purchasing.gateway';

import type {
	Location,
	LocationChip,
	LocationPage,
	LocationStockHere,
	LocationStockHereQuery,
	LocationWrite,
	AdminUserLocations,
	AdminUserLocationsUpdate,
} from '@saha-textile/contracts';
import type { Observable } from 'rxjs';

/**
 * A location as the list shows it: the people there, whether it still needs a bank account (brief 26 B7), the stock
 * held there at cost and whether it is the default for online orders (K1).
 */
export type LocationRow = Location & {
	people: number;
	needsBank?: boolean;
	stockValuePaise?: number | null;
	isDefault?: boolean;
	/** Users and Roles round 3: the reader can only look at this location; a form that makes a record leaves it out. */
	lookOnly?: boolean;
};

/**
 * The locations a new record can be made at: active, and one the reader works at. `GET /admin/locations` also lists
 * the locations they can only look at (marked `lookOnly`), where the server refuses every change.
 */
export const worksAtRows = <T extends Pick<LocationRow, 'active' | 'lookOnly'>>(rows: readonly T[]): T[] =>
	rows.filter((row) => row.active && !row.lookOnly);

export const LOCATION_KEYS = {
	list: ['locations', 'list'] as const,
	chip: ['locations', 'chip'] as const,
	user: (id: string) => ['locations', 'user', id] as const,
	/** K3: a location's page, and its Stock tab. */
	page: (id: string) => ['locations', 'page', id] as const,
	stock: (id: string, query: Partial<LocationStockHereQuery>) => ['locations', 'stock', id, query] as const,
};

/** Settings › Locations, where users work and the header chip (accounts brief K1–K3, L1–L3). */
@Injectable({ providedIn: 'root' })
export class LocationsGateway {
	private readonly http = inject(HttpClient);
	private readonly api = (path: string) => `${runtimeConfig.apiUrl}/admin${path}`;

	list(): Observable<LocationRow[]> {
		return this.http.get<LocationRow[]>(this.api('/locations'));
	}
	/** A step: the form ticks the location's bank accounts after it, and Save pressed again goes on from there. */
	create(body: LocationWrite): Observable<Location> {
		const quiet = new HttpContext().set(QUIET_ERRORS, true);
		return this.http.post<Location>(this.api('/locations'), body, { context: onceStep(quiet) });
	}
	save(id: string, body: LocationWrite): Observable<Location> {
		return this.http.put<Location>(this.api(`/locations/${encodeURIComponent(id)}`), body, QUIET);
	}
	/** K3: a location's page: its figures, people, open orders and transfers. */
	page(id: string): Observable<LocationPage> {
		return this.http.get<LocationPage>(this.api(`/locations/${encodeURIComponent(id)}/page`));
	}
	/** K3 Stock tab: the items held there, a page at a time. */
	stockHere(id: string, query: Partial<LocationStockHereQuery>): Observable<LocationStockHere> {
		const params: Record<string, string> = {};
		for (const [key, value] of Object.entries(query))
			if (value !== undefined && value !== '') params[key] = String(value);
		return this.http.get<LocationStockHere>(this.api(`/locations/${encodeURIComponent(id)}/stock`), { params });
	}
	setActive(id: string, active: boolean): Observable<Location> {
		return this.http.post<Location>(this.api(`/locations/${encodeURIComponent(id)}/active`), { active }, QUIET);
	}
	adminUserLocations(userId: string): Observable<AdminUserLocations> {
		return this.http.get<AdminUserLocations>(this.api(`/locations/users/${encodeURIComponent(userId)}`));
	}
	saveAdminUserLocations(userId: string, body: AdminUserLocationsUpdate): Observable<AdminUserLocations> {
		return this.http.put<AdminUserLocations>(
			this.api(`/locations/users/${encodeURIComponent(userId)}`),
			body,
			QUIET,
		);
	}
	chip(): Observable<LocationChip> {
		return this.http.get<LocationChip>(this.api('/me/location'));
	}
	switchTo(locationId: string | null): Observable<LocationChip> {
		return this.http.put<LocationChip>(this.api('/me/location'), { locationId }, QUIET);
	}
}
