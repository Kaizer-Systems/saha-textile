import { HttpClient, HttpContext } from '@angular/common/http';
import { inject, Injectable } from '@angular/core';

import { runtimeConfig } from '@core/config/runtime-config';
import { QUIET_ERRORS } from '@core/interceptors/request-flags';

import type {
	CounterBill,
	CounterCommissionStatus,
	CounterExchange,
	CounterExchangeWrite,
	CounterHere,
	CounterQuote,
	CounterQuoteWrite,
	CounterSale,
	CounterSalesman,
	CounterSaleWrite,
	CounterScan,
	CounterSummary,
	CounterSummaryQuery,
} from '@saha-textile/contracts';
import type { Observable } from 'rxjs';

export const COUNTER_KEYS = {
	here: ['counter', 'here'] as const,
	quotes: ['counter', 'quote'] as const,
	quote: (write: CounterQuoteWrite | null) => ['counter', 'quote', write] as const,
	bill: (orderId: string) => ['counter', 'bill', orderId] as const,
	summary: (query: CounterSummaryQuery | null) => ['counter', 'summary', query] as const,
	salesmen: (locationId: string | null, q: string) => ['counter', 'salesmen', locationId, q] as const,
	commission: (locationId: string | null) => ['counter', 'commission', locationId] as const,
};

/** Counter mode (accounts brief P1, P2): where a person sells, scans, the priced items, the sale and its print. */
@Injectable({ providedIn: 'root' })
export class CounterGateway {
	private readonly http = inject(HttpClient);
	private readonly api = (path: string) => `${runtimeConfig.apiUrl}/admin/counter/${path}`;

	here(): Observable<CounterHere> {
		return this.http.get<CounterHere>(this.api('here'));
	}

	scan(code: string): Observable<CounterScan> {
		// An unknown code falls back to a search by name on the page, so its refusal stays out of the global toast.
		return this.http.get<CounterScan>(this.api('scan'), {
			params: { code },
			context: new HttpContext().set(QUIET_ERRORS, true),
		});
	}

	quote(write: CounterQuoteWrite): Observable<CounterQuote> {
		return this.http.post<CounterQuote>(this.api('quote'), write);
	}

	/** Whether a leaf of a paper book may be entered, and where it goes: its card says a refusal, not the global toast. */
	leaf(write: CounterQuoteWrite): Observable<CounterQuote> {
		return this.http.post<CounterQuote>(this.api('quote'), write, {
			context: new HttpContext().set(QUIET_ERRORS, true),
		});
	}

	sell(write: CounterSaleWrite): Observable<CounterSale> {
		return this.http.post<CounterSale>(this.api('sales'), write);
	}

	/** A counter bill by its order number or tax invoice number. */
	find(number: string): Observable<{ orderId: string }> {
		return this.http.get<{ orderId: string }>(this.api('sales'), { params: { number } });
	}

	bill(orderId: string): Observable<CounterBill> {
		return this.http.get<CounterBill>(this.api(`sales/${encodeURIComponent(orderId)}`));
	}

	exchange(orderId: string, write: CounterExchangeWrite): Observable<CounterExchange> {
		return this.http.post<CounterExchange>(this.api(`sales/${encodeURIComponent(orderId)}/exchange`), write);
	}

	/** Sold by (Salesman and commission brief, S4): this shop's own staff by name or employee code, 20 at most. */
	salesmen(locationId: string, q: string): Observable<CounterSalesman[]> {
		return this.http.get<CounterSalesman[]>(this.api('salesmen'), { params: { locationId, ...(q ? { q } : {}) } });
	}

	/** Whether commission is worked out at this shop now, and the rule set in force today; never an amount (S11). */
	commission(locationId: string): Observable<CounterCommissionStatus> {
		return this.http.get<CounterCommissionStatus>(this.api('commission'), { params: { locationId } });
	}

	summary(query: CounterSummaryQuery): Observable<CounterSummary> {
		return this.http.get<CounterSummary>(this.api('summary'), { params: { ...query } });
	}

	/** The sale's tax invoice: on its format's paper (A4 by default) or the 80 mm roll. */
	print(orderId: string, paper: 'a4' | 'roll80'): Observable<Blob> {
		return this.http.get(this.api(`sales/${encodeURIComponent(orderId)}/print`), {
			params: { paper },
			responseType: 'blob',
		});
	}
}
