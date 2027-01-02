import { NgTemplateOutlet } from '@angular/common';
import { Component, inject, input, signal } from '@angular/core';
import { RouterLink } from '@angular/router';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { firstValueFrom, type Observable } from 'rxjs';

import { InvoicesGateway } from '@core/accounts/invoices.gateway';
import { RefundVouchersGateway } from '@core/accounts/refund-vouchers.gateway';
import { ReturnsGateway } from '@core/accounts/returns.gateway';
import { wordsOfDay } from '@core/i18n/date-language';
import { orderProblem } from '@core/orders/order-refusal';
import { OrdersGateway } from '@core/orders/orders.gateway';
import { openPdf } from '@core/purchasing/purchasing-format';
import { NotificationService } from '@data-access/services/notification.service';

import type { OrderDocumentRow } from '@saha-textile/contracts';

/**
 * B1 Documents: every document of the order (tax invoices, delivery challans, receipt vouchers, packing slips, returns,
 * credit and debit notes, the supplementary invoice, refund vouchers, stock-out notes) with its number, date and amount;
 * the eye opens it, the printer prints it. On a phone each document is a small card (Order to Invoice brief, picture 17).
 */
@Component({
	selector: 'app-order-documents',
	imports: [TranslocoModule, RouterLink, NgTemplateOutlet],
	templateUrl: './order-documents.html',
})
export class OrderDocuments {
	private readonly invoices = inject(InvoicesGateway);
	private readonly returns = inject(ReturnsGateway);
	private readonly orders = inject(OrdersGateway);
	private readonly refunds = inject(RefundVouchersGateway);
	private readonly notifier = inject(NotificationService);
	private readonly transloco = inject(TranslocoService);

	readonly orderId = input.required<string>();
	readonly documents = input.required<readonly OrderDocumentRow[]>();
	readonly busy = signal(false);

	day(iso: string): string {
		return wordsOfDay(iso, { day: 'numeric', month: 'short', year: 'numeric' });
	}

	inr(value: number): string {
		return `₹${value.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
	}

	/** The document's name: a credit or debit note that lowers no GST is a commercial one (date rules, QG). */
	kindKey(doc: OrderDocumentRow): string {
		if (!doc.commercial) return `doc_kind_${doc.kind}`;
		return doc.kind === 'creditNote' ? 'doc_kind_commercialCreditNote' : 'doc_kind_commercialDebitNote';
	}

	/** Where the eye goes: the document's own page, or null when it has none (it opens as a PDF instead). */
	link(doc: OrderDocumentRow): string[] | null {
		switch (doc.kind) {
			case 'taxInvoice':
				return ['/accounts/invoices', doc.id];
			case 'return':
				return ['/accounts/returns', doc.id];
			case 'creditNote':
				return ['/accounts/credit-notes', doc.id];
			case 'debitNote':
				return doc.creditNoteId ? ['/accounts/credit-notes', doc.creditNoteId] : null;
			case 'refundVoucher':
				return ['/accounts/refund-vouchers', doc.id];
			default:
				return null;
		}
	}

	/** The status word: a return's step, a refund voucher's state, or a note's draft or cancelled. */
	statusKey(doc: OrderDocumentRow): string {
		const prefix =
			doc.kind === 'return' ? 'ret_status_' : doc.kind === 'refundVoucher' ? 'rf_status_' : 'cn_status_';
		return `${prefix}${doc.status}`;
	}

	/** B7-RF3: a refund voucher the gateway refused (its status words in red). */
	refused(doc: OrderDocumentRow): boolean {
		return doc.kind === 'refundVoucher' && doc.status === 'failed';
	}

	/** A document with no page of its own: the eye opens its print. */
	opensAsPdf(doc: OrderDocumentRow): boolean {
		return ['receipt', 'deliveryChallan', 'supplementaryInvoice', 'stockOutNote'].includes(doc.kind);
	}

	/** A draft credit note has no print yet. */
	printable(doc: OrderDocumentRow): boolean {
		return doc.status !== 'draft';
	}

	private pdf(doc: OrderDocumentRow): Observable<Blob> {
		switch (doc.kind) {
			case 'taxInvoice':
				return this.invoices.pdf(this.orderId(), doc.id, 'original');
			case 'receipt':
				return this.orders.receiptPdf(this.orderId(), doc.id);
			case 'packingSlip':
				return this.orders.packingSlip(this.orderId());
			case 'return':
				return this.returns.returnNotePdf(doc.id);
			case 'creditNote':
				return this.returns.creditNotePdf(doc.id);
			case 'debitNote':
			case 'supplementaryInvoice':
				return this.returns.debitNotePdf(doc.id);
			case 'refundVoucher':
				return this.refunds.pdf(doc.id);
			case 'deliveryChallan':
				return this.orders.deliveryChallanPdf(this.orderId(), doc.id);
			case 'stockOutNote':
				return this.orders.stockOutNotePdf(this.orderId(), doc.id);
		}
	}

	async print(doc: OrderDocumentRow): Promise<void> {
		this.busy.set(true);
		try {
			openPdf(await firstValueFrom(this.pdf(doc)));
		} catch (error) {
			this.notifier.showError(orderProblem(error, this.transloco));
		} finally {
			this.busy.set(false);
		}
	}
}
