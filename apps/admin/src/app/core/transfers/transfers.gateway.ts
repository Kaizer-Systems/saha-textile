import { HttpClient } from '@angular/common/http';
import { inject, Injectable } from '@angular/core';

import { firstValueFrom } from 'rxjs';

import { booksRefusalKey } from '@core/accounts/books-refusal';
import { runtimeConfig } from '@core/config/runtime-config';
import { dateSaid } from '@core/date-rules/date-refusal';
import { apiIssueParams, apiProblem, refusalValues } from '@core/purchasing/purchasing-format';

import { QUIET } from '../purchasing/purchasing.gateway';

import type { TranslocoService } from '@jsverse/transloco';
import type {
	LocationStockQuery,
	LocationStockView,
	StockTransfer,
	TransferBackWrite,
	TransferCancelWrite,
	TransferClaimPaidWrite,
	TransferClaimReasonWrite,
	TransferDecisionWrite,
	TransferEWayBillWrite,
	TransferList,
	TransferListQuery,
	TransferPackWrite,
	TransferReceiveWrite,
	TransferRequestWrite,
	TransferUndoChecks,
	TransferUndoWrite,
	TransferView,
} from '@saha-textile/contracts';
import type { Observable } from 'rxjs';

export const TRANSFER_KEYS = {
	all: ['transfers'] as const,
	stock: (query: Partial<LocationStockQuery>) => ['transfers', 'stock', query] as const,
	list: (query: Partial<TransferListQuery>) => ['transfers', 'list', query] as const,
	one: (id: string) => ['transfers', 'one', id] as const,
};

/** Stock transfers between locations (accounts brief N1–N8). */
@Injectable({ providedIn: 'root' })
export class TransfersGateway {
	private readonly http = inject(HttpClient);
	private readonly api = (path = '') => `${runtimeConfig.apiUrl}/admin/transfers${path}`;
	private readonly id = (value: string) => `/${encodeURIComponent(value)}`;

	stock(query: Partial<LocationStockQuery>): Observable<LocationStockView> {
		return this.http.get<LocationStockView>(this.api('/stock'), { params: { ...query } });
	}

	list(query: Partial<TransferListQuery>): Observable<TransferList> {
		return this.http.get<TransferList>(this.api(), { params: { ...query } });
	}

	one(id: string): Observable<TransferView> {
		return this.http.get<TransferView>(this.api(this.id(id)));
	}

	request(write: TransferRequestWrite): Observable<StockTransfer> {
		return this.http.post<StockTransfer>(this.api(), write);
	}

	/**
	 * Part 7 (locations brief §8 and §8b): one request per sending store, all sent at once. Each answers on its own: a
	 * refused one comes back with its reason (in the popup's own words, no toast) and the others still go.
	 */
	async requestEach(
		writes: readonly TransferRequestWrite[],
	): Promise<
		Array<{ write: TransferRequestWrite; sent: StockTransfer | null; problem: string | null; error: unknown }>
	> {
		const answers = await Promise.allSettled(
			writes.map((write) => firstValueFrom(this.http.post<StockTransfer>(this.api(), write, QUIET))),
		);
		return answers.map((answer, index) => ({
			write: writes[index] as TransferRequestWrite,
			sent: answer.status === 'fulfilled' ? answer.value : null,
			problem: answer.status === 'rejected' ? apiProblem(answer.reason, 'cash_failed') : null,
			/** The refusal whole, for the figures and the day it names (`transferProblem`). */
			error: answer.status === 'rejected' ? answer.reason : null,
		}));
	}

	/** Revision 6, C1: the sender sends without being asked; the pieces are kept and packing starts. */
	send(write: TransferRequestWrite): Observable<StockTransfer> {
		return this.http.post<StockTransfer>(this.api('/send'), write);
	}

	decide(id: string, write: TransferDecisionWrite): Observable<StockTransfer> {
		return this.http.post<StockTransfer>(this.api(`${this.id(id)}/decide`), write);
	}

	pack(id: string, write: TransferPackWrite): Observable<StockTransfer> {
		return this.http.post<StockTransfer>(this.api(`${this.id(id)}/pack`), write);
	}

	/** EW6C: a new e-way bill for goods on their way with none; the pop-up words its own refusals. */
	eWayBill(id: string, write: TransferEWayBillWrite): Observable<StockTransfer> {
		return this.http.post<StockTransfer>(this.api(`${this.id(id)}/e-way-bill`), write, QUIET);
	}

	receive(id: string, write: TransferReceiveWrite): Observable<StockTransfer> {
		return this.http.post<StockTransfer>(this.api(`${this.id(id)}/receive`), write);
	}

	cancel(id: string, write: TransferCancelWrite): Observable<StockTransfer> {
		return this.http.post<StockTransfer>(this.api(`${this.id(id)}/cancel`), write);
	}

	/** B7-ED5: what cancelling a transfer in transit checks, for the day the books would date it. */
	undoChecks(id: string, on: string): Observable<TransferUndoChecks> {
		return this.http.get<TransferUndoChecks>(this.api(`${this.id(id)}/undo`), { params: { on } });
	}

	/** B7-ED5: cancel it in transit; the pop-up words its own refusals. */
	undo(id: string, write: TransferUndoWrite): Observable<StockTransfer> {
		return this.http.post<StockTransfer>(this.api(`${this.id(id)}/undo`), write, QUIET);
	}

	/** B7-ED5 Transfer back: a new transfer the other way; the pop-up words its own refusals. */
	back(id: string, write: TransferBackWrite): Observable<StockTransfer> {
		return this.http.post<StockTransfer>(this.api(`${this.id(id)}/back`), write, QUIET);
	}

	/** What the carrier paid on the claim for pieces lost on the way; the pop-up words its own refusals. */
	claimPaid(id: string, write: TransferClaimPaidWrite): Observable<StockTransfer> {
		return this.http.post<StockTransfer>(this.api(`${this.id(id)}/claim/paid`), write, QUIET);
	}

	/** What the carrier will not pay, written off to Transit loss. */
	claimWriteOff(id: string, write: TransferClaimReasonWrite): Observable<StockTransfer> {
		return this.http.post<StockTransfer>(this.api(`${this.id(id)}/claim/write-off`), write, QUIET);
	}

	/** Undoes one step on the claim: a payment, or the write-off. */
	claimUndo(id: string, entryId: string, write: TransferClaimReasonWrite): Observable<StockTransfer> {
		return this.http.post<StockTransfer>(this.api(`${this.id(id)}/claim${this.id(entryId)}/undo`), write, QUIET);
	}

	/** The delivery challan, or the branch invoice to another GSTIN (N7, N8). */
	print(id: string): Observable<Blob> {
		return this.http.get(this.api(`${this.id(id)}/print`), { responseType: 'blob' });
	}
}

/** Refusals the transfer screens word themselves; a line names its SKU, Dispatch names what keeps it off. */
const TRANSFER_CODES = new Set([
	'transfer_not_found',
	'transfer_same_location',
	'transfer_item_unknown',
	'transfer_order_unknown',
	'transfer_not_waiting',
	'transfer_reason_needed',
	'transfer_already_left',
	'transfer_not_packing',
	'transfer_not_in_transit',
	// EW6C: a bill in place is changed with Update vehicle, Extend or Cancel.
	'transfer_eway_bill_active',
	'transfer_changed',
	'location_unknown',
	// REQUEST-37: goods leaving the State need a GST registration at each end.
	'transfer_sender_unregistered',
	'transfer_receiver_unregistered',
	// B7-ED5: cancelling in transit and Transfer back, refused here as in the pop-ups.
	'transfer_undo_received',
	'transfer_undo_branch_invoice',
	'transfer_undo_eway_live',
	'transfer_undo_eway_too_old',
	'transfer_undo_date_range',
	'transfer_undo_date_needed',
	'transfer_undo_books_locked',
	'transfer_back_not_received',
	'transfer_back_nothing',
	// The claim on the carrier: paid, written off, undone.
	'transfer_claim_none',
	'transfer_claim_settled',
	'transfer_claim_too_much',
	'transfer_claim_amount',
	'transfer_claim_needs_cash_or_bank',
	'transfer_claim_entry_unknown',
	'transfer_claim_entry_undone',
]);

/** Why an entry in the books can't be undone where it stands, in the words every undo uses. */
const UNDO_HELD = new Set(['undo_in_future', 'undo_bank_matched', 'undo_cash_sheet_closed', 'undo_gst_filed']);

export function transferProblemKey(
	message: string,
	/** The figures the API sent with the refusal, as the screens write them (`refusalValues`). */
	values: Readonly<Record<string, string>> = {},
): { key: string; params: Record<string, string> } {
	if (TRANSFER_CODES.has(message)) return { key: `tr_problem_${message}`, params: {} };
	if (UNDO_HELD.has(message)) return { key: `undo_problem_${message}`, params: {} };
	if (message === 'location_out_of_scope') return { key: 'cash_problem_location_out_of_scope', params: {} };
	const [code, what = ''] = message.split(':');
	if (code === 'transfer_cannot_dispatch') return { key: 'tr_problem_cannot_dispatch', params: { what } };
	// EW6C: a new bill's dates, in the packing check's own words (eway_bill_dates_wrong, eway_bill_ended).
	if (code === 'transfer_eway_bill') return { key: `tr_check_eway_${what.replace('eway_bill_', '')}`, params: {} };
	// How many are free at the sender now, where the API counted them.
	if (code === 'transfer_not_enough_stock' && values['free'] !== undefined)
		return { key: 'tr_problem_transfer_not_enough_here', params: { ...values, sku: what } };
	if (
		code === 'transfer_not_enough_stock' ||
		code === 'cost_layers_missing' ||
		code === 'transfer_hsn_missing' ||
		code === 'transfer_hsn_rate_missing' ||
		code === 'transfer_count_missing' ||
		code === 'transfer_count_wrong' ||
		code === 'transfer_back_too_many'
	)
		return { key: `tr_problem_${code}`, params: { sku: what } };
	if (code === 'voucher_problem' && what === 'role_not_mapped')
		return { key: 'cash_problem_role', params: { role: message.split(':')[2] ?? '' } };
	return { key: 'cash_failed', params: { code: message } };
}

/** A failed call's refusal in the transfer screens' words, with the figures it carries. */
export function transferProblem(
	error: unknown,
	transloco: Pick<TranslocoService, 'translate'>,
): { key: string; params: Record<string, string> } {
	// A refused day says which days work, in the calendar's own words.
	const day = dateSaid(error, (key, values) => transloco.translate(key, values));
	if (day) return day;
	const message = apiProblem(error, 'cash_failed');
	const params = apiIssueParams(error);
	const known = transferProblemKey(
		message,
		refusalValues(params, (key, values) => transloco.translate(key, values)),
	);
	// The books' own refusals (a locked month, cash over the limit) in the books' own words.
	return known.key === 'cash_failed' ? (booksRefusalKey(message, params) ?? known) : known;
}
