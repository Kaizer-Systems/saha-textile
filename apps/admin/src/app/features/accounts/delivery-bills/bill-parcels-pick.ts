import { Component, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { NgbActiveModal } from '@ng-bootstrap/ng-bootstrap';
import { firstValueFrom } from 'rxjs';

import { DeliveryBillsGateway } from '@core/accounts/delivery-bills.gateway';
import { apiProblem, rupees } from '@core/purchasing/purchasing-format';
import { NumberDirective } from '@shared/directives/numbers-only.directive';

import { dayMonth, deliveryProblemKey } from './delivery-words';

import type { BillParcelCandidate, BillParcelsView } from '@saha-textile/contracts';

/**
 * Split-charge brief DB1: "Pick parcels by hand" — parcels sent in the bill's month and the one before that no bill
 * lists yet, each ticked with what the bill charged for it.
 */
@Component({
	selector: 'app-bill-parcels-pick',
	imports: [NumberDirective, TranslocoModule, FormsModule],
	templateUrl: './bill-parcels-pick.html',
})
export class BillParcelsPickPopup {
	readonly modal = inject(NgbActiveModal);
	private readonly gateway = inject(DeliveryBillsGateway);
	private readonly transloco = inject(TranslocoService);

	readonly money = rupees;
	readonly day = dayMonth;
	readonly view = signal<BillParcelsView | null>(null);
	/** Null while loading. */
	readonly candidates = signal<readonly BillParcelCandidate[] | null>(null);
	readonly search = signal('');
	/** Ticked parcels and what the bill charged for each (blank until typed). */
	readonly picked = signal<Readonly<Record<string, string>>>({});
	readonly busy = signal(false);
	readonly error = signal<string | null>(null);

	readonly shown = computed(() => {
		const q = this.search().trim().toLowerCase();
		return (this.candidates() ?? []).filter(
			(c) =>
				!q || [c.parcelNumber, c.trackingNumber, c.courierName].some((text) => text.toLowerCase().includes(q)),
		);
	});
	/** The ticked parcels with a number typed for each; null when any ticked one still needs its amount. */
	readonly ready = computed(() => {
		const rows = Object.entries(this.picked()).map(([shipmentId, typed]) => ({
			shipmentId,
			amountINR: typed.trim() === '' ? Number.NaN : Number(typed),
		}));
		return rows.length && rows.every((row) => Number.isFinite(row.amountINR) && row.amountINR >= 0) ? rows : null;
	});

	async start(view: BillParcelsView): Promise<void> {
		this.view.set(view);
		try {
			this.candidates.set(await firstValueFrom(this.gateway.candidates(view.bill.id)));
		} catch (error) {
			this.candidates.set([]);
			this.fail(error);
		}
	}

	isPicked(candidate: BillParcelCandidate): boolean {
		return candidate.shipmentId in this.picked();
	}

	toggle(candidate: BillParcelCandidate, on: boolean): void {
		this.picked.update((all) => {
			const next = { ...all };
			if (on) next[candidate.shipmentId] = '';
			else delete next[candidate.shipmentId];
			return next;
		});
	}

	setAmount(candidate: BillParcelCandidate, typed: string | number | null): void {
		this.picked.update((all) => ({ ...all, [candidate.shipmentId]: String(typed ?? '') }));
	}

	private fail(error: unknown): void {
		const message = apiProblem(error, this.transloco.translate('ord_action_failed'));
		const key = deliveryProblemKey(message);
		this.error.set(key ? this.transloco.translate(key) : message);
	}

	async save(): Promise<void> {
		const view = this.view();
		const parcels = this.ready();
		if (!view || !parcels || this.busy()) return;
		this.busy.set(true);
		this.error.set(null);
		try {
			this.modal.close(
				await firstValueFrom(
					this.gateway.pick(view.bill.id, { parcels, version: view.match?.version ?? null }),
				),
			);
		} catch (error) {
			this.fail(error);
		} finally {
			this.busy.set(false);
		}
	}
}
