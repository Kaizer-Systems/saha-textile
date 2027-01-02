import { HttpClient } from '@angular/common/http';
import { inject, Injectable } from '@angular/core';

import { runtimeConfig } from '@core/config/runtime-config';
import { ORDERS_KEY } from '@core/orders/orders.gateway';

import { QUIET } from '../purchasing/purchasing.gateway';

import type {
	CreditNote,
	CreditNoteCancelChecks,
	CreditNoteDraftWrite,
	CreditNoteRefundSplit,
	CreditNoteRefundUndoChecks,
	CreditNoteRefundUndoWrite,
	CreditNoteRefundWrite,
	CreditNoteView,
	DebitNote,
	EditLogEntry,
	OrderReturn,
	OrderReturnsView,
	PriceAdjustmentWrite,
	RefundTo,
	ReturnCheck,
	ReturnStart,
	ReturnStep,
} from '@saha-textile/contracts';
import type { Observable } from 'rxjs';

export const RETURN_KEYS = {
	/** Under the orders key, so a status change on the order page refreshes the returns card too. */
	view: (orderId: string) => [...ORDERS_KEY, 'returns', orderId] as const,
	one: (id: string) => ['returns', 'one', id] as const,
	creditNote: (id: string) => ['credit-notes', id] as const,
	creditNoteLog: (id: string) => ['credit-notes', id, 'log'] as const,
	cancelChecks: (id: string) => ['credit-notes', id, 'cancel-checks'] as const,
};

/** Returns, credit notes and debit notes (accounts brief B1–B11). */
@Injectable({ providedIn: 'root' })
export class ReturnsGateway {
	private readonly http = inject(HttpClient);
	private readonly admin = (path: string) => `${runtimeConfig.apiUrl}/admin${path}`;
	private readonly note = (id: string, rest = '') =>
		this.admin(`/accounts/credit-notes/${encodeURIComponent(id)}${rest}`);

	view(orderId: string): Observable<OrderReturnsView> {
		return this.http.get<OrderReturnsView>(this.admin(`/orders/${encodeURIComponent(orderId)}/returns`));
	}
	start(orderId: string, write: ReturnStart): Observable<OrderReturn> {
		return this.http.post<OrderReturn>(this.admin(`/orders/${encodeURIComponent(orderId)}/returns`), write);
	}
	priceAdjustment(orderId: string, write: PriceAdjustmentWrite): Observable<CreditNote> {
		return this.http.post<CreditNote>(this.admin(`/orders/${encodeURIComponent(orderId)}/price-adjustment`), write);
	}
	undelivered(orderId: string, shipmentId: string): Observable<CreditNote> {
		return this.http.post<CreditNote>(
			this.admin(`/orders/${encodeURIComponent(orderId)}/parcels/${encodeURIComponent(shipmentId)}/undelivered`),
			{},
		);
	}
	getReturn(id: string): Observable<OrderReturn> {
		return this.http.get<OrderReturn>(this.admin(`/returns/${encodeURIComponent(id)}`));
	}
	step(id: string, write: ReturnStep): Observable<OrderReturn> {
		return this.http.post<OrderReturn>(this.admin(`/returns/${encodeURIComponent(id)}/step`), write);
	}
	check(id: string, write: ReturnCheck): Observable<OrderReturn> {
		return this.http.post<OrderReturn>(this.admin(`/returns/${encodeURIComponent(id)}/check`), write);
	}
	creditNoteFromReturn(id: string): Observable<CreditNote> {
		return this.http.post<CreditNote>(this.admin(`/returns/${encodeURIComponent(id)}/credit-note`), {});
	}
	creditNote(id: string): Observable<CreditNoteView> {
		return this.http.get<CreditNoteView>(this.note(id));
	}
	saveDraft(id: string, write: CreditNoteDraftWrite): Observable<CreditNote> {
		return this.http.put<CreditNote>(this.note(id), write);
	}
	deleteDraft(id: string): Observable<void> {
		return this.http.delete<void>(this.note(id));
	}
	/** Date rules, QG: `commercial` is the kind of note the page showed; the API refuses if it is another one by now. */
	issue(id: string, version: number, commercial: boolean): Observable<CreditNote> {
		return this.http.post<CreditNote>(this.note(id, '/issue'), { version, commercial });
	}
	cancelChecks(id: string): Observable<CreditNoteCancelChecks> {
		return this.http.get<CreditNoteCancelChecks>(this.note(id, '/cancel-checks'));
	}
	cancel(id: string, reason: string): Observable<CreditNote> {
		return this.http.post<CreditNote>(this.note(id, '/cancel'), { reason });
	}
	/** B7-ED5: what Reverse this refund checks, for the day the books would date it. */
	refundUndoChecks(id: string, on?: string): Observable<CreditNoteRefundUndoChecks> {
		return this.http.get<CreditNoteRefundUndoChecks>(this.note(id, '/refund-undo'), { params: on ? { on } : {} });
	}
	/** B7-ED5: reverse a paid refund; the pop-up words its own refusals. */
	undoRefund(id: string, write: CreditNoteRefundUndoWrite): Observable<CreditNote> {
		return this.http.post<CreditNote>(this.note(id, '/refund-undo'), write, QUIET);
	}
	/** Wallet brief W10: how the refund splits between the customer's wallet and the rest. */
	refundSplit(id: string): Observable<CreditNoteRefundSplit> {
		return this.http.get<CreditNoteRefundSplit>(this.note(id, '/refund-split'));
	}
	refund(id: string, write: CreditNoteRefundWrite): Observable<CreditNote> {
		return this.http.post<CreditNote>(this.note(id, '/refund'), write);
	}
	debitNote(id: string, reason: string): Observable<DebitNote> {
		return this.http.post<DebitNote>(this.note(id, '/debit-note'), { reason });
	}
	creditNotePdf(id: string): Observable<Blob> {
		return this.http.get(this.note(id, '/pdf'), { responseType: 'blob' });
	}
	creditNoteLog(id: string): Observable<EditLogEntry[]> {
		return this.http.get<EditLogEntry[]>(this.note(id, '/log'));
	}
	returnNotePdf(id: string): Observable<Blob> {
		return this.http.get(this.admin(`/returns/${encodeURIComponent(id)}/pdf`), { responseType: 'blob' });
	}
	debitNotePdf(id: string): Observable<Blob> {
		return this.http.get(this.admin(`/accounts/debit-notes/${encodeURIComponent(id)}/pdf`), {
			responseType: 'blob',
		});
	}
}

/**
 * Where a refund may go, per screen. Every refund goes back the way it was paid (owner, 27 Nov: store balance
 * "Later, with gift cards"); a bank transfer is how the original money is returned by hand, and a business buyer's own
 * account is its receivable ledger, not store balance. Store balance joins these lists, behind its own setting, when
 * gift cards arrive (A2.3, DEC-CUSTOMER-CREDIT); nothing else on the screens changes then. A return's rupees may go to
 * the buyer's shop wallet when the buyer asked (owner, 7 Dec 2026), listed after the original way.
 * Kept here because the admin takes only types from contracts.
 */
export const REFUND_DESTINATIONS = {
	return: ['original_payment', 'wallet', 'bank_transfer'],
	priceAdjustment: ['original_payment', 'customer_account'],
} as const satisfies Record<string, readonly RefundTo[]>;

/** The API's refusal codes for returns and notes as word keys: `return_too_many:BAN-3` → ret_problem_return_too_many. */
export function returnProblemKey(message: string): { key: string; params: { sku: string } } | null {
	const [code = '', first = '', second = ''] = message.split(':');
	// W24: a set-off refused on Refund now reads as Cancel and refund's does; so does a wallet refusal (7 Dec 2026). A
	// cash box that doesn't hold what is to be given back is named by `cashShortWords`, which the pages ask next.
	if (code.startsWith('set_off_') || code.startsWith('refund_wallet_'))
		return { key: `rf_problem_${code}`, params: { sku: first } };
	if (!code.startsWith('return_') && !code.startsWith('credit_note_')) return null;
	if (code === 'credit_note_problem') return { key: `ret_problem_${first}`, params: { sku: second } };
	// Reversing a refund: why the way picked isn't offered, in the pop-up's own words.
	if (code === 'credit_note_refund_undo_refused') return { key: `cn_undo_problem_${first}`, params: { sku: '' } };
	return { key: `ret_problem_${code}`, params: { sku: first } };
}
