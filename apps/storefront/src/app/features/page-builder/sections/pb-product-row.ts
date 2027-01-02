import { Component, computed, input } from '@angular/core';

import { cardToProduct } from '@core/catalog/from-api';
import { injectHomeRailsQuery } from '@data-access/queries/product.queries';
import { Product } from '@features/themes/widgets/product/product';
import { productSlider6ItemMarginNav } from '@shared/data/owl-carousel';
import { Title } from '@shared/ui/title/title';

import { type ResolvedPageSectionView, sectionContainer } from '../page-builder.types';

/** The rows every page shares, by the home rail that holds them. */
const HOME_RAILS = {
	new_arrivals: 'newArrivals',
	bestsellers: 'bestsellers',
	featured: 'featured',
	on_sale: 'sale',
} as const;

/**
 * A product row, in the home rows' own markup. New arrivals, Bestsellers, Featured and On sale are today's home rows
 * and read their data; a row by category, by tag or of picked products comes with its cards in the page's layout, so
 * all of a page's rows arrive in one answer. A row with nothing in it is not drawn (FX-12); Bestsellers stay hidden
 * until there are orders.
 */
@Component({
	selector: 'app-pb-product-row',
	imports: [Product, Title],
	template: `
		@if (loading() || products().length) {
			<div class="product-section product-section-3">
				<div [class]="container()">
					<app-title
						[title]="section().title ?? ''"
						[style]="'simple'"
					/>
					<app-theme-product
						[supplied]="products()"
						[loading]="loading()"
						[fold]="early() ? 'first' : 'below'"
						[style]="'horizontal'"
						[slider]="true"
						[sliderOption]="slider"
						[productStyle]="'product-solid'"
						[boxClass]="'product-box-bg'"
					/>
				</div>
			</div>
		}
	`,
})
export class PbProductRow {
	readonly section = input.required<ResolvedPageSectionView>();
	/** The page's first section: its first card is then the early picture (FX-13). */
	readonly early = input(false);
	private readonly rails = injectHomeRailsQuery();
	readonly slider = productSlider6ItemMarginNav;
	readonly container = computed(() => sectionContainer(this.section()));
	private readonly rail = computed(() => {
		const { source } = this.section();
		return source && source in HOME_RAILS ? HOME_RAILS[source as keyof typeof HOME_RAILS] : null;
	});
	readonly loading = computed(() => this.rail() !== null && this.rails.isPending());
	readonly products = computed(() => {
		const { cards, leaveOutSoldOut, products } = this.section();
		const rail = this.rail();
		const list = rail ? (this.rails.data()?.[rail] ?? []) : (products ?? []).map(cardToProduct);
		// The home rows are shared by every page, so what is sold out is left out here; the row may then be shorter.
		const drawn = leaveOutSoldOut ? list.filter((product) => product.stock_status !== 'out_of_stock') : list;
		return drawn.slice(0, cards ?? 8);
	});
}
