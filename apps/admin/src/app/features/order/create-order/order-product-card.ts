import {
	Component,
	computed,
	effect,
	ElementRef,
	HostListener,
	inject,
	input,
	OnDestroy,
	output,
	signal,
} from '@angular/core';
import { RouterModule } from '@angular/router';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { QueryClient } from '@tanstack/angular-query-experimental';
import { firstValueFrom } from 'rxjs';

import { money } from '@core/orders/order-format';
import { ORDERS_KEY, OrdersGateway } from '@core/orders/orders.gateway';
import { AuthStore } from '@core/state/auth.store';
import { TRANSFER_KEYS, TransfersGateway } from '@core/transfers/transfers.gateway';
import { NotificationService } from '@data-access/services/notification.service';
import { RequestPopup } from '@features/transfers/request-popup';
import { quantityText } from '@features/transfers/transfer-format';

import { OrderStockPopup } from './order-stock-popup';

import type { AdminCardStock, AdminProductCard } from '@saha-textile/contracts';

/** Stock as the card says it: "1 left", "4 in stock", "2.5 m in stock" (fabric counts tenths of a metre). */
export function stockWords(
	card: Pick<AdminProductCard, 'stock' | 'soldBy'>,
	translate: (key: string, params?: object) => string,
): string {
	if (card.stock === null) return '';
	if (card.soldBy === 'metre')
		return translate('ord_card_metres', { metres: (card.stock / 10).toLocaleString('en-IN') });
	if (card.stock === 1) return translate('ord_card_one_left');
	return translate('ord_card_in_stock', { count: card.stock });
}

/**
 * Part 7 (locations brief §8, approved 7 Dec 2026): what a card says of its stock. At a counter: "0 here · 36
 * elsewhere", with what is on its way; on an online order: "31 online · ships from Barasat warehouse".
 *
 * Order to Invoice brief, picture 11 (approved 22 Dec 2026): an online card with no free piece at a place that ships
 * online orders, while a shop that doesn't ship holds some, says "None in places that ship"; with none anywhere it
 * keeps the plain words ("0 in stock").
 */
export function placeWords(
	card: Pick<AdminProductCard, 'stock' | 'soldBy' | 'elsewhere' | 'onTheWay' | 'shipsFrom'>,
	atCounter: boolean,
	translate: (key: string, params?: object) => string,
): string {
	const qty = (n: number) => quantityText(n, card.soldBy, translate);
	const stock = card.stock ?? 0;
	if (atCounter)
		return [
			translate('ord_card_here', { qty: qty(stock) }),
			...(card.elsewhere > 0 ? [translate('ord_card_elsewhere', { qty: qty(card.elsewhere) })] : []),
			...(card.onTheWay > 0 ? [translate('ord_card_on_the_way', { qty: qty(card.onTheWay) })] : []),
		].join(' · ');
	if (stock <= 0) return card.elsewhere > 0 ? translate('ord_card_none_ship') : stockWords(card, translate);
	return [
		translate('ord_card_online', { qty: qty(stock) }),
		...(card.shipsFrom ? [translate('ord_card_ships_from', { place: card.shipsFrom })] : []),
	].join(' · ');
}

/** The hover panel opens after this pause, and closes this long after the pointer leaves (the order globe's). */
const OPEN_MS = 110;
const HIDE_MS = 220;
/** A press this long on a touch screen opens the menu, as a right-click does. */
const LONG_PRESS_MS = 550;
/** A finger held still on glass trembles: a press is given up only once it has moved this many pixels (a scroll). */
const PRESS_SLOP_PX = 10;
/** The panel's fixed width (its styles say the same), and the room it needs with its list at full height. */
const TIP_WIDTH = 300;
const TIP_ROOM = 280;
/** The panel lies this far over its card, so the pointer gets across, and keeps this far from the window's edges. */
const TIP_OVER = 4;
const TIP_EDGE = 8;

/** One row of the hover panel. */
interface TipRow {
	id: string;
	name: string;
	free: number;
	shipsOnline: boolean;
}

/**
 * One product on Create order (oc01–oc03), a copy of the theme's product box (`shared/ui/product-box`)
 * for the server's zone-priced cards. A product the business's zone has no price for is greyed, says
 * "Price not set for this zone" in red, and can't be added (owner, 2026-11-20).
 *
 * Part 7 (locations brief §8, approved 7 Dec 2026): at a counter (`at`) the card counts the store's own stock and
 * says "Not here" when only other locations have it; hovering a card that is out or low here opens a panel of the
 * other stores (fixed size, own scroll, links, as the order globe's); right-click, or a long press on a tablet, opens
 * Stock in every location…, Request stock…, Open the item. On an online order it counts the website's stock and the
 * panel lists stock sitting in stores, not counted.
 *
 * Order to Invoice brief, picture 11: on an online order a shop that doesn't ship online orders has a link under its
 * row, "Request it for Barasat warehouse" (the shipping place the server names in `requestFor`), which opens
 * Transfers › Request stock on this item, from that shop, for that place. A tablet or phone has no hover, so the long
 * press and its menu are the way there: the press holds through a finger's small movements.
 */
@Component({
	selector: 'app-order-product-card',
	template: `
		@let item = card();
		<div
			class="product-box"
			[class.opacity-50]="noPrice()"
			[class.pe-none]="noPrice()"
			[attr.aria-disabled]="noPrice()"
		>
			<div class="product-image">
				<img
					[src]="item.imageUrl ?? 'assets/images/product.png'"
					class="img-fluid"
					alt=""
				/>
			</div>
			<div class="product-detail">
				<h6 class="name name-2 h-100">{{ item.title }}</h6>
				<h6
					class="sold weight text-content fw-normal"
					[title]="stock()"
				>
					{{ stock() }}
				</h6>
				<div class="counter-box">
					@if (noPrice()) {
						<h6 class="sold text-danger">{{ 'ord_zone_no_price' | transloco }}</h6>
					} @else {
						<h6 class="sold theme-color">{{ price() }}</h6>
						<div class="addtocart_btn">
							<button
								type="button"
								class="add-button addcart-button btn buy-button"
								[class.disabled]="soldOut() && !soldAlready()"
								[disabled]="soldOut() && !soldAlready()"
								(click)="add.emit(item)"
							>
								@if (soldAlready() && soldOut()) {
									<i class="ri-add-line"></i>
									{{ 'add' | transloco }}
								} @else if (notHere()) {
									<i class="ri-store-2-line"></i>
									{{ 'ord_not_here' | transloco }}
								} @else if (soldOut()) {
									{{ 'out_of_stock' | transloco }}
								} @else if (card().isBundle) {
									<i class="ri-equalizer-line"></i>
									{{ 'ord_set_configure' | transloco }}
								} @else {
									<i class="ri-add-line"></i>
									{{ 'add' | transloco }}
								}
							</button>
						</div>
					}
				</div>
			</div>
		</div>
		@if (tipOpen()) {
			<div
				class="ord-stock-tip"
				role="dialog"
				aria-modal="false"
				[style.left.px]="tipAt().x"
				[style.top.px]="tipAt().y"
				(mouseenter)="keepTip()"
				(mouseleave)="hideTipSoon()"
			>
				<div class="ord-stock-tip-head">
					<b>{{ (atCounter() ? 'ord_tip_other_stores' : 'ord_tip_where') | transloco }}</b>
					<span>{{ tipSub() }}</span>
				</div>
				<ul class="ord-stock-tip-list">
					@if (stockFailed()) {
						<li class="ord-stock-tip-row text-muted">{{ 'ord_tip_failed' | transloco }}</li>
					} @else if (!cardStock()) {
						<li class="ord-stock-tip-row text-muted">{{ 'loading' | transloco }}</li>
					}
					@for (row of tipRows(); track row.id) {
						<li class="ord-stock-tip-row">
							<a
								[routerLink]="['/stock']"
								[queryParams]="{ location: row.id }"
							>
								{{ row.name }}
							</a>
							@if (atCounter()) {
								<span class="text-nowrap">
									@if (row.free > 0) {
										<span class="q">{{ 'ord_tip_free' | transloco: { qty: qty(row.free) } }}</span>
										@if (mayRequest()) {
											·
											<a
												href="javascript:void(0)"
												(click)="askFrom(row.id)"
											>
												{{ 'ord_tip_request' | transloco }}
											</a>
										}
									} @else {
										<span class="q">{{ qty(0) }}</span>
									}
								</span>
							} @else if (row.shipsOnline) {
								<span class="text-nowrap">
									<span class="q">{{ 'ord_tip_free' | transloco: { qty: qty(row.free) } }}</span>
									· {{ 'ord_tip_ships_online' | transloco }}
								</span>
							} @else {
								<span>
									<span class="q">{{ qty(row.free) }}</span>
									<span class="text-muted">
										· {{ (requestPlace() ? 'ord_tip_no_ship' : 'ord_tip_move_first') | transloco }}
									</span>
								</span>
							}
						</li>
						<!-- Picture 11: a shop that doesn't ship online can be asked to send its piece to a place that does. -->
						@if (!atCounter() && !row.shipsOnline) {
							@if (requestPlace(); as place) {
								<li class="ord-stock-tip-row">
									<a
										class="txt-primary"
										href="javascript:void(0)"
										(click)="requestFrom(row.id)"
									>
										<i class="ri-truck-line me-1"></i>
										{{ 'ord_tip_request_for' | transloco: { place } }}
									</a>
								</li>
							}
						}
					}
					<!-- co-hover (19 Dec 2026): when no store has a piece, say so, and what is still to come from suppliers. -->
					@if (noneAnywhere()) {
						<li class="px-3 py-2">
							<b class="d-block">{{ 'ord_tip_none_anywhere' | transloco }}</b>
							@if (onOrder() > 0) {
								<span class="d-block text-muted mt-1">
									{{ 'ord_tip_on_order' | transloco: { qty: qty(onOrder()) } }}
								</span>
							}
							@if (mayOrderMore()) {
								<a
									class="d-inline-block txt-primary text-decoration-underline mt-2"
									[routerLink]="['/purchase-orders/create']"
								>
									{{ 'ord_tip_order_more' | transloco }}
								</a>
							}
						</li>
					}
				</ul>
			</div>
		}
		@if (menuAt(); as at) {
			<div
				class="dropdown-menu show ord-card-menu"
				role="menu"
				[style.left.px]="at.x"
				[style.top.px]="at.y"
				(click)="$event.stopPropagation()"
			>
				@if (!card().isBundle) {
					<a
						class="dropdown-item"
						href="javascript:void(0)"
						role="menuitem"
						(click)="openStock()"
					>
						<i class="ri-map-pin-2-line me-2"></i>
						{{ 'ord_menu_stock_everywhere' | transloco }}
					</a>
					@if (mayRequest()) {
						<a
							class="dropdown-item"
							href="javascript:void(0)"
							role="menuitem"
							(click)="requestHere()"
						>
							<i class="ri-truck-line me-2"></i>
							@if (atCounter()) {
								{{ 'ord_menu_request_for' | transloco: { store: atName() } }}
							} @else {
								{{ 'ord_menu_request' | transloco }}
							}
						</a>
					}
					<div class="dropdown-divider"></div>
				}
				<a
					class="dropdown-item"
					role="menuitem"
					[routerLink]="['/product', 'edit', card().productId]"
					(click)="menuAt.set(null)"
				>
					<i class="ri-external-link-line me-2"></i>
					{{ 'ord_menu_open_item' | transloco }}
				</a>
			</div>
		}
	`,
	styles: `
		:host {
			display: block;
			position: relative;
		}
		/* On a touch screen a long press opens the card's menu: the browser's own press menu and text selection stay out of it. */
		@media (pointer: coarse) {
			:host {
				-webkit-touch-callout: none;
				-webkit-user-select: none;
				user-select: none;
			}
		}
		/*
		 * Part 7 (§8): the price and the button share a row only when both fit; otherwise the button goes on its own row
		 * under the price, so "Out Of Stock" (or anything) never sits on the price. Boxes in a row keep one height.
		 */
		:host,
		.product-box {
			height: 100%;
		}
		.product-box .counter-box {
			display: flex;
			flex-wrap: wrap;
			align-items: center;
			justify-content: space-between;
			gap: 6px;
		}
		.product-box .counter-box .addtocart_btn {
			margin-left: auto;
		}
		.product-box .counter-box .addtocart_btn .add-button {
			position: static;
			white-space: nowrap;
		}
		/*
		 * The order globe's hover panel (Insights), copied for stock: a fixed width, its list scrolling on its own. Placed
		 * in the window, as the card's menu is: the cards' own list scrolls, and would cut it off at its edge.
		 */
		.ord-stock-tip {
			position: fixed;
			z-index: 1060;
			width: 300px;
			display: grid;
			grid-template-rows: auto minmax(0, 1fr);
			overflow: hidden;
			border: 1px solid var(--bs-border-color, #dfe5ea);
			border-radius: 10px;
			background: var(--bs-body-bg, #fff);
			box-shadow: 0 12px 30px -10px rgba(0, 0, 0, 0.3);
			font-size: 13px;
			text-align: left;
		}
		.ord-stock-tip-head {
			display: grid;
			gap: 2px;
			padding: 10px 12px;
			border-bottom: 1px solid var(--bs-border-color, #eef1f4);
		}
		.ord-stock-tip-head span {
			font-size: 12px;
			color: var(--admin-muted, #6b7280);
		}
		.ord-stock-tip-list {
			max-height: 150px;
			margin: 0;
			padding: 4px 0;
			list-style: none;
			overflow-y: auto;
			overscroll-behavior: contain;
		}
		.ord-stock-tip-row {
			display: flex;
			justify-content: space-between;
			align-items: center;
			gap: 8px;
			padding: 7px 12px;
		}
		.ord-stock-tip-row:hover {
			background: color-mix(in srgb, var(--bs-body-color, #222) 5%, transparent);
		}
		.ord-stock-tip-row a {
			color: inherit;
			font-weight: 600;
		}
		.ord-stock-tip-row .q {
			font-variant-numeric: tabular-nums;
			font-weight: 700;
		}
		/* Dark mode: the dark theme's own dropdown colours (body.dark-only), as other admin panels follow it. */
		:host-context(body.dark-only) .ord-stock-tip {
			border-color: #1d3436;
			background: #1c2128;
			color: #c9d1d9;
		}
		:host-context(body.dark-only) .ord-stock-tip-head,
		:host-context(body.dark-only) .ord-stock-tip-head span {
			border-color: #1d3436;
			color: #98a6ad;
		}
		:host-context(body.dark-only) .ord-stock-tip-head b {
			color: #c9d1d9;
		}
		.ord-card-menu {
			position: fixed;
			z-index: 1060;
			min-width: 250px;
		}
	`,
	imports: [TranslocoModule, RouterModule],
})
export class OrderProductCard implements OnDestroy {
	private readonly transloco = inject(TranslocoService);
	private readonly gateway = inject(OrdersGateway);
	private readonly transfers = inject(TransfersGateway);
	private readonly modals = inject(NgbModal);
	private readonly queries = inject(QueryClient);
	private readonly auth = inject(AuthStore);
	private readonly notifier = inject(NotificationService);
	private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);

	readonly card = input.required<AdminProductCard>();
	readonly currency = input('INR');
	/** Part 7 (§8): the counter's store; none on an online order. */
	readonly at = input<string | null>(null);
	readonly atName = input('');
	/** Sold on a paper leaf already: an item with no stock left is still added to its bill. */
	readonly soldAlready = input(false);
	readonly add = output<AdminProductCard>();

	readonly atCounter = computed(() => !!this.at());
	readonly noPrice = computed(() => this.card().price === null);
	/** A product with variants is chosen in the variant popup, where each variant shows its own stock. */
	readonly soldOut = computed(() => !this.card().hasVariants && this.card().stock === 0);
	/** §8: none at this counter, some at another location. */
	readonly notHere = computed(() => this.atCounter() && this.soldOut() && this.card().elsewhere > 0);
	readonly price = computed(() => {
		const amount = this.card().price ?? 0;
		const text = money(amount, this.currency(), this.transloco.getActiveLang() === 'bn' ? 'bn-IN' : 'en-IN');
		return this.card().soldBy === 'metre' ? this.transloco.translate('ord_per_metre', { price: text }) : text;
	});
	readonly stock = computed(() => {
		const t = (key: string, params?: object) => this.transloco.translate(key, params);
		// A set's stock is worked out from its pieces: "4 sets possible" (bundle builder brief E09).
		if (this.card().isBundle) return t('ord_card_sets_possible', { count: this.card().setsPossible ?? 0 });
		if (this.card().hasVariants) return t('ord_card_choose_variant');
		return placeWords(this.card(), this.atCounter(), t);
	});

	/** Asking another location for stock needs Transfers › Request stock. */
	readonly mayRequest = computed(() => this.auth.permissions().includes('transfer.create'));
	readonly step = computed(() => (this.card().soldBy === 'metre' ? 10 : 1));

	/** §8: the panel opens by itself for a card out or low where it is counted (online: also when stores hold some). */
	readonly opensOnHover = computed(() => {
		const card = this.card();
		if (card.isBundle || !card.variantId || card.price === null) return false;
		const outOrLow = card.stock === 0 || card.low;
		return this.atCounter() ? outOrLow : outOrLow || card.elsewhere > 0;
	});
	readonly tipOpen = signal(false);
	/** Where the panel stands in the window. */
	readonly tipAt = signal({ x: 0, y: 0 });
	readonly cardStock = signal<AdminCardStock | null>(null);
	/** co-hover: the stock check failed, so the panel says so instead of loading for ever. */
	readonly stockFailed = signal(false);
	readonly menuAt = signal<{ x: number; y: number } | null>(null);
	private openTimer: ReturnType<typeof setTimeout> | undefined;
	private hideTimer: ReturnType<typeof setTimeout> | undefined;
	private pressTimer: ReturnType<typeof setTimeout> | undefined;
	private pressAt: { x: number; y: number } | null = null;
	private menuOpenedAt = 0;

	readonly tipSub = computed(() => {
		const card = this.card();
		if (!this.atCounter()) return card.title;
		return card.stock === 0
			? this.transloco.translate('ord_tip_none_at', { title: card.title, store: this.atName() })
			: this.transloco.translate('ord_tip_some_at', {
					title: card.title,
					qty: this.qty(card.stock ?? 0),
					store: this.atName(),
				});
	});
	/** At a counter: every other location, most free first; online: where it is, the shipping locations first. */
	readonly tipRows = computed<TipRow[]>(() => {
		const stock = this.cardStock();
		const variantId = this.card().variantId;
		if (!stock || !variantId) return [];
		const rows = stock.locations
			.filter((l) => l.id !== stock.at)
			.map((l) => ({
				id: l.id,
				name: l.name,
				shipsOnline: l.shipsOnline,
				free: Math.max(
					0,
					stock.stock.find((r) => r.variantId === variantId && r.locationId === l.id)?.free ?? 0,
				),
			}));
		if (this.atCounter()) return rows.sort((a, b) => b.free - a.free || a.name.localeCompare(b.name));
		return rows
			.filter((row) => row.free > 0)
			.sort((a, b) => Number(b.shipsOnline) - Number(a.shipsOnline) || b.free - a.free);
	});

	/** co-hover: the stock is read and no other location has a free piece. */
	readonly noneAnywhere = computed(() => !!this.cardStock() && !this.tipRows().some((row) => row.free > 0));
	/** Pieces of this card's variant still to come on purchase orders sent to suppliers. */
	readonly onOrder = computed(
		() => this.cardStock()?.onOrder.find((row) => row.variantId === this.card().variantId)?.quantity ?? 0,
	);
	/**
	 * Picture 11, online: the shipping place a request asks stock for (the server's `requestFor`), by name; null at a
	 * counter, without Transfers › Request stock, or when the reader works at no place that ships online orders.
	 */
	readonly requestPlace = computed(() => {
		const stock = this.cardStock();
		if (this.atCounter() || !this.mayRequest() || !stock?.requestFor) return null;
		return stock.locations.find((l) => l.id === stock.requestFor)?.name ?? null;
	});
	/** A new purchase order needs Purchases › New purchase order. */
	readonly mayOrderMore = computed(() => this.auth.permissions().includes('purchase_order.create'));

	qty(n: number): string {
		return quantityText(n, this.card().soldBy, (key, params) => this.transloco.translate(key, params));
	}

	@HostListener('mouseenter')
	enter(): void {
		clearTimeout(this.hideTimer);
		if (!this.opensOnHover() || this.tipOpen() || this.menuAt()) return;
		clearTimeout(this.openTimer);
		this.openTimer = setTimeout(() => this.showTip(), OPEN_MS);
	}

	@HostListener('mouseleave')
	leave(): void {
		clearTimeout(this.openTimer);
		this.hideTipSoon();
	}

	keepTip(): void {
		clearTimeout(this.hideTimer);
	}

	hideTipSoon(): void {
		clearTimeout(this.hideTimer);
		this.hideTimer = setTimeout(() => this.tipOpen.set(false), HIDE_MS);
	}

	/** Beside the card; its stock is read once and kept. */
	private showTip(): void {
		this.placeTip();
		this.tipOpen.set(true);
		void this.readStock();
	}

	/** Beside the card, on the side with room, and whole in the window also for a card at its foot. */
	private placeTip(): void {
		const box = this.host.nativeElement.getBoundingClientRect();
		const onLeft = box.right + TIP_WIDTH + TIP_EDGE > window.innerWidth;
		const x = onLeft ? box.left - TIP_WIDTH + TIP_OVER : box.right - TIP_OVER;
		const y = Math.min(box.top + 40, window.innerHeight - TIP_ROOM - TIP_EDGE);
		this.tipAt.set({ x: Math.max(TIP_EDGE, x), y: Math.max(TIP_EDGE, y) });
	}

	/** While it is open the panel stays beside its card when the cards' list, or the page, scrolls under the pointer. */
	protected readonly followCard = effect((onCleanup) => {
		if (!this.tipOpen()) return;
		const follow = () => this.placeTip();
		document.addEventListener('scroll', follow, true);
		onCleanup(() => document.removeEventListener('scroll', follow, true));
	});

	private async readStock(): Promise<AdminCardStock | null> {
		if (this.cardStock()) return this.cardStock();
		this.stockFailed.set(false);
		try {
			const stock = await firstValueFrom(this.gateway.cardStock(this.card().productId, this.at()));
			this.cardStock.set(stock);
			return stock;
		} catch {
			this.stockFailed.set(true);
			return null;
		}
	}

	@HostListener('contextmenu', ['$event'])
	menu(event: MouseEvent): void {
		event.preventDefault();
		this.openMenu(event.clientX, event.clientY);
	}

	/** A long press on a touch screen does what a right-click does. */
	@HostListener('pointerdown', ['$event'])
	press(event: PointerEvent): void {
		if (event.pointerType !== 'touch') return;
		clearTimeout(this.pressTimer);
		this.pressAt = { x: event.clientX, y: event.clientY };
		this.pressTimer = setTimeout(() => this.openMenu(event.clientX, event.clientY), LONG_PRESS_MS);
	}

	/** The finger lifted, or the browser took the touch for a scroll: no menu. */
	@HostListener('pointerup')
	@HostListener('pointercancel')
	release(): void {
		clearTimeout(this.pressTimer);
		this.pressAt = null;
	}

	/**
	 * A finger held on glass never stays on one pixel, so a press is given up only once it has really moved (picture
	 * 11: "on a tablet or phone a long press opens the card's menu"). Before, the first tremble ended it.
	 */
	@HostListener('pointermove', ['$event'])
	moved(event: PointerEvent): void {
		const from = this.pressAt;
		if (from && Math.hypot(event.clientX - from.x, event.clientY - from.y) > PRESS_SLOP_PX) this.release();
	}

	private openMenu(x: number, y: number): void {
		clearTimeout(this.openTimer);
		this.tipOpen.set(false);
		// Kept on screen: the menu is about 260 × 140.
		this.menuOpenedAt = Date.now();
		this.menuAt.set({ x: Math.min(x, window.innerWidth - 270), y: Math.min(y, window.innerHeight - 150) });
	}

	@HostListener('document:click', ['$event'])
	@HostListener('document:keydown.escape', ['$event'])
	@HostListener('window:scroll', ['$event'])
	closeMenu(event?: Event): void {
		// The click that ends a long press is not a click away.
		if (event?.type === 'click' && Date.now() - this.menuOpenedAt < 400) return;
		this.menuAt.set(null);
		if (event?.type === 'keydown') this.tipOpen.set(false);
	}

	/** The panel's Request: Stock in every location with one piece (a metre of fabric) asked from that store. */
	askFrom(locationId: string): void {
		void this.openStock({ [locationId]: this.step() });
	}

	/** Stock in every location; the panel's Request comes with one piece asked from that store. */
	async openStock(ask?: Record<string, number>): Promise<void> {
		this.menuAt.set(null);
		this.tipOpen.set(false);
		const popup = this.modals.open(OrderStockPopup, {
			centered: true,
			size: 'xl',
			windowClass: 'theme-modal',
			ariaLabelledBy: 'order_stock_popup_title',
		});
		void (popup.componentInstance as OrderStockPopup).start({
			productId: this.card().productId,
			at: this.at(),
			variantId: this.card().variantId,
			stock: this.cardStock(),
			...(ask ? { ask } : {}),
		});
		const sent = (await popup.result.catch(() => 0)) as number;
		// The toast closes every popup, so it comes once the popup has closed. A popup closed after some requests went
		// and some didn't has said so itself; the card reads again either way.
		if (sent)
			this.notifier.showSuccess(
				sent === 1
					? this.transloco.translate('tr_request_sent_one')
					: this.transloco.translate('tr_requests_sent', { count: sent }),
			);
		await this.refresh();
	}

	/** Picture 11: the panel's "Request it for …" under a shop that doesn't ship online: asked from that shop. */
	requestFrom(locationId: string): void {
		void this.requestHere(locationId);
	}

	/**
	 * Request stock for this store: the Transfers › Request stock popup itself, on this item, for the counter's store
	 * (or, online, a place that ships online orders: the server's `requestFor`). `from` names the shop to ask when the
	 * panel's own link was pressed; without it the popup picks the place with the most free, as before.
	 */
	async requestHere(from?: string): Promise<void> {
		this.menuAt.set(null);
		this.tipOpen.set(false);
		const card = this.card();
		const stock = await this.readStock();
		const sku = stock?.variants.find((v) => v.variantId === card.variantId)?.sku;
		const view = await firstValueFrom(this.transfers.stock({ search: sku ?? card.title, pageSize: 25 })).catch(
			() => null,
		);
		if (!view?.items.length) return;
		const popup = this.modals.open(RequestPopup, {
			centered: true,
			size: 'lg',
			windowClass: 'theme-modal',
			ariaLabelledBy: 'tr_request_title',
		});
		const request = popup.componentInstance as RequestPopup;
		request.start({ view, item: view.items.find((i) => i.variantId === card.variantId) ?? null });
		const to = stock?.requestFor;
		if (to && view.reach.includes(to)) request.to.set(to);
		if (from && from !== request.to() && view.locations.some((l) => l.id === from)) request.from.set(from);
		if (await popup.result.catch(() => null)) await this.refresh();
	}

	/** After a request: the cards say what is on its way, the panel reads again. */
	private async refresh(): Promise<void> {
		this.cardStock.set(null);
		await Promise.all([
			this.queries.invalidateQueries({ queryKey: [...ORDERS_KEY, 'cards'] }),
			this.queries.invalidateQueries({ queryKey: ['counter', 'cards'] }),
			this.queries.invalidateQueries({ queryKey: TRANSFER_KEYS.all }),
		]);
	}

	ngOnDestroy(): void {
		clearTimeout(this.openTimer);
		clearTimeout(this.hideTimer);
		clearTimeout(this.pressTimer);
	}
}
