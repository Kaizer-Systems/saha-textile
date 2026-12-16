import { inject } from '@angular/core';

import { cleanListingParams } from '@saha-textile/core-domain/listing';
import { injectQuery, injectQueryClient, keepPreviousData } from '@tanstack/angular-query-experimental';
import { firstValueFrom } from 'rxjs';

import { ApiHome } from '@core/catalog/from-api';
import { Params } from '@data-access/interfaces/core.interface';
import { IProduct } from '@data-access/interfaces/product.interface';
import { homeProducts, ProductService } from '@data-access/services/product.service';

const RECENT_PURCHASES_REFRESH_MS = 5 * 60 * 1000;

/**
 * The collection page's filter signal as the listing's request. The filters come from the
 * address, so a hand-edited value is dropped here and the shopper still gets a listing.
 */
function toCatalogParams(f?: Params): Params {
	return {
		...cleanListingParams(f ?? {}),
		limit: f?.['paginate'] ?? 25,
		path: f?.['path'] ?? '',
	};
}

/** The home rows: the cache (and the page's data copy) holds the API's lean cards; products are made when read. */
const homeCardsQuery = (productService: ProductService) => ({
	queryKey: ['catalog', 'home', 'cards'],
	queryFn: () => firstValueFrom(productService.homeCards()),
});

/** The home page's product rails. */
export function injectHomeRailsQuery() {
	const productService = inject(ProductService);
	return injectQuery(() => ({ ...homeCardsQuery(productService), select: homeProducts }));
}

/** The home rows' products, in order, each once: the addresses the header menu's product links open. */
export const homeProductSlugs = (home: ApiHome): string[] => [
	...new Set([...home.newArrivals, ...home.bestsellers, ...home.featured, ...home.sale].map((card) => card.slug)),
];

/**
 * The header menu's product addresses. Its own small query, read from the home rows through the shared cache (Home
 * asks the API once): a page carries only the queries it draws in its data copy, so every page but Home now carries
 * this list instead of every home card (about 52 KB on each product and category page, 16 Dec 2026).
 */
export function injectMenuProductSlugsQuery() {
	const productService = inject(ProductService);
	const client = injectQueryClient();
	return injectQuery(() => ({
		queryKey: ['catalog', 'home', 'product-slugs'],
		queryFn: async () => homeProductSlugs(await client.fetchQuery(homeCardsQuery(productService))),
	}));
}

/**
 * Category-listing query: the catalogue API's server-side filtered, paginated slice with
 * disjunctive facets. Keyed on the filter params; keepPreviousData holds the old page
 * visible while the next one loads.
 */
export function injectCatalogQuery(params: () => Params | undefined, enabled: () => boolean = () => true) {
	const productService = inject(ProductService);
	return injectQuery(() => ({
		queryKey: ['catalog', toCatalogParams(params())],
		queryFn: () => firstValueFrom(productService.getCatalog(toCatalogParams(params()))),
		placeholderData: keepPreviousData,
		staleTime: Infinity,
		enabled: enabled(),
	}));
}

/**
 * A single product by slug (replaces GetProductBySlugAction + selectedProduct,
 * and the old ProductResolver). Normalizes related/cross-sell arrays so the
 * detail widgets can derive their related-products query params.
 */
export function injectProductBySlugQuery(slug: () => string | undefined, variant: () => string | null = () => null) {
	const productService = inject(ProductService);
	return injectQuery(() => ({
		queryKey: ['catalog', 'product', slug(), variant() ?? ''],
		queryFn: () => firstValueFrom(productService.getProductPage(slug()!, variant())),
		enabled: !!slug(),
		// Another variant of the same product keeps the page up; a different product starts clean.
		placeholderData: (previous?: IProduct, previousQuery?: { queryKey: readonly unknown[] }) =>
			previousQuery?.queryKey[2] === slug() ? previous : undefined,
		staleTime: Infinity,
	}));
}

/** Real sales for the popup. The browser asks every few minutes, so it notices new orders by itself. */
export function injectRecentPurchasesQuery(enabled: () => boolean) {
	const productService = inject(ProductService);
	return injectQuery(() => ({
		queryKey: ['catalog', 'recent-purchases'],
		queryFn: () => firstValueFrom(productService.recentPurchases()),
		enabled: enabled(),
		refetchInterval: RECENT_PURCHASES_REFRESH_MS,
	}));
}

/** Fixed cache slot the detail widgets read as the shared related-products set. */
export const RELATED_PRODUCTS_KEY = ['products', 'related', 'current'];

/** The product page's saved relation rails, from the catalogue API. */
export function injectProductRelationsQuery(slug: () => string | undefined) {
	const productService = inject(ProductService);
	return injectQuery(() => ({
		queryKey: ['catalog', 'relations', slug()],
		queryFn: () => firstValueFrom(productService.getRelations(slug()!)),
		enabled: !!slug(),
	}));
}

/**
 * Passive reader of the shared related-products slot (enabled: false so it never
 * fetches). Returns whatever the product-detail page mirrored into
 * RELATED_PRODUCTS_KEY. Used by the detail widgets (related/trending/bundle).
 */
export function injectRelatedProductsData() {
	return injectQuery(() => ({
		queryKey: RELATED_PRODUCTS_KEY,
		queryFn: () => Promise.resolve<IProduct[]>([]),
		enabled: false,
		staleTime: Infinity,
	}));
}

/**
 * The product page's Trending list. Public catalogue data under the `catalog` root, so it is
 * read on the server and its links are in the page source.
 */
export function injectProductTrendingQuery(slug: () => string | undefined) {
	const productService = inject(ProductService);
	return injectQuery(() => ({
		queryKey: ['catalog', 'trending', slug()],
		queryFn: () => firstValueFrom(productService.trendingFor(slug() ?? '')),
		enabled: !!slug(),
	}));
}
