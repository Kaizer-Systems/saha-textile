import { Inject, Injectable, NotFoundException, Optional } from '@nestjs/common';
import {
	CatalogCard,
	CatalogGallery,
	CatalogHome,
	type CatalogPageBundle,
	CatalogPlacementPage,
	type CatalogPlacementQuery,
	CatalogProductPage,
	type CatalogMenuCategory,
	type CatalogSwatch,
	type CategoryPlacement,
	type MediaAsset,
	type PageSection,
	type Product,
	type ProductVariant,
	type ResolvedImage,
	type SeoRoute,
} from '@saha-textile/contracts';
import {
	retiredCollectionRow,
	isShownOnShop,
	parseAttributeFilter,
	parsePriceRanges,
	productGallery,
	resolveImage,
	liveRelations,
	stepperStep,
	withDescendants,
	type AddonTemplateRepository,
	type AddonTemplateRow,
	type CategoryPlacementRepository,
	type CategoryRepository,
	type FaqRepository,
	type ListingFilters,
	type ListingPort,
	type MediaAssetRepository,
	type ProductBundleRepository,
	type ProductFilter,
	type ProductRelationRepository,
	type ProductRepository,
	type ProductVariantRepository,
	type SeoRedirectRow,
	type SeoRouteRepository,
	type StoragePort,
} from '@saha-textile/core-domain';

import { readEach } from '../infra/read-each';
import { LanguageStore } from '../languages/language-store';
import { catalogLocale, localized } from './catalog-locale';
import { pricedRow, productReadModel, skuView, stockFor, type StockReach } from './catalog-read-model';
import { MongoListing } from './mongo-listing';
import { returnableNow } from './returnable-now';
import {
	ADDON_TEMPLATE_REPOSITORY,
	CATEGORY_PLACEMENT_REPOSITORY,
	CATEGORY_REPOSITORY,
	FAQ_REPOSITORY,
	LISTING_PORT,
	MEDIA_ASSET_REPOSITORY,
	BUNDLE_READER,
	PRODUCT_BUNDLE_REPOSITORY,
	PRODUCT_REPOSITORY,
	PRODUCT_VARIANT_REPOSITORY,
	PRODUCT_RELATION_REPOSITORY,
	SEO_ROUTE_REPOSITORY,
	SALE_PRICE_BOOK,
	STORAGE_PORT,
} from '../infra/tokens';
import type { SalePriceBook } from '../events/sale-price-book';
import type { BundleReader } from './bundles/bundle-reader';

const RAIL = 12;
/** A row by category or by tag that leaves sold-out products out looks through the newest 96, 24 at a time. */
const ROW_READ = 24;
const ROW_READS = 4;

/** What a page's product row says it shows (Page Builder). */
export type ProductRowAsk = Pick<
	Extract<PageSection, { type: 'product_row' }>,
	'source' | 'sourceIds' | 'cards' | 'leaveOutSoldOut'
>;

/** A text in the language asked for, else in English. */
type Localise = (map?: Record<string, string>) => string;

/** What a product or a category says about its own page; `home` is its address without a language. */
interface PageHead {
	id: string;
	title: string;
	description: string;
	home: string;
}

/** A category image is any library image, so take the size that suits it best. */
/** A parent counts its children's products and borrows a child's photo. Rows run parents first. */
function rollUp(rows: CatalogMenuCategory[]): CatalogMenuCategory[] {
	const byId = new Map(rows.map((row) => [row.id, { ...row }]));
	for (const { id } of [...rows].reverse()) {
		const row = byId.get(id) as CatalogMenuCategory;
		const parent = byId.get(row.parentId ?? '');
		if (!parent) continue;
		parent.productCount += row.productCount;
		parent.coverUrl ??= row.coverUrl;
	}
	return rows.map((row) => byId.get(row.id) as CatalogMenuCategory);
}

const CATEGORY_IMAGE_ROLES = ['category_icon', 'card', 'gallery', 'thumb'] as const;
/** Matches no category, so an unknown slug empties the list instead of widening it. */
const NO_CATEGORY = 'no-such-category';

/** "You may also like" shows at least this many when the category has them. */
const RELATED_MINIMUM = 6;

/** The sizes a product page's photos carry: the main photo, its hover zoom, and the thumbnail strip. */
const GALLERY_FRAME_ROLES = ['gallery', 'zoom', 'card'];
/** The width chat apps and search draw a link preview at (the Link preview 1.91:1 profile's size). */
const SHARE_WIDTH = 1200;

/** The option groups without the add-on values made to measure, for a product whose measurement template is gone. */
function withoutMeasuredOptions(groups: Product['optionGroups']): Product['optionGroups'] {
	return groups.flatMap((group) => {
		if (group.semanticRole !== 'named_add_on') return [group];
		const terms = group.terms.filter((term) => !term.requiresMeasurements);
		if (!terms.length) return [];
		const kept = terms.some((term) => term.code === group.defaultTermCode);
		return [{ ...group, terms, defaultTermCode: kept ? group.defaultTermCode : null }];
	});
}

@Injectable()
export class CatalogPublicService {
	private readonly listings: ListingPort;
	/** The languages the shop shows; English alone where no store is given (unit tests). */
	private get locales(): readonly string[] {
		return this.languages?.shop() ?? ['en'];
	}

	constructor(
		@Inject(PRODUCT_REPOSITORY) private readonly products: ProductRepository,
		@Inject(PRODUCT_VARIANT_REPOSITORY) private readonly variants: ProductVariantRepository,
		@Optional()
		@Inject(CATEGORY_PLACEMENT_REPOSITORY)
		private readonly placements: CategoryPlacementRepository | null = null,
		@Optional() @Inject(MEDIA_ASSET_REPOSITORY) private readonly media: MediaAssetRepository | null = null,
		@Optional() @Inject(STORAGE_PORT) private readonly storage: StoragePort | null = null,
		@Optional()
		@Inject(PRODUCT_RELATION_REPOSITORY)
		private readonly relations: ProductRelationRepository | null = null,
		@Optional()
		@Inject(ADDON_TEMPLATE_REPOSITORY)
		private readonly addonTemplates: AddonTemplateRepository | null = null,
		@Optional()
		@Inject(PRODUCT_BUNDLE_REPOSITORY)
		private readonly bundles: ProductBundleRepository | null = null,
		@Optional() @Inject(CATEGORY_REPOSITORY) private readonly categories: CategoryRepository | null = null,
		@Optional() @Inject(SEO_ROUTE_REPOSITORY) private readonly seoRoutes: SeoRouteRepository | null = null,
		@Optional() @Inject(LISTING_PORT) listing: ListingPort | null = null,
		// Named outright: a `| null` type is recorded as Object, which Nest cannot resolve.
		@Optional() @Inject(LanguageStore) private readonly languages: LanguageStore | null = null,
		@Optional() @Inject(FAQ_REPOSITORY) private readonly faqs: FaqRepository | null = null,
		@Optional() @Inject(SALE_PRICE_BOOK) private readonly sales: SalePriceBook | null = null,
		@Optional() @Inject(BUNDLE_READER) private readonly bundleReader: BundleReader | null = null,
	) {
		this.listings = listing ?? new MongoListing(products, variants);
	}

	/**
	 * The shop menu: live canonical categories that have a name in every language, so no page
	 * mixes two. A child waits for its parent, because the menu has nowhere else to put it.
	 */
	async menu(): Promise<CatalogMenuCategory[]> {
		if (!this.categories || !this.placements) return [];
		const [categories, placements, summaries] = await Promise.all([
			this.categories.tree(),
			this.placements.listCanonicalLive(),
			this.products.categorySummaries(),
		]);
		const byId = new Map(categories.map((category) => [category.id, category]));
		const summary = new Map(summaries.map((row) => [row.categoryId, row]));
		const images = await this.categoryImages(
			[
				...categories.flatMap((category) =>
					[category.media?.bannerImage ?? [], category.media?.iconImage ?? []].flat(),
				),
				...summaries.flatMap((row) => row.coverAssetId ?? []),
			],
			// The version each category stored for its pictures (R4-1; media step 4d). A photo two categories
			// show in different versions draws the last one read: the address is shared by photo id.
			Object.assign({}, ...categories.map((category) => category.media?.versions ?? {})),
		);
		const shown = new Set<string>();
		const rows: CatalogMenuCategory[] = [];
		const ordered = [...placements].sort((a, b) => a.depth - b.depth || a.displayOrder - b.displayOrder);
		for (const placement of ordered) {
			const category = byId.get(placement.categoryId);
			const { parentCategoryId: parentId } = placement;
			if (!category || !this.locales.every((locale) => category.name[locale]?.trim())) continue;
			if (parentId && !shown.has(parentId)) continue;
			shown.add(category.id);
			const own = images.get(category.media?.bannerImage ?? '') ?? null;
			const count = summary.get(category.id);
			rows.push({
				id: category.id,
				name: localized(category.name),
				slug: category.slug,
				description: localized(category.description),
				parentId,
				level: placement.depth + 1,
				path: placement.pathSlugs.join('/'),
				imageUrl: own,
				iconUrl: images.get(category.media?.iconImage ?? '') ?? null,
				productCount: count?.productCount ?? 0,
				coverUrl: own ?? images.get(count?.coverAssetId ?? '') ?? null,
			});
		}
		return rollUp(rows);
	}

	/** One address per asset, for images that only need showing. */
	async categoryImages(
		ids: readonly string[],
		versions: Readonly<Record<string, string>> = {},
	): Promise<Map<string, string>> {
		const assets = await this.assetsFor([...ids]);
		const urls = [...assets].flatMap(([id, asset]) => {
			const image = this.image(asset, CATEGORY_IMAGE_ROLES, versions[id]);
			const url = CATEGORY_IMAGE_ROLES.flatMap((role) => image?.roles[role]?.[0]?.url ?? [])[0];
			return url ? [[id, url] as const] : [];
		});
		return new Map(urls);
	}

	/**
	 * The product page: one product read, one variant read, every option group the page renders. Its stock is the
	 * website's; an admin sale reads every location's (`reach`, brief "Locations, refunds and money from abroad" §2).
	 */
	async page(slug: string, variant?: string | null, reach: StockReach = 'website'): Promise<CatalogProductPage> {
		const product = await this.requireLive(slug);
		return this.pageOf(product, await this.variants.listForProduct(product.id, 'public'), variant, reach);
	}

	/** The page model of a product and its variants, once they are read. Which ones may be read is the caller's rule. */
	private async pageOf(
		product: Product,
		all: readonly ProductVariant[],
		variant: string | null | undefined,
		reach: StockReach,
	): Promise<CatalogProductPage> {
		const rows = stockFor(all, reach);
		const read = productReadModel(product, rows, variant);
		const groups = product.optionGroups.length ? product.optionGroups : groupsFromAttributes(product);
		const swatchIds = groups.flatMap((group) => group.terms.flatMap((term) => term.swatchAssetId ?? []));
		const variantPhotos = rows.flatMap((row) => row.media?.primaryAssetId ?? []);
		const assets = await this.assetsFor([...productGallery(product), ...swatchIds, ...variantPhotos]);
		await this.addCutPhotos(assets);
		const swatchOf = (id: string) => this.swatchAsset(assets, id, product.media.versions);
		const gallery = productGallery(product).flatMap((id) => {
			// `card` is the thumbnail strip's size (about 120 px); without it the strip fell back to 900 px photos.
			const image = this.image(assets.get(id), GALLERY_FRAME_ROLES, product.media.versions?.[id]);
			// A frame is a photo with its gallery size; card sizes alone (the strip's) are not one.
			return image?.roles['gallery']?.length ? [{ id, image }] : [];
		});
		// A variant's own picture ("Variation image", owner 17 Nov) at the version stored with it: the gallery's frame
		// when it is the same photo and version, else a frame of its own after the gallery, so choosing the variant
		// shows it first. A compound product's variant leads with its own photo group instead (below).
		const variantFrame = (row: ProductVariant): string | null => {
			const photo = row.media?.primaryAssetId;
			if (!photo) return null;
			const grouped = product.media.compound.some(
				(entry) => entry.selectionHash === row.optionSelectionHash && entry.gallery.length > 0,
			);
			if (product.imageMode === 'compound' && grouped) return photo;
			const version = row.media?.primaryVersionId ?? null;
			const inGallery = gallery.some((frame) => frame.id === photo);
			if (inGallery && (version === null || version === (product.media.versions?.[photo] ?? null))) return photo;
			const key = `${photo}@${version ?? ''}`;
			if (gallery.some((frame) => frame.id === key)) return key;
			const image = this.image(assets.get(photo), GALLERY_FRAME_ROLES, version);
			if (!image?.roles['gallery']?.length) return null;
			gallery.push({ id: key, image });
			return key;
		};
		const variantFrames = new Map(rows.map((row) => [row.id, variantFrame(row)]));
		// The main photo's link-preview card, once the main-photo sizes exist.
		const mainPhoto = productGallery(product)[0];
		const cards = mainPhoto ? this.image(assets.get(mainPhoto), ['share', 'story']) : null;
		// "Meta image" (owner, 17 Nov): a chosen link-preview picture wins over the main photo's own card.
		const chosenShare = await this.chosenShare(product);
		const mainCard = cards?.roles['share']?.[0]?.url || null;
		const shareImageUrl = chosenShare?.url ?? mainCard;
		// The pipeline's share card is always a 1200×630 JPEG.
		const shareImageSize = chosenShare
			? { width: chosenShare.width, height: chosenShare.height, type: chosenShare.type }
			: mainCard
				? { width: 1200, height: 630, type: 'image/jpeg' }
				: null;
		// The tall Status/Story card; the shopper's phone writes the words into its band (share brief J1).
		const shareStoryUrl = cards?.roles['story']?.[0]?.url || null;
		const axisCodes = new Set(
			groups.filter((group) => group.semanticRole === 'variation_axis').map((group) => group.attributeCode),
		);
		const selected = read.selected ? skuView(read.selected, read.madeToOrder) : null;
		const template =
			product.addonTemplateCode && this.addonTemplates
				? await this.addonTemplates.findByCode(product.addonTemplateCode)
				: null;
		// A template it names that is gone: no limits to hold a measurement to and no price, so its options are not offered.
		const templateGone = !!product.addonTemplateCode && !!this.addonTemplates && !template;
		const measurements = templateGone ? null : this.measurementsFor(product, template);
		const title = localized(product.title);
		const description = product.description ? localized(product.description) : '';
		const framesOf = (row: ProductVariant): number[] =>
			(product.media.compound.find((entry) => entry.selectionHash === row.optionSelectionHash)?.gallery ?? [])
				.map((id) => gallery.findIndex((frame) => frame.id === id))
				.filter((index) => index >= 0);
		const places = await this.placesOf(product);
		return CatalogProductPage.parse({
			id: product.id,
			slug: product.slug,
			path: `/product/${product.slug}`,
			title,
			description,
			shortDescription: localized(product.shortDescription) || description,
			metaTitle: localized(product.seo?.title ?? {}) || title,
			metaDescription: localized(product.seo?.description ?? {}) || description,
			price: read.price,
			badges: read.badges,
			madeToOrder: read.madeToOrder,
			saleEndsAt: this.sales?.endsAtFor(product.id, new Date(), { isSet: product.type === 'bundle' }) ?? null,
			returnable: await returnableNow(product, this.categories),
			estimatedDeliveryText: product.estimatedDeliveryText ? localized(product.estimatedDeliveryText) : null,
			sareeLengthM: product.sareeLengthM ?? null,
			blousePieceM: product.blousePieceM ?? null,
			soldBy: product.soldBy,
			metre:
				product.soldBy === 'metre'
					? {
							// M2: a metre product saved before its cut was set still sells from 1.0 m.
							shortestCutTenths: product.shortestCutTenths ?? 10,
							stepTenths: stepperStep('metre'),
							quickLengths: product.quickLengths.map((row) => ({
								tenths: row.tenths,
								label: localized(row.label),
							})),
							widthInches: product.widthInches,
						}
					: null,
			selected: selected
				? {
						sku: selected.sku,
						sellingINR: selected.sellingINR,
						sale: selected.sale,
						mrpINR: selected.mrpINR,
						quantity: selected.quantity,
						buyable: selected.buyable,
					}
				: null,
			unknownVariant: read.unknownVariant,
			gallery: gallery.map((frame) => frame.image),
			shareImageUrl,
			shareImageSize,
			shareStoryUrl,
			code: product.sku,
			// A video YouTube no longer plays (weekly check) is left off the page.
			videos: product.videos.filter((video) => !video.unavailableSince),
			optionGroups: (templateGone ? withoutMeasuredOptions(groups) : groups).map((group) => ({
				code: group.attributeCode,
				label: localized(group.label),
				role: group.semanticRole,
				displayStyle: group.displayStyle,
				required: group.requiredSelection,
				defaultTermCode: group.defaultTermCode,
				terms: group.terms.map((term) => ({
					code: term.code,
					label: localized(term.label),
					// The second line some looks draw (`size_v2`), in the page language.
					subLabel: term.subLabel ? localized(term.subLabel) || null : null,
					isBase: term.isBase,
					hex: term.hex ?? null,
					...(term.moreHex ? { moreHex: term.moreHex } : {}),
					// The version stored with the swatch; a swatch made from one of the product's own photos draws
					// the version its gallery stores.
					image: term.swatchAssetId
						? ((swatch) =>
								this.image(
									swatch.asset,
									['swatch_image'],
									swatch.version ??
										term.swatchVersionId ??
										// Inside this branch the term has a swatch photo.
										product.media.versions?.[term.swatchAssetId as string],
								))(swatchOf(term.swatchAssetId))
						: null,
					// An option that measures costs the template's amount unless this product overrides it.
					priceDeltaINR:
						term.priceDeltaINR ?? (term.requiresMeasurements ? (measurements?.priceINR ?? null) : null),
					requiresMeasurements: term.requiresMeasurements,
				})),
			})),
			variants: axisCodes.size
				? rows.map((row) => {
						const priced = pricedRow(row, read.madeToOrder);
						const photo = variantFrames.get(row.id) ?? null;
						const own = product.imageMode === 'compound' ? framesOf(row) : [];
						const found = photo ? gallery.findIndex((frame) => frame.id === photo) : -1;
						const galleryIndex = own[0] ?? found;
						return {
							id: row.id,
							sku: row.sku,
							selections: Object.fromEntries(
								row.optionSelections
									.filter((selection) => axisCodes.has(selection.attributeCode))
									.map((selection) => [selection.attributeCode, selection.termCode]),
							),
							sellingINR: priced.sellingINR,
							sale: priced.sale,
							mrpINR: priced.mrpINR,
							quantity: priced.quantity,
							buyable: priced.buyable,
							galleryIndex: galleryIndex >= 0 ? galleryIndex : null,
							galleryIndexes: own,
						};
					})
				: [],
			measurements,
			bundle: await this.bundleFor(product, reach),
			freeWith: await this.freeWithFor(product, reach),
			breadcrumb: await this.breadcrumbFor(places),
			rating: { average: product.ratingsSummary.avg, count: product.ratingsSummary.count },
			faq: await this.faqFor(product, places),
		});
	}

	/** What a cart needs of a product: the page when it can be sold, and its name either way. */
	async cartRead(
		id: string,
		reach: StockReach = 'website',
	): Promise<{ slug: string; title: string; page: CatalogProductPage | null } | null> {
		const live = await this.products.findById(id, 'public');
		if (live && isShownOnShop(live)) {
			const page = await this.page(live.slug, undefined, reach);
			return { slug: page.slug, title: page.title, page };
		}
		const retired = await this.products.findById(id, 'admin');
		return retired ? { slug: retired.slug, title: localized(retired.title), page: null } : null;
	}

	/**
	 * An item that a paper leaf sold, read as `cartRead` reads one on sale, whatever it and its variants are now: the sale
	 * was made while it was in the shop, so an item discontinued since, or put back to a draft, is entered all the same.
	 * Only the counter's leaf asks for it. The shop's own routes read `page`, which has live products only. A set is read
	 * only while it is on sale: off sale its pieces can't be read with it, and it holds no stock, so it is no item to sell.
	 */
	async soldRead(id: string): Promise<{ slug: string; title: string; page: CatalogProductPage | null } | null> {
		const product = await this.products.findById(id, 'admin');
		if (!product) return null;
		if (product.type === 'bundle') return this.cartRead(id, 'everywhere');
		const rows = await this.variants.listForProduct(product.id, 'admin');
		const page = await this.pageOf(
			{ ...product, status: 'live' },
			rows.map((row) => ({ ...row, status: 'live' as const })),
			undefined,
			'everywhere',
		);
		return { slug: page.slug, title: page.title, page };
	}

	private measurementsFor(product: Product, template: AddonTemplateRow | null) {
		if (template && template.fields.length > 0) {
			return {
				templateCode: template.code,
				title: template.label ? localized(template.label) || null : null,
				priceINR: product.addonPriceINR ?? template.priceINR,
				fields: template.fields.map((field) => ({ ...field, label: localized(field.label) })),
				sizeGuide: template.sizeGuide,
			};
		}
		const own = product.addons.filter((addon) => addon.type === 'number');
		if (own.length === 0) return null;
		return {
			templateCode: null,
			title: null,
			priceINR: product.addonPriceINR ?? 0,
			fields: own.map((addon) => ({
				code: addon.code,
				label: localized(addon.label),
				unit: addon.unit === 'cm' ? ('cm' as const) : ('in' as const),
				min: null,
				max: null,
				step: null,
			})),
			sizeGuide: [],
		};
	}

	/** A piece's or free item's own main photo (card size), for set rows and free-item rows. */
	private readonly cardImage = async (target: Product): Promise<ResolvedImage | null> => {
		const primary = productGallery(target)[0];
		if (!primary) return null;
		const photo = (await this.assetsFor([primary])).get(primary);
		return this.image(photo, ['card'], target.media.versions?.[primary]);
	};

	/** The set block (bundle builder brief, approved 2026-11-22): levels, extras and their prices, from core's engine. */
	private async bundleFor(product: Product, reach: StockReach = 'website') {
		if (!this.bundles || !this.bundleReader || product.type !== 'bundle') return null;
		const bundle = await this.bundles.findByProductId(product.id, 'public');
		if (!bundle) return null;
		const resolved = await this.bundleReader.resolve(bundle, new Date(), reach);
		return this.bundleReader.page(resolved, product, this.cardImage);
	}

	/** Free with this product (P8), as the page shows it. */
	private async freeWithFor(product: Product, reach: StockReach) {
		if (!this.bundleReader || !product.freeWith) return null;
		return this.bundleReader.freeWithPage(product.freeWith, this.cardImage, reach);
	}

	/**
	 * Where the product's categories stand, once for the trail and the FAQ. One after the other: an exchange at the
	 * counter reads the page inside its step, whose session takes one read at a time (MC-04).
	 */
	private async placesOf(product: Product): Promise<Array<CategoryPlacement | null>> {
		const placements = this.placements;
		return placements ? readEach(product.categoryIds, (id) => placements.findCanonical(id), true) : [];
	}

	/**
	 * The product page FAQ, when switched on: the product's own questions, then its categories'
	 * and their parents' (owner decision 2026-11-08). Shop-wide questions stay on the FAQ page.
	 */
	private async faqFor(
		product: Product,
		places: ReadonlyArray<CategoryPlacement | null>,
	): Promise<Array<{ question: string; answer: string }>> {
		if (!product.faqEnabled || !this.faqs) return [];
		const categoryIds = [
			...new Set([...product.categoryIds, ...places.flatMap((row) => row?.pathCategoryIds ?? [])]),
		];
		const entries = await this.faqs.resolveForSurface({ productId: product.id, categoryIds, includeGlobal: false });
		const own = entries.filter((entry) => entry.productIds.includes(product.id));
		const shared = entries.filter((entry) => !entry.productIds.includes(product.id));
		return [...own, ...shared]
			.map((entry) => ({ question: localized(entry.question), answer: localized(entry.answer) }))
			.filter((entry) => entry.question.trim() && entry.answer.trim());
	}

	/** The trail to the product's most specific live category (the deepest one it sits in). */
	private async breadcrumbFor(places: ReadonlyArray<CategoryPlacement | null>) {
		const placement = places
			.filter((row): row is CategoryPlacement => row !== null && row.status === 'live')
			.reduce<CategoryPlacement | null>(
				(deepest, row) => (!deepest || row.pathSlugs.length > deepest.pathSlugs.length ? row : deepest),
				null,
			);
		if (!placement) return [];
		const labels = placement.pathLabel.split(' / ');
		const named = await Promise.all(
			placement.pathCategoryIds.map(async (id) => (await this.categories?.findById(id))?.name),
		);
		return placement.pathSlugs.map((slug, index) => ({
			name: localized(named[index] ?? {}) || (labels[index] ?? slug),
			path: `/collections/${placement.pathSlugs.slice(0, index + 1).join('/')}`,
		}));
	}

	async home(): Promise<CatalogHome> {
		const [fresh, featured, sale, bestsellers] = await Promise.all([
			this.products.list({ audience: 'public', page: 1, pageSize: RAIL }),
			this.products.list({ audience: 'public', page: 1, pageSize: RAIL, featured: true }),
			this.products.list({ audience: 'public', page: 1, pageSize: RAIL, onSale: true }),
			this.products.list({ audience: 'public', page: 1, pageSize: RAIL, insight: 'bestseller' }),
		]);
		return CatalogHome.parse({
			newArrivals: await this.cards(fresh.items),
			bestsellers: await this.cards(bestsellers.items),
			featured: await this.cards(featured.items),
			sale: await this.cards(sale.items),
		});
	}

	/**
	 * The cards of a page's row by category, by tag or of picked products (Page Builder brief, Product rows): what is on
	 * the shop now, newest first, in the categories or under them, or with the tags; the picked ones in the order they
	 * were picked. None for a row that names nothing, and none for the rows `home` answers.
	 */
	async rowCards(row: ProductRowAsk): Promise<CatalogCard[]> {
		const ids = [...new Set(row.sourceIds)];
		if (!ids.length) return [];
		const drawn = (card: CatalogCard) => card.inStock || !row.leaveOutSoldOut;
		if (row.source === 'picked') return (await this.cardsForIds(ids)).filter(drawn).slice(0, row.cards);
		const filter = await this.rowFilter(row.source, ids);
		if (!filter) return [];
		const found = new Map<string, CatalogCard>();
		for (let page = 1; page <= ROW_READS && found.size < row.cards; page += 1) {
			const { items, total } = await this.products.list({ ...filter, page, pageSize: ROW_READ });
			for (const card of await this.cards(items)) if (drawn(card)) found.set(card.id, card);
			if (page * ROW_READ >= total) break;
		}
		return [...found.values()].slice(0, row.cards);
	}

	private async rowFilter(source: ProductRowAsk['source'], ids: string[]): Promise<ProductFilter | null> {
		if (source === 'category') {
			return { audience: 'public', categoryIds: withDescendants(ids, (await this.categories?.tree()) ?? []) };
		}
		// A public list never reads tags, so this one asks as the admin and names what a shopper may see itself. The
		// answer holds the products only; which tag chose them stays with the staff.
		if (source === 'tag') return { audience: 'admin', status: 'live', shop: 'shown', tagIds: ids };
		return null;
	}

	async placement(query: CatalogPlacementQuery): Promise<CatalogPlacementPage> {
		const { path, page, pageSize, sortBy } = query;
		const slugs = path.split('/').filter(Boolean);
		// No path is the all-products page, so only a named path has to exist.
		const placement = slugs.length ? await this.requirePlacement(slugs, path) : null;
		const result = await this.listings.page({
			...(placement ? { categoryId: placement.categoryId } : {}),
			filters: await this.listingFilters(query),
			...(sortBy ? { sort: sortBy } : {}),
			page,
			pageSize,
			locale: catalogLocale(),
		});
		// Each step of the trail in the request language; the stored path label is English.
		const labels = placement?.pathLabel.split(' / ') ?? [];
		const named = await Promise.all(
			(placement?.pathCategoryIds ?? []).map(async (id) => (await this.categories?.findById(id))?.name),
		);
		const names = (placement?.pathSlugs ?? []).map(
			(slug, index) => localized(named[index] ?? {}) || (labels[index] ?? slug),
		);
		return CatalogPlacementPage.parse({
			path: placement?.pathSlugs.join('/') ?? '',
			title: names.at(-1) ?? placement?.pathLabel ?? 'All products',
			breadcrumb: (placement?.pathSlugs ?? []).map((slug, index, pathSlugs) => ({
				// `names` has one entry per path slug (built from the same list above).
				name: names[index] as string,
				path: `/collections/${pathSlugs.slice(0, index + 1).join('/')}`,
			})),
			products: await this.cardsForIds(result.productIds),
			total: result.total,
			page,
			pageSize,
			facets: result.facets,
			indexable: isCleanListing(query),
			faq:
				placement && page === 1 && isCleanListing(query)
					? await this.categoryFaq(placement.pathCategoryIds)
					: [],
		});
	}

	/** A category page's FAQ: questions written for it or its parents, never the shop-wide ones. */
	private async categoryFaq(categoryIds: readonly string[]): Promise<Array<{ question: string; answer: string }>> {
		if (!this.faqs || !categoryIds.length) return [];
		const entries = await this.faqs.resolveForSurface({ categoryIds, includeGlobal: false });
		return entries
			.filter((entry) => entry.scope === 'category' || entry.scope === 'mixed')
			.map((entry) => ({ question: localized(entry.question), answer: localized(entry.answer) }))
			.filter((entry) => entry.question.trim() && entry.answer.trim());
	}

	private async variantsByProduct(products: readonly Product[]): Promise<Map<string, ProductVariant[]>> {
		const rows = await this.variants.listForProducts(
			products.map((product) => product.id),
			'public',
		);
		const grouped = new Map<string, ProductVariant[]>();
		for (const row of rows) grouped.set(row.productId, [...(grouped.get(row.productId) ?? []), row]);
		return grouped;
	}

	private async listingFilters(query: CatalogPlacementQuery): Promise<ListingFilters> {
		const ratings = (query.rating ?? '').split(',').filter(Boolean).map(Number);
		const groups = query.attribute === undefined ? [] : [query.attribute].flat();
		return {
			priceRanges: parsePriceRanges({ price: query.price, min: query.price_min, max: query.price_max }),
			minRating: ratings.length ? Math.min(...ratings) : null,
			categoryIds: await this.categoryIds(query.category),
			attributes: parseAttributeFilter(groups),
		};
	}

	/** A slug that matches nothing still filters, to nothing, rather than being ignored. */
	private async categoryIds(category: string | undefined): Promise<string[]> {
		if (!category || !this.categories) return [];
		const found = await Promise.all(category.split(',').map((slug) => this.categories?.findBySlug(slug)));
		const ids = found.flatMap((row) => (row ? [row.id] : []));
		return ids.length ? ids : [NO_CATEGORY];
	}

	private async requirePlacement(slugs: string[], path: string) {
		if (!this.placements) throw new NotFoundException('Catalogue placements are unavailable');
		const placement = await this.placements.findByPath(slugs, 'public');
		if (!placement) throw new NotFoundException(`Category not found: ${path}`);
		return placement;
	}

	async gallery(slug: string): Promise<CatalogGallery> {
		const product = await this.requireLive(slug);
		const assets = await this.assetsFor(productGallery(product));
		const frames = productGallery(product).flatMap((id) => {
			// `card` is the thumbnail strip's size (about 120 px); without it the strip fell back to 900 px photos.
			const image = this.image(assets.get(id), GALLERY_FRAME_ROLES, product.media.versions?.[id]);
			return image?.roles['gallery']?.length ? [image] : [];
		});
		return CatalogGallery.parse({ slug: product.slug, frames });
	}

	async swatches(slug: string): Promise<CatalogSwatch[]> {
		const product = await this.requireLive(slug);
		const ids = product.attributes.flatMap((attribute) =>
			attribute.terms.flatMap((term) => (term.swatch ? [term.swatch] : [])),
		);
		const assets = await this.assetsFor(ids);
		await this.addCutPhotos(assets);
		return product.attributes.flatMap((attribute) =>
			attribute.terms.map((term) => {
				const swatch = term.swatch ? this.swatchAsset(assets, term.swatch, product.media.versions) : null;
				return {
					attributeCode: attribute.code,
					termCode: term.code,
					label: localized(term.label),
					hex: term.hex ?? null,
					image: swatch ? this.image(swatch.asset, ['swatch_image'], swatch.version) : null,
				};
			}),
		);
	}

	/** Loads the photos of swatch cuts still being made, so they can stand in meanwhile (brief P11). */
	private async addCutPhotos(assets: Map<string, MediaAsset>): Promise<void> {
		const making = [...assets.values()].flatMap((asset) =>
			asset.cutFrom && asset.processing.state !== 'ready' ? [asset.cutFrom.assetId] : [],
		);
		for (const [id, row] of await this.assetsFor(making)) assets.set(id, row);
	}

	/**
	 * The picture a swatch draws: its own, or, while it is a cut still being made, its photo's (owner, 21 Nov 2026,
	 * brief P11: "nothing breaks"), drawn in the version the product's gallery stores for that photo.
	 */
	private swatchAsset(
		assets: ReadonlyMap<string, MediaAsset>,
		id: string,
		versions: Readonly<Record<string, string>> | undefined,
	): { asset: MediaAsset | undefined; version: string | undefined } {
		const asset = assets.get(id);
		const photo =
			asset?.cutFrom && asset.processing.state !== 'ready' ? assets.get(asset.cutFrom.assetId) : undefined;
		return photo ? { asset: photo, version: versions?.[photo.id] } : { asset, version: undefined };
	}

	async cardsForSlugs(slugs: readonly string[]) {
		const found: Product[] = [];
		for (const slug of slugs.slice(0, 12)) {
			const product = await this.products.findBySlug(slug, 'public');
			if (product) found.push(product);
		}
		return this.cards(found);
	}

	/** Cards for products still on sale; anything no longer public is left out. */
	async cardsForIds(ids: readonly string[]): Promise<CatalogCard[]> {
		const found = await Promise.all(ids.map((id) => this.products.findById(id, 'public')));
		// A product kept off the shop (Show on shop off) is sold only inside sets and as a free item (D5).
		return this.cards(found.filter((product): product is Product => product !== null && isShownOnShop(product)));
	}

	async relationCards(slug: string) {
		const product = await this.requireLive(slug);
		const rows = this.relations
			? await this.relations.listForProduct({ sourceProductId: product.id, audience: 'public', pageSize: 24 })
			: [];
		// Only targets still on sale, looked up one by one: at most 24 reads, however large the
		// catalogue grows (this used to load the first 1,000 products to build the same set).
		const targets = new Map<string, Product>();
		for (const id of new Set(rows.map((row) => row.targetId))) {
			const target = await this.products.findById(id, 'public');
			if (target && isShownOnShop(target)) targets.set(id, target);
		}
		const live = liveRelations(rows, new Set(targets.keys()));
		const products = (type: 'related' | 'upsell' | 'cross_sell' | 'bought_together') =>
			live
				.filter((row) => row.relationType === type)
				.slice(0, 12)
				// liveRelations keeps only rows whose target was found above.
				.map((row) => targets.get(row.targetId) as Product);
		const picked = products('related');
		const related =
			picked.length < RELATED_MINIMUM
				? [
						...picked,
						...(await this.sameCategory(
							product,
							new Set([product.id, ...picked.map((row) => row.id)]),
							RELATED_MINIMUM - picked.length,
						)),
					]
				: picked;
		return {
			related: await this.cards(related),
			upsell: await this.cards(products('upsell')),
			crossSell: await this.cards(products('cross_sell')),
			boughtTogether: await this.cards(products('bought_together')),
		};
	}

	/**
	 * Tops up "You may also like" when fewer than six were picked in the admin: live products
	 * from the product's own category first, then each parent in turn (owner decision 2026-11-09).
	 */
	private async sameCategory(product: Product, exclude: ReadonlySet<string>, wanted: number): Promise<Product[]> {
		const found: Product[] = [];
		const skip = new Set(exclude);
		for (const categoryId of [...product.categoryIds].reverse()) {
			if (found.length >= wanted) break;
			const page = await this.products.list({
				audience: 'public',
				categoryId,
				page: 1,
				pageSize: wanted + skip.size,
			});
			for (const row of page.items) {
				if (found.length >= wanted) break;
				if (skip.has(row.id) || row.type === 'bundle') continue;
				skip.add(row.id);
				found.push(row);
			}
		}
		return found;
	}

	async livePaths(): Promise<{ products: string[]; collections: string[] }> {
		const [products, collections] = await Promise.all([
			this.products.listPublicSlugs(),
			this.placements?.listLivePaths() ?? Promise.resolve([]),
		]);
		return { products, collections };
	}

	/** The live product page a short `/p/<code>` address stands for. Codes are stored as typed, then tried in capitals. */
	async slugForCode(code: string): Promise<string | null> {
		return (
			(await this.products.findPublicSlugBySku(code)) ??
			(code === code.toUpperCase() ? null : await this.products.findPublicSlugBySku(code.toUpperCase()))
		);
	}

	/** Redirects the taxonomy implies: each retired collection and where it now goes. */
	async retiredCollectionRows(): Promise<SeoRedirectRow[]> {
		if (!this.placements) return [];
		const [retired, live] = await Promise.all([
			this.placements.listRetiredPaths(),
			this.placements.listLivePaths(),
		]);
		const liveSet = new Set(live);
		return retired.filter((path) => !liveSet.has(path)).map((path) => retiredCollectionRow(path, liveSet));
	}

	/**
	 * The head data of one public address. A product's and a category's is read from the product or the category itself, as
	 * the shop serves it now: null when it is not on the shop, whatever was stored about the address. The stored row adds
	 * only what search engines may do with it. Any other address has what is stored, or nothing.
	 */
	async seoRoute(path: string, locale: string): Promise<SeoRoute | null> {
		const stored = (await this.seoRoutes?.find(path, locale)) ?? null;
		const [, kind, ...slugs] = path.split('/');
		if (!slugs.length || (kind !== 'product' && kind !== 'collections')) {
			return stored && { ...stored, description: plainText(stored.description) };
		}
		const text = (map?: Record<string, string>) => map?.[locale] || map?.['en'] || '';
		const head =
			kind === 'product' ? await this.productHead(slugs.join('/'), text) : await this.categoryHead(slugs, text);
		return (
			head && {
				id: `seo_${locale}${path.replaceAll('/', '_')}`,
				path,
				locale,
				title: head.title,
				description: plainText(head.description),
				canonicalPath: `/${locale}${head.home}`,
				robots: stored?.robots ?? 'index,follow',
				indexable: stored?.indexable ?? true,
				entityType: kind === 'product' ? 'product' : 'category',
				entityId: head.id,
			}
		);
	}

	private async productHead(slug: string, text: Localise): Promise<PageHead | null> {
		const product = await this.products.findBySlug(slug, 'public');
		return (
			product && {
				id: product.id,
				title: text(product.seo?.title) || text(product.title),
				description: text(product.seo?.description) || text(product.description),
				home: `/product/${slug}`,
			}
		);
	}

	/** A category that stands in several places has one home address; the other places name it as theirs. */
	private async categoryHead(slugs: readonly string[], text: Localise): Promise<PageHead | null> {
		if (!this.placements || !this.categories) return null;
		const placement = await this.placements.findByPath(slugs, 'public');
		if (!placement) return null;
		const category = await this.categories.findById(placement.categoryId);
		const home = placement.isCanonical ? placement : await this.placements.findCanonical(placement.categoryId);
		return {
			id: placement.id,
			title: text(category?.seo?.title) || text(category?.name) || placement.pathLabel,
			description: text(category?.seo?.description),
			home: `/collections/${(home ?? placement).pathSlugs.join('/')}`,
		};
	}

	private async requireLive(slug: string): Promise<Product> {
		const product =
			(await this.products.findBySlug(slug, 'public')) ?? (await this.products.findById(slug, 'public'));
		return shownProduct(product, slug);
	}

	private async cards(products: Product[], known?: ReadonlyMap<string, ProductVariant[]>): Promise<CatalogCard[]> {
		const variants = known ?? (await this.variantsByProduct(products));
		const assets = await this.assetsFor(products.flatMap((product) => productGallery(product).slice(0, 1)));
		// Sets price and stock from their pieces (G02): their cards read the set's own page model.
		const sets = new Map(
			await Promise.all(
				products
					.filter((product) => product.type === 'bundle')
					.map(async (product) => [product.id, await this.bundleFor(product).catch(() => null)] as const),
			),
		);
		return products.map((product) => {
			const card = this.card(product, variants.get(product.id) ?? [], assets);
			const set = sets.get(product.id);
			return set ? setCard(card, set) : card;
		});
	}

	private card(product: Product, rows: ProductVariant[], assets: Map<string, MediaAsset>): CatalogCard {
		const read = productReadModel(product, rows);
		const primary = productGallery(product)[0];
		// As the product page: variants exist when a group is a variation axis, and add-ons are their own groups.
		const roles = new Set(
			(product.optionGroups.length ? product.optionGroups : groupsFromAttributes(product)).map(
				(group) => group.semanticRole,
			),
		);
		return CatalogCard.parse({
			id: product.id,
			slug: product.slug,
			title: localized(product.title),
			path: `/product/${product.slug}`,
			price: read.price,
			badges: [read.badges.primary, read.badges.secondary].filter((badge) => badge !== null),
			lowStockLeft: read.badges.secondary === 'low_stock' ? read.sellable : null,
			sku: read.selected?.sku ?? product.sku,
			image: primary ? this.image(assets.get(primary), ['card'], product.media.versions?.[primary]) : null,
			inStock: read.sellable > 0 || read.madeToOrder,
			madeToOrder: read.madeToOrder,
			soldBy: product.soldBy,
			hasOptions: (roles.has('variation_axis') && rows.length > 0) || roles.has('named_add_on'),
		});
	}

	private async assetsFor(ids: string[]): Promise<Map<string, MediaAsset>> {
		if (!this.media || ids.length === 0) return new Map();
		const assets = await this.media.findManyByIds([...new Set(ids)]);
		return new Map(assets.map((asset) => [asset.id, asset]));
	}

	/** The product's chosen share picture: the widest file of the version chosen, or null when none is set or ready. */
	private async chosenShare(
		product: Product,
	): Promise<{ url: string; width: number; height: number; type: string } | null> {
		const chosen = product.media.shareImage;
		if (!chosen || !this.storage) return null;
		const asset = (await this.assetsFor([chosen.assetId])).get(chosen.assetId);
		if (!asset || asset.deletedAt) return null;
		// Link previews are drawn about 1200 wide: the widest size up to that, else the narrowest above it.
		const fit = (width: number) => (width <= SHARE_WIDTH ? SHARE_WIDTH - width : width);
		const files = asset.derivatives
			.filter((file) => (chosen.versionId ? file.versionId === chosen.versionId : true))
			// Chat apps read JPEG best, so a JPEG size wins.
			.sort(
				(a, b) =>
					Number(b.format === 'image/jpeg') - Number(a.format === 'image/jpeg') ||
					fit(a.width) - fit(b.width),
			);
		const best = files[0];
		return best
			? { url: this.storage.getUrl(best.storageKey), width: best.width, height: best.height, type: best.format }
			: null;
	}

	private image(
		asset: MediaAsset | undefined,
		roles: readonly string[],
		versionId?: string | null,
	): ResolvedImage | null {
		if (!asset || !this.storage) return null;
		const resolved = resolveImage({
			asset,
			getUrl: (key) => this.storage!.getUrl(key),
			locale: 'en',
			fallbackLocale: 'en',
			roles,
			versionId,
		});
		if (!resolved || !roles.some((role) => (resolved.roles[role]?.length ?? 0) > 0)) return null;
		return resolved;
	}
}

/** Products saved before option groups existed: their attributes become variation axes or filter facts. */
function groupsFromAttributes(product: Product): Product['optionGroups'] {
	return product.attributes.map((attribute) => ({
		attributeCode: attribute.code,
		label: attribute.label,
		semanticRole: attribute.usedForVariations ? ('variation_axis' as const) : ('filter_only' as const),
		displayStyle: attribute.terms.some((term) => term.hex) ? ('color_swatch' as const) : ('rectangle' as const),
		requiredSelection: attribute.usedForVariations,
		defaultTermCode: null,
		terms: attribute.terms.map((term, index) => ({
			code: term.code,
			label: term.label,
			isBase: term.isBase,
			...(term.hex ? { hex: term.hex } : {}),
			...(term.swatch ? { swatchAssetId: term.swatch } : {}),
			addonTemplateIds: [],
			requiresMeasurements: false,
			sortOrder: index,
		})),
	}));
}

/** Stored descriptions can hold markup; a search snippet cannot. */
function plainText(html: string): string {
	return html
		.replace(/<[^>]*>/g, ' ')
		.replace(/\s+/g, ' ')
		.trim()
		.slice(0, 160);
}

/** Only the plain first page is worth indexing. */
function isCleanListing(query: CatalogPlacementQuery): boolean {
	const { attribute, price, price_min, price_max, rating, category, sortBy, page } = query;
	return (
		page === 1 && [attribute, price, price_min, price_max, rating, category, sortBy].every((v) => v === undefined)
	);
}

/**
 * A set's card (bundle builder brief G02): a fixed set shows its price with the pieces' total struck; a set with
 * choices shows "From" its lowest full combination. Stock is the set's own (enough of every piece).
 */
export function setCard(card: CatalogCard, set: CatalogPageBundle): CatalogCard {
	const needsSize = set.levels.some((level) =>
		level.items.some((item) => item.variantId === null && item.variants.length > 0),
	);
	const freeChoice = set.levels.some((level) =>
		level.items.some((item) => item.freeWith !== null && !item.freeWith.given && item.freeWith.min > 0),
	);
	const choose = set.fromPrice || set.heading === 'choose' || needsSize || freeChoice;
	return CatalogCard.parse({
		...card,
		price: choose
			? { kind: 'single', sellingINR: set.lowINR, mrpINR: null, percentOff: null }
			: {
					kind: 'single',
					sellingINR: set.priceINR,
					mrpINR: set.separatelyINR > set.priceINR ? set.separatelyINR : null,
					percentOff:
						set.separatelyINR > set.priceINR
							? Math.round(((set.separatelyINR - set.priceINR) / set.separatelyINR) * 100)
							: null,
				},
		inStock: set.buyable,
		set: {
			pieces: Math.max(
				1,
				set.levels.reduce((sum, level) => sum + level.take, 0),
			),
			choose,
		},
	});
}

/**
 * The product a shopper may open, or "not found". Show on shop off (D5): the page is "not found" to shoppers, though
 * the product sells inside sets. Kept out of the async method: V8 counted the branches of a check right after an
 * await as never run (or less than never).
 */
function shownProduct(product: Product | null, slug: string): Product {
	if (!product || !isShownOnShop(product)) throw new NotFoundException(`Product not found: ${slug}`);
	return product;
}
