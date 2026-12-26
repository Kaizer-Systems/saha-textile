import { Component, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { NgbActiveModal } from '@ng-bootstrap/ng-bootstrap';
import { firstValueFrom } from 'rxjs';

import { purchaseRefusal } from '@core/purchasing/purchase-refusal';
import { rupees, shortDate } from '@core/purchasing/purchasing-format';
import { PurchasingGateway } from '@core/purchasing/purchasing.gateway';

import { unitsText } from '../shared/purchasing-labels';

import type { PurchaseReturn, PurchaseReturnWriteOffChecks } from '@saha-textile/contracts';

/**
 * "The supplier will not take them back", for a return the goods check made, and Undo the write-off: the same pop-up as
 * Cancel this return, with the check for today, why, and what it changes. The confirm stays off while the books are
 * closed; the server refuses the same.
 */
@Component({
	selector: 'app-return-write-off-popup',
	imports: [TranslocoModule, FormsModule],
	templateUrl: './return-write-off-popup.html',
})
export class ReturnWriteOffPopup {
	readonly modal = inject(NgbActiveModal);
	private readonly gateway = inject(PurchasingGateway);
	private readonly transloco = inject(TranslocoService);

	readonly doc = signal<PurchaseReturn | null>(null);
	readonly checks = signal<PurchaseReturnWriteOffChecks | null>(null);
	readonly reason = signal('');
	readonly busy = signal(false);
	readonly problem = signal<string | null>(null);
	readonly rupees = rupees;
	readonly dayShown = (day: string): string => shortDate(day);
	/** A return already written off opens the undo. */
	readonly undoing = computed(() => !!this.doc()?.writeOff);
	readonly pieces = computed(() =>
		unitsText(this.doc()?.lines ?? [], (key, params) => this.transloco.translate(key, params)),
	);
	readonly ready = computed(() => !this.busy() && !!this.checks()?.allowed && this.reason().trim().length >= 3);

	async start(doc: PurchaseReturn): Promise<void> {
		this.doc.set(doc);
		try {
			this.checks.set(await firstValueFrom(this.gateway.returnWriteOffChecks(doc.id)));
		} catch (error) {
			this.problem.set(purchaseRefusal(error, this.transloco));
		}
	}

	async confirm(): Promise<void> {
		const doc = this.doc();
		if (!doc || !this.ready()) return;
		this.busy.set(true);
		this.problem.set(null);
		const body = { reason: this.reason().trim(), version: doc.version };
		try {
			this.modal.close(
				await firstValueFrom(
					this.undoing()
						? this.gateway.undoReturnWriteOff(doc.id, body)
						: this.gateway.writeOffReturn(doc.id, body),
				),
			);
		} catch (error) {
			this.problem.set(purchaseRefusal(error, this.transloco, 'pr_problem_'));
		} finally {
			this.busy.set(false);
		}
	}
}
