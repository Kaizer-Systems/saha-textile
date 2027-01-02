import { HttpClient, HttpContext } from '@angular/common/http';
import { inject, Injectable } from '@angular/core';

import { Observable } from 'rxjs';

import { runtimeConfig } from '@core/config/runtime-config';
import { QUIET_ERRORS } from '@core/interceptors/request-flags';
import { PAGE_EXPLAINS_ERRORS } from '@core/shipping/shipping.gateway';

import type { Customer, CustomerAddressReplace, SavedAddressWrite } from '@saha-textile/contracts';

/**
 * A customer's named addresses, checked against the country rules (brief ad04–ad05; DEC-ADDRESS): the
 * server checks the State list, the PIN code and the phone number before saving. Removing an address
 * still goes through the customer gateway's `deleteAddress`, which needs no check.
 */
@Injectable({ providedIn: 'root' })
export class CustomerAddressBookGateway {
	private readonly http = inject(HttpClient);
	private readonly api = (customerId: string, addressId?: string) =>
		`${runtimeConfig.apiUrl}/admin/customers/${encodeURIComponent(customerId)}/address-book${
			addressId ? `/${encodeURIComponent(addressId)}` : ''
		}`;

	/**
	 * `saved`: the address this replaces, with the copy of the customer it was opened from; null adds one.
	 * `context`: what the form says of this save when it sends more than one (`once-saves.ts`).
	 */
	save(
		customerId: string,
		saved: { id: string; expectedUpdatedAt: string | null } | null,
		body: SavedAddressWrite,
		context = new HttpContext(),
	): Observable<Customer> {
		if (!saved)
			return this.http.post<Customer>(this.api(customerId), body, { context: context.set(QUIET_ERRORS, true) });
		const write: CustomerAddressReplace = { ...body, expectedUpdatedAt: saved.expectedUpdatedAt };
		return this.http.put<Customer>(this.api(customerId, saved.id), write, PAGE_EXPLAINS_ERRORS);
	}
}
