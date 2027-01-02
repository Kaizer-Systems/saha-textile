import { Component, computed, DestroyRef, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';
import { Router } from '@angular/router';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { injectQuery, keepPreviousData, QueryClient } from '@tanstack/angular-query-experimental';
import { Subject, debounceTime, distinctUntilChanged, firstValueFrom } from 'rxjs';

import { escapeHtml } from '@core/purchasing/purchasing-format';
import { TRANSFER_KEYS, TransfersGateway } from '@core/transfers/transfers.gateway';
import { UnsavedChanges } from '@core/unsaved/unsaved-changes';
import { NotificationService } from '@data-access/services/notification.service';
import { PageWrapper } from '@layout/page-wrapper/page-wrapper';
import { HasPermissionDirective } from '@shared/directives/has-permission.directive';
import { NumberDirective } from '@shared/directives/numbers-only.directive';
import { Pagination } from '@shared/ui/pagination/pagination';

import { RequestPopup, type RequestStart } from './request-popup';
import {
	piecesWords,
	RequestReviewPopup,
	type AskedLine,
	type AskedStore,
	type ReviewStart,
} from './request-review-popup';
import { quantityText } from './transfer-format';

import type { LocationStockQuery, LocationStockView, StockTransfer } from '@saha-textile/contracts';

export const STOCK_CHIPS = ['all', 'low', 'out'] as const;
const PAGE_SIZE = 25;
/** How long typing pauses before the list asks the server again. */
const SEARCH_PAUSE_MS = 300;

/** A box filled in request mode: an item asked from one store. */
export interface GridAsk extends AskedLine {
	locationId: string;
}

/**
 * Stock › Stock by location (accounts brief N1): each item's stock at each location, the location the header chip is
 * on first and the others to read, what is in transit, and Request stock on each row.
 *
 * Request from several stores (part 7, locations brief §8b, 8.4, approved 11 Dec 2026): a mode on the same screen. Every
 * other store that has an item free gets a box under its number (capped at its free stock; your own store has none); a
 * bar under the table keeps the running total and names how many requests will go; the review groups the items by
 * store, one request each. Boxes stay filled across pages and searches; leaving with any filled asks first.
 */
@Component({
	selector: 'app-stock-by-location',
	imports: [NumberDirective, PageWrapper, TranslocoModule, FormsModule, Pagination, HasPermissionDirective],
	templateUrl: './stock-by-location.html',
	// §8b: the boxes in the table's cells and the running-total bar (new, as drawn).
	styles: `
		.tr-multi-cell {
			min-width: 104px;
		}
		.tr-multi-n {
			font-variant-numeric: tabular-nums;
			font-weight: 600;
		}
		.tr-multi-cell .input-group {
			width: 96px;
			flex-wrap: nowrap;
			margin-top: 4px;
			margin-left: auto;
		}
		.tr-multi-cell .input-group .form-control {
			padding: 2px 4px;
			font-size: 12px;
		}
		.tr-multi-cell .input-group .btn {
			padding: 1px 7px;
			font-size: 12px;
		}
		.tr-multi-on {
			background: rgba(13, 164, 135, 0.1) !important;
		}
		.tr-multi-bar {
			display: flex;
			justify-content: space-between;
			align-items: center;
			gap: 12px;
			margin-top: 12px;
			padding: 12px 16px;
			border: 1px solid var(--bs-border-color, #dfe5ea);
			border-radius: 10px;
			background: var(--bs-body-bg, #fff);
			box-shadow: 0 -6px 18px -10px rgba(0, 0, 0, 0.25);
		}
		/* Dark mode: the dark theme's own panel colours (body.dark-only). */
		:host-context(body.dark-only) .tr-multi-bar {
			border-color: #1d3436;
			background: #1c2128;
			color: #c9d1d9;
		}
	`,
})
export class StockByLocationPage {
	private readonly gateway = inject(TransfersGateway);
	private readonly modals = inject(NgbModal);
	private readonly queries = inject(QueryClient);
	private readonly router = inject(Router);

	readonly chips = STOCK_CHIPS;
	readonly pageSize = PAGE_SIZE;
	readonly chip = signal<(typeof STOCK_CHIPS)[number]>('all');
	/** What the search box shows, as typed; the list asks the server for `search`, set from it after a pause. */
	readonly typed = signal('');
	readonly search = signal('');
	private readonly typing = new Subject<string>();
	readonly page = signal(1);
	readonly query = computed((): Partial<LocationStockQuery> => ({
		chip: this.chip(),
		page: this.page(),
		pageSize: PAGE_SIZE,
		...(this.search().trim() ? { search: this.search().trim() } : {}),
	}));
	readonly view = injectQuery(() => ({
		queryKey: TRANSFER_KEYS.stock(this.query()),
		queryFn: () => firstValueFrom(this.gateway.stock(this.query())),
		// The last list stays on screen while the next one loads, so the page never empties between searches.
		placeholderData: keepPreviousData,
	}));

	private readonly transloco = inject(TranslocoService);
	private readonly notifier = inject(NotificationService);
	/** §8b: request mode is on. */
	readonly multi = signal(false);
	/** §8b: the filled boxes, by item and store (kept across pages and searches). */
	readonly asks = signal<Record<string, GridAsk>>({});
	/** Where the stock is asked for: the header's location when the reader works there, else their first. */
	readonly forId = computed(() => {
		const view = this.view.data();
		if (!view) return '';
		return view.here && view.reach.includes(view.here) ? view.here : (view.reach[0] ?? '');
	});
	readonly asked = computed(() => Object.values(this.asks()).filter((ask) => ask.quantity > 0));
	/** The sending stores, in the table's order, each with its lines: one request each. */
	readonly askedStores = computed<AskedStore[]>(() => {
		const view = this.view.data();
		const asked = this.asked();
		const order = (view?.locations ?? []).map((l) => l.id);
		const ids = [...new Set(asked.map((ask) => ask.locationId))].sort(
			(a, b) => order.indexOf(a) - order.indexOf(b),
		);
		return ids.map((id) => {
			const place = view?.locations.find((l) => l.id === id);
			return {
				id,
				name: place?.name ?? this.storeNames[id] ?? id,
				store: place?.store ?? false,
				lines: asked.filter((ask) => ask.locationId === id).map(({ locationId: _at, ...line }) => line),
			};
		});
	});
	/** "<b>8 pieces</b> of <b>3 items</b> from <b>3 stores</b>". */
	readonly totalWords = computed(() => {
		const t = (key: string, params?: object) => this.transloco.translate(key, params);
		const items = new Set(this.asked().map((ask) => ask.variantId)).size;
		const stores = this.askedStores().length;
		return t('tr_multi_total', {
			pieces: escapeHtml(piecesWords(this.asked(), t)),
			items: escapeHtml(t(items === 1 ? 'tr_multi_item_one' : 'tr_multi_items', { count: items })),
			stores: escapeHtml(t(stores === 1 ? 'tr_multi_store_one' : 'tr_multi_stores', { count: stores })),
		});
	});
	/** "Barasat warehouse 3 · Hindustan Park store (test) 2"; a store asked for pieces and fabric: "3 + 2.5 m". */
	readonly storesLine = computed(() =>
		this.askedStores()
			.map((store) => {
				const sum = (soldBy: 'piece' | 'metre') =>
					store.lines.filter((l) => l.soldBy === soldBy).reduce((total, l) => total + l.quantity, 0);
				const pieces = sum('piece');
				const tenths = sum('metre');
				const words = [
					...(pieces || !tenths ? [this.text(pieces, 'piece')] : []),
					...(tenths ? [this.text(tenths, 'metre')] : []),
				].join(' + ');
				return `${store.name} ${words}`;
			})
			.join(' · '),
	);
	/** Names of the stores asked, kept for a page that no longer lists them. */
	private readonly storeNames: Record<string, string> = {};

	constructor() {
		// A reload or a closed tab with boxes filled asks first (the in-app leave asks through the route's guard).
		inject(DestroyRef).onDestroy(inject(UnsavedChanges).register(() => this.multi() && this.asked().length > 0));
		// The list follows the search box once typing pauses: one request for a word, not one for each key press.
		this.typing
			.pipe(debounceTime(SEARCH_PAUSE_MS), distinctUntilChanged(), takeUntilDestroyed())
			.subscribe((text) => {
				this.search.set(text);
				this.page.set(1);
			});
	}

	private key(variantId: string, locationId: string): string {
		return `${variantId}|${locationId}`;
	}

	/** §8b: a box shows under every other store that has the item free, for someone who may ask. */
	hasBox(item: LocationStockView['items'][number], locationId: string): boolean {
		return this.multi() && locationId !== this.forId() && (item.byLocation[locationId]?.free ?? 0) > 0;
	}

	askOf(item: LocationStockView['items'][number], locationId: string): number {
		return this.asks()[this.key(item.variantId, locationId)]?.quantity ?? 0;
	}

	/** A box shows metres for fabric; it holds tenths. */
	shown(item: LocationStockView['items'][number], locationId: string): string {
		const value = this.askOf(item, locationId);
		return item.soldBy === 'metre' ? String(value / 10) : String(value);
	}

	/** Typing more than the store has free stops at the free number. */
	setAsk(item: LocationStockView['items'][number], locationId: string, quantity: number): void {
		const free = Math.max(0, item.byLocation[locationId]?.free ?? 0);
		const value = Math.max(0, Math.min(free, Math.round(quantity)));
		const name = this.view.data()?.locations.find((l) => l.id === locationId)?.name;
		if (name) this.storeNames[locationId] = name;
		this.asks.update((asks) => {
			const next = { ...asks };
			const key = this.key(item.variantId, locationId);
			if (!value) delete next[key];
			else
				next[key] = {
					variantId: item.variantId,
					locationId,
					title: item.title,
					sku: item.sku,
					soldBy: item.soldBy,
					free,
					quantity: value,
				};
			return next;
		});
	}

	type(item: LocationStockView['items'][number], locationId: string, value: string): void {
		const typed = Number(String(value).replace(/[^\d.]/g, '')) || 0;
		this.setAsk(item, locationId, item.soldBy === 'metre' ? typed * 10 : Math.floor(typed));
	}

	step(item: LocationStockView['items'][number], locationId: string, direction: 1 | -1): void {
		this.setAsk(item, locationId, this.askOf(item, locationId) + direction * (item.soldBy === 'metre' ? 10 : 1));
	}

	/** Switching the mode off with boxes filled asks before throwing them away. */
	toggleMulti(): void {
		if (this.multi() && !this.mayLeave()) return;
		if (this.multi()) this.asks.set({});
		this.multi.update((on) => !on);
	}

	clearAsks(): void {
		this.asks.set({});
	}

	/** The route's guard: leaving with boxes filled asks first. */
	mayLeave(): boolean {
		if (!this.multi() || !this.asked().length) return true;
		return window.confirm(this.transloco.translate('tr_multi_leave'));
	}

	/** §8b: the review, grouped by sending store; sent stores' boxes clear, the rest stay as they were. */
	async review(): Promise<void> {
		const view = this.view.data();
		const to = this.forId();
		if (!view || !to || !this.askedStores().length) return;
		const popup = this.modals.open(RequestReviewPopup, {
			centered: true,
			size: 'lg',
			windowClass: 'theme-modal',
			ariaLabelledBy: 'tr_review_title',
		});
		const start: ReviewStart = {
			toId: to,
			toName: view.locations.find((l) => l.id === to)?.name ?? '',
			stores: this.askedStores(),
		};
		(popup.componentInstance as RequestReviewPopup).open(start);
		const done = (await popup.result.catch(() => null)) as { sent: string[]; all: boolean } | null;
		if (!done) return;
		const sent = new Set(done.sent);
		this.asks.update((asks) =>
			Object.fromEntries(Object.entries(asks).filter(([, ask]) => !sent.has(ask.locationId))),
		);
		// The toast closes every popup, so it comes once the review has closed; a part-sent review said it itself.
		if (done.all)
			this.notifier.showSuccess(
				done.sent.length === 1
					? this.transloco.translate('tr_request_sent_one')
					: this.transloco.translate('tr_requests_sent', { count: done.sent.length }),
			);
		await this.queries.invalidateQueries({ queryKey: TRANSFER_KEYS.all });
	}

	text(quantity: number, soldBy: 'piece' | 'metre'): string {
		return quantityText(quantity, soldBy, (key, params) => this.transloco.translate(key, params));
	}

	setChip(chip: (typeof STOCK_CHIPS)[number]): void {
		this.chip.set(chip);
		this.page.set(1);
	}

	/** A key press in the search box: shown at once, asked of the server once typing pauses. */
	find(text: string): void {
		this.typed.set(text);
		this.typing.next(text);
	}

	/** N2 for one row, or for any item on the page from the header button; Send stock (revision 6, C1) the other way. */
	async request(
		item: LocationStockView['items'][number] | null,
		mode: 'request' | 'send' = 'request',
	): Promise<void> {
		const view = this.view.data();
		if (!view) return;
		const popup = this.modals.open(RequestPopup, {
			centered: true,
			size: 'lg',
			windowClass: 'theme-modal',
			ariaLabelledBy: 'tr_request_title',
		});
		const start: RequestStart = { view, item, mode };
		(popup.componentInstance as RequestPopup).start(start);
		const sent = (await popup.result.catch(() => null)) as StockTransfer | null;
		if (!sent) return;
		await this.queries.invalidateQueries({ queryKey: TRANSFER_KEYS.all });
		// A sent transfer opens at its stock-out checklist, ready to pack.
		if (mode === 'send') void this.router.navigate(['/transfers', sent.id]);
	}
}
