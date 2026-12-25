import { Inject, Injectable, Optional } from '@nestjs/common';
import type {
	Product,
	ShopEvent,
	ShopEventCategoryProducts,
	ShopEventTagProducts,
	ShopEventItemRow,
	ShopEventPriceRow,
	ShopEventProblem,
} from '@saha-textile/contracts';
import {
	type CategoryPlacementRepository,
	type CategoryRepository,
	type ProductFilter,
	type ProductBundleRepository,
	type ProductRepository,
	type ProductTagRepository,
	type ProductVariantRepository,
	type SaleCandidate,
	type ShopEventRepository,
	resolveSaleRule,
	salePriceINR,
	saleWarning,
	quoteBundle,
	sellingPriceINR,
	windowsOverlap,
} from '@saha-textile/core-domain';

import type { BundleReader } from '../catalog/bundles/bundle-reader';
import { ProductBuilderService } from '../catalog/product-builder.service';
import {
	BUNDLE_READER,
	CATEGORY_PLACEMENT_REPOSITORY,
	CATEGORY_REPOSITORY,
	PRODUCT_BUNDLE_REPOSITORY,
	PRODUCT_REPOSITORY,
	PRODUCT_TAG_REPOSITORY,
	PRODUCT_VARIANT_REPOSITORY,
	SHOP_EVENT_REPOSITORY,
} from '../infra/tokens';
import { descendants, saleGroupsOf } from './sale-price-book';

const PAGE = 500;
const title = (product: Product) => product.title['en'] || product.sku;

/** One product an event touches, and the category or the tag it came through (both null when picked alone). */
interface Target {
	product: Product;
	categoryId: string | null;
	tagId: string | null;
	held: boolean;
}

/**
 * One row of a sale's Review: the final price, and the rule that gives it. Where a category and a tag both reach the
 * product it names the one whose price is the lower. `forSku` is empty for a set, whose rule is never by SKU.
 */
function priceRow(
	product: Product,
	sku: string,
	normalINR: number,
	forSku: string,
	candidates: readonly SaleCandidate[],
): ShopEventPriceRow {
	const saleINR = candidates.length ? salePriceINR(candidates, normalINR, forSku) : null;
	const winner =
		candidates.find((candidate) => salePriceINR([candidate], normalINR, forSku) === saleINR) ?? candidates[0];
	return {
		productId: product.id,
		productTitle: title(product),
		sku,
		soldBy: product.soldBy,
		normalINR,
		saleINR,
		source: winner?.source ?? 'held',
		categoryId: winner?.categoryId ?? null,
		tagId: winner?.tagId ?? null,
		warning: saleWarning(normalINR, saleINR),
		refused: candidates.length > 0 && saleINR === null,
	};
}

/**
 * What an event touches in the catalogue: its products, their readiness, and their sale prices.
 * Reads only. The admin screens, Publish and the clock all go through here, so what Review
 * shows is exactly what runs.
 */
@Injectable()
export class EventCatalog {
	constructor(
		@Inject(PRODUCT_REPOSITORY) private readonly products: ProductRepository,
		@Inject(PRODUCT_VARIANT_REPOSITORY) private readonly variants: ProductVariantRepository,
		@Inject(CATEGORY_REPOSITORY) private readonly categories: CategoryRepository,
		@Inject(CATEGORY_PLACEMENT_REPOSITORY) private readonly placements: CategoryPlacementRepository,
		@Inject(SHOP_EVENT_REPOSITORY) private readonly events: ShopEventRepository,
		private readonly builder: ProductBuilderService,
		@Optional() @Inject(PRODUCT_BUNDLE_REPOSITORY) private readonly bundles: ProductBundleRepository | null = null,
		@Optional() @Inject(BUNDLE_READER) private readonly bundleReader: BundleReader | null = null,
		/** Not optional where the app wires it. */
		@Inject(PRODUCT_TAG_REPOSITORY) private readonly tags: Pick<ProductTagRepository, 'options'> | null = null,
	) {}

	/** Every product in these categories or the categories under them. */
	async inCategories(categoryIds: readonly string[]): Promise<Product[]> {
		if (!categoryIds.length) return [];
		const below = descendants(await this.categories.tree());
		return this.every({ categoryIds: [...new Set(categoryIds.flatMap((id) => [...(below.get(id) ?? [id])]))] });
	}

	/** Every product with one of these tags now. */
	async withTags(tagIds: readonly string[]): Promise<Product[]> {
		return tagIds.length ? this.every({ tagIds }) : [];
	}

	private async every(filter: Pick<ProductFilter, 'categoryIds' | 'tagIds'>): Promise<Product[]> {
		const found: Product[] = [];
		for (let page = 1; ; page += 1) {
			const { items, total } = await this.products.list({ audience: 'admin', ...filter, page, pageSize: PAGE });
			found.push(...items);
			if (!items.length || page * PAGE >= total) return found;
		}
	}

	private async byIds(ids: readonly string[]): Promise<Product[]> {
		const found = await Promise.all([...new Set(ids)].map((id) => this.products.findById(id, 'admin')));
		return found.filter((product): product is Product => !!product);
	}

	/** The products of one category with their SKUs, for the item list and the exceptions modal. */
	async categoryProducts(categoryId: string): Promise<ShopEventCategoryProducts> {
		return { categoryId, products: await this.withSkus(await this.inCategories([categoryId])) };
	}

	/** The products with one tag and their SKUs, for the sale's tag rule and its exceptions modal. */
	async tagProducts(tagId: string): Promise<ShopEventTagProducts> {
		return { tagId, products: await this.withSkus(await this.withTags([tagId])) };
	}

	private async withSkus(products: readonly Product[]): Promise<ShopEventTagProducts['products']> {
		const rows = await this.variants.listForProducts(
			products.map((product) => product.id),
			'admin',
		);
		return products.map((product) => ({
			productId: product.id,
			sku: product.sku,
			title: title(product),
			status: product.status,
			skus: rows
				.filter((row) => row.productId === product.id)
				.map((row) => ({ sku: row.sku, normalINR: sellingPriceINR(row.priceINR, row.salePriceINR) })),
		}));
	}

	/** A launch's products: the draft ones in its categories, those with its tags, then the ones picked alone. */
	async launchTargets(event: ShopEvent): Promise<Target[]> {
		const held = new Set(event.launch.heldProductIds);
		const targets = new Map<string, Target>();
		const add = (products: readonly Product[], from: Pick<Target, 'categoryId' | 'tagId'>) => {
			for (const product of products) {
				if (product.status === 'live' || product.status === 'discontinued' || targets.has(product.id)) continue;
				targets.set(product.id, { product, ...from, held: held.has(product.id) });
			}
		};
		for (const categoryId of event.launch.categoryIds)
			add(await this.inCategories([categoryId]), { categoryId, tagId: null });
		for (const tagId of event.launch.tagIds) add(await this.withTags([tagId]), { categoryId: null, tagId });
		for (const product of await this.byIds(event.launch.productIds)) {
			if (!targets.has(product.id))
				targets.set(product.id, { product, categoryId: null, tagId: null, held: false });
		}
		return [...targets.values()];
	}

	/** The launch Items tab: each product with its Go Live gaps. */
	async launchItems(event: ShopEvent): Promise<ShopEventItemRow[]> {
		const targets = await this.launchTargets(event);
		return Promise.all(
			targets.map(async ({ product, categoryId, tagId, held }) => ({
				productId: product.id,
				sku: product.sku,
				title: title(product),
				status: product.status,
				categoryId,
				tagId,
				held,
				gaps: held || product.status === 'live' ? [] : await this.builder.gapsFor(product),
			})),
		);
	}

	/** A sale's products, each with where its rule came from. */
	async saleTargets(event: ShopEvent): Promise<Target[]> {
		const inLines = await this.inCategories(event.sale.categories.map((line) => line.categoryId));
		const tagged = await this.withTags(event.sale.tags.map((line) => line.tagId));
		const picked = await this.byIds(event.sale.products.map((line) => line.productId));
		const all = new Map([...inLines, ...tagged, ...picked].map((product) => [product.id, product]));
		const below = descendants(await this.categories.tree());
		return [...all.values()].map((product) => {
			const resolution = resolveSaleRule(event.sale, product.id, saleGroupsOf(product, below));
			return {
				product,
				categoryId: resolution?.candidates[0]?.categoryId ?? null,
				tagId: resolution?.candidates[0]?.tagId ?? null,
				held: resolution?.source === 'held',
			};
		});
	}

	/** The Review tab of a sale: every SKU's final price and the rule it came from. */
	async salePrices(event: ShopEvent): Promise<ShopEventPriceRow[]> {
		const targets = (await this.saleTargets(event)).filter(({ product }) => product.status !== 'discontinued');
		const rows = await this.variants.listForProducts(
			targets.map(({ product }) => product.id),
			'admin',
		);
		const below = descendants(await this.categories.tree());
		const setPrices = event.sale.includeSets
			? await this.setPrices(targets.map(({ product }) => product))
			: new Map();
		return targets.flatMap(({ product }) => {
			const candidates = resolveSaleRule(event.sale, product.id, saleGroupsOf(product, below))?.candidates ?? [];
			// A set has no price rows of its own: with the sets switch on, it shows one row at its set price.
			const setPrice = setPrices.get(product.id);
			if (setPrice !== undefined) return [priceRow(product, product.sku, setPrice, '', candidates)];
			return rows
				.filter((row) => row.productId === product.id)
				.map((row) =>
					priceRow(product, row.sku, sellingPriceINR(row.priceINR, row.salePriceINR), row.sku, candidates),
				);
		});
	}

	/** Each set's own price (its first full choice, before any sale event), by product id. */
	private async setPrices(products: readonly Product[]): Promise<Map<string, number>> {
		const prices = new Map<string, number>();
		if (!this.bundles || !this.bundleReader) return prices;
		for (const product of products.filter((row) => row.type === 'bundle')) {
			const bundle = await this.bundles.findByProductId(product.id, 'admin');
			if (!bundle) continue;
			const quote = quoteBundle({
				...this.bundleReader.toQuote(await this.bundleReader.resolve(bundle)),
				eventSale: [],
			});
			if (quote.setPriceINR > 0) prices.set(product.id, quote.setPriceINR);
		}
		return prices;
	}

	/** Products in another published or draft-overlapping sale over the same time. */
	async overlaps(event: ShopEvent, productIds: readonly string[]): Promise<ShopEventProblem[]> {
		if (event.type !== 'sale' || !event.startsAt || !event.endsAt) return [];
		const window = { startsAt: event.startsAt, endsAt: event.endsAt };
		const mine = new Set(productIds);
		const problems: ShopEventProblem[] = [];
		for (const other of await this.events.listPublished()) {
			if (other.id === event.id || other.type !== 'sale' || !other.startsAt || !other.endsAt) continue;
			if (!windowsOverlap(window, { startsAt: other.startsAt, endsAt: other.endsAt })) continue;
			const theirs = (await this.saleTargets(other)).filter((target) => !target.held);
			for (const { product } of theirs) {
				if (mine.has(product.id)) {
					problems.push({
						code: 'overlap',
						target: product.id,
						locale: null,
						gaps: [],
						detail: `${title(product)} · ${other.name}`,
					});
				}
			}
		}
		return problems;
	}

	/** Puts a launch's draft categories live: their canonical place on the shop menu. */
	async liveCategories(categoryIds: readonly string[]): Promise<string[]> {
		const changed: string[] = [];
		for (const categoryId of categoryIds) {
			for (const placement of await this.placements.listForCategory(categoryId)) {
				if (placement.status === 'live') continue;
				await this.placements.save({ ...placement, status: 'live' });
				if (!changed.includes(categoryId)) changed.push(categoryId);
			}
		}
		return changed;
	}

	/** Unknown ids on the form: a category, tag or product deleted since it was picked. */
	async unknownItems(event: ShopEvent): Promise<ShopEventProblem[]> {
		const categoryIds =
			event.type === 'sale' ? event.sale.categories.map((line) => line.categoryId) : event.launch.categoryIds;
		const productIds =
			event.type === 'sale' ? event.sale.products.map((line) => line.productId) : event.launch.productIds;
		const tagIds = event.type === 'sale' ? event.sale.tags.map((line) => line.tagId) : event.launch.tagIds;
		const known = new Set((await this.categories.tree()).map((row) => row.id));
		const tags = new Set(tagIds.length ? (await this.tags?.options())?.map((tag) => tag.id) : []);
		const found = new Set((await this.byIds(productIds)).map((product) => product.id));
		return [
			...categoryIds.filter((id) => !known.has(id)),
			...tagIds.filter((id) => !tags.has(id)),
			...productIds.filter((id) => !found.has(id)),
		].map((id) => ({ code: 'unknown_item' as const, target: id, locale: null, gaps: [], detail: '' }));
	}
}
