import { HttpClient, HttpContext } from '@angular/common/http';
import { inject, Injectable } from '@angular/core';

import { runtimeConfig } from '@core/config/runtime-config';
import { QUIET_ERRORS } from '@core/interceptors/request-flags';

import type {
	GstAnnual,
	GstAnnualNoteWrite,
	GstAnnualQuery,
	GstBillCredit,
	GstCalendar,
	GstCalendarQuery,
	GstReturnChanges,
	GstReturnDraft,
	GstReturnFiledOutside,
	GstReturnView,
	GstReturnPrepareInput,
	GstReversalGrounds,
	GstOpeningQuery,
	GstOpeningView,
	GstOpeningWrite,
	GstReturnStep,
	GstSetOffPostInput,
	GstYears,
	Gstr2bDecision,
	Gstr2bImportWrite,
	Gstr2bQuery,
	Gstr2bView,
	GstMonthQuery,
	GstMonthRow,
} from '@saha-textile/contracts';
import type { Observable } from 'rxjs';

/** The page shows the refusal in its own words, so the global error toast stays quiet. */
const QUIET = { context: new HttpContext().set(QUIET_ERRORS, true) };

export const GST_KEYS = {
	all: ['gst-returns'] as const,
	years: ['gst-returns', 'years'] as const,
	calendar: (query: GstCalendarQuery) => ['gst-returns', 'calendar', query] as const,
	one: (id: string) => ['gst-returns', 'one', id] as const,
	/** Round 4 G4a: whether the books still give the draft's figures. */
	changes: (id: string) => ['gst-returns', 'changes', id] as const,
	twoB: (query: Gstr2bQuery) => ['gst-returns', '2b', query] as const,
	/** Audit C-16: the grounds credit can be taken back on in a return of a month. */
	grounds: (month: string) => ['gst-returns', 'grounds', month] as const,
	/** Audit V-01: the credit a GSTIN's first GSTR-3B here starts from. */
	opening: (query: GstOpeningQuery) => ['gst-returns', 'opening', query] as const,
	annual: (query: GstAnnualQuery) => ['gst-returns', 'annual', query] as const,
	byMonth: (query: GstMonthQuery) => ['gst-returns', 'by-month', query] as const,
};

/** GST returns from the books (accounts brief G3, G4, G6) and GSTR-2B against our purchases (G5). */
@Injectable({ providedIn: 'root' })
export class GstReturnsGateway {
	private readonly http = inject(HttpClient);
	private readonly api = (path = '') => `${runtimeConfig.apiUrl}/admin/accounts/gst/returns${path}`;

	calendar(query: GstCalendarQuery): Observable<GstCalendar> {
		return this.http.get<GstCalendar>(this.api('/calendar'), { params: { ...query } });
	}

	prepare(write: GstReturnPrepareInput): Observable<GstReturnDraft> {
		return this.http.post<GstReturnDraft>(this.api(), write);
	}

	/** A return filed outside the app, with the figures that were filed; the pop-up gives a refusal in its own words. */
	filedOutside(write: GstReturnFiledOutside): Observable<GstReturnDraft> {
		return this.http.post<GstReturnDraft>(this.api('/filed-outside'), write, QUIET);
	}

	one(id: string): Observable<GstReturnView> {
		return this.http.get<GstReturnView>(this.api(`/${encodeURIComponent(id)}`));
	}

	/** Round 4 G4a: whether the books still give the draft's figures, and the documents that changed since. */
	changes(id: string): Observable<GstReturnChanges> {
		return this.http.get<GstReturnChanges>(this.api(`/${encodeURIComponent(id)}/changes`));
	}

	/** Audit C-16: the grounds credit can be taken back on, each with its row of table 4(B), as the rules have them. */
	grounds(month: string): Observable<GstReversalGrounds> {
		return this.http.get<GstReversalGrounds>(this.api('/reversal-grounds'), { params: { month } });
	}

	/** The input tax a filed or approved GSTR-3B claimed on a bill, asked before the bill is cancelled. */
	claimedOn(kind: 'purchase-entry' | 'expense-bill', id: string): Observable<GstBillCredit> {
		return this.http.get<GstBillCredit>(
			`${runtimeConfig.apiUrl}/admin/accounts/gst/bill-credit/${kind}/${encodeURIComponent(id)}`,
			QUIET,
		);
	}

	private readonly openingApi = `${runtimeConfig.apiUrl}/admin/accounts/gst/opening`;

	/** Audit V-01: what a GSTIN's first GSTR-3B here starts from, as recorded, beside our books. */
	opening(query: GstOpeningQuery): Observable<GstOpeningView> {
		return this.http.get<GstOpeningView>(this.openingApi, { params: { ...query } });
	}

	recordOpening(write: GstOpeningWrite): Observable<GstOpeningView> {
		return this.http.post<GstOpeningView>(this.openingApi, write);
	}

	step(id: string, write: GstReturnStep): Observable<GstReturnDraft> {
		return this.http.post<GstReturnDraft>(this.api(`/${encodeURIComponent(id)}/step`), write);
	}

	/** Q7 Post the set-off: the set-off journal and the challan's payment. */
	postSetOff(id: string, write: GstSetOffPostInput): Observable<GstReturnDraft> {
		return this.http.post<GstReturnDraft>(this.api(`/${encodeURIComponent(id)}/set-off`), write, QUIET);
	}

	/** GSTR-6: post the approved distribution of the ISD's credit to each GSTIN. */
	/** NB-01: undo a return's set-off, challan or distribution while the return is not marked filed. */
	undoPostings(id: string, write: { reason: string; version: number }): Observable<GstReturnDraft> {
		return this.http.post<GstReturnDraft>(this.api(`/${encodeURIComponent(id)}/postings/undo`), write, QUIET);
	}

	distribute(id: string, write: { version: number }): Observable<GstReturnDraft> {
		return this.http.post<GstReturnDraft>(this.api(`/${encodeURIComponent(id)}/distribute`), write);
	}

	/** GST's financial years as the API reads them from rule data: today's and the three before it. */
	years(): Observable<GstYears> {
		return this.http.get<GstYears>(`${runtimeConfig.apiUrl}/admin/accounts/gst/annual/years`);
	}

	/** G9 and the monthly books-to-returns check. */
	annual(query: GstAnnualQuery): Observable<GstAnnual> {
		return this.http.get<GstAnnual>(`${runtimeConfig.apiUrl}/admin/accounts/gst/annual`, { params: { ...query } });
	}

	annualNote(write: GstAnnualNoteWrite): Observable<GstAnnual> {
		return this.http.post<GstAnnual>(`${runtimeConfig.apiUrl}/admin/accounts/gst/annual/notes`, write);
	}

	private readonly twoBApi = (path = '') => `${runtimeConfig.apiUrl}/admin/accounts/gst/2b${path}`;

	/** Brief 26 B11: a GSTIN's input and output tax by month, from the books. */
	byMonth(query: GstMonthQuery): Observable<GstMonthRow[]> {
		return this.http.get<GstMonthRow[]>(`${runtimeConfig.apiUrl}/admin/accounts/gst/by-month`, {
			params: { ...query },
		});
	}

	twoB(query: Gstr2bQuery): Observable<Gstr2bView> {
		return this.http.get<Gstr2bView>(this.twoBApi(), { params: { ...query } });
	}

	import2b(write: Gstr2bImportWrite): Observable<Gstr2bView> {
		return this.http.post<Gstr2bView>(this.twoBApi(), write);
	}

	decide2b(write: Gstr2bDecision): Observable<Gstr2bView> {
		return this.http.post<Gstr2bView>(this.twoBApi('/decisions'), write);
	}
}
