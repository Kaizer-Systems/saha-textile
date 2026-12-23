import { HttpClient, HttpContext } from '@angular/common/http';
import { inject, Injectable } from '@angular/core';

import { runtimeConfig } from '@core/config/runtime-config';
import { QUIET_ERRORS } from '@core/interceptors/global-error-handler.interceptor';

import type {
	BillParcelCandidate,
	BillParcelsMode,
	BillParcelsPick,
	BillParcelsReason,
	BillParcelsUpload,
	BillParcelsView,
	ShippingMonthView,
} from '@saha-textile/contracts';
import type { Observable } from 'rxjs';

/** The card and the page say why a change was refused, in their own words. */
const QUIET = { context: new HttpContext().set(QUIET_ERRORS, true) };

export const DELIVERY_BILL_KEYS = {
	parcels: (billId: string) => ['expense-bills', billId, 'parcels'] as const,
	candidates: (billId: string) => ['expense-bills', billId, 'parcels', 'candidates'] as const,
	month: (month: string) => ['accounts', 'shipping-month', month] as const,
};

/** Split-charge brief DB1–DB2 and MS1 (approved 30 Nov): a partner's bill linked to parcels, and month-end shipping. */
@Injectable({ providedIn: 'root' })
export class DeliveryBillsGateway {
	private readonly http = inject(HttpClient);
	private readonly bill = (id: string, rest = '') =>
		`${runtimeConfig.apiUrl}/admin/expense-bills/${encodeURIComponent(id)}/parcels${rest}`;

	parcels(billId: string): Observable<BillParcelsView> {
		return this.http.get<BillParcelsView>(this.bill(billId));
	}
	candidates(billId: string): Observable<BillParcelCandidate[]> {
		return this.http.get<BillParcelCandidate[]>(this.bill(billId, '/candidates'));
	}
	upload(billId: string, write: BillParcelsUpload): Observable<BillParcelsView> {
		return this.http.post<BillParcelsView>(this.bill(billId, '/upload'), write, QUIET);
	}
	pick(billId: string, write: BillParcelsPick): Observable<BillParcelsView> {
		return this.http.post<BillParcelsView>(this.bill(billId, '/pick'), write, QUIET);
	}
	reason(billId: string, write: BillParcelsReason): Observable<BillParcelsView> {
		return this.http.post<BillParcelsView>(this.bill(billId, '/reason'), write, QUIET);
	}
	mode(billId: string, write: BillParcelsMode): Observable<BillParcelsView> {
		return this.http.post<BillParcelsView>(this.bill(billId, '/mode'), write, QUIET);
	}
	month(month: string): Observable<ShippingMonthView> {
		return this.http.get<ShippingMonthView>(`${runtimeConfig.apiUrl}/admin/accounts/shipping-month`, {
			params: { month },
		});
	}
}
