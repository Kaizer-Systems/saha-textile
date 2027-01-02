import { HttpClient } from '@angular/common/http';
import { inject, Injectable } from '@angular/core';

import { lostCodeOf } from '@saha-textile/http-transport';

import { runtimeConfig } from '@core/config/runtime-config';
import { dateRefusal } from '@core/date-rules/date-refusal';
import { apiProblem } from '@core/purchasing/purchasing-format';

import type { TranslocoService } from '@jsverse/transloco';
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

/** A failed save in the reader's words: that no answer came; a day that may not be used says which days work. */
export function govCorrectionRefusal(error: unknown, transloco: Pick<TranslocoService, 'translate'>): string {
	const say = (key: string, params?: Record<string, string>) => transloco.translate(key, params);
	const lost = lostCodeOf(error);
	if (lost) return say(lost);
	const day = dateRefusal(error, say);
	if (day) return day;
	const message = apiProblem(error, say('ord_action_failed'));
	const key = govCorrectionProblemKey(message);
	return key ? say(key) : message;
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
