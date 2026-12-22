import { Component, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { NgbActiveModal } from '@ng-bootstrap/ng-bootstrap';
import { firstValueFrom } from 'rxjs';

import { money } from '@core/orders/order-format';
import { apiProblem } from '@core/purchasing/purchasing-format';
import { TransfersGateway, transferProblemKey } from '@core/transfers/transfers.gateway';

import { quantityText } from './transfer-format';

import type { StockTransfer, TransferLine, TransferView } from '@saha-textile/contracts';

type BackLine = NonNullable<TransferView['back']>['lines'][number];

/**
 * B7-ED5 Transfer back (brief "Refunds, fees and draft entries", round 7, approved as drawn 22 Dec 2026): a received
 * transfer's pieces sent back the other way as a new transfer, through Send stock: kept at once and packed, dispatched
 * and received like any other. Each piece is capped at what came there and is free there now; on a phone and a tablet
 * each piece is its own card, as Start a return shows them.
 */
@Component({
	selector: 'app-transfer-back-popup',
	imports: [TranslocoModule, FormsModule],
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
	/** Their cost at the receiver, oldest layers first, as Dispatch would draw them. */
	readonly valueINR = computed(() => {
		let paise = 0;
		for (const { line, offer } of this.rows()) {
			let left = this.sendOf(line);
			for (const layer of offer.layers) {
				const take = Math.min(left, layer.quantity);
				paise += Math.round(take * layer.unitCostINR * 100);
				left -= take;
			}
		}
		return paise / 100;
	});
	readonly ready = computed(() => !this.busy() && this.pieces() > 0);

	start(transfer: TransferView): void {
		this.transfer.set(transfer);
		this.quantities.set(Object.fromEntries((transfer.back?.lines ?? []).map((l) => [l.lineId, l.most])));
		this.note.set(this.transloco.translate('tr_back_note_default', { number: transfer.number }));
	}

	sendOf(line: TransferLine): number {
		return this.quantities()[line.lineId] ?? 0;
	}

	/** Send back is a whole number from none up to the most this piece can go back. */
	setSend(offer: BackLine, value: number): void {
		const n = Math.max(0, Math.min(offer.most, Math.floor(Number(value) || 0)));
		this.quantities.update((all) => ({ ...all, [offer.lineId]: n }));
	}

	text(quantity: number, soldBy: 'piece' | 'metre'): string {
		return quantityText(quantity, soldBy);
	}

	rupees(amount: number | null): string {
		return amount === null ? '—' : money(amount, 'INR');
	}

	/** The e-way bill sentence for the new transfer at its cost: none in force, not needed under the limit, or needed. */
	ewayKey(t: TransferView): string | null {
		if (t.ewayBillFromINR === null) return null;
		return this.valueINR() < t.ewayBillFromINR ? 'tr_back_eway_not_needed' : 'tr_back_eway_needed';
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
			this.problem.set(transferProblemKey(apiProblem(error, 'cash_failed')));
		} finally {
			this.busy.set(false);
		}
	}
}
