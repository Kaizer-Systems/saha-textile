import { HttpClient, HttpContext, HttpParams } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';

import { Observable } from 'rxjs';

import { runtimeConfig } from '@core/config/runtime-config';
import { QUIET_ERRORS } from '@core/interceptors/request-flags';

import type {
	OfferSmsHoursDraft,
	OfferSmsHoursPage,
	OfferSmsHoursPreview,
	OfferSmsHoursWrite,
	OfferSmsWhen,
	OfferSmsZoneWrite,
	OfferSmsZones,
} from '@saha-textile/contracts';

/** The page, one country's day and what typed hours would do; a save makes the last two old as well. */
export const OFFER_SMS_HOURS_KEYS = {
	page: ['offer-sms-hours', 'page'] as const,
	when: (country: string, day: string) => ['offer-sms-hours', 'when', country, day] as const,
	preview: (draft: OfferSmsHoursDraft | null) => ['offer-sms-hours', 'preview', draft] as const,
};

/** The page names each refusal itself. */
const quiet = () => ({ context: new HttpContext().set(QUIET_ERRORS, true) });

/** Settings › Offer SMS hours: when offer SMS go to each country. The API works every hour out; the page only words it. */
@Injectable({ providedIn: 'root' })
export class OfferSmsHoursGateway {
	private readonly http = inject(HttpClient);
	/** Read per call: the runtime config loads after the app starts. */
	private readonly url = (path = '') => `${runtimeConfig.apiUrl}/admin/offer-sms-hours${path}`;

	page(): Observable<OfferSmsHoursPage> {
		return this.http.get<OfferSmsHoursPage>(this.url());
	}

	when(country: string, day: string): Observable<OfferSmsWhen> {
		return this.http.get<OfferSmsWhen>(this.url('/when'), {
			params: new HttpParams({ fromObject: { country, day } }),
		});
	}

	preview(draft: OfferSmsHoursDraft): Observable<OfferSmsHoursPreview> {
		return this.http.post<OfferSmsHoursPreview>(this.url('/preview'), draft, quiet());
	}

	add(write: OfferSmsHoursWrite): Observable<OfferSmsHoursPage> {
		return this.http.post<OfferSmsHoursPage>(this.url(), write, quiet());
	}

	setZone(write: OfferSmsZoneWrite): Observable<OfferSmsZones> {
		return this.http.put<OfferSmsZones>(this.url('/zone'), write, quiet());
	}
}
