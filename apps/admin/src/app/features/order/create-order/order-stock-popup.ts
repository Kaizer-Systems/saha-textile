import { Component, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RouterModule } from '@angular/router';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { NgbActiveModal } from '@ng-bootstrap/ng-bootstrap';
import { Select2, Select2OptionDirective } from 'ng-select2-component';
import { firstValueFrom } from 'rxjs';

import { orderProblem } from '@core/orders/order-refusal';
import { OrdersGateway } from '@core/orders/orders.gateway';
import { AuthStore } from '@core/state/auth.store';
import { TransfersGateway, transferProblemKey } from '@core/transfers/transfers.gateway';
import { quantityText } from '@features/transfers/transfer-format';
import { NumberDirective } from '@shared/directives/numbers-only.directive';

import type { AdminCardStock } from '@saha-textile/contracts';

/** What a card hands the popup: the product, the counter's store (none online) and any quantities already asked. */
export interface StockPopupStart {
	productId: string;
	at: string | null;
	/** The variant the card is (a product without variants); a product with variants starts on its first. */
	variantId: string | null;
	/** Read already by the card's hover panel. */
	stock?: AdminCardStock | null;
	/** The hover panel's Request: one piece asked from that store. */
	ask?: Record<string, number>;
}

/** One location as the popup lists it. */
export interface StockPlaceRow {
	id: string;
	name: string;
	kind: string;
	free: number;
	held: number;
	inOrders: number;
	here: boolean;
	/** The reader may ask it for stock: another location with free pieces, and somewhere to ask them for. */
	askable: boolean;
}

/**
 * Stock in every location (part 7, locations brief §8, approved 7 Dec 2026), read-only: each location's free, held
 * and in-order pieces of the item, the reader's store marked, names linking to that location's stock. A quantity asked
 * from one or more stores sends one Transfers › Request stock per store; the button names how many.
 */
@Component({
	selector: 'app-order-stock-popup',
	template: `
		<div class="modal-header">
			<div>
				<h5
					class="modal-title"
					id="order_stock_popup_title"
				>
					{{ 'ord_stock_title' | transloco }}
				</h5>
				@if (stock(); as s) {
					<small class="text-muted">
						{{ 'ord_stock_sub' | transloco: { title: s.title, sku: sku() } }}
					</small>
				}
			</div>
		</div>
		<div class="modal-body">
			@if (stock(); as s) {
				@if (s.variants.length > 1) {
					<select2
						class="custom-select min-w-cls keep-case d-block mb-3"
						id="order_stock_variant"
						[title]="'ord_variant' | transloco"
						[value]="variantId()"
						(update)="pickVariant($any($event.value))"
					>
						@for (v of s.variants; track v.variantId) {
							<ng-option
								[value]="v.variantId"
								[label]="(v.label || v.sku) + ' (' + v.sku + ')'"
							/>
						}
					</select2>
				}
				<div class="table-responsive datatable-wrapper border-table">
					<table class="all-package theme-table no-footer table">
						<thead>
							<tr>
								<th class="holds-name text-start">{{ 'location' | transloco }}</th>
								<th class="ord-num holds-count">{{ 'ord_stock_free' | transloco }}</th>
								<th class="ord-num holds-count">{{ 'held' | transloco }}</th>
								<th class="ord-num holds-count">{{ 'in_orders' | transloco }}</th>
								<th class="holds-entry">{{ 'ord_stock_ask_for' | transloco }}</th>
							</tr>
						</thead>
						<tbody>
							@for (row of rows(); track row.id) {
								<tr [class.table-active]="row.here">
									<td class="text-start">
										<a
											class="name-lines txt-primary"
											[routerLink]="['/stock']"
											[queryParams]="{ location: row.id }"
											(click)="modal.dismiss()"
											[title]="row.name"
										>
											{{ row.name }}
										</a>
										@if (row.here) {
											<!-- Online (picture 11) requests come to a place that ships online orders, which
												 need not be the header's location, so the row says that instead. -->
											<span class="badge bg-light text-dark border">
												{{
													(s.at ? 'ord_stock_you_are_here' : 'ord_stock_requests_here')
														| transloco
												}}
											</span>
										}
										<small class="d-block text-muted">{{ row.kind }}</small>
									</td>
									<td class="ord-num">{{ text(row.free) }}</td>
									<td class="ord-num">{{ text(row.held) }}</td>
									<td class="ord-num">{{ text(row.inOrders) }}</td>
									<td>
										@if (row.here) {
											<span class="text-muted">—</span>
										} @else if (row.askable) {
											<div
												class="input-group input-group-sm ord-ask"
												[attr.id]="'order_stock_ask_' + row.id"
											>
												<button
													type="button"
													class="btn btn-outline"
													[title]="'decrease_quantity' | transloco"
													(click)="step(row, -1)"
												>
													−
												</button>
												<input
													[numbersOnly]="soldBy() === 'metre' ? 1 : 0"
													class="form-control text-center"
													inputmode="numeric"
													[attr.aria-label]="'ord_stock_ask_for' | transloco"
													[ngModel]="shown(row)"
													(ngModelChange)="type(row, $event)"
												/>
												<button
													type="button"
													class="btn btn-outline"
													[title]="'increase_quantity' | transloco"
													(click)="step(row, 1)"
												>
													+
												</button>
											</div>
										} @else {
											<span class="text-muted">{{ 'ord_stock_none' | transloco }}</span>
										}
									</td>
								</tr>
							}
						</tbody>
					</table>
				</div>
				<div class="alert alert-info small mt-3 mb-0 py-2">
					<i class="ri-information-line"></i>
					{{ 'ord_stock_note' | transloco }}
				</div>
				@if (sentNote()) {
					<div
						class="alert alert-success small mt-2 mb-0 py-2"
						role="status"
					>
						{{ sentNote() }}
					</div>
				}
				@for (p of problems(); track p.place) {
					<div
						class="alert alert-danger small mt-2 mb-0 py-2"
						role="alert"
					>
						{{ p.place }}: {{ p.key | transloco: p.params }}
					</div>
				}
			} @else if (error(); as problem) {
				<div
					class="alert alert-warning mb-0"
					role="alert"
				>
					{{ problem }}
				</div>
			} @else {
				<p class="text-muted mb-0">{{ 'loading' | transloco }}</p>
			}
		</div>
		<div class="modal-footer">
			<button
				type="button"
				class="btn btn-outline"
				(click)="modal.dismiss()"
			>
				{{ 'close' | transloco }}
			</button>
			@if (canAsk()) {
				<button
					type="button"
					class="btn btn-theme"
					id="order_stock_request"
					[disabled]="!asking().length || busy()"
					(click)="send()"
				>
					<i class="ri-truck-line"></i>
					{{ requestLabel() }}
				</button>
			}
		</div>
	`,
	styles: `
		.ord-num {
			text-align: right !important;
			font-variant-numeric: tabular-nums;
		}
		.ord-ask {
			width: 110px;
		}
	`,
	imports: [NumberDirective, TranslocoModule, FormsModule, RouterModule, Select2, Select2OptionDirective],
})
export class OrderStockPopup {
	readonly modal = inject(NgbActiveModal);
	private readonly gateway = inject(OrdersGateway);
	private readonly transfers = inject(TransfersGateway);
	private readonly auth = inject(AuthStore);
	private readonly transloco = inject(TranslocoService);

	readonly stock = signal<AdminCardStock | null>(null);
	readonly error = signal<string | null>(null);
	readonly variantId = signal('');
	/** Pieces asked per location (tenths of a metre for fabric). */
	readonly ask = signal<Record<string, number>>({});
	readonly busy = signal(false);
	readonly problems = signal<{ place: string; key: string; params: Record<string, string> }[]>([]);
	/** Some went and some didn't: what went, said here (§8b: the failed ones stay with their reasons). */
	readonly sentNote = signal('');

	readonly soldBy = computed(() => this.stock()?.soldBy ?? 'piece');
	readonly sku = computed(() => this.stock()?.variants.find((v) => v.variantId === this.variantId())?.sku ?? '');
	/** Asking needs Transfers › Request stock and a location of one's own to ask for (§8). */
	readonly canAsk = computed(() => !!this.stock()?.requestFor && this.auth.permissions().includes('transfer.create'));
	readonly rows = computed<StockPlaceRow[]>(() => {
		const s = this.stock();
		if (!s) return [];
		const t = (key: string, params?: Record<string, unknown>) => this.transloco.translate(key, params);
		const rows = s.locations.map((l) => {
			const row = s.stock.find((r) => r.variantId === this.variantId() && r.locationId === l.id);
			const here = l.id === (s.at ?? s.requestFor);
			const kind = [
				t(l.store ? 'location_store' : 'location_warehouse'),
				...(here && s.at ? [t('ord_stock_this_counter')] : []),
				...((!here || !s.at) && l.shipsOnline ? [t('ord_stock_ships_online')] : []),
				...(l.otherState ? [t('ord_stock_branch_invoice', { state: l.otherState })] : []),
			].join(' · ');
			const free = Math.max(0, row?.free ?? 0);
			return {
				id: l.id,
				name: l.name,
				kind,
				free,
				held: row?.held ?? 0,
				inOrders: row?.inOrders ?? 0,
				here,
				askable: !here && free > 0 && this.canAsk(),
			};
		});
		// Your store first, then where the most is free.
		return rows.sort((a, b) => Number(b.here) - Number(a.here) || b.free - a.free);
	});
	/** The stores asked, each with its quantity. */
	readonly asking = computed(() =>
		this.rows()
			.map((row) => ({ row, quantity: Math.min(row.free, this.ask()[row.id] ?? 0) }))
			.filter(({ row, quantity }) => row.askable && quantity > 0),
	);
	/** "Request 2 from Barasat warehouse", or "Request from 2 stores" (owner, 7 Dec 2026). */
	readonly requestLabel = computed(() => {
		const asking = this.asking();
		const first = asking[0];
		if (asking.length === 1 && first)
			return this.transloco.translate('ord_stock_request_one', {
				qty: this.text(first.quantity),
				place: first.row.name,
			});
		if (asking.length > 1) return this.transloco.translate('ord_stock_request_many', { count: asking.length });
		return this.transloco.translate('tr_request_stock');
	});

	async start(start: StockPopupStart): Promise<void> {
		this.ask.set({ ...(start.ask ?? {}) });
		try {
			const stock = start.stock ?? (await firstValueFrom(this.gateway.cardStock(start.productId, start.at)));
			this.variantId.set(
				stock.variants.find((v) => v.variantId === start.variantId)?.variantId ??
					stock.variants[0]?.variantId ??
					'',
			);
			this.stock.set(stock);
		} catch (error) {
			this.error.set(orderProblem(error, this.transloco));
		}
	}

	pickVariant(id: string): void {
		this.variantId.set(id);
		this.ask.set({});
	}

	text(quantity: number): string {
		return quantityText(quantity, this.soldBy(), (key, params) => this.transloco.translate(key, params));
	}

	/** A box shows metres for fabric; it holds tenths. */
	shown(row: StockPlaceRow): string {
		const value = this.ask()[row.id] ?? 0;
		return this.soldBy() === 'metre' ? String(value / 10) : String(value);
	}

	/** Typing more than the store has free stops at the free number (§8b, the same rule as the grid's boxes). */
	type(row: StockPlaceRow, value: string): void {
		const typed = Number(String(value).replace(/[^\d.]/g, '')) || 0;
		const units = this.soldBy() === 'metre' ? Math.round(typed * 10) : Math.floor(typed);
		this.ask.update((ask) => ({ ...ask, [row.id]: Math.max(0, Math.min(row.free, units)) }));
	}

	step(row: StockPlaceRow, direction: 1 | -1): void {
		const by = this.soldBy() === 'metre' ? 10 : 1;
		this.ask.update((ask) => ({
			...ask,
			[row.id]: Math.max(0, Math.min(row.free, (ask[row.id] ?? 0) + direction * by)),
		}));
	}

	/** One request per store asked, all at once; a refused one stays here with its reason. */
	async send(): Promise<void> {
		const stock = this.stock();
		const asking = this.asking();
		if (!stock?.requestFor || !asking.length || this.busy()) return;
		this.busy.set(true);
		this.problems.set([]);
		this.sentNote.set('');
		try {
			const answers = await this.transfers.requestEach(
				asking.map(({ row, quantity }) => ({
					fromLocationId: row.id,
					toLocationId: stock.requestFor as string,
					lines: [{ variantId: this.variantId(), quantity }],
					neededBy: null,
					forOrderId: null,
					note: '',
				})),
			);
			const sent = answers.filter((a) => a.sent).length;
			const failed = answers.filter((a) => !a.sent);
			// All went: the card says so once this closes (a toast here would close the popup with it).
			if (!failed.length) {
				this.modal.close(sent);
				return;
			}
			this.sentNote.set(
				sent === 0
					? ''
					: sent === 1
						? this.transloco.translate('tr_request_sent_one')
						: this.transloco.translate('tr_requests_sent', { count: sent }),
			);
			// The ones that went are cleared; the refused ones stay asked, with their reasons.
			const left = new Set(failed.map((a) => a.write.fromLocationId));
			this.ask.update((ask) => Object.fromEntries(Object.entries(ask).filter(([id]) => left.has(id))));
			this.problems.set(
				failed.map((a) => ({
					place: stock.locations.find((l) => l.id === a.write.fromLocationId)?.name ?? '',
					...transferProblemKey(a.problem ?? 'cash_failed'),
				})),
			);
		} finally {
			this.busy.set(false);
		}
	}
}
