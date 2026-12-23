import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import type { CatalogCard, CatalogSearchTrending } from '@saha-textile/contracts';
import {
	TRENDING_MIN_PRODUCTS,
	normalizeSearchQuery,
	rankTrending,
	trendingRange,
	type ProductRepository,
	type SearchAnalyticsRepository,
} from '@saha-textile/core-domain';

import { TRENDING_TOPIC } from '../common/change-topics';
import { ChangeSignals, type SignalledCache, SignalledValue } from '../infra/cluster/change-signals';
import { PRODUCT_REPOSITORY, SEARCH_ANALYTICS_REPOSITORY } from '../infra/tokens';
import { catalogLocale } from './catalog-locale';
import { CatalogPublicService } from './catalog-public.service';

export { TRENDING_TOPIC } from '../common/change-topics';
/** Trending changes slowly, and every shopper opening the box would otherwise rank it again: the longest a list is kept. */
export const TRENDING_MAX_AGE_MS = 5 * 60 * 1000;
/** Enough candidates that sold-out or hidden products can drop out and still fill the list. */
const CANDIDATES = 24;
const MAX_ITEMS = 12;
/** Product pages each keep their own list; past this many the oldest entries make room. */
const PRODUCT_CACHE_LIMIT = 500;

/** One generation of ranked lists: per language, and per language and product page. */
interface TrendingLists {
	readonly byLocale: Map<string, CatalogSearchTrending>;
	readonly byProduct: Map<string, CatalogSearchTrending>;
}

/**
 * Search counts and Trending. Recording never fails a shopper's request: a lost count is
 * acceptable, a broken search box is not.
 *
 * The ranked lists are kept per copy in one generation that starts empty again once it is
 * `TRENDING_MAX_AGE_MS` old, or when any copy raises the change record `trending-searches`.
 */
@Injectable()
export class SearchInsightsService {
	private readonly logger = new Logger(SearchInsightsService.name);
	private readonly lists: SignalledCache<TrendingLists>;

	constructor(
		@Inject(SEARCH_ANALYTICS_REPOSITORY) private readonly analytics: SearchAnalyticsRepository,
		@Inject(PRODUCT_REPOSITORY) private readonly products: ProductRepository,
		private readonly catalog: CatalogPublicService,
		@Optional() @Inject(ChangeSignals) signals: ChangeSignals | null = null,
	) {
		const fresh = async (): Promise<TrendingLists> => ({ byLocale: new Map(), byProduct: new Map() });
		this.lists = signals
			? signals.cache(TRENDING_TOPIC, fresh, { maxAgeMs: TRENDING_MAX_AGE_MS })
			: new SignalledValue(fresh, TRENDING_MAX_AGE_MS);
	}

	/** Counts a committed search. Empty words are not a search. */
	async recordSearch(q: string, resultCount: number, now = new Date()): Promise<void> {
		const normalizedQuery = normalizeSearchQuery(q);
		if (!normalizedQuery) return;
		try {
			await this.analytics.recordQuery({ normalizedQuery, locale: catalogLocale(), resultCount, at: now });
		} catch (error) {
			this.logger.warn(`search count not saved: ${(error as Error).message}`);
		}
	}

	/** Counts a result click on a product that is on sale; anything else is ignored. */
	async recordClick(q: string, productId: string, now = new Date()): Promise<void> {
		const normalizedQuery = normalizeSearchQuery(q);
		if (!normalizedQuery) return;
		const product = await this.products.findById(productId, 'public');
		if (!product) return;
		try {
			await this.analytics.recordResultClick({ normalizedQuery, locale: catalogLocale(), productId, at: now });
		} catch (error) {
			this.logger.warn(`search click not saved: ${(error as Error).message}`);
		}
	}

	/** The most opened products from search, or bestsellers as Popular until enough exist. */
	async trending(limit: number, now = new Date()): Promise<CatalogSearchTrending> {
		const locale = catalogLocale();
		const { byLocale } = await this.lists.get();
		const full = byLocale.get(locale) ?? (await this.rank(locale, now, byLocale));
		return { kind: full.kind, items: full.items.slice(0, limit) };
	}

	/**
	 * "Trending" beside one product: products opened from search lately that share one of its
	 * categories, then that category's bestsellers, then its newest pieces, so every product page
	 * has a full list. Never the product itself, and only products on sale.
	 */
	async trendingFor(slug: string, limit: number, now = new Date()): Promise<CatalogSearchTrending> {
		const key = `${catalogLocale()}:${slug}`;
		const { byProduct } = await this.lists.get();
		const hit = byProduct.get(key);
		if (hit) return { ...hit, items: hit.items.slice(0, limit) };
		const product = await this.products.findBySlug(slug, 'public');
		if (!product) return { kind: 'popular', items: [] };
		const categories = new Set(product.categoryIds);
		const ranked = rankTrending(await this.analytics.listProductClicks(trendingRange(now)), now)
			.map((row) => row.productId)
			.filter((id) => id !== product.id)
			.slice(0, CANDIDATES);
		const clicked = (await Promise.all(ranked.map((id) => this.products.findById(id, 'public'))))
			.filter((row) => row !== null && row.categoryIds.some((id) => categories.has(id)))
			.map((row) => row!.id);
		const ids = [...clicked];
		const kind: CatalogSearchTrending['kind'] = clicked.length >= TRENDING_MIN_PRODUCTS ? 'trending' : 'popular';
		for (const insight of ['bestseller', undefined] as const) {
			if (ids.length >= MAX_ITEMS) break;
			const page = await this.products.list({
				audience: 'public',
				page: 1,
				pageSize: MAX_ITEMS + 1,
				categoryIds: [...categories],
				...(insight ? { insight } : {}),
			});
			for (const row of page.items) if (row.id !== product.id && !ids.includes(row.id)) ids.push(row.id);
		}
		const items = (await this.catalog.cardsForIds(ids.slice(0, MAX_ITEMS * 2))).filter(buyable).slice(0, MAX_ITEMS);
		const value: CatalogSearchTrending = { kind, items };
		// A Map keeps insertion order, so its first key is the oldest entry.
		if (byProduct.size >= PRODUCT_CACHE_LIMIT) byProduct.delete(byProduct.keys().next().value as string);
		byProduct.set(key, value);
		return { kind, items: items.slice(0, limit) };
	}

	private async rank(
		locale: string,
		now: Date,
		into: Map<string, CatalogSearchTrending>,
	): Promise<CatalogSearchTrending> {
		const ranked = rankTrending(await this.analytics.listProductClicks(trendingRange(now)), now);
		const cards = (await this.catalog.cardsForIds(ranked.slice(0, CANDIDATES).map((row) => row.productId)))
			.filter(buyable)
			.slice(0, MAX_ITEMS);
		const value: CatalogSearchTrending =
			cards.length >= TRENDING_MIN_PRODUCTS
				? { kind: 'trending', items: cards }
				: {
						kind: 'popular',
						items: (await this.catalog.home()).bestsellers.filter(buyable).slice(0, MAX_ITEMS),
					};
		into.set(locale, value);
		return value;
	}
}

const buyable = (card: CatalogCard) => card.inStock || card.madeToOrder;
