import { HttpClient } from '@angular/common/http';
import { Component, computed, inject, signal } from '@angular/core';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { NgbActiveModal } from '@ng-bootstrap/ng-bootstrap';
import { firstValueFrom } from 'rxjs';

import { runtimeConfig } from '@core/config/runtime-config';
import { RupeesPipe } from '@core/purchasing/purchasing-format';
import { AuthStore } from '@core/state/auth.store';

import type { AdminOrderDetail, StockOutInvoiceWrite, StockOutNoteView, StockOutReason } from '@saha-textile/contracts';

type Choice = StockOutInvoiceWrite['moneyLeft'];

/** How a can't-go piece is held, as the server holds it (core `cantGoStock`). */
const HELD: Record<StockOutReason, 'damaged' | 'missing' | 'check'> = {
	damaged: 'damaged',
	stained: 'damaged',
	missing: 'missing',
	wrong_item: 'missing',
	other: 'check',
};

/** The server's refusals the pop-up words itself. */
const ERRORS: Record<string, string> = {
	stock_out_note_changed: 'sn_changed',
	order_changed: 'sn_changed',
	stock_out_nothing_to_invoice: 'mi_nothing',
	tax_invoices_off: 'mi_invoices_off',
	'invoice_problem:invoice_address_needed': 'mi_address_needed',
};

/**
 * "Make the tax invoice" (Order to Invoice brief, picture 2, approved 2026-12-22): the note's pieces with their money
 * (a piece that can't go says "Left out"), what the invoice comes to against what the buyer paid, what happens to money
 * left over (held for the buyer by default; given back, to their wallet, by bank transfer, or used for a different item),
 * and what this changes: the invoice, the stock and the books.
 */
@Component({
	selector: 'app-order-make-invoice',
	imports: [TranslocoModule, RupeesPipe],
	templateUrl: './order-make-invoice.html',
})
export class OrderMakeInvoice {
	readonly modal = inject(NgbActiveModal);
	private readonly http = inject(HttpClient);
	private readonly transloco = inject(TranslocoService);

	readonly detail = signal<AdminOrderDetail | null>(null);
	readonly note = signal<StockOutNoteView | null>(null);
	readonly choice = signal<Choice>('hold');
	readonly saving = signal(false);
	readonly error = signal<string | null>(null);
	private readonly auth = inject(AuthStore);
	/** Round 4 Q1 (approved 23 Dec 2026): "Use it for a different item" only for those who may also make orders. */
	readonly choices = computed((): readonly Choice[] =>
		(['hold', 'refund_own', 'wallet', 'bank_transfer', 'different_item'] as const).filter(
			(c) => c !== 'different_item' || this.auth.permissions().includes('order.create'),
		),
	);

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

	/** How the buyer paid, for "Refund it to the UPI they paid from". */
	readonly via = computed(() => {
		const last = [...(this.detail()?.payments ?? [])].reverse().find((payment) => payment.state === 'received');
		if (!last) return this.transloco.translate('mi_how_they_paid');
		if (last.method === 'gateway')
			return this.transloco.translate(last.gateway?.id === 'paypal' ? 'ord_via_paypal' : 'ord_via_inr_gateway');
		return this.transloco.translate(`ord_via_${last.method}`);
	});

	readonly good = computed(() =>
		(this.note()?.rows ?? []).filter((row) => row.check === 'good' || row.outcome === 'swap'),
	);
	readonly goodPieces = computed(() => this.good().reduce((sum, row) => sum + row.quantity, 0));
	/** "2 pieces become …; 1 held as damaged at Barasat warehouse" (counted per way it is held). */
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
			this.modal.close(write.moneyLeft);
		} catch (error) {
			const body = (error as { error?: { error?: { message?: string; issues?: { code?: string }[] } } }).error
				?.error;
			const code = body?.issues?.[0]?.code ?? body?.message ?? '';
			this.error.set(this.transloco.translate(ERRORS[code] ?? 'mi_failed'));
		} finally {
			this.saving.set(false);
		}
	}
}
