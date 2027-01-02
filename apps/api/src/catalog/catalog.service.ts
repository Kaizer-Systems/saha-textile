import {
	BadRequestException,
	ConflictException,
	Inject,
	Injectable,
	Logger,
	NotFoundException,
	Optional,
} from '@nestjs/common';
import {
	AdminProductDetail,
	AdminProductList,
	AdminReplacementTarget,
	CatalogBadgeCode,
	FaqEntry,
	ProductRelation,
	type AddonTemplateWrite,
	type AdminProductListQuery,
	type AuditLog,
	type Category,
	type MediaAsset,
	type Product,
	type ProductMerchandisingWrite,
	type ProductOptionGroup,
	type ProductTagChange,
	type ProductVariant,
	mainCategoryId,
	type SeoRedirect,
	type SeoRedirectWrite,
} from '@saha-textile/contracts';
import {
	attributesPickedAnew,
	isShownOnShop,
	optionGroupsAsSaved,
	picturesOfForm,
	quoteBundle,
	withCorrections,
	type ProductBundleRepository,
	swatchesLeftBehind,
	normaliseSourcePath,
	productGallery,
	mrpPriceINR,
	resolveImage,
	namedSkus,
	sellingPriceINR,
	skusWithoutPrice,
	type AddonTemplateRepository,
	type AttributeChangeRepository,
	type AttributeDefinitionRepository,
	requestSearchSync,
	SEARCH_AT_ONCE,
	type SearchOutboxRepository,
	type SearchPort,
	valueSearchWords,
	type StockAlertRepository,
	type StockMovedQueue,
	type AuditLogRepository,
	type CatalogAudience,
	type CategoryPlacementRepository,
	type CategoryRepository,
	type FaqRepository,
	type MediaAssetRepository,
	type Paginated,
	type ProductFilter,
	type ProductRelationRepository,
	type ProductRepository,
	type ProductTagRepository,
	type ProductVariantRepository,
	type SeoRedirectRepository,
	type OrderRepository,
	soldByChangeProblem,
	type StockReadRepository,
	type StoragePort,
	type TransactionContext,
	type WaitingMessage,
	type TransactionManagerPort,
} from '@saha-textile/core-domain';
import { randomUUID } from 'node:crypto';

import { productReadModel, skuView } from './catalog-read-model';
import { HsnRateCheck } from './hsn-rate-check.service';
import { priceNotAllowed, type ProductRights, publishNotAllowed } from './product-rights';
import { type AddressChange, followAddresses, saveOldAddress, typedRowsGone } from './old-addresses';
import { applyProductContent, syncVariantRows, tagsAfter } from './product-content';
import type { BundleReader } from './bundles/bundle-reader';
import { SearchVocabularyService } from './search-vocabulary.service';
import {
	BUNDLE_READER,
	ADDON_TEMPLATE_REPOSITORY,
	AUDIT_LOG_REPOSITORY,
	CATEGORY_PLACEMENT_REPOSITORY,
	CATEGORY_REPOSITORY,
	FAQ_REPOSITORY,
	MEDIA_ASSET_REPOSITORY,
	PRODUCT_REPOSITORY,
	PRODUCT_RELATION_REPOSITORY,
	PRODUCT_VARIANT_REPOSITORY,
	ATTRIBUTE_CHANGE_REPOSITORY,
	ATTRIBUTE_DEFINITION_REPOSITORY,
	SEARCH_OUTBOX,
	SEARCH_PORT,
	SEO_REDIRECT_REPOSITORY,
	STOCK_ALERT_REPOSITORY,
	STORAGE_PORT,
	TRANSACTION_MANAGER,
	LANGUAGE_COVERAGE_REPOSITORY,
	ORDER_REPOSITORY,
	STOCK_READ_REPOSITORY,
	PRODUCT_BUNDLE_REPOSITORY,
	PRODUCT_TAG_REPOSITORY,
	SALE_PRICE_BOOK,
} from '../infra/tokens';
import type { SalePriceBook } from '../events/sale-price-book';
import type { LanguageCoverageRepository } from '@saha-textile/core-domain';
import { codedRefusal, refuseOlderCopy } from '../common/coded-refusal';
import { TRENDING_TOPIC } from '../common/change-topics';
import { ChangeSignals } from '../infra/cluster/change-signals';
import { WaitingMediaJobs } from '../infra/waiting-media-jobs';
import { missingFilter } from '../languages/missing-filter';
import { everyPage } from '../common/every-page';

/** A product's page on the shop, without its language. */
export const productPath = (product: Pick<Product, 'slug'>): string => `/product/${product.slug}`;

const replacementNotLive = (): BadRequestException =>
	new BadRequestException(
		codedRefusal('replacement_not_live', 'The replacement must be a live product or collection', 'replacementPath'),
	);

/** What a row somebody typed was written for. */
const TYPED: Pick<SeoRedirect, 'reason' | 'entityType' | 'entityId'> = { reason: 'manual' };

const RELATION_TYPES = ['related', 'upsell', 'cross_sell'] as const;

/** Every swatch picture a product's values hold. */
const swatchIdsOf = (product: Pick<Product, 'optionGroups'>): (string | undefined)[] =>
	product.optionGroups.flatMap((group) => group.terms.map((term) => term.swatchAssetId));

@Injectable()
export class CatalogService {
	private readonly logger = new Logger(CatalogService.name);

	constructor(
		@Inject(PRODUCT_REPOSITORY) private readonly products: ProductRepository,
		@Inject(CATEGORY_REPOSITORY) private readonly categories: CategoryRepository,
		@Inject(PRODUCT_VARIANT_REPOSITORY) private readonly variants: ProductVariantRepository,
		@Inject(SEO_REDIRECT_REPOSITORY) private readonly redirects: SeoRedirectRepository,
		@Optional()
		@Inject(ADDON_TEMPLATE_REPOSITORY)
		private readonly addons: AddonTemplateRepository | null = null,
		@Optional() @Inject(AUDIT_LOG_REPOSITORY) private readonly audit: AuditLogRepository | null = null,
		@Optional() @Inject(TRANSACTION_MANAGER) private readonly transactions: TransactionManagerPort | null = null,
		@Optional()
		@Inject(PRODUCT_RELATION_REPOSITORY)
		private readonly relations: ProductRelationRepository | null = null,
		@Optional()
		@Inject(CATEGORY_PLACEMENT_REPOSITORY)
		private readonly placements: CategoryPlacementRepository | null = null,
		@Optional() @Inject(MEDIA_ASSET_REPOSITORY) private readonly media: MediaAssetRepository | null = null,
		@Optional() @Inject(STORAGE_PORT) private readonly storage: StoragePort | null = null,
		@Optional() @Inject(SEARCH_PORT) private readonly search: SearchPort | null = null,
		@Optional() @Inject(STOCK_ALERT_REPOSITORY) private readonly stockAlerts: StockAlertRepository | null = null,
		@Optional()
		@Inject(ATTRIBUTE_DEFINITION_REPOSITORY)
		private readonly attributes: AttributeDefinitionRepository | null = null,
		// Named outright: a `| null` type is recorded as Object, which Nest cannot resolve.
		@Optional() @Inject(SearchVocabularyService) private readonly vocabulary: SearchVocabularyService | null = null,
		@Optional() @Inject(FAQ_REPOSITORY) private readonly faqs: FaqRepository | null = null,
		@Optional() @Inject(WaitingMediaJobs) private readonly mediaJobs: WaitingMediaJobs | null = null,
		@Optional()
		@Inject(SEARCH_OUTBOX)
		private readonly searchOutbox:
			(SearchOutboxRepository & Pick<StockMovedQueue, 'requestStockMoved'>) | null = null,
		@Optional()
		@Inject(LANGUAGE_COVERAGE_REPOSITORY)
		private readonly coverage: LanguageCoverageRepository | null = null,
		@Optional() @Inject(STOCK_READ_REPOSITORY) private readonly stockRead: StockReadRepository | null = null,
		@Optional() @Inject(ORDER_REPOSITORY) private readonly orders: OrderRepository | null = null,
		@Optional() @Inject(BUNDLE_READER) private readonly bundleReader: BundleReader | null = null,
		@Optional()
		@Inject(PRODUCT_BUNDLE_REPOSITORY)
		private readonly bundleRepo: ProductBundleRepository | null = null,
		/** Every API copy starts its Trending lists afresh when a product comes onto or leaves the shop. */
		@Optional() @Inject(ChangeSignals) private readonly signals: ChangeSignals | null = null,
		/** Whether a live product's HSN gives a GST rate today. Not optional where the app wires it. */
		@Inject(HsnRateCheck) private readonly hsnRates: Pick<HsnRateCheck, 'refuseUnratedSave'> | null = null,
		/** Staff's tags, and the running sales' prices. Neither is optional where the app wires it. */
		@Inject(PRODUCT_TAG_REPOSITORY)
		private readonly tags: Pick<ProductTagRepository, 'hold' | 'idsNamed' | 'changeOnProduct'> | null = null,
		@Inject(SALE_PRICE_BOOK) private readonly sales: Pick<SalePriceBook, 'changed'> | null = null,
		/** The changes of attributes that products have yet to follow. Not optional where the app wires it. */
		@Inject(ATTRIBUTE_CHANGE_REPOSITORY)
		private readonly attributeChanges: Pick<AttributeChangeRepository, 'corrections'> | null = null,
	) {}

	/**
	 * Puts tags on a product and takes others off, in the caller's transaction; the rest of its tags stay as they are,
	 * also one that was put on after the form was opened. Each new one is held first, so none can be deleted in the same
	 * moment; one already gone is left out.
	 */
	async changeTags(productId: string, change: ProductTagChange): Promise<void> {
		if (!this.tags) return;
		const putOn = await this.tags.hold(change.putOn);
		await this.tags.changeOnProduct(productId, { putOn, takeOff: change.takeOff });
	}

	/** Holds categories in the caller's transaction and answers those still there (`CategoryRepository.hold`). */
	holdCategories(ids: readonly string[], context?: TransactionContext): Promise<string[]> {
		return this.categories.hold(ids, context);
	}

	/**
	 * What the product is filed in as stored now. The categories a save files it in newly are held first, each once, and one
	 * deleted meanwhile refuses the save. A save that adds none holds nothing, so such saves never wait for one another.
	 */
	async holdNewCategories(before: Product, after: Product, context?: TransactionContext): Promise<string[]> {
		const filedUnder = (await this.products.storedCategoryIds?.(before.id)) ?? before.categoryIds;
		const added = [...new Set(after.categoryIds.filter((id) => !filedUnder.includes(id)))];
		if (added.length && (await this.holdCategories(added, context)).length < added.length)
			throw new BadRequestException(
				codedRefusal('product_category_missing', 'One of these categories was deleted', 'categoryIds'),
			);
		return filedUnder;
	}

	/**
	 * Products whose categories or tags changed may have joined or left a running sale: every API copy reads the sale
	 * prices again, and search takes them from there.
	 */
	async pricesMoved(productIds: readonly string[]): Promise<void> {
		await this.sales?.changed();
		await this.searchNow(productIds);
	}

	/** Whether a save changed what a sale chooses its products by. */
	private regrouped(before: Product, after: Product): boolean {
		const groups = (product: Product) =>
			JSON.stringify([[...product.categoryIds].sort(), [...product.tags].sort()]);
		return groups(before) !== groups(after);
	}

	/** A saved product in search; its sale price is read again first when the save may have changed it. */
	async syncSaved(before: Product, after: Product): Promise<void> {
		if (this.regrouped(before, after)) await this.sales?.changed();
		await this.syncSearch(after);
		// It came onto the shop or left it: the Trending lists every copy keeps may hold it, or miss it.
		if (isShownOnShop(before) !== isShownOnShop(after)) await this.signals?.bump(TRENDING_TOPIC);
	}

	/** P11: the unit is fixed once the product has stock, stock history or orders. */
	private async soldByFacts(product: Product, rows: readonly ProductVariant[]) {
		const hasStock = rows.some((row) => row.stock.quantity > 0 || row.stock.held > 0);
		const moved = this.stockRead
			? await this.stockRead.withMovements(rows.map((row) => row.id))
			: new Set<string>();
		const hasOrders = this.orders ? await this.orders.hasLinesFor(product.id) : false;
		return { hasStock, hasMovements: moved.size > 0, hasOrders };
	}

	/** Stock, stock history and orders: what keeps a product from ever being deleted (bulk Delete, Q1 = A). */
	async deletionFacts(product: Product) {
		return this.soldByFacts(product, await this.variants.listForProduct(product.id, 'admin'));
	}

	/**
	 * Take off shop: a live product stays saved with everything in it, but the shop and search stop
	 * showing it until it goes live again. Its old links answer "not found" meanwhile.
	 */
	async takeOff(product: Product, actorUserId: string | null): Promise<Product> {
		const next: Product = {
			...product,
			status: 'disabled',
			lifecycle: { ...product.lifecycle, disabledAt: new Date().toISOString() },
		};
		const stored = await this.inTransaction(async (context) => {
			const off = await this.products.change(product, next, { while: { status: product.status }, context });
			// Taken off or discontinued by somebody else since it was read: it stays as they left it.
			if (!off) return null;
			// The sets holding it can no longer be made, so they are worked out again too.
			await this.searchOutbox?.requestStockMoved([product.id], new Date());
			await this.record(
				actorUserId,
				'catalog.product.take-off',
				product.id,
				{ sku: product.sku },
				undefined,
				context,
			);
			return off;
		});
		if (!stored) return this.getProduct(product.id, 'admin');
		await this.syncSaved(product, stored);
		return stored;
	}

	/** Saves what a step changes of a product (`ProductRepository.change`); one deleted meanwhile is not found. */
	async changeProduct(before: Product, after: Product, context?: TransactionContext): Promise<Product> {
		const stored = await this.products.change(before, after, { context });
		if (!stored) throw new NotFoundException(codedRefusal('product_not_found', 'Product not found', 'product'));
		return stored;
	}

	/**
	 * Deletes a product that never went live, was never stocked and is on no order, in one step with all that is its
	 * own: its rows, its set, its questions and the links it offers. They are listed in the step, so that one a save
	 * adds at the same moment goes with it. The caller has checked that it may, and only the product it checked goes: one
	 * that somebody put live, or stocked, since it was read stays.
	 */
	async removeNeverLive(product: Product, actorUserId: string | null): Promise<void> {
		const { bundleRepo, faqs, relations } = this;
		await this.inTransaction(async (context) => {
			const { updatedAt } = product;
			if (!(await this.products.change(product, product, { while: { updatedAt }, context })))
				throw new ConflictException(
					codedRefusal('stale_revision', 'Someone else changed this product first', 'product'),
				);
			await this.variants.deleteForProduct(product.id, context);
			if (bundleRepo && product.type === 'bundle') {
				const set = await bundleRepo.findByProductId(product.id, 'admin');
				if (set) await bundleRepo.deleteById(set.id, context);
			}
			if (faqs)
				for (const { id, productIds } of await faqs.listForProduct(product.id))
					if (productIds.length === 1) await faqs.deleteById(id);
			if (relations) {
				for (const relationType of RELATION_TYPES) {
					const offered = await relations.listForProduct({
						sourceProductId: product.id,
						relationType,
						audience: 'admin',
						pageSize: 100,
					});
					for (const row of offered) await relations.deleteById(row.id);
				}
				// Others stop offering it as related, upsell or cross-sell.
				await relations.disableForTarget(product.id);
			}
			await this.products.deleteById(product.id);
			await this.record(
				actorUserId,
				'catalog.product.delete',
				product.id,
				{ sku: product.sku, title: product.title.en },
				undefined,
				context,
			);
		});
	}

	/** A copy gets the original's own questions and the products it offers (related, upsell, cross-sell). */
	async copyExtras(fromId: string, toId: string): Promise<void> {
		const ids = await this.manualRelationIds(fromId);
		for (const relationType of RELATION_TYPES)
			await this.replaceManualRelations(toId, relationType, ids[relationType]);
		if (!this.faqs) return;
		for (const { createdAt: _created, updatedAt: _updated, ...entry } of await this.faqs.listForProduct(fromId)) {
			await this.faqs.save(FaqEntry.parse({ ...entry, id: `faq_${randomUUID()}`, productIds: [toId] }));
		}
	}

	/** The main category's HSN and returnability, the defaults the form shows (F02, PD3). */
	async mainCategoryOf(product: Product) {
		const id = mainCategoryId(product.categoryIds);
		const category = id ? await this.categories.findById(id) : null;
		return category
			? {
					id: category.id,
					name: category.name.en ?? Object.values(category.name)[0] ?? category.slug,
					hsnCode: category.hsnCode ?? null,
					returnable: category.returnable,
					shipping: category.shipping ?? null,
				}
			: null;
	}

	/** A product's own FAQ questions, any status, in display order (the form and Go Live). */
	async productFaq(productId: string): Promise<FaqEntry[]> {
		return this.faqs ? this.faqs.listForProduct(productId) : [];
	}

	/**
	 * The FAQ tab's questions become product-scoped FAQ entries, so they also show in the FAQ
	 * screen. Saved in the form's order; a question removed from the form is deleted, unless an
	 * editor has since pointed it at other products too. Blank rows are skipped.
	 */
	/** A bundle's FAQ's tab saves its questions the same way as the product form (bundle builder brief A05). */
	saveProductFaq(productId: string, rows: NonNullable<ProductMerchandisingWrite['content']>['faq']) {
		return this.syncProductFaq(productId, rows);
	}

	private async syncProductFaq(productId: string, rows: NonNullable<ProductMerchandisingWrite['content']>['faq']) {
		if (!this.faqs) return;
		const existing = await this.faqs.listForProduct(productId);
		const known = new Set(existing.map((entry) => entry.id));
		const kept = new Set<string>();
		const filled = rows.filter((row) =>
			[...Object.values(row.question), ...Object.values(row.answer)].some((value) => value.trim()),
		);
		for (const [index, row] of filled.entries()) {
			const id = row.id && known.has(row.id) ? row.id : `faq_${randomUUID()}`;
			kept.add(id);
			const clean = (text: Readonly<Record<string, string>>) =>
				Object.fromEntries(Object.entries(text).map(([locale, value]) => [locale, value.trim()]));
			await this.faqs.save(
				FaqEntry.parse({
					id,
					question: { en: '', ...clean(row.question) },
					answer: { en: '', ...clean(row.answer) },
					scope: 'product',
					categoryIds: [],
					productIds: [productId],
					displayOrder: index,
					status: 'live',
				}),
			);
		}
		for (const entry of existing) {
			if (!kept.has(entry.id) && entry.productIds.length === 1) await this.faqs.deleteById(entry.id);
		}
	}

	listProducts(filter: ProductFilter): Promise<Paginated<Product>> {
		return this.products.list({ ...filter, audience: filter.audience ?? 'public' });
	}

	/**
	 * Resolves a product for the given audience. A non-live product is indistinguishable
	 * from a missing one to a public caller — same 404, no "exists but hidden" signal.
	 */
	async getProduct(idOrSlug: string, audience: CatalogAudience = 'public'): Promise<Product> {
		const byId = await this.products.findById(idOrSlug, audience);
		const product = byId ?? (await this.products.findBySlug(idOrSlug, audience));
		if (!product) throw new NotFoundException(codedRefusal('product_not_found', 'Product not found', 'product'));
		return product;
	}

	getCategoryTree(): Promise<Category[]> {
		return this.categories.tree();
	}

	async getCategory(slug: string): Promise<Category> {
		const category = await this.categories.findBySlug(slug);
		if (!category) throw new NotFoundException(`Category not found: ${slug}`);
		return category;
	}

	listRedirects(): Promise<SeoRedirect[]> {
		return this.redirects.list();
	}

	/**
	 * Saves by source path, so editing a row updates it: over the copy its form was filled from, an older one is refused,
	 * and so is a new row for an address that has one. Rows that pointed at this source are repointed, which keeps every
	 * old address one hop from its page. A row keeps what it was written for, also one the shop wrote itself (a renamed
	 * product's); a new one was typed by a person.
	 */
	async saveRedirect(
		{ expectedUpdatedAt, ...input }: SeoRedirectWrite,
		actorUserId: string | null = null,
	): Promise<SeoRedirect> {
		const sourcePath = normaliseSourcePath(input.sourcePath);
		let saved: SeoRedirect | undefined;
		try {
			await this.inTransaction(async (context) => {
				const stored = await this.redirects.findBySource(sourcePath, context);
				refuseOlderCopy(expectedUpdatedAt, stored?.updatedAt ?? null);
				const { reason, entityType, entityId } = stored ?? TYPED;
				const about = { reason, entityType, entityId };
				const row = await saveOldAddress(this.redirects, { ...input, ...about, sourcePath }, context);
				await this.record(
					actorUserId,
					'catalog.redirect.save',
					row.id,
					{ sourcePath: row.sourcePath, statusCode: row.statusCode, targetPath: row.targetPath ?? null },
					undefined,
					context,
				);
				saved = row;
			});
		} catch (error) {
			if (error instanceof Error && error.message === 'redirect loop') {
				throw new BadRequestException(
					codedRefusal('redirect_would_loop', 'That redirect would loop', 'targetPath'),
				);
			}
			throw error;
		}
		return saved as unknown as SeoRedirect;
	}

	/**
	 * The old addresses follow pages that moved or came onto the shop (`followAddresses`), in the step that saves the
	 * page, and so does the page a discontinued product sends its visitors to. A row somebody typed that goes for it is
	 * named in the edit log, with where it led.
	 */
	async followAddresses(
		change: AddressChange,
		actorUserId: string | null,
		context?: TransactionContext,
	): Promise<void> {
		for (const row of typedRowsGone(await followAddresses(this.redirects, change, context)))
			await this.record(actorUserId, 'catalog.redirect.remove', row.sourcePath, row, undefined, context);
		if (change.moves.length) await this.products.followReplacements(change.moves, context);
	}

	/**
	 * Hides a product and writes its 410, or its 301 when a replacement is named,
	 * in the same transaction. The replacement must be a live product or collection.
	 */
	async discontinue(idOrSlug: string, replacementPath: string | null, actorUserId: string | null = null) {
		const product = await this.getProduct(idOrSlug, 'admin');
		const chosen = replacementPath ? await this.liveReplacement(replacementPath, product.slug) : null;
		const replacement = chosen?.target ?? null;
		const next: Product = {
			...product,
			status: 'discontinued',
			lifecycle: { ...product.lifecycle, discontinuedAt: new Date().toISOString() },
			// Copied value, kept as it was chosen on purpose: what a visitor follows is the row for the old address below,
			// and that one is pointed at the replacement's new address in the step that gives it one (`followAddresses`).
			replacementTarget: replacement,
		};
		const statusCode = replacement ? 301 : 410;
		const targetPath = replacement?.path ?? null;
		const stored = await this.inTransaction(async (context) => {
			// Held in the step, so that a collection is not chosen while it is deleted (`leaveCollections`).
			if (chosen?.categoryId && !(await this.holdCategories([chosen.categoryId], context)).length)
				throw replacementNotLive();
			const gone = await this.changeProduct(product, next, context);
			await saveOldAddress(
				this.redirects,
				{
					// Its address as it is now, also when it was given another since it was read.
					sourcePath: `/product/${gone.slug}`,
					statusCode,
					...(targetPath ? { targetPath } : {}),
					reason: 'product_archived',
					entityType: 'product',
					entityId: product.id,
				},
				context,
			);
			// Auto-pause: other products stop offering this one as related, upsell or cross-sell. Copied value (the link's
			// status), for good on purpose: a discontinued product never comes back. One taken off the shop keeps its links,
			// which the shop leaves out until it is live again.
			await this.relations?.disableForTarget(product.id);
			// In the same transaction, so a committed change is never missing from the queue, for its sets as well.
			await this.searchOutbox?.requestStockMoved([product.id], new Date());
			await this.record(
				actorUserId,
				'catalog.product.discontinue',
				product.id,
				{ statusCode, targetPath },
				undefined,
				context,
			);
			return gone;
		});
		await this.syncSaved(product, stored);
		return { slug: stored.slug, statusCode, targetPath };
	}

	/**
	 * Refuses a replacement that is not a live product or collection, or is the product itself. With a collection comes
	 * its category.
	 */
	async liveReplacement(
		path: string,
		ownSlug: string,
	): Promise<{ target: NonNullable<Product['replacementTarget']>; categoryId?: string }> {
		const [, kind, ...rest] = path.split('/');
		if (kind === 'product') {
			const slug = rest[0] ?? '';
			const target = slug === ownSlug ? null : await this.products.findBySlug(slug, 'public');
			if (target) return { target: { kind: 'product', path } };
		} else if (kind === 'collections' && this.placements) {
			const placement = await this.placements.findByPath(rest, 'public');
			if (placement) return { target: { kind: 'collection', path }, categoryId: placement.categoryId };
		}
		throw replacementNotLive();
	}

	/**
	 * Old addresses that lead to one of these collections, about to be deleted, say that the page is gone, instead of
	 * leading to one that is not there: the address a category had before it was renamed, one somebody typed, and that of
	 * a discontinued product, which stands as if no collection had been chosen.
	 */
	async leaveCollections(paths: readonly string[], context?: TransactionContext): Promise<void> {
		const sentThere = (await this.redirects.list(context)).filter(
			({ targetPath }) => targetPath && paths.includes(targetPath),
		);
		for (const { targetPath: _gone, ...row } of sentThere)
			await this.redirects.save({ ...row, statusCode: 410 }, context);
		await this.products.leaveCollection(
			sentThere.flatMap(({ entityType, entityId }) => (entityType === 'product' && entityId ? [entityId] : [])),
			context,
		);
	}

	async adminList(query: AdminProductListQuery): Promise<AdminProductList> {
		const page = await this.products.list({
			audience: 'admin',
			search: query.search,
			// The search box finds products by a tag's name too; the names live on the tags, not on the products.
			...(query.search && this.tags ? { searchTagIds: await this.tags.idsNamed(query.search) } : {}),
			...(query.tag ? { tagIds: [query.tag] } : {}),
			status: query.status,
			...(query.type ? { type: query.type } : {}),
			...(query.shop ? { shop: query.shop } : {}),
			page: query.page,
			pageSize: query.pageSize,
			...(await missingFilter(this.coverage, 'products', query.missing, query.ids)),
		});
		const bundleInfo = await this.bundleRows(page.items.filter((product) => product.type === 'bundle'));
		const rows = await Promise.all(
			page.items.map(async (product) => ({
				product,
				variants: await this.variants.listForProduct(product.id, 'admin'),
			})),
		);
		const assets = await this.assetsFor(rows.flatMap((row) => row.product.media.gallery.slice(0, 1)));
		return AdminProductList.parse({
			items: rows.map(({ product, variants }) => ({
				id: product.id,
				slug: product.slug,
				sku: product.sku,
				title: product.title.en,
				status: product.status,
				featured: product.featured,
				sellingFromINR: variants.length
					? Math.min(...variants.map((row) => sellingPriceINR(row.priceINR, row.salePriceINR)))
					: product.basePriceINR,
				stock: variants.reduce((sum, row) => sum + row.stock.quantity, 0),
				variantCount: variants.length,
				thumbnailUrl: this.thumbnail(assets.get(product.media.gallery[0] ?? '')),
				wasLive: isPublished(product),
				type: product.type,
				showOnShop: product.showOnShop !== false,
				bundle: bundleInfo.get(product.id) ?? null,
			})),
			total: page.total,
			page: page.page,
			pageSize: page.pageSize,
		});
	}

	/** Products › Bundles (B1–B3): each bundle's levels, set price today and worked-out stock. */
	private async bundleRows(products: readonly Product[]) {
		const out = new Map<string, NonNullable<AdminProductList['items'][number]['bundle']>>();
		if (!this.bundleReader || !this.bundleRepo || products.length === 0) return out;
		const bundles = await this.bundleRepo.listByProductIds(products.map((product) => product.id));
		for (const bundle of bundles) {
			const product = products.find((row) => row.id === bundle.productId);
			const resolved = await this.bundleReader.resolve(bundle);
			const quote = quoteBundle(this.bundleReader.toQuote(resolved));
			const choices = resolved.levels.some((level) => level.items.length > level.take);
			out.set(bundle.productId, {
				levels: bundle.levels.length,
				choices,
				setPriceINR: quote.ok ? quote.totalINR : null,
				fromPrice: choices,
				stock: bundle.stock ?? this.bundleReader.stock(resolved, product?.lowStockThreshold ?? null),
			});
		}
		return out;
	}

	/**
	 * What each variant's values are called: as on the product. A variant that was switched off together with its value
	 * keeps that value's name from the attribute itself, or its code once it was deleted there too, so that somebody can
	 * still tell which one it is and put it back on sale. What is no attribute (`base`, the one row of a product without
	 * options) has no name here: that row goes by the product's own.
	 */
	private async valueNames(product: Product, variants: readonly ProductVariant[]): Promise<Map<string, string>> {
		const names = new Map(
			product.optionGroups.flatMap((group) =>
				group.terms.map((term) => [`${group.attributeCode}:${term.code}`, term.label.en] as const),
			),
		);
		const lost = variants
			.flatMap((row) => row.optionSelections)
			.filter((one) => !names.has(`${one.attributeCode}:${one.termCode}`));
		for (const attribute of new Set(lost.map((one) => one.attributeCode))) {
			const known = await this.attributes?.findByCode(attribute);
			if (!known) continue;
			for (const { termCode } of lost.filter((one) => one.attributeCode === attribute))
				names.set(
					`${attribute}:${termCode}`,
					known.terms.find((term) => term.code === termCode)?.label.en ?? termCode,
				);
		}
		return names;
	}

	async adminDetail(idOrSlug: string): Promise<AdminProductDetail> {
		const product = await this.getProduct(idOrSlug, 'admin');
		const variants = await this.variants.listForProduct(product.id, 'admin');
		const facts = await this.soldByFacts(product, variants);
		const relationIds = await this.manualRelationIds(product.id);
		const termLabel = await this.valueNames(product, variants);
		return AdminProductDetail.parse({
			id: product.id,
			slug: product.slug,
			sku: product.sku,
			title: product.title.en,
			type: product.type,
			status: product.status,
			published: isPublished(product),
			featured: product.featured,
			showOnShop: product.showOnShop !== false,
			freeWith: product.freeWith ?? null,
			tags: product.tags,
			madeToOrder: product.madeToOrder,
			estimatedDeliveryText: product.estimatedDeliveryText?.en ?? null,
			lowStockThreshold: product.lowStockThreshold,
			pinnedBadges: product.pinnedBadges.filter(isBadgeCode),
			hiddenBadges: product.hiddenBadges.filter(isBadgeCode),
			addonPriceINR: product.addonPriceINR,
			replacementPath: product.replacementTarget?.path ?? null,
			shipping: product.shippingDefaults,
			shippingCharges: product.shippingCharges ?? null,
			freeShipping: product.freeShipping ?? false,
			hsnCode: product.hsnCode,
			soldBy: product.soldBy,
			soldByLocked: facts.hasStock || facts.hasMovements || facts.hasOrders,
			returnable: product.returnable,
			mainCategory: await this.mainCategoryOf(product),
			metre: {
				shortestCutTenths: product.shortestCutTenths,
				quickLengths: product.quickLengths,
				widthInches: product.widthInches,
				weightPerMetreGrams: product.weightPerMetreGrams,
			},
			content: {
				title: product.title,
				shortDescription: product.shortDescription,
				description: product.description ?? {},
				metaTitle: product.seo?.title ?? {},
				metaDescription: product.seo?.description ?? {},
				estimatedDeliveryText: product.estimatedDeliveryText ?? {},
				sareeLengthM: product.sareeLengthM ?? null,
				blousePieceM: product.blousePieceM ?? null,
				categoryIds: product.categoryIds,
				optionGroups: product.optionGroups,
				addonTemplateCode: product.addonTemplateCode ?? null,
				imageMode: product.imageMode,
				gallery: product.media.gallery,
				compound: product.media.compound,
				altOverrides: product.media.altOverrides,
				versions: product.media.versions,
				shareImage: product.media.shareImage ?? null,
				faqEnabled: product.faqEnabled,
				faq: (await this.productFaq(product.id)).map((entry) => ({
					id: entry.id,
					question: entry.question,
					answer: entry.answer,
				})),
			},
			images: await this.imageTiles(
				product,
				variants.flatMap((row) => row.media?.primaryAssetId ?? []),
			),
			relatedProductIds: relationIds.related,
			upsellProductIds: relationIds.upsell,
			crossSellProductIds: relationIds.cross_sell,
			videos: product.videos,
			updatedAt: product.updatedAt ?? null,
			variants: variants.map((row) => ({
				id: row.id,
				sku: row.sku,
				label:
					row.optionSelections
						.map((selection) => termLabel.get(`${selection.attributeCode}:${selection.termCode}`))
						.filter(Boolean)
						.join(' / ') || product.title.en,
				isBase: row.isBaseVariant,
				mrpINR: mrpPriceINR(row.priceINR, row.compareAtPriceINR, row.salePriceINR) ?? row.compareAtPriceINR,
				sellingINR: sellingPriceINR(row.priceINR, row.salePriceINR),
				quantity: row.stock.quantity,
				held: row.stock.held,
				inOrders: row.stock.reserved,
				freeToSell: row.stock.quantity - row.stock.held - row.stock.reserved,
				available: row.status === 'live',
				weightGrams: row.shippingProfile?.weightGrams ?? null,
				lengthCm: row.shippingProfile?.lengthCm ?? null,
				widthCm: row.shippingProfile?.widthCm ?? null,
				heightCm: row.shippingProfile?.heightCm ?? null,
				barcode: row.barcode ?? null,
				hsnCode: row.taxProfile?.hsnCode ?? null,
				image: row.media?.primaryAssetId
					? { assetId: row.media.primaryAssetId, versionId: row.media.primaryVersionId }
					: null,
			})),
		});
	}

	/** Live products and live collections, the only targets a replacement may name. */
	async replacementTargets(): Promise<AdminReplacementTarget[]> {
		const [products, paths] = await Promise.all([
			everyPage((page) => this.products.list({ audience: 'public', ...page })),
			this.placements?.listLivePaths() ?? Promise.resolve([]),
		]);
		return [
			...products.map((product) =>
				AdminReplacementTarget.parse({
					kind: 'product',
					path: `/product/${product.slug}`,
					label: product.title.en,
				}),
			),
			...paths.map((path) =>
				AdminReplacementTarget.parse({ kind: 'collection', path: `/collections/${path}`, label: path }),
			),
		];
	}

	/**
	 * Option groups with the names the attributes have now, in the running step (`optionGroupsAsSaved`). The attributes in
	 * `held` are held: a new name given to one at the same moment reaches this product too, or this step runs again.
	 */
	private async optionsNamedNow(
		product: Product,
		asked: ProductOptionGroup[],
		held: (stored: ProductOptionGroup[]) => string[],
		context?: TransactionContext,
	): Promise<ReturnType<typeof optionGroupsAsSaved>> {
		if (!this.attributes) return { groups: asked, gone: null };
		const stored = (await this.products.storedOptionGroups?.(product.id, context)) ?? product.optionGroups;
		await this.attributes.hold(held(stored), context);
		const codes = asked.map((group) => group.attributeCode);
		const gone = await this.picturesGone(picturesOfForm(asked, stored));
		const named = optionGroupsAsSaved(asked, stored, await this.attributes.listByCodes(codes, context), gone);
		// A changed attribute's products follow it part by part. One that is saved before its turn has come takes the new
		// names here, so it takes the corrected shades, pictures and second lines too: never one without the other.
		const waiting = (await this.attributeChanges?.corrections(codes, context)) ?? [];
		return { ...named, groups: withCorrections(named.groups, waiting) };
	}

	/** Those of these pictures that Media no longer has, in the running step. */
	private async picturesGone(ids: readonly string[]): Promise<Set<string>> {
		if (!ids.length || !this.media) return new Set();
		const there = (await this.media.findManyByIds(ids)).filter((asset) => !asset.deletedAt).map(({ id }) => id);
		return new Set(ids.filter((id) => !there.includes(id)));
	}

	/**
	 * The option groups of a save of the product form, in its step. A form that left them alone writes none; one that
	 * changed them still holds the names of the moment it was opened, so those come from the attributes. A value deleted
	 * from its attribute is refused where the save picks it or changes it.
	 */
	private async optionsToSave(
		before: Product,
		asked: ProductOptionGroup[],
		context?: TransactionContext,
	): Promise<ProductOptionGroup[]> {
		if (JSON.stringify(asked) === JSON.stringify(before.optionGroups)) return asked;
		const pickedAnew = (stored: ProductOptionGroup[]) => attributesPickedAnew(asked, stored);
		const { groups, gone } = await this.optionsNamedNow(before, asked, pickedAnew, context);
		if (gone)
			throw new BadRequestException(
				codedRefusal('product_value_missing', 'This value was deleted from its attribute', 'optionGroups', {
					...gone,
				}),
			);
		return groups;
	}

	/** A product's options for a copy of it, in the copy's step: every attribute is new on the copy, so all are held. */
	async optionsToCopy(product: Product, context?: TransactionContext): Promise<ProductOptionGroup[]> {
		const every = () => product.optionGroups.map((group) => group.attributeCode);
		return (await this.optionsNamedNow(product, product.optionGroups, every, context)).groups;
	}

	/**
	 * Saves the admin product form. Status is live or disabled; discontinuing is its own
	 * action. A published product keeps its SKUs, and every variant row is written.
	 */
	async updateMerchandising(
		idOrSlug: string,
		body: ProductMerchandisingWrite,
		actorUserId: string | null = null,
		/** The person's price and publish rights (the route passes them; a job or a script passes none and is not checked). */
		rights?: ProductRights,
	): Promise<{ id: string; slug: string }> {
		const product = await this.getProduct(idOrSlug, 'admin');
		// Field rule: taking a product off the shop, or hiding it, needs Put products live or take them off.
		if (rights && !rights.publish) {
			if (body.status !== product.status && product.status !== 'draft') throw publishNotAllowed('status');
			if (body.showOnShop !== undefined && body.showOnShop !== product.showOnShop)
				throw publishNotAllowed('showOnShop');
		}
		// Field rule: the add-on price needs Change prices (each variant's prices are checked below, row by row).
		if (rights && !rights.price && body.addonPriceINR !== (product.addonPriceINR ?? null))
			throw priceNotAllowed('addonPriceINR');
		if (product.status === 'discontinued') {
			throw new BadRequestException(
				codedRefusal('product_discontinued', 'A discontinued product cannot be edited here', 'status'),
			);
		}
		if (body.status === 'live' && product.status !== 'live') {
			throw new BadRequestException(
				codedRefusal('product_use_go_live', 'Use Go Live, which checks that the product is ready', 'status'),
			);
		}
		const published = isPublished(product);
		if (published && body.sku !== product.sku) {
			throw new BadRequestException(
				codedRefusal('published_sku_kept', 'A published product keeps its SKU', 'sku', { sku: product.sku }),
			);
		}
		// Free items are real products (P8): never the product itself, never a bundle, never missing.
		for (const item of body.freeWith?.items ?? []) {
			if (item.productId === product.id)
				throw new BadRequestException(
					codedRefusal('product_free_with_itself', 'A product cannot be free with itself', 'freeWith'),
				);
			const target = await this.products.findById(item.productId, 'admin');
			if (!target)
				throw new NotFoundException(
					codedRefusal('picked_product_not_found', 'A chosen product does not exist', 'freeWith'),
				);
			if (target.type === 'bundle')
				throw new BadRequestException(
					codedRefusal('free_item_is_bundle', 'A bundle cannot be a free item', 'freeWith'),
				);
		}
		const rows = new Map((await this.variants.listForProduct(product.id, 'admin')).map((row) => [row.id, row]));
		const soldBy = body.soldBy ?? product.soldBy;
		if (soldBy !== product.soldBy) {
			const problem = soldByChangeProblem({
				from: product.soldBy,
				to: soldBy,
				...(await this.soldByFacts(product, [...rows.values()])),
			});
			if (problem) throw new BadRequestException(codedRefusal(problem.code, problem.detail, 'soldBy'));
		}
		const metre = body.metre ?? {
			shortestCutTenths: product.shortestCutTenths,
			quickLengths: product.quickLengths,
			widthInches: product.widthInches,
			weightPerMetreGrams: product.weightPerMetreGrams,
		};
		if (soldBy === 'metre' && (metre.shortestCutTenths === null || metre.weightPerMetreGrams === null)) {
			throw new BadRequestException(
				codedRefusal(
					'metre_fields_needed',
					'Fabric sold by the metre needs a shortest cut and a weight per metre',
					'metre',
				),
			);
		}
		const nextRows: ProductVariant[] = body.variants.map((write) => {
			const row = rows.get(write.id);
			if (!row)
				throw new BadRequestException(
					codedRefusal('variant_not_found', 'A variant of the form does not exist', 'variants'),
				);
			if (published && write.sku !== row.sku) {
				throw new BadRequestException(
					codedRefusal('published_sku_kept', 'A published variant keeps its SKU', 'variants', {
						sku: row.sku,
					}),
				);
			}
			const discounted = write.mrpINR !== null && write.sellingINR < write.mrpINR;
			// Field rule: a variant's prices as they would be saved, against the stored row.
			if (
				rights &&
				!rights.price &&
				((write.mrpINR ?? write.sellingINR) !== row.priceINR ||
					(discounted ? write.sellingINR : null) !== (row.salePriceINR ?? null))
			)
				throw priceNotAllowed('variants');
			return {
				...row,
				sku: write.sku,
				status: write.available ? 'live' : 'disabled',
				priceINR: write.mrpINR ?? write.sellingINR,
				compareAtPriceINR: write.mrpINR,
				salePriceINR: discounted ? write.sellingINR : null,
				barcode: write.barcode,
				// Stock moves only through stock documents (purchases and stock brief, F01): the typed
				// quantity the form still sends is ignored; held and on-hand stay as the ledger left them.
				stock: row.stock,
				shippingProfile: {
					weightGrams: write.weightGrams,
					lengthCm: write.lengthCm,
					widthCm: write.widthCm,
					heightCm: write.heightCm,
				},
				taxProfile: { hsnCode: write.hsnCode, taxClassId: row.taxProfile?.taxClassId ?? null },
				// The variant's own picture, shown first when it is chosen (owner, 17 Nov).
				media:
					write.image === undefined
						? row.media
						: {
								primaryAssetId: write.image?.assetId ?? null,
								primaryVersionId: write.image?.versionId ?? null,
							},
			};
		});
		const now = new Date().toISOString();
		const priced = [...rows.values()].map((row) => nextRows.find((next) => next.id === row.id) ?? row);
		const live = priced.filter((row) => row.status === 'live');
		const selling = (live.length ? live : priced).map((row) => sellingPriceINR(row.priceINR, row.salePriceINR));
		const next: Product = {
			...product,
			sku: body.sku,
			slug: body.slug ?? product.slug,
			status: body.status,
			lifecycle: {
				...product.lifecycle,
				liveAt: product.lifecycle.liveAt ?? (body.status === 'live' ? now : null),
				disabledAt:
					body.status === 'disabled' && product.status !== 'disabled' ? now : product.lifecycle.disabledAt,
			},
			featured: body.featured,
			showOnShop: body.showOnShop === undefined ? product.showOnShop : body.showOnShop,
			freeWith: body.freeWith === undefined ? product.freeWith : body.freeWith,
			tags: tagsAfter(product.tags, body.tagChange),
			madeToOrder: body.madeToOrder,
			estimatedDeliveryText: body.estimatedDeliveryText
				? { ...(product.estimatedDeliveryText ?? {}), en: body.estimatedDeliveryText }
				: null,
			lowStockThreshold: body.lowStockThreshold,
			pinnedBadges: body.pinnedBadges,
			hiddenBadges: body.hiddenBadges,
			addonPriceINR: body.addonPriceINR,
			shippingDefaults: body.shipping,
			shippingCharges: body.shippingCharges === undefined ? product.shippingCharges : body.shippingCharges,
			freeShipping: body.freeShipping === undefined ? product.freeShipping : body.freeShipping,
			hsnCode: body.hsnCode,
			soldBy,
			returnable: body.returnable === undefined ? product.returnable : body.returnable,
			...(soldBy === 'metre'
				? {
						shortestCutTenths: metre.shortestCutTenths,
						quickLengths: metre.quickLengths,
						widthInches: metre.widthInches,
						weightPerMetreGrams: metre.weightPerMetreGrams,
					}
				: {}),
			basePriceINR: selling.length ? Math.min(...selling) : product.basePriceINR,
			onSale: live.some((row) => row.salePriceINR !== null && row.salePriceINR < row.priceINR),
			...(body.content ? applyProductContent(product, body.content) : {}),
			...(body.videos ? { videos: body.videos } : {}),
		};
		// Units received and "back in stock" are set by purchase entries: this form never changes stock (F01).
		const renamed = next.slug !== product.slug;
		if (renamed && (await this.products.findBySlug(next.slug, 'admin'))) {
			throw new BadRequestException(codedRefusal('web_address_taken', 'That address is already taken', 'slug'));
		}
		// The rows the options add or switch off, worked out once: they are saved below, and their prices checked here.
		const synced = body.content ? syncVariantRows(next, priced) : [];
		if (next.status === 'live' && next.type !== 'bundle') {
			const after = [...priced.filter((row) => !synced.some((other) => other.id === row.id)), ...synced];
			// Someone without Change prices can't put right one that was left unpriced before: only what this save adds counts.
			const before = rights && !rights.price ? skusWithoutPrice([...rows.values()]) : [];
			const unpriced = skusWithoutPrice(after).filter((sku) => !before.includes(sku));
			if (unpriced.length)
				throw new BadRequestException(
					codedRefusal('product_no_price', `No selling price: ${namedSkus(unpriced)}`, 'variants', {
						sku: namedSkus(unpriced),
					}),
				);
		}
		// What is on sale must be able to go on a tax invoice: a code with no GST rate is refused here, not after a sale.
		if (next.status === 'live')
			await this.hsnRates?.refuseUnratedSave(
				{
					product,
					variants: [...rows.values()],
					categoryHsn: (await this.mainCategoryOf(product))?.hsnCode ?? null,
				},
				{
					product: next,
					variants: priced,
					categoryHsn: (await this.mainCategoryOf(next))?.hsnCode ?? null,
				},
			);
		const saving = await this.inTransaction(async (context) => {
			// A template named now is held first, so it can't be deleted in the same moment. One already gone stays savable.
			const template = next.addonTemplateCode;
			if (
				template &&
				template !== product.addonTemplateCode &&
				this.addons &&
				!(await this.addons.claim(template))
			)
				throw new BadRequestException(
					codedRefusal('addon_template_missing', 'That add-on template was deleted', 'addonTemplateCode'),
				);
			const filedUnder = await this.holdNewCategories(product, next, context);
			// What the form leaves as it was is not written: a purchase entry, an attribute or the weekly badges may have
			// changed it since it was read.
			const optionGroups = await this.optionsToSave(product, next.optionGroups, context);
			const saved = await this.products.change(
				product,
				{ ...next, optionGroups },
				{
					// A new address leaves its old one a row: the one it has now, not one somebody else changed meanwhile.
					while: { status: product.status, ...(renamed ? { slug: product.slug } : {}) },
					context,
				},
			);
			if (!saved) return null;
			if (body.tagChange) await this.changeTags(product.id, body.tagChange);
			for (const row of nextRows) await this.variants.save(row);
			for (const row of synced) await this.variants.save(row);
			// With the product or not at all: its own questions, and the products it offers.
			if (body.content) await this.syncProductFaq(product.id, body.content.faq);
			await this.replaceManualRelations(product.id, 'related', body.relatedProductIds);
			await this.replaceManualRelations(product.id, 'upsell', body.upsellProductIds);
			await this.replaceManualRelations(product.id, 'cross_sell', body.crossSellProductIds);
			// One locale-free row: the resolver gives each language its own target.
			if (renamed || (isShownOnShop(next) && !isShownOnShop(product)))
				await this.followAddresses(
					{
						moves: renamed ? [{ from: productPath(product), to: productPath(next) }] : [],
						live: isShownOnShop(next) ? [productPath(next)] : [],
						about: { reason: 'slug_change', entityType: 'product', entityId: product.id },
					},
					actorUserId,
					context,
				);
			// In the same transaction, so a committed change is never missing from the queue. The sets holding it are
			// worked out again as well: its price or status may change what they can make (V3), and so may a category it
			// entered or left, for the sets filled from one.
			await this.askForSets(
				product.id,
				filedUnder.filter((id) => !next.categoryIds.includes(id)),
				context,
			);
			await this.record(
				actorUserId,
				'catalog.product.save',
				product.id,
				{
					sku: next.sku,
					status: next.status,
					variants: nextRows.map((row) => ({
						sku: row.sku,
						priceINR: row.priceINR,
						salePriceINR: row.salePriceINR,
					})),
				},
				priceDiffs(rows, nextRows),
				context,
			);
			const forWorker = [
				...(await this.keepMainPhotoSizes(next, context)),
				...(await this.keepLeftBehindSwatches(swatchIdsOf(product), swatchIdsOf(saved), context)),
			];
			return { stored: { ...saved, tags: next.tags }, forWorker };
		});
		// It went live, was taken off, was discontinued or was given another address since it was read: the save is judged
		// again as it stands now.
		if (!saving) return this.updateMerchandising(product.id, body, actorUserId, rights);
		await this.syncSaved(product, saving.stored);
		await this.sendMediaJobs(saving.forWorker);
		return { id: product.id, slug: saving.stored.slug };
	}

	/**
	 * Swatch pictures a save leaves behind (owner, 22 Nov 2026): each is written down for the worker in the step of that
	 * save (`context`), and handed over after it (`sendMediaJobs`). The worker deletes one for good only when it is a
	 * swatch cut that nothing uses any more. Photos and library pictures are never deleted this way.
	 */
	async keepLeftBehindSwatches(
		before: readonly (string | undefined)[],
		after: readonly (string | undefined)[],
		context: TransactionContext | undefined,
	): Promise<readonly WaitingMessage[]> {
		const jobs = swatchesLeftBehind(before, after).map((assetId) => ({ type: 'drop-cut' as const, assetId }));
		return this.mediaJobs ? this.mediaJobs.keep(jobs, context) : [];
	}

	/** Hands the worker what a save wrote down for it. The save stands, and its answer comes, also while Redis is away. */
	async sendMediaJobs(waiting: readonly WaitingMessage[]): Promise<void> {
		await this.mediaJobs?.send(waiting);
	}

	/**
	 * The index is derived and rebuildable, so a failed update never fails the save. With the
	 * search change queue, the change waits there until search takes it.
	 */
	async syncSearch(product: Product): Promise<void> {
		if (this.searchOutbox) return this.sendToSearch([product.id]);
		try {
			if (isShownOnShop(product)) await this.indexLive([product]);
			else await this.search?.removeProduct(product.id);
		} catch (error) {
			this.logger.warn(`Search index not updated for ${product.id}: ${String(error)}`);
		}
	}

	/**
	 * Search at once, right after the step that asked for these products (`askForSearch`): the first of them, so that this
	 * copy never holds the products of a whole shop. The worker sends the rest from the queue in its next passes.
	 */
	async searchNow(productIds: readonly string[]): Promise<void> {
		const first = [...new Set(productIds)].slice(0, SEARCH_AT_ONCE);
		if (!first.length) return;
		if (this.searchOutbox) return this.sendToSearch(first);
		await this.indexLive((await this.productsById(first)).filter((product) => isShownOnShop(product)));
	}

	/**
	 * Queues the products' search changes and sends them at once; what search refuses waits for the worker. Copied value:
	 * the products are read here, once they are in the queue, so whatever was saved last goes out, also by somebody else
	 * since the save that asks for it.
	 */
	private async sendToSearch(ids: readonly string[]): Promise<void> {
		const outbox = this.searchOutbox;
		const search = this.search;
		if (!outbox || !search) return;
		let stored: Promise<Map<string, Product>> | null = null;
		const readAgain = async () => new Map((await this.productsById(ids)).map((product) => [product.id, product]));
		try {
			const result = await requestSearchSync(
				{
					outbox,
					loadProduct: async (id) => (await (stored ??= readAgain())).get(id),
					apply: async (live, removed) => {
						await this.indexLive(live);
						for (const id of removed) await search.removeProduct(id);
					},
					now: () => new Date(),
				},
				ids,
			);
			if (result.failed) this.logger.warn(`Search update waits in the queue for ${result.failed} product(s)`);
		} catch (error) {
			// Even the queue or the products are unreachable: what was queued waits, and the nightly check repairs the rest.
			this.logger.warn(`Search change not queued for ${ids.join(', ')}: ${String(error)}`);
		}
	}

	private async productsById(ids: readonly string[]): Promise<Product[]> {
		return (await this.products.list({ audience: 'admin', ids, page: 1, pageSize: ids.length })).items;
	}

	private async indexLive(products: readonly Product[]): Promise<void> {
		if (!this.search || !products.length) return;
		const [variants, tree, definitions, vocabulary] = await Promise.all([
			this.variants.listForProducts(
				products.map((product) => product.id),
				'public',
			),
			this.categories.tree(),
			this.attributes?.listAll() ?? Promise.resolve([]),
			this.vocabulary?.current() ?? Promise.resolve(null),
		]);
		const names = new Map(tree.map((row) => [row.id, Object.values(row.name)]));
		await this.search.indexProducts(
			products.map((product) => ({
				product,
				variants: variants.filter((row) => row.productId === product.id),
				categoryNames: product.categoryIds.flatMap((id) => names.get(id) ?? []),
				searchWords: valueSearchWords(product, definitions),
				searchTerms: vocabulary?.wordsFor(product) ?? [],
				showFirst: vocabulary?.showsFirst(product) ?? false,
			})),
		);
	}

	/**
	 * Asks for the sets this product reaches (itself, when it is a set) to be worked out again: its price, status or
	 * make-up changed what they can make. Call it inside the transaction of the change (`inTransaction`).
	 *
	 * The worker finds the sets by the product as it is then, once this change is final. The categories the product leaves
	 * with it (`leftCategoryIds`) go with the request, for the sets filled from one of them.
	 */
	async askForSets(
		productId: string,
		leftCategoryIds: readonly string[] = [],
		context?: TransactionContext,
	): Promise<void> {
		await this.searchOutbox?.requestStockMoved([productId], new Date(), context, leftCategoryIds);
	}

	/**
	 * Asks for these products' search entries to be written again. Call it inside the transaction of the change that
	 * moves what the entries copy (a sale price, a tag, a rating, a name): the two are saved together, so a server that
	 * stops right after the commit loses nothing. The worker reads the products, prices and words as they are then.
	 */
	async askForSearch(productIds: readonly string[]): Promise<void> {
		await this.searchOutbox?.request([...new Set(productIds)], new Date());
	}

	async inTransaction<T>(write: (context?: TransactionContext) => Promise<T>): Promise<T> {
		return this.transactions ? this.transactions.withTransaction(write) : write();
	}

	private async manualRelationIds(sourceProductId: string) {
		const ids = { related: [] as string[], upsell: [] as string[], cross_sell: [] as string[] };
		if (!this.relations) return ids;
		for (const relationType of RELATION_TYPES) {
			const rows = await this.relations.listForProduct({
				sourceProductId,
				relationType,
				audience: 'admin',
				pageSize: 100,
			});
			ids[relationType] = rows.filter((row) => row.source === 'manual').map((row) => row.targetId);
		}
		return ids;
	}

	/**
	 * The product's first photo gets the sizes only a main photo needs: the 1200×630 link-preview
	 * card, the shopping-feed square and the email thumbnail. The worker marks the photo and makes
	 * them (`processMainPhoto`); a photo already marked is left alone. Written down in the step of the
	 * save, so a saved first photo is never without them, whether the server stops or Redis is away. A
	 * photo that stops being first keeps its extra sizes, which keeps any link already shared working.
	 */
	private async keepMainPhotoSizes(
		product: Product,
		context: TransactionContext | undefined,
	): Promise<readonly WaitingMessage[]> {
		const assetId = productGallery(product)[0];
		if (!assetId || !this.media || !this.mediaJobs) return [];
		const asset = await this.media.findById(assetId);
		if (!asset || asset.servesAsPrimary) return [];
		return this.mediaJobs.keep([{ type: 'reprocess', assetId, reason: 'primary' }], context);
	}

	private async imageTiles(product: Product, variantImages: readonly string[] = []) {
		// Swatch pictures too, so the Options tab can show each value's chosen picture; and the share picture and
		// each variant's own picture (owner, 17 Nov), so their fields show what was chosen.
		const swatches = product.optionGroups.flatMap((group) =>
			group.terms.flatMap((term) => term.swatchAssetId ?? []),
		);
		const share = product.media.shareImage?.assetId ? [product.media.shareImage.assetId] : [];
		const ids = [
			...new Set([...product.media.gallery, ...productGallery(product), ...swatches, ...share, ...variantImages]),
		];
		const assets = await this.assetsFor(ids);
		return ids.flatMap((assetId) => {
			const asset = assets.get(assetId);
			const url = this.thumbnail(asset);
			return asset && url ? [{ assetId, url, width: asset.width, height: asset.height }] : [];
		});
	}

	private async assetsFor(ids: string[]): Promise<Map<string, MediaAsset>> {
		const wanted = [...new Set(ids.filter(Boolean))];
		if (!this.media || wanted.length === 0) return new Map();
		const assets = await this.media.findManyByIds(wanted);
		return new Map(assets.map((asset) => [asset.id, asset]));
	}

	/** List-size pictures for these photos, by photo id (Products › Drafts). */
	async thumbnailsFor(ids: readonly string[]): Promise<Map<string, string | null>> {
		const assets = await this.assetsFor([...ids]);
		return new Map([...ids].map((id) => [id, this.thumbnail(assets.get(id))]));
	}

	private thumbnail(asset: MediaAsset | undefined): string | null {
		if (!asset || !this.storage) return null;
		const storage = this.storage;
		const resolved = resolveImage({
			asset,
			getUrl: (key) => storage.getUrl(key),
			locale: 'en',
			fallbackLocale: 'en',
			roles: ['card'],
		});
		return resolved?.roles['card']?.[0]?.url ?? null;
	}

	private async replaceManualRelations(
		sourceProductId: string,
		relationType: 'related' | 'upsell' | 'cross_sell',
		targets: string[] | undefined,
	) {
		if (!this.relations || !targets) return;
		const existing = await this.relations.listForProduct({
			sourceProductId,
			relationType,
			audience: 'admin',
			pageSize: 100,
		});
		for (const row of existing) {
			if (row.source === 'manual') await this.relations.deleteById(row.id);
		}
		for (const [rank, targetId] of targets.filter(Boolean).slice(0, 12).entries()) {
			if (targetId === sourceProductId) continue;
			await this.relations.save(
				ProductRelation.parse({
					id: `rel_${sourceProductId}_${relationType}_${targetId}`,
					sourceProductId,
					relationType,
					targetType: 'product',
					targetId,
					surfaces: ['product_detail'],
					rank,
					source: 'manual',
					insightSetId: null,
					reason: null,
					startsAt: null,
					endsAt: null,
					status: 'live',
				}),
			);
		}
	}

	async requestStockAlert(idOrSlug: string, variantSku: string, customerId: string | null) {
		if (!customerId) throw new NotFoundException('Sign in to be notified');
		const product = await this.getProduct(idOrSlug, 'public');
		const rows = await this.variants.listForProduct(product.id, 'public');
		const variant = rows.find((row) => row.sku === variantSku);
		if (!variant) throw new NotFoundException(codedRefusal('variant_not_found', 'Variant not found', 'variantSku'));
		await this.stockAlerts?.save({
			customerId,
			productId: product.id,
			variantId: variant.id,
			now: new Date().toISOString(),
		});
		return { ok: true };
	}

	async removeRedirect(sourcePath: string, actorUserId: string | null = null): Promise<void> {
		await this.inTransaction(async (context) => {
			await this.redirects.remove(sourcePath, context);
			await this.record(actorUserId, 'catalog.redirect.remove', sourcePath, { sourcePath }, undefined, context);
		});
	}

	listAddonTemplates() {
		return this.addons?.list() ?? Promise.resolve([]);
	}

	/** Adds a template or saves one, by its code: over the copy its form was filled from, an older one is refused. */
	async saveAddonTemplate({ expectedUpdatedAt, ...input }: AddonTemplateWrite, actorUserId: string | null = null) {
		if (!this.addons) throw new NotFoundException('Add-on templates are unavailable');
		const addons = this.addons;
		return this.inTransaction(async (context) => {
			refuseOlderCopy(expectedUpdatedAt, (await addons.findByCode(input.code))?.updatedAt ?? null);
			const saved = await addons.save(input);
			await this.record(
				actorUserId,
				'catalog.addon-template.save',
				saved.code,
				{ priceINR: saved.priceINR },
				undefined,
				context,
			);
			return saved;
		});
	}

	/** Whether an add-on template is still there: a product whose template is gone can't go live. */
	async hasAddonTemplate(code: string): Promise<boolean> {
		return !this.addons || !!(await this.addons.findByCode(code));
	}

	async removeAddonTemplate(code: string, actorUserId: string | null = null): Promise<void> {
		const addons = this.addons;
		if (!addons) throw new NotFoundException('Add-on templates are unavailable');
		// Counted and deleted in one transaction, so a product saved with it at the same moment is seen (`claim`).
		await this.inTransaction(async (context) => {
			const using = await this.products.usingAddonTemplate(code);
			if (using.count)
				throw new ConflictException(
					codedRefusal(
						'addon_template_in_use',
						`${using.count} products use it: ${namedSkus(using.skus)}`,
						'code',
						{
							count: using.count,
							sku: using.skus.slice(0, 3).join(', '),
						},
					),
				);
			await addons.remove(code);
			await this.record(actorUserId, 'catalog.addon-template.remove', code, { code }, undefined, context);
		});
	}

	async record(
		actorUserId: string | null,
		action: string,
		entityId: string,
		metadata: Record<string, unknown>,
		diffs: AuditLog['diffs'] = [],
		/** The step's own transaction, so that the step and its line are saved together. */
		context?: TransactionContext,
	) {
		if (!this.audit) return;
		const entry: AuditLog = {
			id: `audit_${randomUUID()}`,
			actorUserId,
			targetUserId: null,
			audience: 'admin',
			action,
			entityType: 'catalog',
			entityId,
			severity: 'info',
			retentionTier: 'catalog_admin',
			diffs,
			metadata,
			requestId: null,
			ipHash: null,
			userAgentHash: null,
			createdAt: new Date().toISOString(),
		};
		await this.audit.append(entry, context);
	}

	/**
	 * Card and product-page read model. The variant matrix stays off the card;
	 * the product page names the selected SKU.
	 */
	async productRead(slug: string, variantSku?: string) {
		const product = await this.getProduct(slug, 'public');
		const rows = await this.variants.listForProduct(product.id, 'public');
		const read = productReadModel(product, rows, variantSku);
		return {
			slug: product.slug,
			path: `/product/${product.slug}`,
			price: read.price,
			badges: read.badges,
			madeToOrder: read.madeToOrder,
			selected: read.selected ? skuView(read.selected, read.madeToOrder) : null,
			unknownVariant: read.unknownVariant,
		};
	}
}

function isPublished(product: Product): boolean {
	return product.status === 'live' || product.lifecycle.liveAt !== null;
}

function isBadgeCode(code: string): code is CatalogBadgeCode {
	return CatalogBadgeCode.safeParse(code).success;
}

/**
 * Brief 26 AU2: each variant's price and sale price changed by a save, before and after, so the audit trail and its
 * "Price changes" report show them (a new variant's prices count as changed from nothing).
 */
export function priceDiffs(
	before: ReadonlyMap<string, Pick<ProductVariant, 'priceINR' | 'salePriceINR'>>,
	after: readonly Pick<ProductVariant, 'id' | 'sku' | 'priceINR' | 'salePriceINR'>[],
): AuditLog['diffs'] {
	return after.flatMap((row) => {
		const was = before.get(row.id);
		return (
			[
				['price', 'priceINR'],
				['sale price', 'salePriceINR'],
			] as const
		)
			.map(([name, key]) => ({ field: `${row.sku}: ${name}`, before: was?.[key] ?? null, after: row[key] }))
			.filter((d) => d.before !== d.after);
	});
}
