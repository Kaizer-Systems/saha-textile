import { Component, computed, inject, input, signal } from '@angular/core';
import { RouterLink } from '@angular/router';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { NgbDropdownModule, NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { QueryClient, injectQuery } from '@tanstack/angular-query-experimental';
import { firstValueFrom } from 'rxjs';

import { INVOICE_KEYS, INVOICE_PRINTS, type InvoicePrint, InvoicesGateway } from '@core/accounts/invoices.gateway';
import { dateWords } from '@core/i18n/date-language';
import { orderRefusal } from '@core/orders/order-refusal';
import { ORDERS_KEY, OrdersGateway } from '@core/orders/orders.gateway';
import { RupeesPipe, apiProblem, openPdf, saveBlob, shortDateTime } from '@core/purchasing/purchasing-format';
import { AuthStore } from '@core/state/auth.store';
import { NotificationService } from '@data-access/services/notification.service';
import { ActsAtDirective } from '@shared/directives/acts-at.directive';
import { HasPermissionDirective } from '@shared/directives/has-permission.directive';

import { InvoiceExportPopup } from './invoice-export-popup';

import type { OrderTaxInvoice, TaxInvoice } from '@saha-textile/contracts';

/** Refusals of "Send tax invoice" this card words itself (`ord_problem_…`). */
const SEND_REFUSALS: readonly string[] = [
	'invoice_send_already_today',
	'invoice_send_switched_off',
	'invoice_send_template_off',
	'invoice_send_cannot',
	'invoice_send_no_email',
	'invoice_send_no_file',
	'invoice_send_failed',
	'invoice_send_missing',
];

/** One time the invoice itself was emailed to its buyer. */
interface InvoiceMail {
	key: string;
	again: boolean;
	at: string;
	to: string;
}

/**
 * The order page's tax invoice card (accounts brief D1, EI5B as drawn): each invoice issued for the order with its
 * number, Print and Download with the three Rule 48 copies or all three, and the way to its books (Q5). "Send tax
 * invoice" emails it to the buyer as a PDF (owner, 24 Dec 2026): the first time starts the payment reminders of an
 * invoice on credit, and the card says when and where it went, from the invoice's own record. Order to Invoice brief, picture 17: a line under the title says the
 * day it was issued, the place it went from, the pieces on it and its total.
 */
@Component({
	selector: 'app-order-invoices',
	imports: [TranslocoModule, NgbDropdownModule, RouterLink, RupeesPipe, ActsAtDirective, HasPermissionDirective],
	templateUrl: './order-invoices.html',
})
export class OrderInvoicesCard {
	private readonly gateway = inject(InvoicesGateway);
	private readonly orders = inject(OrdersGateway);
	private readonly queryClient = inject(QueryClient);
	private readonly notifier = inject(NotificationService);
	private readonly transloco = inject(TranslocoService);
	private readonly auth = inject(AuthStore);
	private readonly modals = inject(NgbModal);

	readonly orderId = input.required<string>();
	/**
	 * Order to Invoice brief, picture 18: the order's invoices on credit, each with the day its money is due and what
	 * is still due on it, as the order page's own read sends them (the order money rule's figures).
	 */
	readonly credit = input<readonly { invoiceId: string; dueOn: string; dueINR: number }[]>([]);
	readonly prints = INVOICE_PRINTS;
	readonly busy = signal<string | null>(null);
	readonly canSeeBooks = computed(() => this.auth.permissions().includes('accounts.index'));
	readonly invoices = injectQuery(() => ({
		queryKey: INVOICE_KEYS.forOrder(this.orderId()),
		queryFn: () => firstValueFrom(this.gateway.forOrder(this.orderId())),
		enabled: !!this.orderId(),
	}));

	/** The invoice's credit facts, when it is on credit. */
	creditOf(invoice: OrderTaxInvoice): { dueOn: string; dueINR: number } | null {
		return this.credit().find((row) => row.invoiceId === invoice.id) ?? null;
	}

	/** "22 Nov 2026", as the picture writes the day. */
	day(iso: string): string {
		return dateWords(
			new Date(`${iso}T00:00:00`).toLocaleDateString('en-GB', {
				day: 'numeric',
				month: 'short',
				year: 'numeric',
			}),
		);
	}

	/** The first time the invoice was emailed to its buyer, and the last time it was sent again after that. */
	sends(invoice: OrderTaxInvoice): InvoiceMail[] {
		const mails = (invoice.reminders ?? []).filter((mail) => mail.stage === 'first' || mail.stage === 'again');
		const first = mails.find((mail) => mail.stage === 'first');
		const again = mails.filter((mail) => mail.stage === 'again').at(-1);
		return [first, again].flatMap((mail) =>
			mail ? [{ key: mail.key, again: mail.stage === 'again', at: mail.at, to: mail.to ?? '' }] : [],
		);
	}

	/** "24 Dec 2026, 3:40 pm": when a message went. */
	when(iso: string): string {
		return shortDateTime(iso);
	}

	/** "2 pieces": a cut of fabric counts as one piece, as the counter counts it. */
	pieces(invoice: OrderTaxInvoice): string {
		const count = invoice.lines.reduce((sum, line) => sum + (line.unit === 'MTR' ? 1 : line.quantity), 0);
		return count === 1 ? this.transloco.translate('sn_piece') : this.transloco.translate('sn_pieces', { count });
	}

	/** Decision 7: an export invoice's details (under the LUT or paying IGST, the LUT, the currency and its rate). */
	openExport(invoice: TaxInvoice): void {
		const popup = this.modals.open(InvoiceExportPopup, {
			centered: true,
			size: 'lg',
			windowClass: 'theme-modal',
			ariaLabelledBy: 'invoice_export_popup_title',
		});
		(popup.componentInstance as InvoiceExportPopup).invoice.set(invoice);
	}

	/** "Send tax invoice": once a day for an invoice; the server says in a code why it did not go. */
	async send(invoice: OrderTaxInvoice): Promise<void> {
		if (this.busy()) return;
		this.busy.set(`${invoice.id}:send`);
		try {
			await firstValueFrom(this.orders.sendTaxInvoice(this.orderId(), invoice.id));
			this.notifier.showSuccess(this.transloco.translate('inv_send_done', { number: invoice.number }));
		} catch (error) {
			const { code } = orderRefusal(error);
			this.notifier.showError(
				this.transloco.translate(SEND_REFUSALS.includes(code) ? `ord_problem_${code}` : 'ord_action_failed'),
			);
		} finally {
			this.busy.set(null);
			// Sent, or refused because it went or changed meanwhile: the order, its invoices and its Credit card are
			// read again, so the page says what is true now.
			await this.queryClient.invalidateQueries({ queryKey: [...ORDERS_KEY] });
		}
	}

	async print(invoice: TaxInvoice, copy: InvoicePrint, save: boolean): Promise<void> {
		this.busy.set(`${invoice.id}:${copy}`);
		try {
			const blob = await firstValueFrom(this.gateway.pdf(this.orderId(), invoice.id, copy));
			if (save) saveBlob(`${invoice.number.replace(/\//g, '-')} ${copy}.pdf`, blob);
			else openPdf(blob);
		} catch (error) {
			this.notifier.showError(apiProblem(error, this.transloco.translate('ord_action_failed')));
		} finally {
			this.busy.set(null);
		}
	}
}
