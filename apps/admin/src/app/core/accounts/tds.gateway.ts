import { HttpClient, HttpContext } from '@angular/common/http';
import { inject, Injectable } from '@angular/core';

import { runtimeConfig } from '@core/config/runtime-config';
import { QUIET_ERRORS } from '@core/interceptors/request-flags';

import type {
	TdsChallan,
	TdsChallanWrite,
	TdsChoice,
	TdsFilingState,
	TdsFilingWrite,
	TdsQuarterRow,
	TdsInterestRates,
	TdsPayableRow,
	TdsQuarter,
	TdsQuote,
	TdsQuoteQuery,
	TdsReceivable,
	TdsReceivableMark,
	TdsSectionFromUs,
	TdsStatementImport,
	TdsStatementImportResult,
} from '@saha-textile/contracts';
import type { Observable } from 'rxjs';

/** The TDS page says why a step was refused in its own words, so no second, raw toast. */
const QUIET = { context: new HttpContext().set(QUIET_ERRORS, true) };

export const TDS_KEYS = {
	all: ['tds'] as const,
	choices: (day: string) => ['tds', 'choices', day] as const,
	fromUs: (day: string) => ['tds', 'from-us', day] as const,
	payable: ['tds', 'payable'] as const,
	quarters: ['tds', 'quarters'] as const,
	interestRates: (day: string) => ['tds', 'interest-rates', day] as const,
	quarter: (quarter: string) => ['tds', '26q', quarter] as const,
	/** `on`: the day the return was filed, empty for today. */
	filing: (quarter: string, on = '') => ['tds', 'filing', quarter, on] as const,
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

	/** The sections a customer can have deducted under from what it paid us on a day. */
	fromUs(day: string): Observable<TdsSectionFromUs[]> {
		return this.http.get<TdsSectionFromUs[]>(this.api('from-us'), { params: { day } });
	}

	quote(query: TdsQuoteQuery): Observable<TdsQuote> {
		return this.http.get<TdsQuote>(this.api('quote'), { params: { ...query } });
	}

	/** The page says in its own table why the list was refused (a rule set to install), so no second, raw toast. */
	payable(): Observable<TdsPayableRow[]> {
		return this.http.get<TdsPayableRow[]>(this.api('payable'), QUIET);
	}

	/** The interest rates on TDS deducted or paid late in force on a day, from the rule data. */
	interestRates(day: string): Observable<TdsInterestRates> {
		return this.http.get<TdsInterestRates>(this.api('interest-rates'), { params: { day } });
	}

	challan(write: TdsChallanWrite): Observable<TdsChallan> {
		return this.http.post<TdsChallan>(this.api('challans'), write, QUIET);
	}

	/** NB-01: undo a challan recorded wrongly. */
	undoChallan(id: string, reason: string): Observable<TdsChallan> {
		return this.http.post<TdsChallan>(this.api(`challans/${encodeURIComponent(id)}/undo`), { reason }, QUIET);
	}

	/**
	 * The TDS return periods the page offers (this income-tax year's and the one before's), each with its days: the
	 * API reads the year and the periods from rule data, so no quarter is worked out in the browser.
	 */
	quarters(): Observable<TdsQuarter[]> {
		return this.http.get<TdsQuarter[]>(this.api('quarters'));
	}

	quarter(quarter: string): Observable<TdsQuarterRow[]> {
		return this.http.get<TdsQuarterRow[]>(this.api('26q'), { params: { quarter } });
	}

	/** Where a quarter's return stands: what one filed on a day holds (today when none is given), and what came after. */
	filing(quarter: string, on = ''): Observable<TdsFilingState> {
		return this.http.get<TdsFilingState>(this.api('filings'), { params: { quarter, ...(on ? { on } : {}) } });
	}

	/** Marks a quarter's return, or its next correction, as filed on the portal. */
	markFiled(write: TdsFilingWrite): Observable<TdsFilingState> {
		return this.http.post<TdsFilingState>(this.api('filings'), write, QUIET);
	}

	/** Revision 10, H7: TDS customers deducted from us, dated from–to. */
	receivables(from: string, to: string): Observable<TdsReceivable[]> {
		return this.http.get<TdsReceivable[]>(this.api('receivable'), { params: { from, to } });
	}

	markIn26as(id: string, write: TdsReceivableMark): Observable<TdsReceivable> {
		return this.http.post<TdsReceivable>(this.api(`receivable/${encodeURIComponent(id)}/26as`), write, QUIET);
	}

	/** H7: a 26AS text file or the AIS's CSV ticks "In 26AS" on what it shows; the page says why when refused. */
	importStatement(write: TdsStatementImport): Observable<TdsStatementImportResult> {
		return this.http.post<TdsStatementImportResult>(this.api('receivable/import'), write, QUIET);
	}
}
