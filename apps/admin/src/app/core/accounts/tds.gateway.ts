import { HttpClient } from '@angular/common/http';
import { inject, Injectable } from '@angular/core';

import { runtimeConfig } from '@core/config/runtime-config';

import type {
	TdsChallan,
	TdsChallanWrite,
	TdsChoice,
	TdsDeduction,
	TdsPayableRow,
	TdsQuote,
	TdsQuoteQuery,
	TdsReceivable,
	TdsReceivableMark,
} from '@saha-textile/contracts';
import type { Observable } from 'rxjs';

export const TDS_KEYS = {
	all: ['tds'] as const,
	choices: (day: string) => ['tds', 'choices', day] as const,
	payable: ['tds', 'payable'] as const,
	quarter: (quarter: string) => ['tds', '26q', quarter] as const,
	receivable: (quarter: string) => ['tds', 'receivable', quarter] as const,
};

/** Brief 26 B2, B3: TDS sections and quotes for the pay pop-ups, TDS payable, challans and the 26Q. */
@Injectable({ providedIn: 'root' })
export class TdsGateway {
	private readonly http = inject(HttpClient);
	private readonly api = (path: string) => `${runtimeConfig.apiUrl}/admin/accounts/tds/${path}`;

	choices(day: string): Observable<TdsChoice[]> {
		return this.http.get<TdsChoice[]>(this.api('choices'), { params: { day } });
	}

	quote(query: TdsQuoteQuery): Observable<TdsQuote> {
		return this.http.get<TdsQuote>(this.api('quote'), { params: { ...query } });
	}

	payable(): Observable<TdsPayableRow[]> {
		return this.http.get<TdsPayableRow[]>(this.api('payable'));
	}

	challan(write: TdsChallanWrite): Observable<TdsChallan> {
		return this.http.post<TdsChallan>(this.api('challans'), write);
	}

	quarter(quarter: string): Observable<TdsDeduction[]> {
		return this.http.get<TdsDeduction[]>(this.api('26q'), { params: { quarter } });
	}

	/** Revision 10, H7: TDS customers deducted from us, dated from–to. */
	receivables(from: string, to: string): Observable<TdsReceivable[]> {
		return this.http.get<TdsReceivable[]>(this.api('receivable'), { params: { from, to } });
	}

	markIn26as(id: string, write: TdsReceivableMark): Observable<TdsReceivable> {
		return this.http.post<TdsReceivable>(this.api(`receivable/${encodeURIComponent(id)}/26as`), write);
	}
}
