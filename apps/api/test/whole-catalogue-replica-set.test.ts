import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import {
	DATA_MIGRATIONS,
	FaqEntryModel,
	getMongoose,
	MongoFaqRepository,
	MongoProductBundleRepository,
	MongoProductDraftRepository,
	MongoProductQuestionRepository,
	MongoProductRelationRepository,
	MongoProductRepository,
	MongoProductVariantRepository,
	MongoSeoRedirectRepository,
	ProductBundleModel,
	ProductDraftModel,
	ProductModel,
	ProductQuestionModel,
	ProductRelationModel,
	ProductVariantModel,
	SeoRedirectModel,
} from '@saha-textile/adapters-db-mongo';
import {
	AdminCategoryWrite,
	BundleDetailsWrite,
	FaqEntry,
	FaqUpdate,
	type Product,
	ProductBulkWrite,
	ProductBundleWrite,
	ProductCreate,
	ProductDraftWrite,
	ProductMerchandisingWrite,
	ProductQuestion,
	ProductTagWrite,
	SeoRedirectWrite,
	StorefrontShareSettings,
} from '@saha-textile/contracts';
import type { NotificationPort } from '@saha-textile/core-domain';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import type { AuthenticatedPrincipal } from '../src/auth/session.guard';
import { BundleAdminService } from '../src/catalog/bundles/bundle-admin.service';
import { CatalogService } from '../src/catalog/catalog.service';
import { ContentService } from '../src/catalog/content.service';
import { ProductBuilderService } from '../src/catalog/product-builder.service';
import { ProductBulkService } from '../src/catalog/product-bulk.service';
import { ProductDraftsService } from '../src/catalog/product-drafts.service';
import { ProductTagsService } from '../src/catalog/product-tags.service';
import { ShareSettingsService } from '../src/catalog/share-settings.service';
import { TaxonomyService } from '../src/catalog/taxonomy.service';
import { NOTIFICATION_PORT } from '../src/infra/tokens';
import { bootOn, canRun, OWNER_ID, service, shutDown } from './accuracy/boot';
import { addCatalogue, CATALOGUE } from './accuracy/catalogue';
import { nothingOfItStays, oneWithItsLine } from './accuracy/line-with-step';
import { oneStore } from './accuracy/one-store';
import { saveCategoryForm } from './category-form';

/**
 * What one press saves or deletes in the catalogue, on the whole API and the replica set: a server that stops half way
 * through leaves nothing of it. A product with its own questions and the products it offers; a product deleted with all
 * that is its own; a set with its photos and its questions; a draft, a question, a tag and the sharing settings with their
 * line in the edit log; and the pages that lead to a collection that is renamed or deleted.
 *
 *   MONGODB_URI=... MONGODB_DB_NAME=saha_textile_whole_catalogue_test RUN_DB_IT=1 pnpm --filter @saha-textile/api exec vitest run test/whole-catalogue-replica-set.test.ts
 */
const DATABASE = 'saha_textile_whole_catalogue_test';
const { tant, banarasi, kurta } = CATALOGUE;
const both = (en: string) => ({ en, bn: en });

describe.skipIf(!canRun())('one press in the catalogue is one step', { timeout: 120_000 }, () => {
	let app: NestFastifyApplication;
	const products = new MongoProductRepository();
	const questions = new MongoProductQuestionRepository();
	const at = <T>(type: abstract new (...args: never[]) => T): T => service(app, type);
	const product = async (id: string) => (await products.findById(id, 'admin')) as Product;
	const owner = { userId: OWNER_ID, permissions: ['product.create', 'product.edit'] } as AuthenticatedPrincipal;

	beforeAll(async () => {
		app = await bootOn(DATABASE);
		await oneStore(app, '2026-04-01');
		// How a set may be priced, as every deployed database has it.
		await DATA_MIGRATIONS.find((row) => row.id.endsWith('bundle-price-methods'))?.up();
		await addCatalogue();
		// As every product that was saved by the form has it; the tant and the kurta with a photo.
		const media = (...gallery: string[]) => ({ gallery, compound: [], altOverrides: {} });
		await ProductModel.updateMany({}, { $set: { media: media() } });
		await ProductModel.updateOne({ _id: tant.productId }, { $set: { media: media('med_tant') } });
		await ProductModel.updateOne({ _id: kurta.productId }, { $set: { media: media('med_kurta') } });
	}, 240_000);
	afterAll(async () => {
		vi.restoreAllMocks();
		if (app) await getMongoose().connection.dropDatabase();
		await shutDown(app);
	});

	/** The banarasi's form with a question of its own and two products it offers. */
	const form = (over: Record<string, unknown> = {}) =>
		ProductMerchandisingWrite.parse({
			sku: banarasi.sku,
			status: 'live',
			featured: true,
			madeToOrder: false,
			estimatedDeliveryText: null,
			lowStockThreshold: null,
			pinnedBadges: [],
			hiddenBadges: [],
			addonPriceINR: null,
			shipping: { weightGrams: 450, lengthCm: null, widthCm: null, heightCm: null },
			hsnCode: banarasi.hsn,
			variants: [
				{
					id: banarasi.variantId,
					sku: banarasi.sku,
					mrpINR: null,
					sellingINR: 16_000,
					quantity: 0,
					available: true,
					weightGrams: null,
					lengthCm: null,
					widthCm: null,
					heightCm: null,
					barcode: null,
					hsnCode: null,
				},
			],
			content: {
				title: both('Banarasi Katan Silk Saree'),
				shortDescription: {},
				description: {},
				metaTitle: {},
				metaDescription: {},
				categoryIds: ['cat_acc_sarees'],
				optionGroups: [],
				imageMode: 'simple',
				gallery: [],
				compound: [],
				altOverrides: {},
				faqEnabled: true,
				faq: [{ question: both('Is it pure silk?'), answer: both('Yes, katan silk.') }],
			},
			relatedProductIds: [tant.productId],
			upsellProductIds: [kurta.productId],
			...over,
		});
	const offered = async (id: string) =>
		(await ProductRelationModel.find({ sourceProductId: id }).lean().exec())
			.map((row) => `${row.relationType} ${row.targetId}`)
			.sort();

	it('a product with its questions and the products it offers', async () => {
		const save = () => at(CatalogService).updateMerchandising('acc-banarasi', form(), OWNER_ID);
		await nothingOfItStays([MongoFaqRepository.prototype, 'save'], save);
		await nothingOfItStays([MongoProductRelationRepository.prototype, 'save'], save);
		await oneWithItsLine('catalog.product.save', save);
		expect(
			(await FaqEntryModel.find({ productIds: banarasi.productId }).lean().exec()).map((row) => row.question),
		).toEqual([both('Is it pure silk?')]);
		expect(await offered(banarasi.productId)).toEqual([`related ${tant.productId}`, `upsell ${kurta.productId}`]);
		// Without them on the next form, they go in its step too.
		const { content, ...rest } = form({ relatedProductIds: [], upsellProductIds: [] });
		const without = { ...rest, content: { ...content, faq: [] } } as ProductMerchandisingWrite;
		const taken = () => at(CatalogService).updateMerchandising('acc-banarasi', without, OWNER_ID);
		await nothingOfItStays([MongoFaqRepository.prototype, 'deleteById'], taken);
		await nothingOfItStays([MongoProductRelationRepository.prototype, 'deleteById'], taken);
		await save();
	});

	it('a product deleted, with its rows, questions, links and drafts', async () => {
		const bulk = at(ProductBulkService);
		const { rows } = await bulk.duplicate(ProductBulkWrite.parse({ ids: [banarasi.productId] }), OWNER_ID);
		const id = rows[0]?.copyId as string;
		await at(ProductDraftsService).save(
			null,
			ProductDraftWrite.parse({ kind: 'edit', productId: id, title: 'Half typed', form: {} }),
			owner,
		);
		const own = async () => [
			await ProductVariantModel.countDocuments({ productId: id }),
			await FaqEntryModel.countDocuments({ productIds: id }),
			(await offered(id)).length,
			await ProductDraftModel.countDocuments({ productId: id }),
		];
		expect(await own()).toEqual([1, 1, 2, 1]);
		// Deleting many answers each product's own row, so one that failed is read from its row.
		const remove = (stoppedAt: string) => async () => {
			const answer = await bulk.delete(ProductBulkWrite.parse({ ids: [id] }), OWNER_ID);
			if (answer.rows[0]?.outcome !== 'done') throw new Error(`the server stopped at ${stoppedAt}`);
		};
		for (const [store, method] of [
			[MongoProductVariantRepository.prototype, 'deleteForProduct'],
			[MongoFaqRepository.prototype, 'deleteById'],
			[MongoProductRelationRepository.prototype, 'deleteById'],
			[MongoProductDraftRepository.prototype, 'removeForProduct'],
		] as const)
			await nothingOfItStays([store as never, method as never], remove(method));
		await remove('nothing')();
		expect(await own()).toEqual([0, 0, 0, 0]);
		expect(await products.findById(id, 'admin')).toBeNull();
	});

	it('a product that somebody put live after it was looked at is not deleted', async () => {
		const bulk = at(ProductBulkService);
		const { rows } = await bulk.duplicate(ProductBulkWrite.parse({ ids: [tant.productId] }), OWNER_ID);
		const id = rows[0]?.copyId as string;
		const look = CatalogService.prototype.deletionFacts;
		const looked = vi.spyOn(CatalogService.prototype, 'deletionFacts').mockImplementationOnce(async function (
			this: CatalogService,
			found,
		) {
			const facts = await look.call(this, found);
			await ProductModel.updateOne({ _id: id }, { $set: { status: 'live' } });
			return facts;
		});
		const remove = () => bulk.delete(ProductBulkWrite.parse({ ids: [id] }), OWNER_ID);
		expect((await remove()).rows).toMatchObject([{ id, outcome: 'refused', reason: 'failed' }]);
		looked.mockRestore();
		expect((await product(id)).status).toBe('live');
		expect(await ProductVariantModel.countDocuments({ productId: id })).toBe(1);
		expect((await remove()).rows).toMatchObject([{ id, outcome: 'refused', reason: 'was_live' }]);
	});

	it('a tag added and given another name, with their lines', async () => {
		const save = (id: string | null, name: string, revision = 0) =>
			at(ProductTagsService).save(id, ProductTagWrite.parse({ name, revision }), OWNER_ID);
		const added = await oneWithItsLine('catalog.product_tag.create', () => save(null, 'Puja 2027'));
		expect(added.line).toMatchObject({ entityId: added.done.id, metadata: { name: 'Puja 2027' } });
		const { id, revision } = added.done;
		const renamed = await oneWithItsLine('catalog.product_tag.save', () => save(id, 'Durga Puja 2027', revision));
		expect(renamed.line).toMatchObject({ metadata: { name: 'Durga Puja 2027', from: 'Puja 2027' } });
		// A name another tag has, and a form opened before the last save, are refused and change nothing.
		const taken = { response: { issues: [{ code: 'product_tag_name_taken' }] } };
		await expect(save(null, 'durga puja2027')).rejects.toMatchObject(taken);
		const changed = { response: { issues: [{ code: 'product_tag_changed' }] } };
		await expect(save(id, 'Puja', revision)).rejects.toMatchObject(changed);
		expect(await at(ProductTagsService).detail(id)).toMatchObject({ name: 'Durga Puja 2027', products: 0 });
	});

	describe('a set', () => {
		const title = both('Wedding set');
		const added = () =>
			at(ProductBuilderService).create(
				ProductCreate.parse({ type: 'bundle', sku: 'given-by-the-server', title }),
				OWNER_ID,
			);
		const pieces = (...ids: string[]) =>
			ProductBundleWrite.parse({
				levels: ids.map((productId, index) => ({
					code: `g${index}`,
					label: title,
					take: 1,
					source: { kind: 'items' },
					items: [{ productId, variantId: null, quantity: 1, priceInSetINR: null }],
					priceMode: 'difference',
				})),
				extras: [],
				pricing: {
					methodId: 'bpm_pieces_added_up',
					params: {},
					rules: [],
					combine: 'all',
					capAtSeparately: false,
					roundTo: 'one',
				},
				saleWindow: null,
				styledPhoto: null,
				dearerReason: null,
			});

		it('built, with the photos of its pieces', async () => {
			const { id, slug } = await added();
			const build = () =>
				at(ProductBuilderService).saveBundle(slug, pieces(tant.productId, kurta.productId), OWNER_ID);
			await nothingOfItStays([MongoProductRepository.prototype, 'change'], build);
			await oneWithItsLine('catalog.bundle.save', build);
			expect((await product(id)).media.gallery).toEqual(['med_tant', 'med_kurta']);
			// Built again as it is, its product is left as it was saved.
			const { updatedAt } = await product(id);
			await build();
			expect((await product(id)).updatedAt).toBe(updatedAt);
		});

		it('its page, with its questions; and the set deleted, with what it is made of', async () => {
			const { id, slug } = await added();
			await at(ProductBuilderService).saveBundle(slug, pieces(tant.productId), OWNER_ID);
			const page = BundleDetailsWrite.parse({
				title,
				shortDescription: {},
				description: {},
				categoryIds: ['cat_acc_sarees'],
				seo: { title: {}, description: {} },
				faqEnabled: true,
				faq: [{ question: both('Are the pieces wrapped apart?'), answer: both('Yes.') }],
				featured: false,
				showOnShop: false,
				lowStockThreshold: null,
			});
			const save = () => at(BundleAdminService).saveDetails(slug, page, OWNER_ID);
			await nothingOfItStays([MongoFaqRepository.prototype, 'save'], save);
			await save();
			expect(await FaqEntryModel.countDocuments({ productIds: id })).toBe(1);

			const remove = async () => at(CatalogService).removeNeverLive(await product(id), OWNER_ID);
			await nothingOfItStays([MongoProductBundleRepository.prototype, 'deleteById'], remove);
			await nothingOfItStays([MongoFaqRepository.prototype, 'deleteById'], remove);
			await remove();
			expect(await ProductBundleModel.countDocuments({ productId: id })).toBe(0);
			expect(await FaqEntryModel.countDocuments({ productIds: id })).toBe(0);
		});
	});

	it('a draft thrown away, with its line', async () => {
		const drafts = at(ProductDraftsService);
		const { id } = await drafts.save(null, ProductDraftWrite.parse({ kind: 'new', form: {} }), owner);
		const { line } = await oneWithItsLine('catalog.product-draft.discard', () => drafts.remove(id, owner));
		expect(line).toMatchObject({ actorUserId: OWNER_ID, entityId: id, metadata: { kind: 'new', productId: null } });
		expect(await ProductDraftModel.countDocuments({ _id: id })).toBe(0);
	});

	it('an FAQ entry saved and removed, with their lines', async () => {
		const entry = FaqEntry.parse({
			id: 'faq_shop',
			displayOrder: 3,
			question: both('Do you ship abroad?'),
			answer: both('Yes.'),
			scope: 'category',
			categoryIds: ['cat_acc_sarees'],
			status: 'live',
		});
		const faqs = at(ContentService);
		const added = await oneWithItsLine('catalog.faq.save', () => faqs.addFaq(entry, OWNER_ID));
		expect(added.line).toMatchObject({ entityId: 'faq_shop', metadata: { scope: 'category', status: 'live' } });
		const hidden = FaqUpdate.parse({
			...{ ...entry, displayOrder: undefined, status: 'draft' },
			expectedUpdatedAt: added.done.updatedAt,
		});
		const saved = await oneWithItsLine('catalog.faq.save', () => faqs.saveFaq('faq_shop', hidden, OWNER_ID));
		expect(saved.line).toMatchObject({ entityId: 'faq_shop', metadata: { scope: 'category', status: 'draft' } });
		// The form says nothing of its place among the others, which stays.
		expect(saved.done).toMatchObject({ displayOrder: 3, status: 'draft' });
		const removed = await oneWithItsLine('catalog.faq.remove', () => faqs.removeFaq('faq_shop', OWNER_ID));
		expect(removed.line).toMatchObject({ entityId: 'faq_shop', actorUserId: OWNER_ID });
		expect(await FaqEntryModel.countDocuments({ _id: 'faq_shop' })).toBe(0);
	});

	it('a shopper’s question answered, hidden and removed, with their lines', async () => {
		for (const id of ['q_answered', 'q_hidden', 'q_removed'])
			await questions.create(
				ProductQuestion.parse({
					id,
					productId: tant.productId,
					question: 'Is the border woven?',
					askerName: 'Rina',
					askerEmail: 'rina@example.test',
				}),
			);
		const about = { actorUserId: OWNER_ID, metadata: { productId: tant.productId } };
		const content = at(ContentService);
		// The asker is told once, after the first answer is saved; an answer corrected later stays quiet.
		const told = vi.spyOn(app.get<NotificationPort>(NOTIFICATION_PORT, { strict: false }), 'send');
		const answer = (words: string) => () => content.answer('q_answered', words, OWNER_ID);
		const answered = await oneWithItsLine('catalog.question.answer', answer('Yes, by hand.'));
		expect(answered.line).toMatchObject({ entityId: 'q_answered', ...about });
		expect(told).toHaveBeenCalledTimes(1);
		await answer('Yes, woven by hand.')();
		expect(told).toHaveBeenCalledTimes(1);
		expect(await questions.findById('q_answered')).toMatchObject({
			status: 'answered',
			answer: 'Yes, woven by hand.',
		});
		const hidden = await oneWithItsLine('catalog.question.reject', () => content.reject('q_hidden', OWNER_ID));
		expect(hidden.line).toMatchObject({ entityId: 'q_hidden', ...about });
		expect((await questions.findById('q_hidden'))?.status).toBe('rejected');
		const removed = await oneWithItsLine('catalog.question.remove', () =>
			content.removeQuestion('q_removed', OWNER_ID),
		);
		expect(removed.line).toMatchObject({ entityId: 'q_removed', ...about });
		expect(await ProductQuestionModel.countDocuments({ _id: 'q_removed' })).toBe(0);
	});

	it('the sharing settings, with the shop’s X address and their line', async () => {
		const settings = StorefrontShareSettings.parse({ xHandle: 'sahatextile', hashtags: false });
		const { line } = await oneWithItsLine('storefront.settings.share', () =>
			at(ShareSettingsService).save(settings, OWNER_ID),
		);
		expect(line).toMatchObject({ actorUserId: OWNER_ID });
		expect(await at(ShareSettingsService).get()).toMatchObject({ xHandle: 'sahatextile', hashtags: false });
	});

	describe('a collection that is renamed or deleted', () => {
		const category = (id: string | null, slug: string) =>
			saveCategoryForm(
				at(TaxonomyService),
				id,
				AdminCategoryWrite.parse({
					name: { en: slug },
					description: {},
					seoTitle: {},
					seoDescription: {},
					slug,
					parentId: null,
					alsoUnder: [],
				}),
			);
		const leads = async (sourcePath: string) => {
			const row = await SeoRedirectModel.findOne({ sourcePath }).lean().exec();
			return row && [row.statusCode, row.targetPath ?? null];
		};

		it('keeps the product that sends its visitors there', async () => {
			const { id } = await category(null, 'winter');
			await at(CatalogService).discontinue('acc-kurta', '/collections/winter', OWNER_ID);
			const rename = () => category(id, 'winter-wear');
			await nothingOfItStays([MongoProductRepository.prototype, 'followReplacements'], rename);
			await rename();
			expect((await product(kurta.productId)).replacementTarget).toEqual({
				kind: 'collection',
				path: '/collections/winter-wear',
			});
			expect(await leads('/product/acc-kurta')).toEqual([301, '/collections/winter-wear']);
		});

		it('has no old address that leads to it once it is deleted', async () => {
			const { id } = await category(null, 'summer');
			await at(CatalogService).saveRedirect(
				SeoRedirectWrite.parse({
					sourcePath: '/summer-sale',
					statusCode: 301,
					targetPath: '/collections/summer',
					reason: 'manual',
					expectedUpdatedAt: null,
				}),
				OWNER_ID,
			);
			await category(id, 'summer-wear');
			expect(await leads('/collections/summer')).toEqual([301, '/collections/summer-wear']);
			const remove = () => at(TaxonomyService).deleteCategory(id, OWNER_ID);
			await nothingOfItStays([MongoSeoRedirectRepository.prototype, 'save'], remove);
			await remove();
			expect(await leads('/collections/summer')).toEqual([410, null]);
			expect(await leads('/summer-sale')).toEqual([410, null]);
		});
	});
});
