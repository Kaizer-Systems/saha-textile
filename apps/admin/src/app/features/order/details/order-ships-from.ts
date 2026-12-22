import { NgTemplateOutlet } from '@angular/common';
import { HttpClient } from '@angular/common/http';
import { Component, computed, inject, input, signal, type TemplateRef } from '@angular/core';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { NgbModal, type NgbModalRef } from '@ng-bootstrap/ng-bootstrap';
import { injectQuery, QueryClient } from '@tanstack/angular-query-experimental';
import { firstValueFrom } from 'rxjs';

import { runtimeConfig } from '@core/config/runtime-config';
import { ORDERS_KEY } from '@core/orders/orders.gateway';
import { AuthStore } from '@core/state/auth.store';
import { NotificationService } from '@data-access/services/notification.service';

import type { RoutingPlan, ShipsFromView, ShipsFromWrite } from '@saha-textile/contracts';

/** What the pop-up's radios choose: Not assigned (''), one place (its id), a split, or one place after a transfer. */
type Choice = string;
const SPLIT = 'split';
/** The server's refusals the pop-up words itself; anything else is "Couldn't assign". */
const ERRORS: Record<string, string> = {
	order_changed: 'ships_from_changed',
	after_transfer_not_possible: 'ships_from_changed',
	location_out_of_scope: 'ships_from_out_of_scope',
	transfer_not_allowed: 'ships_from_no_transfer',
};
const TRANSFER = 'transfer';

/**
 * The order page's Ships from card and Assign location pop-up (accounts brief M1; D14; Order to Invoice brief, pictures
 * 7, 8 and 16, approved 2026-12-22): each piece's free stock at each shipping place; where each item goes from on an
 * order split between two places; the plan a waiting order is offered, with Confirm. The pop-up sends the order from
 * one place, splits it into two parcels (a place per item), or sends it from one place after a transfer of the missing
 * pieces. Changing it needs Order › Edit (round 3); "after a transfer" also needs Transfers › Create.
 */
@Component({
	selector: 'app-order-ships-from',
	imports: [TranslocoModule, NgTemplateOutlet],
	templateUrl: './order-ships-from.html',
})
export class OrderShipsFromCard {
	private readonly http = inject(HttpClient);
	private readonly modals = inject(NgbModal);
	private readonly queryClient = inject(QueryClient);
	private readonly notifier = inject(NotificationService);
	private readonly transloco = inject(TranslocoService);
	private readonly auth = inject(AuthStore);

	readonly orderId = input.required<string>();
	readonly orderNumber = input<string>('');
	private readonly url = computed(
		() => `${runtimeConfig.apiUrl}/admin/orders/${encodeURIComponent(this.orderId())}/ships-from`,
	);
	readonly canAssign = computed(() => this.auth.permissions().includes('order.edit'));
	readonly canTransfer = computed(() => this.auth.permissions().includes('transfer.create'));
	readonly SPLIT = SPLIT;
	readonly TRANSFER = TRANSFER;
	readonly view = injectQuery(() => ({
		queryKey: [...ORDERS_KEY, 'ships-from', this.orderId()],
		queryFn: () => firstValueFrom(this.http.get<ShipsFromView>(this.url())),
		enabled: !!this.orderId(),
	}));
	readonly currentName = computed(() => {
		const v = this.view.data();
		return v?.locations.find((l) => l.id === v.current)?.name ?? null;
	});
	readonly choice = signal<Choice>('');
	/** The split's place per item, as the pop-up's selects hold it. */
	readonly picks = signal<Record<string, string>>({});
	/** The place names the card shows per column, and the line count words ("both pieces" for two). */
	readonly name = (id: string | null) => this.view.data()?.locations.find((l) => l.id === id)?.name ?? '';
	readonly two = computed(() => (this.view.data()?.lines.length ?? 0) === 2);
	/** A waiting order's suggested plan (Not assigned, and routing found one). */
	readonly suggested = computed(() => {
		const v = this.view.data();
		return v && !v.current ? v.suggestion : null;
	});
	/** How many places a split order goes from. */
	readonly placeCount = computed(
		() =>
			new Set(
				this.view
					.data()
					?.lines.map((l) => l.goesFrom)
					.filter(Boolean),
			).size,
	);
	readonly missing = computed(() => this.view.data()?.afterTransfer?.asks.length ?? 0);
	readonly saving = signal(false);
	private modal: NgbModalRef | null = null;

	has(locationId: string): { has: number; of: number } {
		const c = this.view.data()?.candidates.find((x) => x.locationId === locationId);
		return { has: c?.has ?? 0, of: c?.of ?? 0 };
	}

	/** Where the split's selects start: today's places on a split order, else the suggestion, else the first place. */
	private startingPicks(v: ShipsFromView): Record<string, string> {
		const first = v.locations[0]?.id ?? '';
		return Object.fromEntries(
			v.lines.map((line) => [
				line.lineId,
				(v.split ? line.goesFrom : null) ?? v.suggestion?.lines[line.lineId] ?? line.goesFrom ?? first,
			]),
		);
	}

	open(template: TemplateRef<unknown>): void {
		const v = this.view.data();
		if (!v) return;
		this.choice.set(v.split ? SPLIT : (v.current ?? ''));
		this.picks.set(this.startingPicks(v));
		this.modal = this.modals.open(template, { centered: true, size: 'lg' });
	}

	pick(lineId: string, locationId: string): void {
		this.picks.update((all) => ({ ...all, [lineId]: locationId }));
	}

	/** The pop-up has nothing new to save: the same single place, or the same split. */
	readonly unchanged = computed(() => {
		const v = this.view.data();
		if (!v) return true;
		const choice = this.choice();
		if (choice === TRANSFER) return false;
		if (choice === SPLIT) return v.split && v.lines.every((line) => this.picks()[line.lineId] === line.goesFrom);
		return !v.split && choice === (v.current ?? '');
	});

	/** Confirm on a waiting order: the suggested plan as it stands. */
	confirm(plan: RoutingPlan): Promise<void> {
		return this.send(
			plan.places.length > 1 ? { locationId: null, lines: plan.lines } : { locationId: plan.places[0] as string },
		);
	}

	assign(): Promise<void> {
		const choice = this.choice();
		if (choice === SPLIT) return this.send({ locationId: null, lines: this.picks() });
		if (choice === TRANSFER)
			return this.send({ locationId: this.view.data()?.afterTransfer?.locationId ?? null, afterTransfer: true });
		return this.send({ locationId: choice || null });
	}

	private async send(write: Partial<ShipsFromWrite>): Promise<void> {
		const v = this.view.data();
		if (!v) return;
		this.saving.set(true);
		try {
			await firstValueFrom(this.http.post(this.url(), { ...write, revision: v.revision, reason: '' }));
			await this.queryClient.invalidateQueries({ queryKey: ORDERS_KEY });
			this.notifier.showSuccess(this.transloco.translate('ships_from_saved'));
			this.modal?.close();
		} catch (error) {
			const code = (error as { error?: { error?: { message?: string } } }).error?.error?.message ?? '';
			this.notifier.showError(this.transloco.translate(ERRORS[code] ?? 'ships_from_failed'));
		} finally {
			this.saving.set(false);
		}
	}
}
