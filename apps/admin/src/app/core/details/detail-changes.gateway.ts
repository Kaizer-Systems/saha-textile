import { HttpClient } from '@angular/common/http';
import { inject, Injectable } from '@angular/core';

import { runtimeConfig } from '@core/config/runtime-config';
import { queryParams } from '@core/purchasing/purchasing.gateway';
import { PAGE_EXPLAINS_ERRORS } from '@core/shipping/shipping.gateway';

import type { DetailChangeQuery, DetailChangeView, DetailPapersPage, DetailSubject } from '@saha-textile/contracts';
import type { Observable } from 'rxjs';

/** Every read of the window that asks what kind of change a new name, GSTIN or address is. */
export const DETAIL_CHANGES_KEY = ['detail-changes'] as const;

/** What a changed detail would do ("When a detail changes", approved 31 Dec 2026): the papers that carry the old one. */
@Injectable({ providedIn: 'root' })
export class DetailChangesGateway {
	private readonly http = inject(HttpClient);
	private readonly api = ({ kind, id }: DetailSubject, path = '') =>
		`${runtimeConfig.apiUrl}/admin/detail-changes/${kind}/${encodeURIComponent(id)}${path}`;

	view(subject: DetailSubject, query: DetailChangeQuery): Observable<DetailChangeView> {
		return this.http.get<DetailChangeView>(this.api(subject), {
			...PAGE_EXPLAINS_ERRORS,
			params: queryParams(query),
		});
	}

	/** "See the papers": those that can still be put right first. */
	papers(subject: DetailSubject, page: number): Observable<DetailPapersPage> {
		return this.http.get<DetailPapersPage>(this.api(subject, '/papers'), {
			...PAGE_EXPLAINS_ERRORS,
			params: { page },
		});
	}
}
