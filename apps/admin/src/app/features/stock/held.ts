import { Component, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Router, RouterModule } from '@angular/router';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { QueryClient, injectQuery } from '@tanstack/angular-query-experimental';
import { firstValueFrom } from 'rxjs';

import { escapeHtml, ShortDatePipe, StockQuantityPipe } from '@core/purchasing/purchasing-format';
import { STOCK_KEYS, StockGateway } from '@core/purchasing/stock.gateway';
import { PageWrapper } from '@layout/page-wrapper/page-wrapper';
import { HasPermissionDirective } from '@shared/directives/has-permission.directive';
import { WholeNumbersPipe } from '@shared/pipes/whole-numbers.pipe';
import { Pagination } from '@shared/ui/pagination/pagination';
import { ReadFailed } from '@shared/ui/read-failed/read-failed';

import { AdjustPopup, HOLD_REASONS } from './adjust-popup';
import { injectStockPlaces } from './stock-places';

import type { HoldReason, StockHold, StockListRow } from '@saha-textile/contracts';

/** The pill a hold wears (i06): waiting on someone else is pending, our own use is in progress. */
export const holdPill = (reason: HoldReason): string =>
	reason === 'waiting_for_supplier' || reason === 'quality_check' ? 'pending' : 'processing';

/** Enough of a stock row for the adjust popup, from the hold itself. */
export function rowFromHold(hold: StockHold): StockListRow {
	return {
		productId: hold.productId,
		variantId: hold.variantId,
		sku: hold.sku,
		title: hold.title,
		optionsLabel: hold.optionsLabel,
		imageUrl: hold.imageUrl,
		categoryName: null,
		soldBy: hold.soldBy,
		onHand: 0,
		held: hold.quantity,
		inOrders: 0,
		freeToSell: 0,
		lowStockLevel: null,
		status: 'in_stock',
		valueAtCostINR: null,
		lastReceivedOn: null,
		lastReceivedDays: null,
		oldestPieceDays: null,
		beingChecked: 0,
		soldToShip: 0,
		heldBy: [{ reason: hold.reason, quantity: hold.quantity }],
	};
}

/**
 * Held stock (i06): pieces on hand and in the stock value but not for sale. Release needs no
 * approval; write-off follows the approval rule; Return to supplier opens a purchase return. A hold
 * older than the reminder setting turns yellow.
 *
 * Part 7 (locations brief §8, 8.2, approved 7 Dec 2026): per location, with All Stock's Location choice, starting on
 * the header's location and changed here only; a location the reader doesn't work at is view only (no actions).
 */
@Component({
	selector: 'app-held',
	templateUrl: './held.html',
	imports: [
		FormsModule,
		HasPermissionDirective,
		PageWrapper,
		Pagination,
		ReadFailed,
		RouterModule,
		ShortDatePipe,
		StockQuantityPipe,
		TranslocoModule,
		WholeNumbersPipe,
	],
})
export class Held {
	private readonly router = inject(Router);
	private readonly gateway = inject(StockGateway);
	private readonly modals = inject(NgbModal);
	private readonly queryClient = inject(QueryClient);

	private readonly transloco = inject(TranslocoService);

	readonly reasons = HOLD_REASONS;
	readonly reason = signal<HoldReason | null>(null);
	readonly page = signal(1);
	readonly pageSize = 15;
	readonly places = injectStockPlaces();
	/** The location chosen on this page; until then, the header's (8.2, as All Stock). */
	private readonly picked = signal<string | null>(null);
	/** '' for All locations. */
	readonly locationId = computed(() => this.picked() ?? this.places.start());
	readonly query = injectQuery(() => ({
		queryKey: [...STOCK_KEYS.held, this.locationId(), this.reason(), this.page()],
		queryFn: () =>
			firstValueFrom(
				this.gateway.held({
					...(this.locationId() ? { locationId: this.locationId() } : {}),
					...(this.reason() ? { reason: this.reason() as HoldReason } : {}),
					page: this.page(),
					pageSize: this.pageSize,
				}),
			),
		// It starts where the header is, so it waits to know that.
		enabled: this.places.ready(),
	}));
	readonly pill = holdPill;
	/** 8.2: someone at Madhyamgram acts only on Madhyamgram's held pieces; elsewhere they read them. */
	readonly viewOnly = computed(() => this.query.data()?.scope?.inReach === false);
	readonly viewOnlyNote = computed(() =>
		this.transloco.translate('stock_view_only', {
			place: escapeHtml(this.places.nameOf(this.query.data()?.scope?.locationId)),
			action: `<b>${escapeHtml(this.transloco.translate('tr_request_stock'))}</b>`,
		}),
	);

	/** 8.2: another location (or All, '') on this page only; the header stays where it is. */
	setLocation(id: string): void {
		this.picked.set(id);
		this.page.set(1);
	}

	setReason(reason: HoldReason | null): void {
		this.reason.set(reason);
		this.page.set(1);
	}

	async act(hold: StockHold, action: 'release' | 'remove'): Promise<void> {
		const popup = this.modals.open(AdjustPopup, {
			size: 'lg',
			windowClass: 'theme-modal modal-lg',
			ariaLabelledBy: 'adjust_popup_title',
		});
		await (popup.componentInstance as AdjustPopup).start(rowFromHold(hold), { action, holdId: hold.id });
		if (await popup.result.catch(() => null))
			void this.queryClient.invalidateQueries({ queryKey: STOCK_KEYS.stock });
	}

	/** Return to supplier: a purchase return for these pieces, from the entry they came on and the place they are held. */
	returnToSupplier(hold: StockHold): void {
		void this.router.navigate(['/purchase-returns', 'create'], {
			queryParams: {
				hold: hold.id,
				sku: hold.sku,
				reason: 'quality_after_accepting',
				...(hold.locationId ? { location: hold.locationId } : {}),
			},
		});
	}
}
