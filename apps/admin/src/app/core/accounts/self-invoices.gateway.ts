import { HttpClient } from '@angular/common/http';
import { inject, Injectable } from '@angular/core';

import { runtimeConfig } from '@core/config/runtime-config';
import { QUIET } from '@core/purchasing/purchasing.gateway';

import type {
	AttachmentLink,
	DocumentAttachmentsWrite,
	EditLogEntry,
	PaymentVoucher,
	PaymentVoucherList,
	PaymentVoucherListQuery,
	PurchaseEntry,
	SelfInvoice,
	SelfInvoiceCancel,
	SelfInvoiceForm,
	SelfInvoiceIssueNew,
	SelfInvoiceList,
	SelfInvoiceListQuery,
	SelfInvoicePayWrite,
	SelfInvoiceWrite,
	SupplierPaymentWrite,
} from '@saha-textile/contracts';
import type { Observable } from 'rxjs';

export const SELF_INVOICE_KEYS = {
	one: (id: string) => ['self-invoices', id] as const,
	log: (id: string) => ['self-invoices', id, 'log'] as const,
	vouchers: (id: string) => ['self-invoices', id, 'payment-vouchers'] as const,
	form: (receivedOn: string, locationId = '') => ['self-invoices', 'form', receivedOn, locationId] as const,
	voucher: (id: string) => ['payment-vouchers', id] as const,
	voucherLog: (id: string) => ['payment-vouchers', id, 'log'] as const,
	entryVouchers: (entryId: string) => ['payment-vouchers', 'purchase-entry', entryId] as const,
	list: (query: SelfInvoiceListQuery) => ['self-invoices', 'list', query] as const,
	voucherList: (query: PaymentVoucherListQuery) => ['payment-vouchers', 'list', query] as const,
};

/**
 * Reverse charge (accounts brief D2–D4): self-invoices, their payments, and a payment voucher for every supplier
 * payment. The pages and pop-ups that ask for a step say why it was refused themselves, so the general notice doesn't.
 */
@Injectable({ providedIn: 'root' })
export class SelfInvoicesGateway {
	private readonly http = inject(HttpClient);
	private readonly base = () => `${runtimeConfig.apiUrl}/admin/accounts/self-invoices`;
	private readonly one = (id: string, rest = '') => `${this.base()}/${encodeURIComponent(id)}${rest}`;
	private readonly voucherUrl = (id: string, rest = '') =>
		`${runtimeConfig.apiUrl}/admin/accounts/payment-vouchers/${encodeURIComponent(id)}${rest}`;
	private readonly entry = (id: string, rest: string) =>
		`${runtimeConfig.apiUrl}/admin/purchases/entries/${encodeURIComponent(id)}${rest}`;

	/** A7. */
	list(query: SelfInvoiceListQuery): Observable<SelfInvoiceList> {
		return this.http.get<SelfInvoiceList>(this.base(), { params: { ...query } });
	}
	/** A6. */
	voucherList(query: PaymentVoucherListQuery): Observable<PaymentVoucherList> {
		return this.http.get<PaymentVoucherList>(`${runtimeConfig.apiUrl}/admin/accounts/payment-vouchers`, {
			params: { ...query },
		});
	}
	/** `locationId`: the location the self-invoice is made at; its GST registration's State is the place of supply. */
	form(receivedOn: string, locationId = ''): Observable<SelfInvoiceForm> {
		return this.http.get<SelfInvoiceForm>(`${this.base()}/form`, {
			params: locationId ? { receivedOn, locationId } : { receivedOn },
		});
	}
	create(write: SelfInvoiceWrite): Observable<SelfInvoice> {
		return this.http.post<SelfInvoice>(this.base(), write, QUIET);
	}
	/** A new one made and issued in one step: refused, nothing of it is kept. */
	createIssued(write: SelfInvoiceIssueNew): Observable<SelfInvoice> {
		return this.http.post<SelfInvoice>(`${this.base()}/issue`, write, QUIET);
	}
	save(id: string, write: SelfInvoiceWrite): Observable<SelfInvoice> {
		return this.http.put<SelfInvoice>(this.one(id), write, QUIET);
	}
	remove(id: string): Observable<void> {
		return this.http.delete<void>(this.one(id), QUIET);
	}
	get(id: string): Observable<SelfInvoice> {
		return this.http.get<SelfInvoice>(this.one(id));
	}
	log(id: string): Observable<EditLogEntry[]> {
		return this.http.get<EditLogEntry[]>(this.one(id, '/log'));
	}
	/** Revision 10, H6: its files with links, and keeping a new list. */
	attachments(id: string): Observable<AttachmentLink[]> {
		return this.http.get<AttachmentLink[]>(this.one(id, '/attachments'));
	}
	attach(id: string, write: DocumentAttachmentsWrite): Observable<SelfInvoice> {
		return this.http.post<SelfInvoice>(this.one(id, '/attachments'), write, QUIET);
	}
	pdf(id: string): Observable<Blob> {
		return this.http.get(this.one(id, '/pdf'), { responseType: 'blob', ...QUIET });
	}
	/** `sameMonthReason`: why it is issued beside another of the same supplier, rule and month. */
	issue(id: string, version: number, sameMonthReason?: string): Observable<SelfInvoice> {
		return this.http.post<SelfInvoice>(
			this.one(id, '/issue'),
			{ version, ...(sameMonthReason ? { sameMonthReason } : {}) },
			QUIET,
		);
	}
	pay(id: string, write: SelfInvoicePayWrite): Observable<{ invoice: SelfInvoice; voucher: PaymentVoucher }> {
		return this.http.post<{ invoice: SelfInvoice; voucher: PaymentVoucher }>(this.one(id, '/pay'), write, QUIET);
	}
	cancel(id: string, write: SelfInvoiceCancel): Observable<SelfInvoice> {
		return this.http.post<SelfInvoice>(this.one(id, '/cancel'), write, QUIET);
	}
	paymentVouchers(id: string): Observable<PaymentVoucher[]> {
		return this.http.get<PaymentVoucher[]>(this.one(id, '/payment-vouchers'));
	}
	voucher(id: string): Observable<PaymentVoucher> {
		return this.http.get<PaymentVoucher>(this.voucherUrl(id));
	}
	voucherLog(id: string): Observable<EditLogEntry[]> {
		return this.http.get<EditLogEntry[]>(this.voucherUrl(id, '/log'));
	}
	cancelVoucher(id: string, reason: string): Observable<PaymentVoucher> {
		return this.http.post<PaymentVoucher>(this.voucherUrl(id, '/cancel'), { reason }, QUIET);
	}
	voucherPdf(id: string): Observable<Blob> {
		return this.http.get(this.voucherUrl(id, '/pdf'), { responseType: 'blob', ...QUIET });
	}
	/** D4: a purchase entry's payment, recorded with its own payment voucher (decision D5). */
	payPurchaseEntry(
		entryId: string,
		write: SupplierPaymentWrite,
	): Observable<{ entry: PurchaseEntry; voucher: PaymentVoucher }> {
		return this.http.post<{ entry: PurchaseEntry; voucher: PaymentVoucher }>(
			this.entry(entryId, '/pay-with-voucher'),
			write,
			QUIET,
		);
	}
	purchaseEntryVouchers(entryId: string): Observable<PaymentVoucher[]> {
		return this.http.get<PaymentVoucher[]>(this.entry(entryId, '/payment-vouchers'));
	}
}
