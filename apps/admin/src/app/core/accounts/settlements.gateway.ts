import { HttpClient, HttpContext } from '@angular/common/http';
import { inject, Injectable } from '@angular/core';

import { runtimeConfig } from '@core/config/runtime-config';
import { QUIET_ERRORS } from '@core/interceptors/request-flags';

import type {
	FeeInvoice,
	FeeInvoiceBooked,
	FeeInvoiceWrite,
	Settlement,
	SettlementImported,
	SettlementImportWrite,
	SettlementList,
	SettlementListQuery,
	SettlementPreview,
} from '@saha-textile/contracts';
import type { Observable } from 'rxjs';

/** Saving and matching a fee invoice: the page and its pop-up say why it was refused, so no second, raw toast. */
const QUIET = { context: new HttpContext().set(QUIET_ERRORS, true) };

export const SETTLEMENT_KEYS = {
	all: ['settlements'] as const,
	list: (query: SettlementListQuery) => ['settlements', 'list', query] as const,
	/** Revision 10, H8: providers' monthly fee invoices. */
	fees: (month: string) => ['settlements', 'fee-invoices', month] as const,
};

/** Gateway payouts and courier COD remittances (accounts brief Q10). */
@Injectable({ providedIn: 'root' })
export class SettlementsGateway {
	private readonly http = inject(HttpClient);
	private readonly api = (path = '') => `${runtimeConfig.apiUrl}/admin/accounts/settlements${path}`;

	list(query: SettlementListQuery): Observable<SettlementList> {
		return this.http.get<SettlementList>(this.api(), { params: { ...query } });
	}

	one(id: string): Observable<Settlement> {
		return this.http.get<Settlement>(this.api(`/${encodeURIComponent(id)}`));
	}

	preview(write: SettlementImportWrite): Observable<SettlementPreview> {
		return this.http.post<SettlementPreview>(this.api('/preview'), write);
	}

	/**
	 * Revision 6, C2: a card machine's payouts with no card sales on their day come back unmatched, not posted. C-13: so
	 * do payouts that pay a payment again and were not chosen (`paidBefore`).
	 */
	import(write: SettlementImportWrite): Observable<SettlementImported> {
		return this.http.post<SettlementImported>(this.api(), write);
	}

	/** C-13: undo a payout imported by mistake. */
	undo(id: string, reason: string): Observable<Settlement> {
		return this.http.post<Settlement>(this.api(`/${encodeURIComponent(id)}/undo`), { reason }, QUIET);
	}

	/** Revision 10, H8: providers' monthly fee invoices, what a provider's month of payouts booked, save and match. */
	private readonly fees = (path = '') => `${runtimeConfig.apiUrl}/admin/accounts/fee-invoices${path}`;
	feeInvoices(month: string): Observable<FeeInvoice[]> {
		return this.http.get<FeeInvoice[]>(this.fees(), { params: month ? { month } : {} });
	}
	feeBooked(methodRowId: string, month: string): Observable<FeeInvoiceBooked> {
		return this.http.get<FeeInvoiceBooked>(this.fees('/booked'), { params: { methodRowId, month } });
	}
	saveFeeInvoice(write: FeeInvoiceWrite): Observable<FeeInvoice> {
		return this.http.post<FeeInvoice>(this.fees(), write, QUIET);
	}
	matchFeeInvoice(id: string): Observable<FeeInvoice> {
		return this.http.post<FeeInvoice>(this.fees(`/${encodeURIComponent(id)}/match`), {}, QUIET);
	}

	/** NB-01: undo a fee invoice's match. */
	unmatchFeeInvoice(id: string, reason: string): Observable<FeeInvoice> {
		return this.http.post<FeeInvoice>(this.fees(`/${encodeURIComponent(id)}/unmatch`), { reason }, QUIET);
	}
}
