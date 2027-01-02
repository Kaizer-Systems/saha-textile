import { Component, computed, inject, signal, viewChild } from '@angular/core';
import { FormsModule } from '@angular/forms';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { NgbActiveModal } from '@ng-bootstrap/ng-bootstrap';
import { Select2, Select2OptionDirective } from 'ng-select2-component';
import { firstValueFrom } from 'rxjs';

import { money } from '@core/orders/order-format';
import { TransfersGateway, transferProblem } from '@core/transfers/transfers.gateway';
import { NumberDirective } from '@shared/directives/numbers-only.directive';
import { DateBox } from '@shared/ui/date-box/date-box';

import { quantityText } from './transfer-format';

import type { LocationStockView } from '@saha-textile/contracts';

/** What the stock page hands the request popup: the page it read, the row asked from (or none), and which way. */
export interface RequestStart {
	view: LocationStockView;
	item: LocationStockView['items'][number] | null;
	/** Revision 6, C1: asking another location, or sending from one's own. */
	mode?: 'request' | 'send';
}

/** Which document a move goes on, or why it can't go (revision 6, C1; the server applies the same rule). */
export type SendRoute = 'challan' | 'cgst_sgst' | 'igst' | 'sender_unregistered' | 'receiver_unregistered';

/**
 * Request stock (accounts brief N2): for the location the header chip is on (or one picked), which item, from which
 * location with how much free there, how many, by when, and a note to the sender. Nothing moves until they approve.
 * Send stock (revision 6, C1) is the same popup the other way: from the sender's own location (a chooser when they
 * work at several) to any other, with the document it goes on; sending approves it, so packing starts at once.
 */
@Component({
	selector: 'app-request-popup',
	templateUrl: './request-popup.html',
	imports: [DateBox, NumberDirective, TranslocoModule, FormsModule, Select2, Select2OptionDirective],
})
export class RequestPopup {
	readonly modal = inject(NgbActiveModal);
	private readonly gateway = inject(TransfersGateway);
	private readonly transloco = inject(TranslocoService);

	readonly view = signal<LocationStockView | null>(null);
	readonly mode = signal<'request' | 'send'>('request');
	readonly variantId = signal('');
	readonly to = signal('');
	readonly from = signal('');
	readonly quantity = signal(1);
	/** The day it is needed by, or none; its calendar offers today to the planning horizon (Settings › Date rules). */
	readonly neededBy = signal('');
	private readonly dayBox = viewChild(DateBox);
	readonly note = signal('');
	readonly busy = signal(false);
	readonly problem = signal<{ key: string; params: Record<string, string> } | null>(null);

	readonly item = computed(() => this.view()?.items.find((i) => i.variantId === this.variantId()) ?? null);
	/** Every other location, with what it has free of the item. */
	readonly sources = computed(() => {
		const view = this.view();
		const item = this.item();
		if (!view || !item) return [];
		return view.locations
			.filter((l) => l.id !== this.to())
			.map((l) => ({ ...l, free: item.byLocation[l.id]?.free ?? 0 }));
	});
	/**
	 * The reader's own locations: Send stock sends from one, and Request stock asks for one ("for": brief "Locations,
	 * refunds and money from abroad" §3, approved 2026-12-07; the server refuses any other). Send stock goes to every
	 * other place.
	 */
	readonly homes = computed(() => {
		const view = this.view();
		return view ? view.locations.filter((l) => view.reach.includes(l.id)) : [];
	});
	readonly targets = computed(() => (this.view()?.locations ?? []).filter((l) => l.id !== this.from()));
	readonly fromName = computed(() => this.view()?.locations.find((l) => l.id === this.from())?.name ?? '');
	readonly targetName = computed(() => this.view()?.locations.find((l) => l.id === this.to())?.name ?? '');
	readonly freeHere = computed(() => this.item()?.byLocation[this.from()]?.free ?? 0);
	/** Another State needs a registration at each end; two GSTINs in one State take CGST and SGST. */
	readonly route = computed((): SendRoute | null => {
		const places = this.view()?.locations ?? [];
		const from = places.find((l) => l.id === this.from());
		const to = places.find((l) => l.id === this.to());
		if (!from || !to) return null;
		if (from.stateCode !== to.stateCode) {
			if (!from.gstRegistrationId) return 'sender_unregistered';
			return to.gstRegistrationId ? 'igst' : 'receiver_unregistered';
		}
		const cross = !!from.gstRegistrationId && !!to.gstRegistrationId;
		return cross && from.gstRegistrationId !== to.gstRegistrationId ? 'cgst_sgst' : 'challan';
	});
	readonly ready = computed(
		() =>
			!!this.item() &&
			!!this.to() &&
			!!this.from() &&
			this.from() !== this.to() &&
			this.quantity() > 0 &&
			!this.busy() &&
			!this.dayBox()?.invalid() &&
			(this.mode() === 'request' || !this.route()?.endsWith('unregistered')),
	);

	start(start: RequestStart): void {
		this.view.set(start.view);
		this.mode.set(start.mode ?? 'request');
		this.variantId.set(start.item?.variantId ?? start.view.items[0]?.variantId ?? '');
		if (this.mode() === 'send') {
			const here = start.view.here;
			this.from.set(here && start.view.reach.includes(here) ? here : (start.view.reach[0] ?? ''));
			this.to.set('');
		} else {
			const here = start.view.here;
			this.to.set(here && start.view.reach.includes(here) ? here : (start.view.reach[0] ?? ''));
			const best = [...this.sources()].sort((a, b) => b.free - a.free)[0];
			this.from.set(best?.id ?? '');
		}
		this.quantity.set(this.item()?.soldBy === 'metre' ? 10 : 1);
	}

	/** Moving the sender away from the receiver clears the receiver. */
	setFrom(id: string): void {
		this.from.set(id);
		if (this.to() === id) this.to.set('');
	}

	/** A rupee figure; none (no Rule 138 limit in force) reads as a dash. */
	rupees(amount: number | null): string {
		return amount === null ? '—' : money(amount, 'INR');
	}

	text(quantity: number): string {
		return quantityText(quantity, this.item()?.soldBy ?? 'piece', (key, params) =>
			this.transloco.translate(key, params),
		);
	}

	async send(): Promise<void> {
		if (!this.ready()) return;
		this.busy.set(true);
		this.problem.set(null);
		try {
			const write = {
				fromLocationId: this.from(),
				toLocationId: this.to(),
				lines: [{ variantId: this.variantId(), quantity: this.quantity() }],
				neededBy: this.mode() === 'send' ? null : this.neededBy() || null,
				forOrderId: null,
				note: this.note().trim(),
			};
			const sent = await firstValueFrom(
				this.mode() === 'send' ? this.gateway.send(write) : this.gateway.request(write),
			);
			this.modal.close(sent);
		} catch (error) {
			this.problem.set(transferProblem(error, this.transloco));
		} finally {
			this.busy.set(false);
		}
	}
}
