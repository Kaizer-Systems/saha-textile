import {
	afterNextRender,
	Component,
	computed,
	effect,
	inject,
	Injector,
	viewChild,
	input,
	signal,
	untracked,
} from '@angular/core';
import { RouterLink } from '@angular/router';

import { TranslocoModule } from '@jsverse/transloco';
import { NgbModal, NgbRatingConfig, NgbRating, NgbTooltip } from '@ng-bootstrap/ng-bootstrap';
import { Observable } from 'rxjs';

import { cardOffer } from '@core/catalog/card-offer';
import { roleSrcset } from '@core/media/resolved-image';
import { CartFacade } from '@core/state/cart/cart.facade';
import { CompareStore } from '@core/state/compare/compare.store';
import { WishlistStore } from '@core/state/wishlist/wishlist.store';
import { ICartAddOrUpdate, ICart } from '@data-access/interfaces/cart.interface';
import { IProduct } from '@data-access/interfaces/product.interface';
import { CurrencySymbolPipe } from '@shared/pipes/currency-symbol.pipe';
import { TitleCasePipe } from '@shared/pipes/title-case.pipe';
import { ProductConfigModal } from '@shared/ui/modal/product-config-modal/product-config-modal';

import { Button } from '../../button/button';

/**
 * Rendered card width per breakpoint (2 columns on phones), measured 17 Nov 2026 on Home rows and category grids from
 * 360 to 1920 px: phones 126-185 px (up to 44vw), tablets up to 245 px (43vw; the old 33vw made tablets pick a file too
 * small), computers up to 247 px. With the card sizes' 600 px step, a phone's two-up card takes 600 px, not 700.
 */
const CARD_SIZES = '(max-width: 575px) 44vw, (max-width: 991px) 43vw, 250px';

@Component({
	selector: 'app-product-box-horizontal',
	templateUrl: './product-box-horizontal.html',
	styleUrls: ['./product-box-horizontal.scss'],
	providers: [CurrencySymbolPipe],
	imports: [
		RouterLink,
		Button,
		NgbRating,
		NgbTooltip,
		ProductConfigModal,
		TranslocoModule,
		TitleCasePipe,
		CurrencySymbolPipe,
	],
})
export class ProductBoxHorizontal {
	private readonly wishlist = inject(WishlistStore);
	private readonly compare = inject(CompareStore);
	private cartFacade = inject(CartFacade);
	private readonly modals = inject(NgbModal);
	private readonly injector = inject(Injector);

	// TODO: Skipped for migration because:
	//  This input is used in a control flow expression (e.g. `@if` or `*ngIf`)
	//  and migrating would break narrowing currently.
	readonly product = input<IProduct>();
	readonly imagePriority = input<'high' | 'low' | 'lazy'>('lazy');
	readonly offer = cardOffer;
	readonly class = input<string>();
	readonly close = input<boolean>();

	/** The pipeline's `card` widths, so a phone downloads the 400 px file and a retina desktop the 700. */
	readonly thumbnail = computed(() => {
		const image = this.product()?.product_thumbnail?.image;
		const srcset = roleSrcset(image, 'card');
		return {
			srcset,
			sizes: srcset ? CARD_SIZES : null,
			width: image?.width ?? null,
			height: image?.height ?? null,
		};
	});

	cartItem$: Observable<ICart[]> = this.cartFacade.cartItems$;

	readonly configModal = viewChild<ProductConfigModal>('configModal');
	/** The popups asked for so far: each is drawn, and its code loaded, the first time (see the template). */
	readonly asked = signal({ detail: false, config: false });
	/** A popup asked for before its code had loaded opens as soon as it has. */
	private opening: 'detail' | 'config' | null = null;

	public cartItem: ICart | null;
	public currentDate: number | null;
	public saleStartDate: number | null;

	constructor() {
		const config = inject(NgbRatingConfig);

		config.max = 5;
		config.readonly = true;

		effect(() => {
			const options = this.configModal();
			untracked(() => {
				if (this.opening === 'config' && options) {
					this.opening = null;
					// The popup is found before its product is handed to it: opening it now read no product (NG0950),
					// so a card's first Add did nothing. Open it once it has been drawn with its product.
					afterNextRender(() => options.openModal(), { injector: this.injector });
				}
			});
		});
	}

	/**
	 * Quick view (bundle builder brief G03/G04, HF; owner, 22 Nov 2026): the product page's own gallery and buy box in
	 * a pop-up. Its code loads the first time a shopper asks, so pages of cards stay light.
	 */
	async openDetail(): Promise<void> {
		const product = this.product();
		if (!product?.slug) return;
		const { QuickView, QUICK_VIEW_OPTIONS } = await import('@shared/ui/modal/quick-view/quick-view');
		const ref = this.modals.open(QuickView, QUICK_VIEW_OPTIONS);
		const view = ref.componentInstance as InstanceType<typeof QuickView>;
		view.card.set(product);
		view.slug.set(product.slug);
	}

	/** A product that needs choices: the options popup. */
	openConfig() {
		const popup = this.configModal();
		if (popup) return popup.openModal();
		this.opening = 'config';
		this.asked.update((asked) => ({ ...asked, config: true }));
	}

	ngOnInit() {
		this.cartItem$.subscribe((items) => {
			this.cartItem = items.find((item) => item.product.id == this.product()?.id)!;
		});
	}

	/** Needs a configurator (variation axis / add-on / bundle) rather than a blind one-click add. */
	isConfigurable(product: IProduct | undefined): boolean {
		if (!product) return false;
		return (
			!!(product.attributes?.length && product.variations?.length) ||
			// A listing card carries no variants or add-ons, only that there is something to pick.
			!!product.has_options ||
			!!product.addon_groups?.length ||
			!!product.bundle ||
			// A set with something to choose opens its choices (G02); a fixed set adds straight away.
			!!product.set_card?.choose ||
			// A length cannot be guessed: fabric by the metre always opens the popup (M01).
			product.sold_by === 'metre'
		);
	}

	addToCart(product: IProduct, qty: number) {
		const params: ICartAddOrUpdate = {
			id: this.cartItem ? this.cartItem.id : null,
			product: product,
			product_id: product?.id,
			variation_id: this.cartItem ? this.cartItem?.variation_id : null,
			variation: this.cartItem ? this.cartItem?.variation : null,
			quantity: qty,
			// A fixed set from its card: nothing to choose, so an empty choice — the server takes every piece (G02).
			...(product?.set_card && !product.set_card.choose && !this.cartItem
				? {
						line_config: {
							base_price: product.sale_price,
							delta_total: 0,
							raw: { set_choice: { picks: {}, variants: {}, extras: [], free: {} }, free_items: [] },
						},
					}
				: {}),
		};
		this.cartFacade.addToCart(params);
	}

	/** Filled red heart while saved; the compare icon in the theme colour while chosen. */
	readonly saved = computed(() => this.wishlist.saved().has(String(this.product()?.id)));
	readonly compared = computed(() => this.compare.chosen().has(this.product()?.slug ?? ''));

	toggleWishlist() {
		void this.wishlist.toggle(this.product());
	}

	toggleCompare() {
		this.compare.toggle(this.product());
	}
}
