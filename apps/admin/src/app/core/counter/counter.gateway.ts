import { HttpClient, HttpContext } from '@angular/common/http';
import { inject, Injectable } from '@angular/core';

import { cashProblemKey } from '@core/cash/cash.gateway';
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
	quote: (write: CounterQuoteWrite | null) => ['counter', 'quote', write] as const,
	bill: (orderId: string) => ['counter', 'bill', orderId] as const,
	summary: (query: CounterSummaryQuery | null) => ['counter', 'summary', query] as const,
	salesmen: (locationId: string | null, q: string) => ['counter', 'salesmen', locationId, q] as const,
	commission: (locationId: string | null) => ['counter', 'commission', locationId] as const,
};

/** Today in India, as the counter's day. */
export function istToday(now = new Date()): string {
	return new Date(now.getTime() + 330 * 60_000).toISOString().slice(0, 10);
}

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

/** Refusals the counter words itself; the rest are the cash screens' own. */
const COUNTER_CODES = new Set([
	'counter_price_changed',
	'counter_sale_already_made',
	'counter_exchange_already_made',
	'counter_exchange_refund_in_cash',
	'counter_payments_dont_add_up',
	'counter_address_needed',
	'counter_code_unknown',
	'counter_sale_not_found',
	'counter_salesman_needed',
	'counter_salesman_not_here',
	'counter_exchange_money_back_not_allowed',
	'cash_receipt_over_limit',
	'cash_handed_short',
	'location_unknown',
	'tax_invoices_off',
]);
const CASH_WORDED = new Set(['location_out_of_scope', 'cash_sheet_not_open']);

/** A whole-rupee figure as the counter's words show it: `₹50,000`. */
const rupeeWords = (amount: number) => `₹${amount.toLocaleString('en-IN')}`;

/**
 * The words for a counter refusal: a line that can't be sold names its SKU, a missing ledger its role. A refusal about
 * a limit takes the figure the API sent with it (`values.limitINR`, the rule data's limit in force), so no limit is
 * spelt in the words; the address refusal with no limit in force is the GSTIN's own sentence.
 */
export function counterProblemKey(
	message: string,
	values: Readonly<Record<string, string | number>> = {},
): { key: string; params: Record<string, string> } {
	const limit = values['limitINR'];
	const taken = values['takenINR'];
	// The same buyer has paid cash today already: the refusal says how much, so the till knows what is left.
	if (message === 'cash_receipt_over_limit' && typeof limit === 'number' && typeof taken === 'number' && taken > 0)
		return {
			key: 'counter_problem_cash_receipt_over_limit_day',
			params: { limit: rupeeWords(limit), taken: rupeeWords(taken) },
		};
	if (message === 'counter_address_needed' && typeof limit !== 'number')
		return { key: 'counter_problem_counter_address_needed_gstin', params: {} };
	if (COUNTER_CODES.has(message))
		return {
			key: `counter_problem_${message}`,
			params: {
				...(typeof limit === 'number' ? { limit: rupeeWords(limit) } : {}),
				// A bill or an exchange an earlier press made: its numbers, so the person can look it up.
				...(values['number'] ? { number: String(values['number']) } : {}),
				...(values['invoice'] ? { invoice: String(values['invoice']) } : {}),
			},
		};
	if (CASH_WORDED.has(message)) return { key: `cash_problem_${message}`, params: {} };
	// The till can't hand back more than it holds: the cash screens' own words, with their figures.
	if (message.startsWith('cash_box_')) return cashProblemKey(message, values);
	const [code, what = '', sku = ''] = message.split(':');
	if (code === 'counter_line_problem') return { key: `counter_problem_line_${what}`, params: { sku } };
	// A return refused (an exchange's "coming back" half) says so in the returns screens' own words.
	if (code.startsWith('return_')) return { key: `ret_problem_${code}`, params: { sku: what } };
	if (code === 'invoice_problem') return { key: `counter_problem_invoice_${what}`, params: { sku } };
	if (code === 'voucher_problem' && what === 'role_not_mapped')
		return { key: 'cash_problem_role', params: { role: sku } };
	return { key: 'cash_failed', params: { code: message } };
}
