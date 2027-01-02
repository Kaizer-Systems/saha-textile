import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import {
	AuditLogModel,
	CategoryModel,
	CommissionRuleSetModel,
	CouponModel,
	DATA_MIGRATIONS,
	FaqEntryModel,
	MongoCategoryPlacementRepository,
	MongoCategoryRepository,
	MongoProductRepository,
	PageLayoutRevisionModel,
	PriceZoneModel,
	ProductBundleModel,
	SavedBlockModel,
	SearchTermModel,
	SeoRedirectModel,
	ShippingExceptionModel,
	ShippingRuleSetModel,
	ShopEventModel,
	SiteSettingModel,
} from '@saha-textile/adapters-db-mongo';
import {
	AdminCategoryWrite,
	type CategoryUseKind,
	CommissionRuleSetSave,
	CouponWrite,
	CreateLayoutRequest,
	DraftProductFromLine,
	FaqEntry,
	FaqUpdate,
	PriceZoneWrite,
	ProductBundleWrite,
	ProductCreate,
	SaveBlockRequest,
	SaveLayoutDraft,
	SearchTermWrite,
	ShippingExceptionWrite,
	ShippingRuleSetSave,
	ShopEventCreate,
} from '@saha-textile/contracts';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { CatalogService } from '../src/catalog/catalog.service';
import { ContentService } from '../src/catalog/content.service';
import { ProductBuilderService } from '../src/catalog/product-builder.service';
import { SearchTermsService } from '../src/catalog/search-terms.service';
import { StorefrontSettingsService } from '../src/catalog/storefront-settings.service';
import { TaxonomyService } from '../src/catalog/taxonomy.service';
import { CommissionRulesService } from '../src/commission/commission-rules.service';
import { EventsAdminService } from '../src/events/events-admin.service';
import { CouponsService } from '../src/orders-setup/coupons.service';
import { ZonesService } from '../src/orders-setup/zones.service';
import { PageBlocksService } from '../src/page-builder/page-blocks.service';
import { PageBuilderService } from '../src/page-builder/page-builder.service';
import { PurchaseItemsService } from '../src/purchasing/purchase-items.service';
import { ShippingAdminService } from '../src/shipping/shipping-admin.service';
import { bootOn, canRun, OWNER_ID, refusal, service, shutDown } from './accuracy/boot';

/**
 * A category is not deleted while something in use still names it, and the refusal says what and which, also when it is
 * named at the same moment: on the whole API and the replica set. Every way a category comes to be named is raced
 * against the delete, each of the two first once. What stands under a category and what is filed in it is
 * `category-delete-replica-set.test.ts`.
 *
 *   MONGODB_URI=... MONGODB_DB_NAME=saha_textile_category_in_use_test RUN_DB_IT=1 pnpm --filter @saha-textile/api exec vitest run test/category-in-use-replica-set.test.ts
 */
const DATABASE = 'saha_textile_category_in_use_test';

/** Lets one step stand still until the other is done. */
function gate() {
	let open!: () => void;
	const opened = new Promise<void>((resolve) => {
		open = resolve;
	});
	return { open, opened };
}

const text = (en: string) => ({ en, bn: en });
const TEN_OFF = { kind: 'percent' as const, value: 10, skuPrices: {} };
const yearsFromNow = (years: number) => new Date(Date.now() + years * 365 * 86_400_000).toISOString();

describe.skipIf(!canRun())('a category that something else names', { timeout: 120_000 }, () => {
	let app: NestFastifyApplication;
	let round = 0;
	const products = new MongoProductRepository();

	const added = async (name: string) =>
		(
			await service(app, TaxonomyService).saveCategory(
				null,
				AdminCategoryWrite.parse({
					name: { en: name },
					description: {},
					seoTitle: {},
					seoDescription: {},
					slug: `${name.toLowerCase()}-${round}`,
					parentId: null,
					alsoUnder: [],
				}),
				OWNER_ID,
			)
		).id;
	const remove = (id: string) => service(app, TaxonomyService).deleteCategory(id, OWNER_ID);
	const isThere = async (id: string) => Boolean(await CategoryModel.exists({ _id: id }));
	/** What the refusal of a delete says still names the category, or nothing once it is deleted. */
	const said = (deleting: Promise<unknown>) =>
		deleting.then(
			() => [],
			(error: { response: { issues: Array<{ code: string; path: string; params: unknown }> } }) =>
				error.response.issues.map(({ code, path, params }) => {
					expect([code, path]).toEqual(['category_in_use', 'id']);
					return params;
				}),
		);

	const event = (type: 'sale' | 'launch', categoryId: string) =>
		service(app, EventsAdminService).create(
			ShopEventCreate.parse({
				type,
				name: `Puja ${round}`,
				...(type === 'sale'
					? { sale: { categories: [{ categoryId, rule: TEN_OFF }] } }
					: { launch: { categoryIds: [categoryId] } }),
			}),
			OWNER_ID,
		);
	const coupon = (categoryId: string, over: Record<string, unknown> = {}) =>
		CouponWrite.parse({
			code: `SILK-${round}`,
			title: 'Silk',
			kind: 'percentOff',
			value: 10,
			scope: { kind: 'categories', categoryIds: [categoryId] },
			...over,
		});
	const zone = (rules: unknown[], over: Record<string, unknown> = {}) =>
		PriceZoneWrite.parse({ code: `ZONE-${round}`, name: `Wholesale ${round}`, rules, ...over });
	const zoneRule = (categoryId: string, over: Record<string, unknown> = {}) => ({
		id: 'r1',
		scope: { tier: 'category', categoryIds: [categoryId] },
		price: { kind: 'percentOffBase', base: 'regularSelling', percent: 10 },
		...over,
	});
	/** One step whose block looks whether a line is of the category. */
	const stepOn = (categoryId: string) => ({
		steps: [
			{
				id: 's1',
				scope: 'eachLine',
				node: {
					kind: 'if',
					id: 'n1',
					when: {
						kind: 'group',
						id: 'g1',
						join: 'all',
						items: [
							{ kind: 'condition', id: 'c1', field: 'line.category', op: 'isOneOf', value: [categoryId] },
						],
					},
					then: null,
					otherwise: null,
				},
			},
		],
	});
	const pageRow = (id: string, categoryId: string) => ({
		id,
		type: 'product_row',
		source: 'category',
		sourceIds: [categoryId],
	});
	const word = (categoryId: string) =>
		SearchTermWrite.parse({ name: { en: `Utsav ${round}` }, categoryIds: [categoryId] });
	const faq = (categoryId: string, over: Record<string, unknown> = {}) =>
		FaqEntry.parse({
			id: `faq_${round}`,
			question: text(`Is it silk ${round}?`),
			answer: text('Yes.'),
			scope: 'category',
			categoryIds: [categoryId],
			status: 'live',
			...over,
		});

	interface Way {
		way: string;
		/** Makes what names the category, and answers the save that does and whether it is named afterwards. */
		ready: (id: string) => Promise<{ name: () => Promise<unknown>; named: () => Promise<unknown> }>;
		kind: CategoryUseKind;
		names?: () => string;
		/** What it is not in use for yet: a draft. */
		resting?: true;
		pageType?: string;
		/** What the save is refused for once the category is gone; none for a page, whose builder says so in the row. */
		refused?: string;
	}

	const WAYS: Way[] = [
		...(['sale', 'launch'] as const).map((type): Way => ({
			way: `a ${type}`,
			ready: async (id) => ({
				name: () => event(type, id),
				named: () =>
					ShopEventModel.exists({
						$or: [{ 'sale.categories.categoryId': id }, { 'launch.categoryIds': id }],
					}),
			}),
			kind: type,
			names: () => `Puja ${round}`,
			resting: true,
			refused: 'unknown_item',
		})),
		{
			way: 'a coupon',
			ready: async (id) => ({
				name: () => service(app, CouponsService).create(coupon(id), OWNER_ID),
				named: () => CouponModel.findOne({ code: `SILK-${round}` }),
			}),
			kind: 'coupon',
			names: () => `SILK-${round}`,
			refused: 'picked_category_not_found',
		},
		{
			way: 'a price zone’s rule',
			ready: async (id) => {
				const { id: zoneId, revision } = await service(app, ZonesService).create(zone([]), OWNER_ID);
				return {
					name: () => service(app, ZonesService).update(zoneId, zone([zoneRule(id)], { revision }), OWNER_ID),
					// Read whole: the model names no field inside a rule, so a filter by one would be dropped.
					named: async () =>
						(await PriceZoneModel.findById(zoneId).lean<{ rules: unknown[] }>())?.rules[0] ?? null,
				};
			},
			kind: 'zone',
			names: () => `Wholesale ${round}`,
			resting: true,
			refused: 'picked_category_not_found',
		},
		{
			way: 'a delivery exception',
			ready: async (id) => ({
				name: () =>
					service(app, ShippingAdminService).saveException(
						null,
						ShippingExceptionWrite.parse({
							target: { kind: 'category', categoryId: id },
							domestic: { kind: 'free' },
							international: { kind: 'siteWide' },
						}),
						OWNER_ID,
					),
				named: () => ShippingExceptionModel.exists({ 'target.categoryId': id }),
			}),
			kind: 'delivery_exception',
			refused: 'unknown_category',
		},
		{
			way: 'a delivery rule set',
			ready: async (id) => {
				const rules = service(app, ShippingAdminService);
				const head = { name: `Heavy sarees ${round}`, description: '', use: 'both' as const };
				const { ruleSet } = await rules.create({ ...head, copyFromId: null }, OWNER_ID);
				return {
					name: () =>
						rules.save(
							ruleSet.id,
							ShippingRuleSetSave.parse({ ...head, draft: stepOn(id), revision: ruleSet.revision }),
							OWNER_ID,
						),
					named: () => ShippingRuleSetModel.exists({ _id: ruleSet.id, 'draft.steps.id': 's1' }),
				};
			},
			kind: 'delivery_rules',
			names: () => `Heavy sarees ${round}`,
			resting: true,
			refused: 'picked_category_not_found',
		},
		{
			way: 'a commission rule set',
			ready: async (id) => {
				const rules = service(app, CommissionRulesService);
				const head = { name: `Counter ${round}`, description: '', use: 'counter' as const };
				const { ruleSet } = await rules.create({ ...head, copyFromId: null }, OWNER_ID);
				return {
					name: () =>
						rules.save(
							ruleSet.id,
							CommissionRuleSetSave.parse({ ...head, draft: stepOn(id), revision: ruleSet.revision }),
							OWNER_ID,
						),
					named: () => CommissionRuleSetModel.exists({ _id: ruleSet.id, 'draft.steps.id': 's1' }),
				};
			},
			kind: 'commission_rules',
			names: () => `Counter ${round}`,
			resting: true,
			refused: 'picked_category_not_found',
		},
		{
			way: 'a set filled from it',
			ready: async (id) => {
				const builder = service(app, ProductBuilderService);
				const set = await builder.create(
					ProductCreate.parse({ type: 'bundle', sku: 'given-by-the-server', title: { en: `Set ${round}` } }),
					OWNER_ID,
				);
				const source = { kind: 'category', categoryId: id };
				return {
					name: () =>
						builder.saveBundle(
							set.slug,
							ProductBundleWrite.parse({
								levels: [{ code: 'g', label: text('Saree'), source }],
								pricing: { methodId: 'bpm_pieces_added_up' },
							}),
							OWNER_ID,
						),
					named: () => ProductBundleModel.exists({ 'levels.source.categoryId': id }),
				};
			},
			kind: 'set',
			names: () => `Set ${round}`,
			resting: true,
			refused: 'picked_category_not_found',
		},
		{
			way: 'a live question',
			ready: async (id) => ({
				name: () => service(app, ContentService).addFaq(faq(id), OWNER_ID),
				named: () => FaqEntryModel.exists({ categoryIds: id }),
			}),
			kind: 'faq',
			names: () => `Is it silk ${round}?`,
			refused: 'picked_category_not_found',
		},
		{
			way: 'a search word',
			ready: async (id) => ({
				name: () => service(app, SearchTermsService).save(null, word(id), OWNER_ID),
				named: () => SearchTermModel.exists({ categoryIds: id }),
			}),
			kind: 'search_word',
			names: () => `Utsav ${round}`,
			resting: true,
			refused: 'picked_category_not_found',
		},
		{
			way: '“Show first”',
			ready: async (id) => ({
				name: async () => {
					const page = service(app, StorefrontSettingsService);
					const { updatedAt, ...now } = await page.view();
					const search = { showFirstCategoryIds: [id] };
					return page.save({ ...now, search, expectedUpdatedAt: updatedAt }, OWNER_ID);
				},
				named: () => SiteSettingModel.exists({ _id: 'storefront.search', 'value.showFirstCategoryIds': id }),
			}),
			kind: 'show_first',
			refused: 'picked_category_not_found',
		},
		{
			way: 'a page’s layout',
			ready: async (id) => {
				const pages = service(app, PageBuilderService);
				const { layout } = await pages.createLayout(
					OWNER_ID,
					'home',
					CreateLayoutRequest.parse({ name: `Winter ${round}` }),
				);
				return {
					name: () =>
						pages.saveDraft(
							OWNER_ID,
							layout.id,
							SaveLayoutDraft.parse({ sections: [pageRow('row-1', id)], expectedDraftId: null }),
						),
					named: () => PageLayoutRevisionModel.exists({ 'sections.sourceIds': id }),
				};
			},
			kind: 'page',
			names: () => `Winter ${round}`,
			resting: true,
			pageType: 'home',
		},
		{
			way: 'a saved block that a layout is linked to',
			ready: async (id) => {
				const blocks = service(app, PageBlocksService);
				const request = (section: unknown) => SaveBlockRequest.parse({ name: 'Row', section });
				const { block } = await blocks.create(OWNER_ID, request({ id: 'row-1', type: 'newsletter' }));
				const pages = service(app, PageBuilderService);
				const { layout } = await pages.createLayout(
					OWNER_ID,
					'home',
					CreateLayoutRequest.parse({ name: `Winter ${round}` }),
				);
				const linked = { ...block.section, block: { id: block.id, linked: true } };
				await pages.saveDraft(
					OWNER_ID,
					layout.id,
					SaveLayoutDraft.parse({ sections: [linked], expectedDraftId: null }),
				);
				return {
					name: () =>
						blocks.update(OWNER_ID, block.id, {
							...request(pageRow('row-1', id)),
							expectedUpdatedAt: block.updatedAt,
						}),
					named: () => SavedBlockModel.exists({ 'section.sourceIds': id }),
				};
			},
			kind: 'page',
			names: () => `Winter ${round}`,
			resting: true,
			pageType: 'home',
		},
	];

	beforeAll(async () => {
		app = await bootOn(DATABASE);
		// How a set may be priced, as every deployed database has it.
		await DATA_MIGRATIONS.find((row) => row.id.endsWith('bundle-price-methods'))?.up();
	}, 240_000);
	afterAll(() => shutDown(app));
	beforeEach(async () => {
		vi.restoreAllMocks();
		round += 1;
		await SiteSettingModel.deleteOne({ _id: 'storefront.search' });
	});

	/** The delete stands still right after everything it looks for, until `meanwhile` is done. */
	const deletedAround = async (id: string, meanwhile: () => Promise<unknown>): Promise<unknown> => {
		const [looked, saved] = [gate(), gate()];
		const real = MongoCategoryPlacementRepository.prototype.listForCategory;
		vi.spyOn(MongoCategoryPlacementRepository.prototype, 'listForCategory').mockImplementationOnce(async function (
			this: MongoCategoryPlacementRepository,
			categoryId,
		) {
			looked.open();
			await saved.opened;
			return real.call(this, categoryId);
		});
		const deleting = said(remove(id));
		await Promise.race([looked.opened, deleting]);
		await meanwhile();
		saved.open();
		return deleting;
	};
	/** A save stands still right before it holds the category, until the category is deleted. */
	const savedAround = async (id: string, save: () => Promise<unknown>): Promise<string> => {
		const [looked, deleted] = [gate(), gate()];
		const real = MongoCategoryRepository.prototype.hold;
		vi.spyOn(MongoCategoryRepository.prototype, 'hold').mockImplementationOnce(async function (
			this: MongoCategoryRepository,
			...given
		) {
			looked.open();
			await deleted.opened;
			return real.apply(this, given);
		});
		const saving = refusal(save().then(() => Promise.reject(new Error('saved'))));
		await Promise.race([looked.opened, saving]);
		await remove(id);
		deleted.open();
		return saving;
	};

	it.each(WAYS)('stays when $way comes to name it meanwhile, though the delete had found nothing', async (one) => {
		const id = await added('Silk');
		const { name, named } = await one.ready(id);
		expect(await deletedAround(id, name)).toEqual([
			{
				kind: one.kind,
				names: one.names?.() ?? '',
				resting: one.resting ? 1 : 0,
				...(one.pageType ? { pageType: one.pageType } : {}),
			},
		]);
		expect(await isThere(id)).toBe(true);
		expect(await named()).not.toBeNull();
		expect(await AuditLogModel.countDocuments({ action: 'catalog.category.delete', entityId: id })).toBe(0);
	});

	it.each(WAYS.filter((one) => one.refused))(
		'refuses $way that had found it there, and saves nothing',
		async (one) => {
			const id = await added('Silk');
			const { name, named } = await one.ready(id);
			expect(await savedAround(id, name)).toBe(one.refused);
			expect(await isThere(id)).toBe(false);
			expect(await named()).toBeNull();
		},
	);

	it.each(WAYS.filter((one) => !one.refused))('saves $way all the same once it is gone', async (one) => {
		const id = await added('Silk');
		const { name, named } = await one.ready(id);
		expect(await savedAround(id, name)).toBe('Error: saved');
		expect(await isThere(id)).toBe(false);
		expect(await named()).not.toBeNull();
	});

	it('is told by everything that names it, and goes once each has let go of it', async () => {
		const id = await added('Silk');
		const sale = await event('sale', id);
		await service(app, CouponsService).create(coupon(id), OWNER_ID);
		const off = await service(app, CouponsService).create(
			coupon(id, { code: `OFF-${round}`, enabled: false }),
			OWNER_ID,
		);
		const { id: faqId, updatedAt } = await service(app, ContentService).addFaq(faq(id), OWNER_ID);
		expect(await said(remove(id))).toEqual([
			{ kind: 'sale', names: `Puja ${round}`, resting: 1 },
			{ kind: 'coupon', names: `OFF-${round}`, resting: 1 },
			{ kind: 'coupon', names: `SILK-${round}`, resting: 0 },
			{ kind: 'faq', names: `Is it silk ${round}?`, resting: 0 },
		]);
		expect(await isThere(id)).toBe(true);
		await service(app, EventsAdminService).remove(sale.id, OWNER_ID);
		await CouponModel.deleteOne({ code: `SILK-${round}` });
		await service(app, CouponsService).update(
			off.id,
			CouponWrite.parse({ ...off, scope: { kind: 'wholeOrder' } }),
			OWNER_ID,
		);
		const hidden = FaqUpdate.parse({ ...faq(id, { status: 'draft' }), expectedUpdatedAt: updatedAt });
		await service(app, ContentService).saveFaq(faqId, hidden, OWNER_ID);
		expect(await said(remove(id))).toEqual([]);
		expect(await isThere(id)).toBe(false);
	});

	it('does not stay for what is over, which names it anew when it is put to use again', async () => {
		const id = await added('Silk');
		const over = { validFrom: yearsFromNow(-2), validUntil: yearsFromNow(-1) };
		const zones = service(app, ZonesService);
		const ended = await zones.create(zone([zoneRule(id)]), OWNER_ID);
		// The date rules let nobody pick a day that is past: these ended by the days going by.
		await PriceZoneModel.updateOne({ _id: ended.id }, { $set: { 'rules.0': { ...ended.rules[0], ...over } } });
		round += 1;
		const kept = await zones.create(zone([zoneRule(id)]), OWNER_ID);
		const archived = await zones.setStatus(kept.id, 'archived', kept.revision, OWNER_ID);
		const saved = await service(app, CouponsService).create(coupon(id), OWNER_ID);
		await CouponModel.updateOne({ _id: saved.id }, { $set: over });
		expect(await said(remove(id))).toEqual([]);

		const again = { ...ended, rules: [zoneRule(id)] };
		expect(await refusal(zones.update(ended.id, PriceZoneWrite.parse(again), OWNER_ID))).toBe(
			'picked_category_not_found',
		);
		expect(await refusal(zones.setStatus(kept.id, 'draft', archived.revision, OWNER_ID))).toBe(
			'picked_category_not_found',
		);
		const longer = coupon(id, { ...over, validUntil: yearsFromNow(0.1), revision: saved.revision });
		expect(await refusal(service(app, CouponsService).update(saved.id, longer, OWNER_ID))).toBe(
			'picked_category_not_found',
		);
		// A new name for what is over names nothing anew.
		const old = { ...ended, name: 'Old prices', rules: [zoneRule(id, over)] };
		await zones.update(ended.id, PriceZoneWrite.parse(old), OWNER_ID);
		expect(await PriceZoneModel.findById(ended.id).lean()).toMatchObject({ name: 'Old prices' });
	});

	it('is copied with a rule set that still names it, though it was deleted before anything held it', async () => {
		const id = await added('Silk');
		const delivery = service(app, ShippingAdminService);
		const commission = service(app, CommissionRulesService);
		const heavy = { name: `Heavy sarees ${round}`, description: '', use: 'both' as const };
		const counter = { name: `Counter ${round}`, description: '', use: 'counter' as const };
		const { ruleSet: sent } = await delivery.create({ ...heavy, copyFromId: null }, OWNER_ID);
		const { ruleSet: paid } = await commission.create({ ...counter, copyFromId: null }, OWNER_ID);
		await delivery.save(
			sent.id,
			ShippingRuleSetSave.parse({ ...heavy, draft: stepOn(id), revision: sent.revision }),
			OWNER_ID,
		);
		await commission.save(
			paid.id,
			CommissionRuleSetSave.parse({ ...counter, draft: stepOn(id), revision: paid.revision }),
			OWNER_ID,
		);
		await CategoryModel.deleteOne({ _id: id });
		const copies = [
			await delivery.create({ ...heavy, name: `Copy ${round}`, copyFromId: sent.id }, OWNER_ID),
			await commission.create({ ...counter, name: `Copy ${round}`, copyFromId: paid.id }, OWNER_ID),
		];
		for (const { ruleSet } of copies) expect(JSON.stringify(ruleSet.draft)).toContain(id);
	});

	describe('whose page the visitors of a discontinued product are sent to', () => {
		const discontinued = async (categoryId: string) => {
			const home = await added('Home');
			const made = await service(app, PurchaseItemsService).createDraftProduct(
				DraftProductFromLine.parse({
					name: `Tant ${round}`,
					categoryId: home,
					sellingPriceINR: 500,
					supplierItemCode: null,
					skuPrefix: 'CIU-',
				}),
				OWNER_ID,
			);
			const { slug } = (await products.findById(made!.productId, 'admin'))!;
			const path = `/collections/silk-${round}`;
			expect(await isThere(categoryId)).toBe(true);
			return {
				discontinue: () => service(app, CatalogService).discontinue(slug, path, OWNER_ID),
				after: async () => ({
					product: await products.findById(made!.productId, 'admin'),
					redirect: await SeoRedirectModel.findOne({ sourcePath: `/product/${slug}` }).lean(),
				}),
			};
		};

		it('goes, and their old address says that the product is gone, also when it is chosen meanwhile', async () => {
			const id = await added('Silk');
			const { discontinue, after } = await discontinued(id);
			expect(await deletedAround(id, discontinue)).toEqual([]);
			expect(await isThere(id)).toBe(false);
			const { product, redirect } = await after();
			expect(product).toMatchObject({ status: 'discontinued', replacementTarget: null });
			expect(redirect).toMatchObject({ statusCode: 410 });
			expect(redirect?.targetPath ?? null).toBeNull();
		});

		it('is not chosen any more once it is gone', async () => {
			const id = await added('Silk');
			const { discontinue, after } = await discontinued(id);
			expect(await savedAround(id, discontinue)).toBe('replacement_not_live');
			const { product, redirect } = await after();
			expect(product?.status).not.toBe('discontinued');
			expect(redirect).toBeNull();
		});
	});
});
