import { HttpClient } from '@angular/common/http';
import { inject, Injectable } from '@angular/core';

import { runtimeConfig } from '@core/config/runtime-config';

import type {
	GovCorrectionDecisionWrite,
	GovCorrectionList,
	GovCorrectionListQuery,
	GovCorrectionPaymentWrite,
	GovCorrectionRow,
	GovCorrectionView,
	GovCorrectionWrite,
} from '@saha-textile/contracts';
import type { Observable } from 'rxjs';

export const GOV_CORRECTION_KEYS = {
	all: ['gov-corrections'] as const,
	list: (query: GovCorrectionListQuery) => ['gov-corrections', 'list', query] as const,
	one: (id: string) => ['gov-corrections', id] as const,
};

/**
 * A refusal's words: the register's own (`govc_problem_…`), a voucher refused by the books, or none (the API's text is
 * shown as it came).
 */
export function govCorrectionProblemKey(message: string): string | null {
	if (/^(gc_|gov_correction_|payment_|location_out_of_scope)/.test(message)) return `govc_problem_${message}`;
	if (message.startsWith('voucher_problem:')) return 'govc_problem_voucher';
	return null;
}

/** Accounts › Government corrections (E7, E9, E10): the register, one correction, and its three steps. */
@Injectable({ providedIn: 'root' })
export class GovCorrectionsGateway {
	private readonly http = inject(HttpClient);
	private readonly base = () => `${runtimeConfig.apiUrl}/admin/accounts/gov-corrections`;
	private readonly one = (id: string, rest = '') => `${this.base()}/${encodeURIComponent(id)}${rest}`;

	list(query: GovCorrectionListQuery): Observable<GovCorrectionList> {
		return this.http.get<GovCorrectionList>(this.base(), { params: { ...query } });
	}
	get(id: string): Observable<GovCorrectionView> {
		return this.http.get<GovCorrectionView>(this.one(id));
	}
	record(write: GovCorrectionWrite): Observable<GovCorrectionRow> {
		return this.http.post<GovCorrectionRow>(this.base(), write);
	}
	edit(id: string, write: GovCorrectionWrite): Observable<GovCorrectionRow> {
		return this.http.put<GovCorrectionRow>(this.one(id), write);
	}
	pay(id: string, write: GovCorrectionPaymentWrite): Observable<GovCorrectionRow> {
		return this.http.post<GovCorrectionRow>(this.one(id, '/payments'), write);
	}
	decide(id: string, write: GovCorrectionDecisionWrite): Observable<GovCorrectionRow> {
		return this.http.post<GovCorrectionRow>(this.one(id, '/decision'), write);
	}
}
