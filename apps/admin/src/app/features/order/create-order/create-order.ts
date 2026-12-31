import { AsyncPipe } from '@angular/common';
import { Component, computed, inject, signal } from '@angular/core';
import { toObservable } from '@angular/core/rxjs-interop';
import { FormControl, FormsModule, ReactiveFormsModule } from '@angular/forms';
import { ActivatedRoute, Router, RouterModule } from '@angular/router';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { CarouselModule, OwlOptions } from 'ngx-owl-carousel-o';
import { firstValueFrom, Observable } from 'rxjs';
import { debounceTime, distinctUntilChanged } from 'rxjs/operators';

import { type DraftBuyer, OrderDraftStore } from '@core/orders/order-draft.store';
import { money } from '@core/orders/order-format';
import { orderProblem } from '@core/orders/order-refusal';
import {
	injectAdminCardsQuery,
	injectAdminCartPlacesQuery,
	injectAdminCartQuery,
	OrdersGateway,
} from '@core/orders/orders.gateway';
import { apiIssues } from '@core/purchasing/purchasing-format';
import { LoaderStore } from '@core/state/loader.store';
import { ICategory, ICategoryModel } from '@data-access/interfaces/category.interface';
import { injectCategoriesQuery } from '@data-access/queries/category.queries';
import { NotificationService } from '@data-access/services/notification.service';
import { Loader } from '@layout/loader/loader';
import { HasPermissionDirective } from '@shared/directives/has-permission.directive';
import { NumberDirective } from '@shared/directives/numbers-only.directive';
import { AdvancedDropdown } from '@shared/ui/advanced-dropdown/advanced-dropdown';
import { Button } from '@shared/ui/button/button';
import { NoData } from '@shared/ui/no-data/no-data';
import { Pagination } from '@shared/ui/pagination/pagination';
import { ReadFailed } from '@shared/ui/read-failed/read-failed';
import { ProductBoxSkeleton } from '@shared/ui/skeleton/product-box-skeleton/product-box-skeleton';

import { cartKidRows, CartKidRow } from './cart-kids';
import { CounterDesk } from './counter-desk';
import { CounterPaper } from './counter-paper';
import { CounterSale } from './counter-sale';
import { CounterSoldBy } from './counter-sold-by';
import { OrderBuyerCard } from './order-buyer-card';
import { OrderProductCard } from './order-product-card';
import { OrderSetPopup } from './order-set-popup';
import { OrderVariantPopup } from './order-variant-popup';

import type { AdminCartLine, AdminProductCard, AdminVariantChoice, BundleChoice, Order } from '@saha-textile/contracts';

const PAGE_SIZE = 24;

/** A cart line as the screen shows it: the draft line and the server's price for it. */
export interface CartRow {
	key: string;
	quantity: number;
	soldBy: 'piece' | 'metre';
	priced: AdminCartLine | null;
}

/** A cart row as the cart lists it, online or at the counter. */
export interface ShownRow {
	key: string;
	priced: AdminCartLine | null;
	amount: string;
	quantity: string;
	/** Found by scanning its SKU (counter only). */
	scanned: boolean;
	problem: string | null;
	/** Picture 11: the place the line would go from if the order were placed now (online only); null: not known. */
	goesFrom: string | null;
}

/**
 * Admin › Orders › Create order (brief oc01–oc03): the ported theme screen made real. Who the order is
 * for and its currency sit on top; the categories, search and product cards come from the server,
 * priced for that buyer (a business by its zone); the cart is priced by the server exactly as the
 * shop prices it, and is kept for this tab while staff go to checkout and back.
 *
 * Sold at the counter (Order to Invoice brief, picture 12 as redrawn on 22 Dec): the same screen with what the counter
 * needs in it (`CounterDesk`): the buyer card in counter mode, "Scan or search an item" (Enter adds a scanned SKU),
 * the cards counting the store's own stock ("2 here · 4 elsewhere", "Not here"), and the cart priced at the store with
 * Taxable, CGST + SGST and Total, ending in "Take payment", which takes the money and issues the tax invoice at once.
 * Above the buyer card sits "Sold by" (Salesman and commission brief, a1, a2, f2): required on every counter sale.
 */
@Component({
	selector: 'app-create-order',
	templateUrl: './create-order.html',
	styleUrls: ['./create-order.scss'],
	providers: [CounterDesk],
	imports: [
		Loader,
		CarouselModule,
		ReactiveFormsModule,
		FormsModule,
		AdvancedDropdown,
		ProductBoxSkeleton,
		Pagination,
		NoData,
		Button,
		HasPermissionDirective,
		RouterModule,
		TranslocoModule,
		AsyncPipe,
		OrderBuyerCard,
		OrderProductCard,
		CounterSale,
		CounterSoldBy,
		CounterPaper,
		NumberDirective,
		ReadFailed,
	],
})
export class CreateOrder {
	readonly draft = inject(OrderDraftStore);
	readonly loader = inject(LoaderStore);
	private readonly modals = inject(NgbModal);
	private readonly transloco = inject(TranslocoService);
	private readonly route = inject(ActivatedRoute);
	private readonly router = inject(Router);
	private readonly gateway = inject(OrdersGateway);
	private readonly notifier = inject(NotificationService);
	/** True while the cart is being added to an open order. */
	readonly addingBusy = signal(false);
	/** Counter mode (accounts brief P1, picture 12): what the counter puts in this screen while it is on. */
	readonly desk = inject(CounterDesk);

	private readonly categoriesQuery = injectCategoriesQuery(() => ({ type: 'product', status: 1 }));
	category$: Observable<ICategoryModel | undefined> = toObservable(this.categoriesQuery.data);

	readonly search = signal('');
	readonly categoryId = signal<string | null>(null);
	readonly page = signal(1);
	readonly pageSize = PAGE_SIZE;
	readonly skeletonItems = Array.from({ length: 8 }, (_, index) => index);

	/** Part 7 (locations brief §8): at the counter the cards count the store's own stock, in rupees, at shop prices. */
	readonly cards = injectAdminCardsQuery(() => ({
		page: this.page(),
		pageSize: PAGE_SIZE,
		currency: this.desk.on() ? 'INR' : this.draft.currency(),
		...(this.search() ? { q: this.search() } : {}),
		...(this.categoryId() ? { categoryId: this.categoryId() as string } : {}),
		...(this.desk.on() ? this.counterStock() : this.businessPrices()),
	}));
	readonly cart = injectAdminCartQuery(() => this.draft.cartWrite());
	/** Why the cart has no price, when the API said so. */
	readonly unpriced = computed(() => {
		const error = this.cart.error();
		return apiIssues(error).length ? orderProblem(error, this.transloco) : null;
	});
	/**
	 * Order to Invoice brief, picture 11: where each line would go from if the order were placed now, by Settings ›
	 * Order routing (never asked at the counter, which sells from its own shop). Shown only while it answers the cart
	 * as it is now; a cart being priced again, or a failed read, shows no places.
	 */
	readonly places = injectAdminCartPlacesQuery(() => (this.desk.on() ? null : this.draft.cartWrite()));
	private readonly placesNow = computed(() => {
		const places = this.places.data();
		const sent = this.draft.lines();
		return !this.desk.on() && places && !this.places.isPlaceholderData() && places.lines.length === sent.length
			? places
			: null;
	});
	/** "Goes from two places": two parcels and two tax invoices, said before checkout. */
	readonly goesFromTwo = computed(() => this.placesNow()?.places.length === 2);

	/** The server answers line for line, in the order the lines were sent. */
	readonly rows = computed<CartRow[]>(() => {
		const priced = this.cart.data()?.lines ?? [];
		const sent = this.draft.lines();
		return sent.map((line, index) => ({
			key: line.key,
			quantity: line.quantity,
			soldBy: line.soldBy,
			// Same length: the server answered every line, so each index has its row.
			priced: priced.length === sent.length ? (priced[index] as AdminCartLine) : null,
		}));
	});
	readonly subtotal = computed(() => {
		if (!this.draft.count()) return this.money(0);
		const view = this.cart.data();
		return view ? this.money(view.subtotal) : '—';
	});
	/** The cart's rows: the counter's bill while counter mode is on, else the order's draft. */
	readonly shownRows = computed<ShownRow[]>(() =>
		this.desk.on()
			? this.desk.rows().map(({ line, priced }) => ({
					key: line.key,
					priced,
					amount: priced ? this.rupees(priced.lineTotalINR) : '—',
					quantity: this.desk.quantityWords(line),
					scanned: line.scanned,
					problem: this.desk.stops(priced?.problem),
					goesFrom: null,
				}))
			: this.rows().map((row, index) => ({
					key: row.key,
					priced: row.priced,
					amount: row.priced ? this.money(row.priced.lineTotal) : '—',
					quantity: this.quantityWords(row),
					scanned: false,
					problem: row.priced?.problem ?? null,
					// The server answers line for line, in the order sent, as the cart does.
					goesFrom: this.placesNow()?.lines[index]?.locationName ?? null,
				})),
	);
	/** Checkout needs a buyer and every line sellable. */
	readonly canCheckout = computed(
		() =>
			!!this.draft.buyer() &&
			this.draft.count() > 0 &&
			!this.cart.isFetching() &&
			this.rows().every((row) => row.priced && !this.blocked(row.priced)),
	);

	activeCategory: ICategory | null = null;
	selectedCategory: number[] = [];
	readonly term = new FormControl('');

	readonly customOptions: OwlOptions = {
		loop: true,
		margin: 15,
		dots: false,
		navSpeed: 700,
		responsive: { 0: { items: 1 }, 400: { items: 2 }, 740: { items: 3 }, 940: { items: 5 } },
		nav: true,
	};

	constructor() {
		this.term.valueChanges.pipe(debounceTime(400), distinctUntilChanged()).subscribe((value) => {
			this.search.set((value ?? '').trim());
			this.page.set(1);
		});
		const params = this.route.snapshot?.queryParamMap;
		const addTo = params?.get('addTo');
		if (addTo && this.draft.addingTo()?.orderId !== addTo) void this.startAddingTo(addTo);
		const paperBook = params?.get('paperBook');
		if (paperBook) this.desk.openLeaf(paperBook, params?.get('leaf') ?? '');
		const heldFrom = params?.get('heldFrom');
		if (heldFrom && this.draft.heldFrom()?.orderId !== heldFrom) void this.startUsingHeld(heldFrom);
	}

	/** oo02 "Add pieces": the open order's buyer (found by the picker's own search), in ₹, an empty cart. */
	async startAddingTo(orderId: string): Promise<void> {
		try {
			const { order } = await firstValueFrom(this.gateway.detail(orderId));
			if (order.status !== 'open') return;
			const buyer = await this.buyerOf(order);
			if (!buyer) return;
			this.draft.startAddingTo(
				{
					orderId,
					orderNumber: order.orderNumber,
					buyerName: (order.buyer as NonNullable<Order['buyer']>).name,
				},
				buyer,
			);
		} catch (error) {
			this.notifier.showError(orderProblem(error, this.transloco));
		}
	}

	/**
	 * Order to Invoice brief, picture 4 ("Use it for another item"): a new order for the buyer whose money is still held
	 * on that order, in ₹, an empty cart; checkout uses the held money first.
	 *
	 * OA-08: when it can't start (nothing is held there any more, or the money is a guest's, who has no account to
	 * make another order under), the page says why. It used to stay as it was with no word, on whatever cart was
	 * open before, which read as if the held money were in use.
	 */
	async startUsingHeld(orderId: string): Promise<void> {
		try {
			const { order } = await firstValueFrom(this.gateway.detail(orderId));
			const left = order.moneyLeft;
			if (!left || left.settledAt || left.amountINR <= 0) {
				this.notifier.showWarning(
					this.transloco.translate('ord_held_start_none', { number: order.orderNumber }),
				);
				return;
			}
			const buyer = await this.buyerOf(order);
			if (!buyer) {
				this.notifier.showWarning(
					this.transloco.translate('ord_held_start_guest', { number: order.orderNumber }),
				);
				return;
			}
			this.draft.startUsingHeld({ orderId, orderNumber: order.orderNumber }, buyer);
		} catch (error) {
			this.notifier.showError(orderProblem(error, this.transloco));
		}
	}

	/** An order's buyer as the picker finds them (by GSTIN or name, email or name); none when not found. */
	private async buyerOf(order: Order): Promise<DraftBuyer | null> {
		const buyer = order.buyer;
		if (!buyer) return null;
		if (buyer.kind === 'business' && buyer.businessId) {
			const found = await firstValueFrom(this.gateway.searchBusinesses(buyer.gstin ?? buyer.name));
			const business = found.find((row) => row.id === buyer.businessId);
			return business ? { kind: 'business', business } : null;
		}
		const found = await firstValueFrom(this.gateway.searchCustomers(buyer.email ?? buyer.name));
		const customer = found.find((row) => row.id === buyer.customerId);
		return customer ? { kind: 'person', customer } : null;
	}

	private counterStock(): { at?: string } {
		const store = this.desk.store();
		return store ? { at: store.locationId } : {};
	}

	private businessPrices(): { businessId?: string } {
		const businessId = this.draft.businessId();
		return businessId ? { businessId } : {};
	}

	/** Enter in "Scan or search an item" at the counter: a SKU joins the bill and the box clears; else it searches. */
	async scanTerm(event: Event): Promise<void> {
		if (!this.desk.on()) return;
		event.preventDefault();
		if (await this.desk.scan(this.term.value ?? '')) this.term.setValue('');
	}

	/** A card's Add: onto the counter's bill, or the order's draft. */
	addCard(card: AdminProductCard): Promise<void> {
		return this.desk.on() ? this.desk.add(card) : this.add(card);
	}

	/** − and + on a cart row. */
	step(key: string, direction: 1 | -1): void {
		if (this.desk.on()) this.desk.change(key, direction);
		else this.draft.change(key, direction);
	}

	stopAdding(): void {
		this.draft.clear();
	}

	/** Adds the cart's lines to the open order; they are held from now on. */
	async addToOrder(): Promise<void> {
		const adding = this.draft.addingTo();
		const write = this.draft.cartWrite();
		if (!adding || !write || !this.canCheckout()) return;
		this.addingBusy.set(true);
		try {
			const { order } = await firstValueFrom(this.gateway.detail(adding.orderId));
			await firstValueFrom(
				this.gateway.addOpenLines(adding.orderId, { lines: write.lines, revision: order.revision }),
			);
			this.draft.clear();
			this.notifier.showSuccess(this.transloco.translate('ord_pieces_added'));
			await this.router.navigate(['/order/details', adding.orderId]);
		} catch (error) {
			this.notifier.showError(orderProblem(error, this.transloco));
		} finally {
			this.addingBusy.set(false);
		}
	}

	/** A set's pieces, their free items and extras, or a product's free items, beneath its cart line (E09). */
	kids(line: AdminCartLine): CartKidRow[] {
		return cartKidRows(line.children);
	}

	/** A child's own price is kept in rupees whatever the order's currency. */
	rupees(amount: number): string {
		return money(amount, 'INR', this.transloco.getActiveLang() === 'bn' ? 'bn-IN' : 'en-IN');
	}

	money(amount: number): string {
		return money(amount, this.draft.currency(), this.transloco.getActiveLang() === 'bn' ? 'bn-IN' : 'en-IN');
	}

	quantityWords(row: CartRow): string {
		return row.soldBy === 'metre'
			? this.transloco.translate('ord_metres', { metres: (row.quantity / 10).toLocaleString('en-IN') })
			: String(row.quantity);
	}

	blocked(line: AdminCartLine): boolean {
		return line.problem === 'unavailable' || line.problem === 'out_of_stock' || line.problem === 'noZonePrice';
	}

	selectCategory(category: ICategory): void {
		this.activeCategory = this.activeCategory?.id !== category?.id ? category : null;
		this.selectedCategory = [];
		this.categoryId.set(this.activeCategory ? String(this.activeCategory.id) : null);
		this.page.set(1);
	}

	/** Category ids are words such as `cat_2051`. */
	selectCategoryItem(ids: string[]): void {
		this.activeCategory = null;
		this.categoryId.set(ids.length ? String(ids[0]) : null);
		this.page.set(1);
	}

	setPaginate(page: number): void {
		this.page.set(page);
	}

	/** Add from a card: a product with variants opens the variant picker first. */
	async add(card: AdminProductCard): Promise<void> {
		// A set opens Configure: its levels, sizes and extras, as a shopper would choose them (E09).
		if (card.isBundle) {
			const popup = this.modals.open(OrderSetPopup, {
				centered: true,
				size: 'lg',
				windowClass: 'theme-modal',
				ariaLabelledBy: 'order_set_popup_title',
			});
			void (popup.componentInstance as OrderSetPopup).start(card.productId, card.title);
			const bundle = (await popup.result.catch(() => null)) as BundleChoice | null;
			if (bundle)
				this.draft.add({ productId: card.productId, variationId: null, quantity: 1, soldBy: 'piece', bundle });
			return;
		}
		const step = card.soldBy === 'metre' ? (card.shortestCutTenths ?? 10) : 1;
		if (!card.hasVariants) {
			this.draft.add({ productId: card.productId, variationId: null, quantity: step, soldBy: card.soldBy });
			return;
		}
		const popup = this.modals.open(OrderVariantPopup, {
			centered: true,
			size: 'lg',
			windowClass: 'theme-modal',
			ariaLabelledBy: 'order_variant_popup_title',
		});
		await (popup.componentInstance as OrderVariantPopup).start(
			card,
			this.draft.currency(),
			this.draft.businessId(),
		);
		const chosen = (await popup.result.catch(() => null)) as AdminVariantChoice | null;
		if (chosen) {
			this.draft.add({
				productId: card.productId,
				variationId: chosen.variationId,
				quantity: step,
				soldBy: card.soldBy,
			});
		}
	}

	change(row: CartRow, direction: 1 | -1): void {
		this.draft.change(row.key, direction);
	}
}
