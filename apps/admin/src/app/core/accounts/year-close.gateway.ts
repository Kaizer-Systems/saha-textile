import { HttpClient } from '@angular/common/http';
import { inject, Injectable } from '@angular/core';

import { runtimeConfig } from '@core/config/runtime-config';

import type {
	YearCloseBankConfirm,
	YearCloseConfirm,
	YearCloseCountAccept,
	YearClosePayrollOutside,
	YearCloseStockNote,
	YearCloseView,
	YearFinalise,
	YearReopenAnswer,
	YearReopenAsk,
} from '@saha-textile/contracts';
import type { Observable } from 'rxjs';

export const YEAR_CLOSE_KEYS = {
	one: (year: string) => ['accounts', 'year-close', year] as const,
};

/** Closing a financial year (accounts brief T3). */
@Injectable({ providedIn: 'root' })
export class YearCloseGateway {
	private readonly http = inject(HttpClient);
	private readonly api = (path: string) => `${runtimeConfig.apiUrl}/admin/accounts/year-close/${path}`;

	view(year: string): Observable<YearCloseView> {
		return this.http.get<YearCloseView>(this.api(year));
	}

	confirm(
		year: string,
		write: Partial<YearCloseConfirm> & Pick<YearCloseConfirm, 'revision'>,
	): Observable<YearCloseView> {
		return this.http.post<YearCloseView>(this.api(`${year}/confirm`), write);
	}

	/**
	 * A bank account's balance on the year's last day as its statement shows it, for an account with no statement lines
	 * to reconcile; a null balance takes the confirmation back.
	 */
	confirmBank(year: string, bankAccountId: string, write: YearCloseBankConfirm): Observable<YearCloseView> {
		return this.http.post<YearCloseView>(this.api(`${year}/banks/${bankAccountId}`), write);
	}

	/** A full count further from the year's end than the distance, accepted with a reason; a null reason withdraws. */
	acceptCount(year: string, countId: string, write: YearCloseCountAccept): Observable<YearCloseView> {
		return this.http.post<YearCloseView>(this.api(`${year}/stock-counts/${countId}/accept`), write);
	}

	/** The Administrator's note that a warehouse was not physically counted; a null reason takes it back. */
	stockNotCounted(year: string, write: YearCloseStockNote): Observable<YearCloseView> {
		return this.http.post<YearCloseView>(this.api(`${year}/stock-not-counted`), write);
	}

	/** Months the staff were paid outside the app, with the reason; a null reason takes the marks back. */
	payrollOutside(year: string, write: YearClosePayrollOutside): Observable<YearCloseView> {
		return this.http.post<YearCloseView>(this.api(`${year}/payroll-outside`), write);
	}

	postClosing(year: string): Observable<YearCloseView> {
		return this.http.post<YearCloseView>(this.api(`${year}/closing-entries`), {});
	}

	close(year: string): Observable<YearCloseView> {
		return this.http.post<YearCloseView>(this.api(`${year}/close`), {});
	}

	/** C-10: ask to reopen the latest closed year (the Administrator). */
	askReopen(year: string, write: YearReopenAsk): Observable<YearCloseView> {
		return this.http.post<YearCloseView>(this.api(`${year}/reopen`), write);
	}

	/** C-10: a second person approves or refuses the request they read. */
	answerReopen(year: string, write: YearReopenAnswer): Observable<YearCloseView> {
		return this.http.post<YearCloseView>(this.api(`${year}/reopen/answer`), write);
	}

	/** C-10: mark a closed year finalised (the Administrator). */
	finalise(year: string, write: YearFinalise): Observable<YearCloseView> {
		return this.http.post<YearCloseView>(this.api(`${year}/finalise`), write);
	}
}
