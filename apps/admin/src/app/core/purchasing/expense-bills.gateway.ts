import { HttpClient, HttpContext } from '@angular/common/http';
import { inject, Injectable } from '@angular/core';

import { runtimeConfig } from '@core/config/runtime-config';
import { QUIET_ERRORS } from '@core/interceptors/request-flags';

import type {
	GstHsnRates,
	GstRates,
	AttachmentLink,
	DocumentAttachmentsWrite,
	ExpenseBill,
	ExpenseBillCreditNoteWrite,
	ExpenseBillForm,
	ExpenseBillPayWrite,
	ExpenseBillSetOffWrite,
	ExpenseBillStatus,
	ExpenseBillWrite,
	PaymentVoucher,
	ReverseChargeRules,
	PrepaidUseWrite,
	SupplierAdvanceWrite,
	SupplierPrepayments,
	ExpenseBillRead,
} from '@saha-textile/contracts';
import type { Observable } from 'rxjs';

/** The list's filters: a status (or all), the bill dates (both inclusive) and one supplier's bills. */
export interface ExpenseBillListQuery {
	status: ExpenseBillStatus | 'all';
	from?: string;
	to?: string;
	supplierId?: string;
}

/** Every page that saves a bill says why the API refused it in its own words, so no second, raw toast. */
const QUIET = { context: new HttpContext().set(QUIET_ERRORS, true) };

/** What is still owed on a bill: its total less what was paid and what their credit notes took off (H4). */
export function owedOn(bill: Pick<ExpenseBill, 'totalINR' | 'paidINR' | 'creditedINR'>): number {
	return Math.round((bill.totalINR - bill.paidINR - (bill.creditedINR ?? 0)) * 100) / 100;
}

export const EXPENSE_BILL_KEYS = {
	all: ['expense-bills'] as const,
	list: (query: ExpenseBillListQuery) => ['expense-bills', 'list', query] as const,
	one: (id: string) => ['expense-bills', id] as const,
	vouchers: (id: string) => ['expense-bills', id, 'payment-vouchers'] as const,
	form: ['expense-bills', 'form'] as const,
	reverseCharge: (on: string, locationId: string) => ['expense-bills', 'reverse-charge', on, locationId] as const,
	/** H3: a supplier's advances and prepaid recharges. */
	prepayments: (supplierId: string) => ['expense-bills', 'prepayments', supplierId] as const,
};

/** Purchases › Expense bills (brief 25 EB1): bills for services and expenses with their GST credit. */
@Injectable({ providedIn: 'root' })
export class ExpenseBillsGateway {
	private readonly http = inject(HttpClient);
	private readonly base = () => `${runtimeConfig.apiUrl}/admin/expense-bills`;
	private readonly one = (id: string, rest = '') => `${this.base()}/${encodeURIComponent(id)}${rest}`;

	/** The GST rates in force on a day (RS-GST), for a bill line's rate. */
	gstRates(on: string): Observable<GstRates> {
		return this.http.get<GstRates>(`${runtimeConfig.apiUrl}/admin/accounts/gst/rates`, { params: { on } });
	}
	/** RS-HSN-RATES' entries in force on a bill's date: a line's default rate from its SAC. */
	hsnRates(on: string): Observable<GstHsnRates> {
		return this.http.get<GstHsnRates>(`${runtimeConfig.apiUrl}/admin/accounts/gst/hsn-rates`, { params: { on } });
	}

	list(query: ExpenseBillListQuery): Observable<ExpenseBill[]> {
		const { status, from, to, supplierId } = query;
		return this.http.get<ExpenseBill[]>(this.base(), {
			params: {
				...(status === 'all' ? {} : { status }),
				...(from ? { from } : {}),
				...(to ? { to } : {}),
				...(supplierId ? { supplierId } : {}),
			},
		});
	}
	/** The bill with where a late one was booked (A-21). */
	get(id: string): Observable<ExpenseBillRead> {
		return this.http.get<ExpenseBillRead>(this.one(id));
	}
	form(): Observable<ExpenseBillForm> {
		return this.http.get<ExpenseBillForm>(`${this.base()}/form`);
	}
	/** A-03: the services a supplier with no GSTIN may bill on which we pay the GST, on a date at a location. */
	reverseChargeRules(on: string, locationId: string): Observable<ReverseChargeRules> {
		return this.http.get<ReverseChargeRules>(`${this.base()}/reverse-charge-rules`, { params: { on, locationId } });
	}
	create(write: ExpenseBillWrite): Observable<ExpenseBill> {
		return this.http.post<ExpenseBill>(this.base(), write, QUIET);
	}
	update(id: string, write: ExpenseBillWrite, version: number): Observable<ExpenseBill> {
		return this.http.put<ExpenseBill>(this.one(id), { ...write, version }, QUIET);
	}
	/** `bookOn`: the first open day the person accepted for a bill whose own month is shut (the late-document rule). */
	post(id: string, bookOn: string | null = null): Observable<ExpenseBill> {
		return this.http.post<ExpenseBill>(this.one(id, '/post'), { bookOn }, QUIET);
	}
	pay(id: string, write: ExpenseBillPayWrite): Observable<{ bill: ExpenseBill; voucher: PaymentVoucher }> {
		return this.http.post<{ bill: ExpenseBill; voucher: PaymentVoucher }>(this.one(id, '/pay'), write, QUIET);
	}
	paymentVouchers(id: string): Observable<PaymentVoucher[]> {
		return this.http.get<PaymentVoucher[]>(this.one(id, '/payment-vouchers'));
	}
	cancel(id: string, reason: string): Observable<ExpenseBill> {
		return this.http.post<ExpenseBill>(this.one(id, '/cancel'), { reason }, QUIET);
	}
	/** Revision 10, H6: the bill's files with links, and keeping a new list. */
	attachments(id: string): Observable<AttachmentLink[]> {
		return this.http.get<AttachmentLink[]>(this.one(id, '/attachments'));
	}
	attach(id: string, write: DocumentAttachmentsWrite): Observable<ExpenseBill> {
		return this.http.post<ExpenseBill>(this.one(id, '/attachments'), write, QUIET);
	}
	/** Revision 10, H4: record the supplier's credit note on a posted bill. */
	creditNote(id: string, write: ExpenseBillCreditNoteWrite): Observable<ExpenseBill> {
		return this.http.post<ExpenseBill>(this.one(id, '/credit-notes'), write, QUIET);
	}
	/** NB-01: undo a supplier's credit note recorded wrongly on a bill. */
	undoCreditNote(id: string, noteId: string, write: { reason: string; version: number }): Observable<ExpenseBill> {
		return this.http.post<ExpenseBill>(
			this.one(id, `/credit-notes/${encodeURIComponent(noteId)}/undo`),
			write,
			QUIET,
		);
	}
	/** Revision 10, H3: set a posted bill against the supplier's advance held. */
	setOff(id: string, write: ExpenseBillSetOffWrite): Observable<ExpenseBill> {
		return this.http.post<ExpenseBill>(this.one(id, '/set-off'), write, QUIET);
	}
	/** R5-10: undo one set-off (by its entry): the bill is owed again and the advance holds it again. */
	undoSetOff(id: string, entryId: string, write: { reason: string; version: number }): Observable<ExpenseBill> {
		return this.http.post<ExpenseBill>(this.one(id, `/set-offs/${encodeURIComponent(entryId)}/undo`), write, QUIET);
	}
	/** H3: a supplier's advances held and prepaid recharges. */
	prepayments(supplierId: string): Observable<SupplierPrepayments> {
		return this.http.get<SupplierPrepayments>(this.supplier(supplierId, '/prepayments'));
	}
	/** H3: "Pay in advance". */
	payAdvance(supplierId: string, write: SupplierAdvanceWrite): Observable<PaymentVoucher> {
		return this.http.post<PaymentVoucher>(this.supplier(supplierId, '/advances'), write, QUIET);
	}
	/** H3: "Used this month". */
	useUp(supplierId: string, write: PrepaidUseWrite): Observable<SupplierPrepayments> {
		return this.http.post<SupplierPrepayments>(this.supplier(supplierId, '/prepaid-use'), write, QUIET);
	}
	/** R5-10: undo one "Used this month": the recharge is prepaid again. */
	undoUse(supplierId: string, useId: string, write: { reason: string }): Observable<SupplierPrepayments> {
		return this.http.post<SupplierPrepayments>(
			this.supplier(supplierId, `/prepaid-use/${encodeURIComponent(useId)}/undo`),
			write,
			QUIET,
		);
	}
	private readonly supplier = (id: string, rest: string) =>
		`${runtimeConfig.apiUrl}/admin/suppliers/${encodeURIComponent(id)}${rest}`;
}
