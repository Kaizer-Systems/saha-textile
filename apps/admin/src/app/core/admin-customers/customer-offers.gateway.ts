import { HttpClient } from '@angular/common/http';
import { inject, Injectable } from '@angular/core';

import { injectQuery } from '@tanstack/angular-query-experimental';
import { firstValueFrom, Observable } from 'rxjs';

import { runtimeConfig } from '@core/config/runtime-config';
import { queryParams } from '@core/purchasing/purchasing.gateway';
import { PAGE_EXPLAINS_ERRORS } from '@core/shipping/shipping.gateway';

import type {
	AdminCustomerOffersQuery,
	AdminCustomerOffersResponse,
	AdminOffersStopRequest,
} from '@saha-textile/contracts';

/** Every read of a customer's offers sits under this key, so a stop refreshes the tab. */
export const CUSTOMER_OFFERS_KEY = ['admin-customer-offers'] as const;

/**
 * A customer's offers by email and SMS (consent brief, approved 23 Dec 2026): both switches and their add-only
 * history (`customer.index`), and "Stop at the customer's request" (`customer.update`). Staff can stop offers, never
 * start them.
 */
@Injectable({ providedIn: 'root' })
export class CustomerOffersGateway {
	private readonly http = inject(HttpClient);
	private readonly api = (customerId: string, path = '') =>
		`${runtimeConfig.apiUrl}/admin/customers/${encodeURIComponent(customerId)}/offers${path}`;

	view(customerId: string, query: Partial<AdminCustomerOffersQuery>): Observable<AdminCustomerOffersResponse> {
		return this.http.get<AdminCustomerOffersResponse>(this.api(customerId), { params: queryParams(query) });
	}

	stop(customerId: string, body: AdminOffersStopRequest): Observable<AdminCustomerOffersResponse> {
		return this.http.post<AdminCustomerOffersResponse>(this.api(customerId, '/stop'), body, PAGE_EXPLAINS_ERRORS);
	}
}

export function injectCustomerOffersQuery(customerId: () => string, query: () => Partial<AdminCustomerOffersQuery>) {
	const gateway = inject(CustomerOffersGateway);
	return injectQuery(() => ({
		queryKey: [...CUSTOMER_OFFERS_KEY, customerId(), query()],
		queryFn: () => firstValueFrom(gateway.view(customerId(), query())),
		placeholderData: (previous: AdminCustomerOffersResponse | undefined) => previous,
	}));
}
