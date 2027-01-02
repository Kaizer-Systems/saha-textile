import { Component, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { NgbActiveModal } from '@ng-bootstrap/ng-bootstrap';
import { todayInIndia } from '@saha-textile/core-domain/days';
import { firstValueFrom } from 'rxjs';

import { money } from '@core/orders/order-format';
import { shortDate, shortDateTime } from '@core/purchasing/purchasing-format';
import { TransfersGateway, transferProblem } from '@core/transfers/transfers.gateway';
import { PeriodPicker, type PeriodChoice } from '@shared/ui/period-picker/period-picker';

import { quantityText } from './transfer-format';

import type { StockTransfer, TransferUndoChecks, TransferView } from '@saha-textile/contracts';

/**
 * B7-ED5 (brief "Refunds, fees and draft entries", round 7, approved as drawn 22 Dec 2026): Cancel the transfer while it
 * is in transit. Built from the credit note's Cancel pop-up: what left, the checks the server makes for the day, what
 * happened ("The goods never left", or "Return to sender" with the day they came back and how), why, and what it
 * changes. The confirm stays off while any check fails; the server refuses the same.
 */
@Component({
	selector: 'app-transfer-undo-popup',
	imports: [TranslocoModule, FormsModule, PeriodPicker],
	templateUrl: './transfer-undo-popup.html',
})
export class TransferUndoPopup {
	readonly modal = inject(NgbActiveModal);
	private readonly gateway = inject(TransfersGateway);
	private readonly transloco = inject(TranslocoService);

	readonly transfer = signal<TransferView | null>(null);
	readonly how = signal<'never_left' | 'returned'>('never_left');
	readonly cameBackOn = signal(todayInIndia());
	readonly vehicle = signal('');
	readonly reason = signal('');
	readonly checks = signal<TransferUndoChecks | null>(null);
	readonly busy = signal(false);
	readonly problem = signal<{ key: string; params: Record<string, string> } | null>(null);
	readonly dayShown = (day: string): string => shortDate(day);

	/** The day the books date the undo: today when the goods never left, else the day they came back. */
	readonly day = computed(() => (this.how() === 'never_left' ? todayInIndia() : this.cameBackOn()));
	/** "+2 ST-SEM-3001-3001-base", one per line. */
	readonly items = computed(() =>
		(this.transfer()?.lines ?? [])
			.map(
				(l) =>
					`+${quantityText(l.quantity, l.soldBy, (key, params) => this.transloco.translate(key, params))} ${l.sku}`,
			)
			.join(', '),
	);
	readonly ready = computed(
		() => !this.busy() && !!this.checks()?.allowed && this.reason().trim().length >= 3 && !!this.day(),
	);

	start(transfer: TransferView): Promise<void> {
		this.transfer.set(transfer);
		return this.check();
	}

	/** The checks for the day the undo would be dated. */
	async check(): Promise<void> {
		const t = this.transfer();
		if (!t) return;
		this.checks.set(await firstValueFrom(this.gateway.undoChecks(t.id, this.day())));
	}

	pick(how: 'never_left' | 'returned'): Promise<void> {
		this.how.set(how);
		return this.check();
	}

	pickDay(choice: PeriodChoice): Promise<void> {
		if (choice.from) this.cameBackOn.set(choice.from);
		return this.check();
	}

	rupees(amount: number): string {
		return money(amount, 'INR');
	}

	when(iso: string | null): string {
		return shortDateTime(iso);
	}

	/** The words of the e-way bill check: none (not needed under the limit, or simply none), live, or too old. */
	ewayWords(t: TransferView, c: TransferUndoChecks): { key: string; params: Record<string, string> } {
		if (c.eway === 'live') return { key: 'tr_undo_eway_live', params: { until: this.when(c.ewayCancelUntil) } };
		if (c.eway === 'too_old') return { key: 'tr_undo_eway_too_old', params: {} };
		return t.ewayBillFromINR !== null && t.valueINR < t.ewayBillFromINR
			? { key: 'tr_undo_eway_none_under', params: { from: this.rupees(t.ewayBillFromINR) } }
			: { key: 'tr_undo_eway_none', params: {} };
	}

	async confirm(): Promise<void> {
		const t = this.transfer();
		if (!t || !this.ready()) return;
		this.busy.set(true);
		this.problem.set(null);
		try {
			const saved: StockTransfer = await firstValueFrom(
				this.gateway.undo(t.id, {
					how: this.how(),
					on: this.how() === 'returned' ? this.cameBackOn() : null,
					vehicle: this.how() === 'returned' ? this.vehicle().trim() : '',
					reason: this.reason().trim(),
					version: t.version,
				}),
			);
			this.modal.close(saved);
		} catch (error) {
			this.problem.set(transferProblem(error, this.transloco));
		} finally {
			this.busy.set(false);
		}
	}
}
