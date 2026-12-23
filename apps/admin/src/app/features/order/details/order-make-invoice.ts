import { HttpClient } from '@angular/common/http';
import { Component, computed, inject, signal } from '@angular/core';
import { Router } from '@angular/router';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { NgbActiveModal } from '@ng-bootstrap/ng-bootstrap';
import { QueryClient } from '@tanstack/angular-query-experimental';
import { firstValueFrom } from 'rxjs';

import { invoiceProblemKey } from '@core/accounts/invoices.gateway';
import { runtimeConfig } from '@core/config/runtime-config';
import { orderRefusal } from '@core/orders/order-refusal';
import { ORDERS_KEY, OrdersGateway } from '@core/orders/orders.gateway';
import { paidViaKey } from '@core/orders/paid-via';
import { RupeesPipe } from '@core/purchasing/purchasing-format';
import { AuthStore } from '@core/state/auth.store';
import { NotificationService } from '@data-access/services/notification.service';

import { heldMoneyRights } from './order-money-rights';
import { NOTE_ERRORS, NOTE_STALE } from './order-stock-out-notes';

import type { AdminOrderDetail, StockOutInvoiceWrite, StockOutNoteView, StockOutReason } from '@saha-textile/contracts';
import type { AdminToastFix } from '@shared/ui/toast/admin-toast';

type Choice = StockOutInvoiceWrite['moneyLeft'];

/**
 * How a can't-go piece is held, for the pop-up's Stock line. The rule is the server's (core `cantGoStock`); the note's
 * preview does not carry the counts yet, so they are counted here from each row's reason.
 */
const HELD: Record<StockOutReason, 'damaged' | 'missing' | 'check'> = {
	damaged: 'damaged',
	stained: 'damaged',
	missing: 'missing',
	wrong_item: 'missing',
	other: 'check',
};

/** The server's refusals the pop-up words itself besides the note's own (`NOTE_ERRORS`) and the invoice's reasons. */
const ERRORS: Record<string, string> = {
	stock_out_nothing_to_invoice: 'mi_nothing',
	tax_invoices_off: 'mi_invoices_off',
};

/** The reason a refusal gave, and the page where it is put right when there is one. */
export interface InvoiceRefusal {
	message: string;
	fix: AdminToastFix | null;
}

/**
 * "Make the tax invoice" (Order to Invoice brief, picture 2, approved 2026-12-22): the note's pieces with their money
 * (a piece that can't go says "Left out"), what the invoice comes to against what the buyer paid, what happens to money
 * left over (held for the buyer by default; given back, to their wallet, by bank transfer, or used for a different item),
 * and what this changes: the invoice, the stock and the books.
 *
 * A refusal says why in the server's own reason (no HSN code, no GST rate, no GST registration, no place, a place the
 * person doesn't work at), with the page where it is put right (OA-04). One that means the note or order changed
 * meanwhile reads both again before the person can press again (OA-05).
 */
@Component({
	selector: 'app-order-make-invoice',
	imports: [TranslocoModule, RupeesPipe],
	templateUrl: './order-make-invoice.html',
})
export class OrderMakeInvoice {
	readonly modal = inject(NgbActiveModal);
	private readonly http = inject(HttpClient);
	private readonly orders = inject(OrdersGateway);
	private readonly queryClient = inject(QueryClient);
	private readonly notifier = inject(NotificationService);
	private readonly router = inject(Router);
	private readonly transloco = inject(TranslocoService);
	private readonly auth = inject(AuthStore);
	private readonly t = (key: string, params?: Record<string, unknown>) => this.transloco.translate(key, params);

	readonly detail = signal<AdminOrderDetail | null>(null);
	readonly note = signal<StockOutNoteView | null>(null);
	readonly choice = signal<Choice>('hold');
	readonly saving = signal(false);
	readonly error = signal<InvoiceRefusal | null>(null);
	/** What the person may do with money left over; the same rule as the Held card (OA-07, OA-08). */
	readonly rights = computed(() => heldMoneyRights(this.auth.permissions(), this.detail()?.order ?? null));
	/**
	 * The choices offered: "Hold it" for everyone who can make the invoice; the ways back only for someone the server
	 * lets give money back; the wallet and a different item only for a buyer with an account (round 4 Q1: a different
	 * item also needs Order › Create).
	 */
	readonly choices = computed((): readonly Choice[] => {
		const rights = this.rights();
		return (['hold', 'refund_own', 'wallet', 'bank_transfer', 'different_item'] as const).filter(
			(c) =>
				c === 'hold' ||
				(c === 'wallet' ? rights.wallet : c === 'different_item' ? rights.another : rights.giveBack),
		);
	});

	start(detail: AdminOrderDetail, note: StockOutNoteView): void {
		this.detail.set(detail);
		this.note.set(note);
	}

	/** The buyer's name, and the first name the hold's help says ("Ananya’s name"). */
	readonly name = computed(() => {
		const order = this.detail()?.order;
		return order?.buyer?.name ?? order?.addresses?.delivery?.fullName ?? '';
	});
	readonly first = computed(() => this.name().split(' ')[0] as string);

	/** How the buyer paid, named beside "Refund it the way they paid"; null when no payment came in. */
	readonly via = computed(() => {
		const key = paidViaKey(this.detail()?.payments ?? []);
		return key ? this.t(key) : null;
	});

	readonly good = computed(() =>
		(this.note()?.rows ?? []).filter((row) => row.check === 'good' || row.outcome === 'swap'),
	);
	readonly goodPieces = computed(() => this.good().reduce((sum, row) => sum + row.quantity, 0));
	/** "2 pieces become …; the piece that can't go is held as damaged at Barasat warehouse" (counted per way it is held). */
	readonly held = computed(() => {
		const out = new Map<'damaged' | 'missing' | 'check', number>();
		for (const row of this.note()?.rows ?? [])
			if (row.check === 'cant_go' && row.reason) {
				const way = HELD[row.reason];
				out.set(way, (out.get(way) ?? 0) + row.quantity);
			}
		return [...out].map(([way, count]) => ({ way, count }));
	});
	readonly left = computed(() => {
		const value = this.note()?.preview.leftINR;
		return value && value > 0 ? value : null;
	});
	/**
	 * What the order still owes, when nothing is left over: the order money rule's own figure. A buyer on credit then
	 * reads "Still due on the order" in place of "Money left ₹0" (OA-19).
	 */
	readonly due = computed(() => {
		const value = this.detail()?.order.balance?.dueINR ?? 0;
		return !this.left() && value > 0 ? value : null;
	});

	/** A refusal in words, with the page that puts it right when the server's reason names one. */
	private refusal(code: string, params: Readonly<Record<string, string | number>>): InvoiceRefusal {
		const problem = invoiceProblemKey(code);
		if (problem) {
			const sku = problem.params.sku;
			const reason = problem.key.replace('inv_problem_', '');
			const productId = sku ? this.detail()?.order.lines.find((line) => line.sku === sku)?.productId : null;
			const fix: AdminToastFix | null =
				(reason === 'hsn_missing' || reason === 'hsn_rate_missing') && productId
					? { label: this.t('mi_fix_product', { sku }), link: `/product/edit/${productId}` }
					: reason === 'no_gst_registration'
						? { label: this.t('mi_fix_locations'), link: '/setting/locations' }
						: null;
			return { message: this.t(problem.key, problem.params), fix };
		}
		if (code === 'tax_invoices_off')
			return {
				message: this.t('mi_invoices_off'),
				fix: { label: this.t('mi_fix_features'), link: '/setting/features' },
			};
		return { message: this.t(ERRORS[code] ?? NOTE_ERRORS[code] ?? 'mi_failed', params), fix: null };
	}

	/**
	 * The note or the order changed meanwhile: both are read again, and the pop-up goes on from what they now say. False
	 * when the note can no longer become an invoice (already invoiced, closed, a piece unmarked again, nothing good).
	 */
	private async readAgain(): Promise<boolean> {
		const note = this.note();
		const detail = this.detail();
		if (!note || !detail) return false;
		await this.queryClient.invalidateQueries({ queryKey: ORDERS_KEY });
		const url = `${runtimeConfig.apiUrl}/admin/orders/${encodeURIComponent(detail.order.id)}/stock-out-notes`;
		try {
			const [notes, order] = await Promise.all([
				firstValueFrom(this.http.get<StockOutNoteView[]>(url)),
				firstValueFrom(this.orders.detail(detail.order.id)),
			]);
			const fresh = notes.find((n) => n.id === note.id);
			if (!fresh || fresh.status !== 'open' || !fresh.ready || fresh.nothingToInvoice) return false;
			this.note.set(fresh);
			this.detail.set(order);
			// A choice the fresh order no longer offers falls back to holding the money.
			if (!this.choices().includes(this.choice())) this.choice.set('hold');
			return true;
		} catch {
			return false;
		}
	}

	/** The fix link: the pop-up closes and the page opens. */
	follow(fix: AdminToastFix): void {
		this.modal.dismiss();
		void this.router.navigate([fix.link], fix.query ? { queryParams: fix.query } : {});
	}

	async make(): Promise<void> {
		const note = this.note();
		const detail = this.detail();
		if (!note || !detail) return;
		this.saving.set(true);
		this.error.set(null);
		try {
			const write: StockOutInvoiceWrite = {
				revision: note.revision,
				moneyLeft: this.left() ? this.choice() : 'hold',
			};
			await firstValueFrom(
				this.http.post(
					`${runtimeConfig.apiUrl}/admin/orders/${encodeURIComponent(detail.order.id)}/stock-out-notes/${encodeURIComponent(note.id)}/invoice`,
					write,
				),
			);
			// The page opens the chosen way for the money left at once ("Hold" waits on the Held card).
			this.saving.set(false);
			this.modal.close(write.moneyLeft);
		} catch (error) {
			const { code, params } = orderRefusal(error);
			const refusal = this.refusal(code, params);
			if (NOTE_STALE.includes(code) || code === 'stock_out_nothing_to_invoice') {
				if (!(await this.readAgain())) {
					// Nothing left to invoice from this note: the page, already read again, shows why.
					this.notifier.showError(refusal.message);
					this.saving.set(false);
					this.modal.dismiss();
					return;
				}
			}
			this.error.set(refusal);
			this.saving.set(false);
		}
	}
}
