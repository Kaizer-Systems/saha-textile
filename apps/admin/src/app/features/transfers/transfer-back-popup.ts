import { Component, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { NgbActiveModal } from '@ng-bootstrap/ng-bootstrap';
import { istDay } from '@saha-textile/core-domain/days';
import { aboveEWayBillLimit, transferOutlookINR } from '@saha-textile/core-domain/eway-limit';
import { firstValueFrom } from 'rxjs';

import { money } from '@core/orders/order-format';
import { TransfersGateway, transferProblem } from '@core/transfers/transfers.gateway';
import { NumberDirective } from '@shared/directives/numbers-only.directive';

import { quantityText } from './transfer-format';

import type { StockTransfer, TransferLine, TransferView } from '@saha-textile/contracts';

type BackLine = NonNullable<TransferView['back']>['lines'][number];

/**
 * B7-ED5 Transfer back (brief "Refunds, fees and draft entries", round 7, approved as drawn 22 Dec 2026): a received
 * transfer's pieces sent back the other way as a new transfer, through Send stock: kept at once and packed, dispatched
 * and received like any other. Each piece is capped at what came there and is free there now, and at what has a recorded
 * cost there (Dispatch refuses the rest, `cost_layers_missing`, so they are never offered or priced at ₹0); on a phone and
 * a tablet each piece is its own card, as Start a return shows them.
 */
@Component({
	selector: 'app-transfer-back-popup',
	imports: [NumberDirective, TranslocoModule, FormsModule],
	templateUrl: './transfer-back-popup.html',
})
export class TransferBackPopup {
	readonly modal = inject(NgbActiveModal);
	private readonly gateway = inject(TransfersGateway);
	private readonly transloco = inject(TranslocoService);

	readonly transfer = signal<TransferView | null>(null);
	readonly quantities = signal<Record<string, number>>({});
	readonly note = signal('');
	readonly busy = signal(false);
	readonly problem = signal<{ key: string; params: Record<string, string> } | null>(null);

	/** Each piece with what Transfer back offers for it. */
	readonly rows = computed(() => {
		const t = this.transfer();
		if (!t?.back) return [];
		return t.lines.flatMap((line) => {
			const offer = t.back?.lines.find((l) => l.lineId === line.lineId);
			return offer ? [{ line, offer }] : [];
		});
	});
	/** The pieces going back (a length of fabric counts as one). */
	readonly pieces = computed(() =>
		this.rows().reduce(
			(sum, { line }) => sum + (line.soldBy === 'metre' ? Number(this.sendOf(line) > 0) : this.sendOf(line)),
			0,
		),
	);
	/** Each piece's cost at the receiver, oldest layers first, as Dispatch would draw it (never past what the layers hold). */
	private readonly costs = computed(() =>
		this.rows().map(({ line, offer }) => {
			const quantity = this.sendOf(line);
			let left = quantity;
			let paise = 0;
			for (const layer of offer.layers) {
				const take = Math.min(left, layer.quantity);
				paise += Math.round(take * layer.unitCostINR * 100);
				left -= take;
			}
			return { sku: line.sku, hsn: offer.hsn, quantity, valueINR: paise / 100 };
		}),
	);
	readonly valueINR = computed(
		() => this.costs().reduce((sum, { valueINR }) => sum + Math.round(valueINR * 100), 0) / 100,
	);
	readonly ready = computed(() => !this.busy() && this.pieces() > 0);

	start(transfer: TransferView): void {
		this.transfer.set(transfer);
		this.quantities.set(Object.fromEntries((transfer.back?.lines ?? []).map((l) => [l.lineId, this.costed(l)])));
		this.note.set(this.transloco.translate('tr_back_note_default', { number: transfer.number }));
	}

	/**
	 * Round 10: the most of a piece that can go back, as Dispatch takes it: what may go back (came there, free there now)
	 * that the receiver's cost layers carry. The server reads the layers up to the most, so what they hold is the cap;
	 * Sreerampore holding 20 with 8 left on its layer offers 8, never 20 with 12 priced at ₹0.
	 */
	costed(offer: BackLine): number {
		return offer.layers.reduce((sum, layer) => sum + layer.quantity, 0);
	}

	/** Pieces that may go back but have no recorded cost there, so Dispatch could not take them; none when all have. */
	uncosted(offer: BackLine): number {
		return offer.most - this.costed(offer);
	}

	sendOf(line: TransferLine): number {
		return this.quantities()[line.lineId] ?? 0;
	}

	/**
	 * Send back is a whole number from none up to the most this piece can go back. The box takes no `max` (with `min`
	 * and `max` both set the browser sizes a number box to its digits, the narrow box of round 10), so a number past the
	 * cap is put back to the cap in the box as well.
	 */
	setSend(offer: BackLine, value: number | null, box?: { value: string }): void {
		const n = Math.max(0, Math.min(this.costed(offer), Math.floor(Number(value) || 0)));
		this.quantities.update((all) => ({ ...all, [offer.lineId]: n }));
		if (box && value !== null && Number(value) !== n) box.value = String(n);
	}

	text(quantity: number, soldBy: 'piece' | 'metre'): string {
		return quantityText(quantity, soldBy, (key, params) => this.transloco.translate(key, params));
	}

	rupees(amount: number | null): string {
		return amount === null ? '—' : money(amount, 'INR');
	}

	/**
	 * The e-way bill sentence for the new transfer, judged as Dispatch will judge it (core `transferOutlookINR`): at cost on
	 * a challan, with the tax of its branch invoice to another GSTIN. None while no limit is in force.
	 */
	ewayKey(t: TransferView): string | null {
		if (!t.back || t.ewayBillFromINR === null) return null;
		const { route, rates } = t.back;
		const tax = route === 'challan' ? null : { intraState: route === 'cgst_sgst', on: istDay(t.asOf), rates };
		const going = this.costs().filter(({ quantity }) => quantity > 0);
		return aboveEWayBillLimit(transferOutlookINR(going, tax), t.ewayBillFromINR)
			? 'tr_back_eway_needed'
			: 'tr_back_eway_not_needed';
	}

	async confirm(): Promise<void> {
		const t = this.transfer();
		if (!t || !this.ready()) return;
		this.busy.set(true);
		this.problem.set(null);
		try {
			const sent: StockTransfer = await firstValueFrom(
				this.gateway.back(t.id, {
					lines: this.rows().map(({ line }) => ({ lineId: line.lineId, quantity: this.sendOf(line) })),
					note: this.note().trim(),
				}),
			);
			this.modal.close(sent);
		} catch (error) {
			this.problem.set(transferProblem(error, this.transloco));
		} finally {
			this.busy.set(false);
		}
	}
}
