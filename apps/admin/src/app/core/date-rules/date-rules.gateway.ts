import { HttpClient } from '@angular/common/http';
import { inject, Injectable } from '@angular/core';

import { runtimeConfig } from '@core/config/runtime-config';
import { PAGE_EXPLAINS_ERRORS } from '@core/shipping/shipping.gateway';

import type { DateBoundsQuery, DateBoundsView } from '@saha-textile/contracts';
import type { Observable } from 'rxjs';

/** The date rules (Part 9): which days a date may hold now, asked when its calendar opens. */
@Injectable({ providedIn: 'root' })
export class DateRulesGateway {
	private readonly http = inject(HttpClient);

	/** A read that fails is the calendar's own to say: it works without grey days, and the API judges the save. */
	bounds(query: DateBoundsQuery): Observable<DateBoundsView> {
		const params = Object.fromEntries(Object.entries(query).filter(([, value]) => !!value));
		return this.http.get<DateBoundsView>(`${runtimeConfig.apiUrl}/admin/date-rules/bounds`, {
			...PAGE_EXPLAINS_ERRORS,
			params,
		});
	}
}
