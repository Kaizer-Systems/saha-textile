import { HttpClient } from '@angular/common/http';
import { inject, Injectable } from '@angular/core';

import { runtimeConfig } from '@core/config/runtime-config';

import type {
	CancelAndRefundWrite,
	EditLogEntry,
	RefundByHand,
	RefundVoucherView,
	SetOffView,
	WaitingPiecesCancelResult,
	WaitingPiecesCancelWrite,
} from '@saha-textile/contracts';
import type { Observable } from 'rxjs';

export const REFUND_VOUCHER_KEYS = {
	one: (id: string) => ['refund-vouchers', id] as const,
	log: (id: string) => ['refund-vouchers', id, 'log'] as const,
};

/** Refund vouchers (accounts brief C1, C2): cancel a paid order and refund it; retry or pay a refused one by hand. */
@Injectable({ providedIn: 'root' })
export class RefundVouchersGateway {
	private readonly http = inject(HttpClient);
	private readonly voucher = (id: string, rest = '') =>
		`${runtimeConfig.apiUrl}/admin/accounts/refund-vouchers/${encodeURIComponent(id)}${rest}`;

	cancelAndRefund(orderId: string, write: CancelAndRefundWrite): Observable<RefundVoucherView[]> {
		return this.http.post<RefundVoucherView[]>(
			`${runtimeConfig.apiUrl}/admin/orders/${encodeURIComponent(orderId)}/cancel-and-refund`,
			write,
		);
	}
	/** Wallet brief W24: the unpaid invoices this order's money could be set off against, and whether it may be. */
	setOff(orderId: string): Observable<SetOffView> {
		return this.http.get<SetOffView>(`${runtimeConfig.apiUrl}/admin/orders/${encodeURIComponent(orderId)}/set-off`);
	}
	/** OD11 Q2: pieces still waiting for a parcel cancelled once one has left, and their money given back. */
	cancelWaitingPieces(orderId: string, write: WaitingPiecesCancelWrite): Observable<WaitingPiecesCancelResult> {
		return this.http.post<WaitingPiecesCancelResult>(
			`${runtimeConfig.apiUrl}/admin/orders/${encodeURIComponent(orderId)}/cancel-waiting-pieces`,
			write,
		);
	}
	/** The voucher with what may be done to it now (`actions`), as the server's one rule says. */
	get(id: string): Observable<RefundVoucherView> {
		return this.http.get<RefundVoucherView>(this.voucher(id));
	}
	log(id: string): Observable<EditLogEntry[]> {
		return this.http.get<EditLogEntry[]>(this.voucher(id, '/log'));
	}
	pdf(id: string): Observable<Blob> {
		return this.http.get(this.voucher(id, '/pdf'), { responseType: 'blob' });
	}
	/** Sends a voucher still to send, or asks its gateway again with the same reference; never a second voucher. */
	retry(id: string): Observable<RefundVoucherView> {
		return this.http.post<RefundVoucherView>(this.voucher(id, '/retry'), {});
	}
	byHand(id: string, write: RefundByHand): Observable<RefundVoucherView> {
		return this.http.post<RefundVoucherView>(this.voucher(id, '/by-hand'), write);
	}
}

/**
 * The API's refusals for Cancel and refund and refund vouchers as word keys: `nothing_to_refund` →
 * rf_problem_nothing_to_refund; a set-off's own (W24) too, `set_off_paypal_off` → rf_problem_set_off_paypal_off.
 * Never the books' own: a cash box too short is named with its day and amount by `cashShortWords`, asked where this is null.
 */
export function refundProblemKey(message: string): string | null {
	return message === 'nothing_to_refund' || message.startsWith('refund_') || message.startsWith('set_off_')
		? `rf_problem_${message}`
		: null;
}
