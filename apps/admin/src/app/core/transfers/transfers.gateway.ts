import { HttpClient } from '@angular/common/http';
import { inject, Injectable } from '@angular/core';

import { firstValueFrom } from 'rxjs';

import { lostWords } from '@core/accounts/books-refusal';
import { cashProblemKey } from '@core/cash/cash-refusal';
import { runtimeConfig } from '@core/config/runtime-config';
import { dateSaid } from '@core/date-rules/date-refusal';
import { eachOnce } from '@core/interceptors/once-saves';
import { QUIET_ERRORS } from '@core/interceptors/request-flags';
import { apiIssueParams, apiProblem, refusalValues } from '@core/purchasing/purchasing-format';
import { cashBoxRefusalKey } from '@shared/util/place-refusal';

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
			eachOnce(
				writes,
				(write) => write.fromLocationId,
				(write, context) =>
					firstValueFrom(
						this.http.post<StockTransfer>(this.api(), write, { context: context.set(QUIET_ERRORS, true) }),
					),
			),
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

/** Refusals whose words are `tr_problem_<code>`; one about a line names its SKU. */
export const TRANSFER_CODES = new Set([
	'transfer_not_found',
	'transfer_same_location',
	'transfer_item_unknown',
	'transfer_order_unknown',
	'transfer_not_waiting',
	'transfer_reason_needed',
	'transfer_already_left',
	'transfer_not_packing',
	'transfer_not_in_transit',
	'transfer_not_dispatched',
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
	'transfer_not_enough_stock',
	'cost_layers_missing',
	'transfer_hsn_missing',
	'transfer_hsn_rate_missing',
	'transfer_count_missing',
	'transfer_count_wrong',
	'transfer_back_too_many',
]);

/** Refusals whose words are kept under another name. */
export const TRANSFER_NAMED: Readonly<Record<string, string>> = {
	location_out_of_scope: 'cash_problem_location_out_of_scope',
	// Dispatch names what keeps it off.
	transfer_cannot_dispatch: 'tr_problem_cannot_dispatch',
	// EW6C: a new bill's dates, in the packing check's own words.
	'transfer_eway_bill:eway_bill_dates_missing': 'tr_check_eway_entry',
	'transfer_eway_bill:eway_bill_ended': 'tr_check_eway_ended',
	// Why an entry in the books can't be undone where it stands, in the words every undo uses.
	undo_bank_matched: 'undo_problem_undo_bank_matched',
	undo_cash_sheet_closed: 'undo_problem_undo_cash_sheet_closed',
	undo_gst_filed: 'undo_problem_undo_gst_filed',
	undo_in_future: 'undo_problem_undo_in_future',
};

/** A refusal's words as the transfer screens keep them, or null for one of the books or of the cash pages. */
function ownWords(
	message: string,
	values: Readonly<Record<string, string>>,
): { key: string; params: Record<string, string> } | null {
	const [code, what = ''] = message.split(':');
	const whole = TRANSFER_NAMED[message];
	if (whole) return { key: whole, params: {} };
	if (TRANSFER_NAMED[code]) return { key: TRANSFER_NAMED[code], params: { what } };
	if (!TRANSFER_CODES.has(code)) return null;
	const params = what ? { ...values, sku: what } : {};
	// How many are free at the sender now, where the API counted them.
	const counted = code === 'transfer_not_enough_stock' && values['free'] !== undefined;
	return { key: counted ? 'tr_problem_transfer_not_enough_here' : `tr_problem_${code}`, params };
}

/** The words of a refusal the API gave with one line of an answer; what no screen has words for says that it failed. */
export function transferProblemKey(message: string): { key: string; params: Record<string, string> } {
	return ownWords(message, {}) ?? cashProblemKey(message);
}

/** A failed call's refusal in the transfer screens' words, with the figures it carries, else in the books'. */
export function transferProblem(
	error: unknown,
	transloco: Pick<TranslocoService, 'translate'>,
): { key: string; params: Record<string, string> } {
	// That no answer came; a refused day says which days work, in the calendar's own words.
	const first = lostWords(error) ?? dateSaid(error, (key, values) => transloco.translate(key, values));
	if (first) return first;
	const box = cashBoxRefusalKey(error);
	if (box) return { key: box, params: {} };
	const message = apiProblem(error, 'cash_failed');
	const params = apiIssueParams(error);
	const say = (key: string, values: Record<string, string>): string => transloco.translate(key, values);
	return ownWords(message, refusalValues(params, say)) ?? cashProblemKey(message, params);
}
