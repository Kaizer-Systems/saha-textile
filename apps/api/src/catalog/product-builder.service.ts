import { randomUUID } from 'node:crypto';

import { BadRequestException, Inject, Injectable, NotFoundException, Optional } from '@nestjs/common';
import {
	GoLiveResult,
	Product,
	ProductBundle,
	type ProductBundleWrite,
	ProductVariant,
	type MediaAsset,
	type ProductCreate,
} from '@saha-textile/contracts';
import {
	bundleChecks,
	firstMomentOf,
	goLiveGaps,
	indiaMoment,
	isShownOnShop,
	istDay,
	productGallery,
	selectionHash,
	type MediaAssetRepository,
	type BundlePriceMethodRepository,
	type ProductBundleRepository,
	type ProductRepository,
	type ProductVariantRepository,
	type TransactionManagerPort,
	bundleCategories,
} from '@saha-textile/core-domain';

import { codedRefusal } from '../common/coded-refusal';
import { CatalogService, productPath } from './catalog.service';
import { HsnRateCheck } from './hsn-rate-check.service';
import { DateRulesService } from '../date-rules/date-rules.service';
import { LanguageStore } from '../languages/language-store';
import { bundlePhotos } from './bundles/bundle-photos';
import type { BundleReader } from './bundles/bundle-reader';
import {
	BUNDLE_PRICE_METHOD_REPOSITORY,
	BUNDLE_READER,
	MEDIA_ASSET_REPOSITORY,
	PRODUCT_BUNDLE_REPOSITORY,
	PRODUCT_REPOSITORY,
	PRODUCT_VARIANT_REPOSITORY,
	TRANSACTION_MANAGER,
} from '../infra/tokens';
import { HOLDING_NOTHING, PickedCategories, pickedCategoryGone } from './picked-categories';
import { priceNotAllowed, type ProductRights } from './product-rights';
import { addingOnce } from '../common/once/adding-once';
import { stillThere } from '../common/once/still-there';

export const slugFrom = (title: string): string =>
	title
		.toLowerCase()
		.normalize('NFKD')
		.replace(/[^a-z0-9]+/g, '-')
		.replace(/^-+|-+$/g, '');

const BASE_SELECTION = [{ attributeCode: 'base', termCode: 'base' }];

export type BundleWrite = ProductBundleWrite;

/** Creating products, going live and bundles: the admin product builder. */
@Injectable()
export class ProductBuilderService {
	constructor(
		private readonly catalog: CatalogService,
		@Inject(PRODUCT_REPOSITORY) private readonly products: ProductRepository,
		@Inject(PRODUCT_VARIANT_REPOSITORY) private readonly variants: ProductVariantRepository,
		private readonly languages: LanguageStore,
		@Optional() @Inject(MEDIA_ASSET_REPOSITORY) private readonly media: MediaAssetRepository | null = null,
		@Optional()
		@Inject(PRODUCT_BUNDLE_REPOSITORY)
		private readonly bundles: ProductBundleRepository | null = null,
		@Optional()
		@Inject(BUNDLE_PRICE_METHOD_REPOSITORY)
		private readonly methods: BundlePriceMethodRepository | null = null,
		@Optional() @Inject(BUNDLE_READER) private readonly reader: BundleReader | null = null,
		/** Whether each variant's HSN gives a GST rate today. Not optional where the app wires it. */
		@Inject(HsnRateCheck) private readonly hsnRates: Pick<HsnRateCheck, 'ratesToday'> | null = null,
		/** Not optional where the app wires it. */
		@Inject(DateRulesService) private readonly dates: Pick<DateRulesService, 'checkRange'> | null = null,
		/** Not optional where the app wires it. */
		@Inject(PickedCategories) private readonly picked: Pick<PickedCategories, 'holding'> = HOLDING_NOTHING,
		/** Not optional where the app wires it. */
		@Inject(TRANSACTION_MANAGER) private readonly transactions: TransactionManagerPort | null = null,
	) {}

	/** A new product starts disabled with one base row. The form finishes it. */
	async create(asked: ProductCreate, actorUserId: string | null) {
		const slug = await this.freeSlug(slugFrom(asked.title.en));
		const id = `prd_${randomUUID()}`;
		// A bundle has no SKU of its own: a BND number for search (V2, approved 22 Nov 2026).
		const body =
			asked.type === 'bundle' ? { ...asked, sku: await this.nextBundleNumber(), basePriceINR: 0 } : asked;
		const product = Product.parse({
			id,
			type: body.type,
			sku: body.sku,
			title: body.title,
			slug,
			basePriceINR: body.basePriceINR,
			status: 'disabled',
		});
		const base = ProductVariant.parse({
			id: `var_${randomUUID()}`,
			productId: id,
			sku: body.sku,
			status: 'live',
			optionSelections: BASE_SELECTION,
			optionSelectionHash: selectionHash(BASE_SELECTION),
			isBaseVariant: true,
			priceINR: body.basePriceINR,
		});
		const { sku, type } = body;
		return addingOnce(
			this.transactions,
			'product',
			async (context) => {
				await this.products.save(product);
				await this.variants.save(base);
				await this.catalog.record(actorUserId, 'catalog.product.create', id, { sku, type }, undefined, context);
				return { id, slug };
			},
			() => ({ id, number: sku }),
		);
	}

	/** A product just added: the second answer to its save. */
	async created(productId: string) {
		const { id, slug } = stillThere(await this.products.findById(productId, 'admin'));
		return { id, slug };
	}

	/** The next free bundle number: BND-0001, BND-0002… */
	private async nextBundleNumber(): Promise<string> {
		const page = await this.products.list({
			audience: 'admin',
			type: 'bundle',
			page: 1,
			pageSize: 100,
			search: 'BND-',
		});
		const used = page.items.map((row) => Number(/^BND-(\d+)$/.exec(row.sku)?.[1] ?? 0));
		for (let next = Math.max(0, ...used) + 1; ; next += 1) {
			const sku = `BND-${String(next).padStart(4, '0')}`;
			if (
				!(await this.products.list({ audience: 'admin', search: sku, page: 1, pageSize: 1 })).items.some(
					(row) => row.sku === sku,
				)
			) {
				return sku;
			}
		}
	}

	/** The first free address from this base: `saree`, then `saree-2`, `saree-3`… */
	async freeSlug(base: string): Promise<string> {
		if (!base)
			throw new BadRequestException(
				codedRefusal('english_name_needed', 'A product needs an English name', 'title'),
			);
		for (let attempt = 1; ; attempt += 1) {
			const slug = attempt === 1 ? base : `${base}-${attempt}`;
			if (!(await this.products.findBySlug(slug, 'admin'))) return slug;
		}
	}

	/**
	 * The one check behind Go Live, whether pressed on the form or in the list. `inStep` runs in the step that puts the
	 * product live, for a launch that notes it there; when it throws, the product stays as it was.
	 */
	async goLive(idOrSlug: string, actorUserId: string | null, inStep?: () => Promise<void>): Promise<GoLiveResult> {
		const product = await this.catalog.getProduct(idOrSlug, 'admin');
		if (product.status === 'discontinued') {
			throw new BadRequestException(
				codedRefusal('product_discontinued', 'A discontinued product cannot go live', 'status'),
			);
		}
		const gaps = [...(await this.gapsFor(product)), ...(await this.bundleGaps(product))];
		if (gaps.length) return GoLiveResult.parse({ live: false, gaps });
		const goesLive = product.status !== 'live';
		const next: Product = goesLive
			? {
					...product,
					status: 'live',
					lifecycle: {
						...product.lifecycle,
						liveAt: product.lifecycle.liveAt ?? new Date().toISOString(),
					},
				}
			: product;
		const bundle = product.type === 'bundle' ? await this.bundles?.findByProductId(product.id, 'admin') : null;
		const setGoesLive = bundle && bundle.status !== 'live' ? bundle : null;
		if (goesLive || setGoesLive) {
			const stored = await this.catalog.inTransaction(async (context) => {
				// Only as it was checked: one saved since then is checked again below, as it stands now.
				const live = goesLive
					? await this.products.change(product, next, { while: { updatedAt: product.updatedAt }, context })
					: product;
				if (!live) return null;
				await inStep?.();
				// The set follows its product onto the shop.
				if (setGoesLive) await this.bundles?.putLive(setGoesLive.id, context);
				// The sets holding it can be made now, and a set's own stock, read before this, may have moved since.
				await this.catalog.askForSets(product.id);
				if (goesLive) {
					// Its address is a page now: an old address of another product, or a row somebody typed, ends here.
					if (isShownOnShop(live))
						await this.catalog.followAddresses(
							{ moves: [], live: [productPath(live)], about: { reason: 'slug_change' } },
							actorUserId,
							context,
						);
					await this.catalog.record(
						actorUserId,
						'catalog.product.go-live',
						product.id,
						{ sku: product.sku },
						undefined,
						context,
					);
				}
				return live;
			});
			if (!stored) return this.goLive(product.id, actorUserId, inStep);
			if (goesLive) await this.catalog.syncSaved(product, stored);
		}
		return GoLiveResult.parse({ live: true, gaps: [] });
	}

	/** What stops a product going live, without changing it: the launch event's readiness check. */
	async gapsFor(product: Product): Promise<GoLiveResult['gaps']> {
		const rows = await this.variants.listForProduct(product.id, 'admin');
		const primary = productGallery(product)[0];
		const asset = primary ? await this.media?.findById(primary) : null;
		const gaps = goLiveGaps({
			product,
			variants: rows,
			locales: this.languages.shop(),
			assetAlt: () => assetAlt(asset),
			primaryRoles: asset ? asset.derivatives.map((row) => row.role) : null,
			faq: product.faqEnabled ? await this.catalog.productFaq(product.id) : [],
			// Brief 26 B8: an empty product HSN follows its main category's.
			categoryHsn: (await this.catalog.mainCategoryOf(product))?.hsnCode ?? null,
			hsnRates: await this.hsnRates?.ratesToday(),
			addonTemplateFound: product.addonTemplateCode
				? await this.catalog.hasAddonTemplate(product.addonTemplateCode)
				: undefined,
		});
		return gaps;
	}

	/**
	 * A bundle's own checks before Go Live (rev 1 S6/S7, rev 3 C09): levels and pieces, the price method's inputs, and
	 * a set that would cost more than its pieces. Each error is a gap named `bundle:<code>`.
	 */
	async bundleGaps(product: Product): Promise<GoLiveResult['gaps']> {
		if (product.type !== 'bundle' || !this.bundles || !this.reader) return [];
		const bundle = await this.bundles.findByProductId(product.id, 'admin');
		if (!bundle) return [{ field: 'bundle:no_levels', locale: null }];
		const resolved = await this.reader.resolve(bundle);
		const checkItem = (item: (typeof resolved.levels)[number]['items'][number]) => ({
			key: item.key,
			live: item.live,
			isBundle: item.isBundle,
			inStock: item.capacity >= 1,
		});
		const checks = bundleChecks({
			bundle: this.reader.toQuote(resolved),
			levels: resolved.levels.map((level) => ({
				code: level.code,
				take: level.take,
				items: level.items.map(checkItem),
			})),
			extras: resolved.extras.map(checkItem),
			methodActive: resolved.method?.active ?? false,
			dearerReason: bundle.dearerReason,
		});
		return checks
			.filter((check) => check.severity === 'error')
			.map((check) => ({ field: `bundle:${check.code}${check.level ? `:${check.level}` : ''}`, locale: null }));
	}

	async bundle(idOrSlug: string) {
		const product = await this.catalog.getProduct(idOrSlug, 'admin');
		return (await this.requireBundles().findByProductId(product.id, 'admin')) ?? null;
	}

	/**
	 * Saves the builder's Build and Price rules tabs (bundle builder brief, approved 2026-11-22). A bundle may not hold
	 * a bundle (DEC-BUNDLE-NESTING), every item must exist, and the price method must exist. The worked-out stock is
	 * saved with it, and the set follows its product's status. Its product shows the photos of its pieces (A5, A08):
	 * its gallery is saved in the same step.
	 */
	async saveBundle(
		idOrSlug: string,
		body: BundleWrite,
		actorUserId: string | null,
		/** The person's price right (the route passes it; a script passes none and is not checked). */
		rights?: ProductRights,
	) {
		const bundles = this.requireBundles();
		const product = await this.catalog.getProduct(idOrSlug, 'admin');
		if (product.type !== 'bundle') throw new BadRequestException('Only a bundle product has a bundle');
		const itemIds = [
			...new Set([...body.levels.flatMap((level) => level.items), ...body.extras].map((item) => item.productId)),
		];
		for (const id of itemIds) {
			if (id === product.id)
				throw new BadRequestException(
					codedRefusal('set_inside_itself', 'A bundle may not contain itself', 'levels'),
				);
			if (await bundles.isBundleProduct(id))
				throw new BadRequestException(
					codedRefusal('set_inside_a_set', 'A bundle may not contain a bundle', 'levels'),
				);
			const target = await this.products.findById(id, 'admin');
			if (!target)
				throw new NotFoundException(
					codedRefusal('picked_product_not_found', 'A chosen product does not exist', 'levels'),
				);
			if (target.type === 'bundle')
				throw new BadRequestException(
					codedRefusal('set_inside_a_set', 'A bundle may not contain a bundle', 'levels'),
				);
		}
		const methodGone = () =>
			new BadRequestException(
				codedRefusal('picked_price_method_not_found', 'Choose how the set is priced', 'pricing.methodId'),
			);
		if (this.methods && !(await this.methods.findById(body.pricing.methodId))) throw methodGone();
		const existing = await bundles.findByProductId(product.id, 'admin');
		// Field rule (ROLES-A change 5): how a set is priced is a price. Without Change prices the pricing must come
		// back as stored (a new bundle's first pricing needs the permission).
		if (rights && !rights.price && JSON.stringify(body.pricing) !== JSON.stringify(existing?.pricing ?? null))
			throw priceNotAllowed('pricing');
		const next = ProductBundle.parse({
			...body,
			saleWindow: await this.saleWindow(body.saleWindow, existing?.saleWindow),
			id: existing?.id ?? `bnd_${randomUUID()}`,
			productId: product.id,
			stock: null,
			status: product.status === 'live' ? 'live' : 'draft',
		});
		const saved = { ...next };
		let gallery = productGallery(product);
		if (this.reader) {
			const resolved = await this.reader.resolve(next);
			saved.stock = this.reader.stock(resolved, product.lowStockThreshold);
			gallery = bundlePhotos(resolved).map((photo) => photo.assetId);
		}
		await this.catalog.inTransaction(async (context) => {
			if (!(await this.holdPriceMethod(body.pricing.methodId))) throw methodGone();
			// Every category a step is filled from is there, as every product picked for one is.
			await this.picked.holding(
				bundleCategories(saved),
				() => pickedCategoryGone('levels'),
				() => bundles.save(saved),
			);
			if (gallery.join() !== productGallery(product).join())
				await this.catalog.changeProduct(
					product,
					{ ...product, imageMode: 'simple', media: { ...product.media, gallery } },
					context,
				);
			// Its pieces' stock was read before this save: the worker works it out once more after it.
			await this.catalog.askForSets(product.id);
			await this.catalog.record(
				actorUserId,
				'catalog.bundle.save',
				product.id,
				{ levels: body.levels.length, extras: body.extras.length, method: body.pricing.methodId },
				undefined,
				context,
			);
		});
		return saved;
	}

	/**
	 * Holds the price method of a set, in the step that saves the set: a method deleted at the same moment meets the hold
	 * (`BundlePriceMethodRepository.hold`). False when it is gone.
	 */
	async holdPriceMethod(id: string): Promise<boolean> {
		return this.methods ? this.methods.hold(id) : true;
	}

	/**
	 * The days a set is sold on, whole ones in India: from the first moment of one to 11:59 pm of the other. Only a day
	 * that changed is judged.
	 */
	private async saleWindow(
		sent: ProductBundle['saleWindow'],
		saved: ProductBundle['saleWindow'] | undefined,
	): Promise<ProductBundle['saleWindow']> {
		const daysOf = (window: typeof saved) => ({
			from: window?.from ? istDay(window.from) : null,
			to: window?.to ? istDay(window.to) : null,
		});
		const { from, to } = daysOf(sent);
		await this.dates?.checkRange(
			{ from: 'bundle.sellsFrom', to: 'bundle.sellsUntil' },
			{ from, to },
			{ person: null, saved: daysOf(saved), paths: { from: 'saleWindow.from', to: 'saleWindow.to' } },
		);
		return sent && { from: from && firstMomentOf(from), to: to && indiaMoment(to, '23:59') };
	}

	private requireBundles(): ProductBundleRepository {
		if (!this.bundles) throw new NotFoundException('Bundles are unavailable');
		return this.bundles;
	}
}

function assetAlt(asset: MediaAsset | null | undefined): Readonly<Record<string, string>> | null {
	return asset ? asset.text.alt : null;
}
