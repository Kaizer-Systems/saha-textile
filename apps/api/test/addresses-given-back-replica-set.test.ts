import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import {
	AuditLogModel,
	MongoBlogPostRepository,
	MongoCategoryPlacementRepository,
	MongoCategoryRepository,
	MongoProductRepository,
	MongoSeoRedirectRepository,
	ProductModel,
} from '@saha-textile/adapters-db-mongo';
import {
	AdminCategoryWrite,
	BlogPostUpdate,
	BlogPostWrite,
	type Product,
	ProductMerchandisingWrite,
	type SeoRedirectWrite,
} from '@saha-textile/contracts';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { BlogAdminService } from '../src/blog/blog-admin.service';
import { CatalogService } from '../src/catalog/catalog.service';
import { TaxonomyService } from '../src/catalog/taxonomy.service';
import { bootOn, canRun, OWNER_ID, service, shutDown } from './accuracy/boot';
import { addCatalogue, CATALOGUE } from './accuracy/catalogue';
import { meanwhile } from './accuracy/meanwhile';
import { oneStore } from './accuracy/one-store';
import { saveCategoryForm } from './category-form';

/**
 * A page given an address it had before, or one another page had: the address leads nowhere else any more, the one it
 * leaves leads to it, and the page is saved together with its old addresses or not at all. For a category with
 * everything under it, a product and a blog post, on the whole API and the replica set.
 *
 *   MONGODB_URI=... MONGODB_DB_NAME=saha_textile_addresses_back_test RUN_DB_IT=1 pnpm --filter @saha-textile/api exec vitest run test/addresses-given-back-replica-set.test.ts
 */
const DATABASE = 'saha_textile_addresses_back_test';

describe.skipIf(!canRun())('an address given back', { timeout: 60_000 }, () => {
	let app: NestFastifyApplication;
	const at = <T>(type: abstract new (...args: never[]) => T): T => service(app, type);
	const addresses = new MongoSeoRedirectRepository();
	/** Every old address below this one, and where it leads (or that it is gone). */
	const rows = async (under: string) =>
		Object.fromEntries(
			(await addresses.list())
				.filter((row) => row.sourcePath.startsWith(under))
				.map((row) => [row.sourcePath, row.targetPath ?? row.statusCode])
				.sort(),
		);
	/** What came of a save: the words a person sees, or the words of a fault nobody meant them to see. */
	const said = (save: Promise<unknown>) =>
		save.then(
			() => 'saved',
			(error: Error) => `${error.name}: ${error.message}`,
		);
	const typed = async (sourcePath: string, targetPath: string) => {
		const expectedUpdatedAt = (await addresses.findBySource(sourcePath))?.updatedAt ?? null;
		const row: SeoRedirectWrite = { sourcePath, targetPath, statusCode: 301, reason: 'manual', expectedUpdatedAt };
		return at(CatalogService).saveRedirect(row, OWNER_ID);
	};
	/** The edit log's lines about an old address that went. */
	const removed = async (sourcePath: string) =>
		(await AuditLogModel.find({ action: 'catalog.redirect.remove', entityId: sourcePath }).lean().exec()).map(
			({ metadata }) => metadata,
		);
	/** The next time an old address is saved, the database is gone for a moment. */
	const interrupted = () =>
		vi.spyOn(MongoSeoRedirectRepository.prototype, 'save').mockRejectedValueOnce(new Error('connection lost'));

	beforeAll(async () => {
		app = await bootOn(DATABASE);
		await oneStore(app, '2026-04-01');
		await addCatalogue();
	}, 240_000);
	afterEach(() => vi.restoreAllMocks());
	afterAll(() => shutDown(app));

	describe('to a category', () => {
		/**
		 * Each case has its own categories under a root of its own. No two categories of the shop share an address, so
		 * every one carries the case's number as well: `silk` is `/collections/case-1/silk-1` in the first.
		 */
		let root = '';
		let cases = 0;
		const full = (path: string) =>
			`/collections/case-${cases}${path.replace(/[^/]+/g, (part) => `${part}-${cases}`)}`;
		const short = (path: unknown) =>
			String(path).replace(`/collections/case-${cases}`, '').replaceAll(`-${cases}`, '');
		/** The case's old addresses, and where they lead. */
		const here = async () =>
			Object.fromEntries(
				Object.entries(await rows(`/collections/case-${cases}`)).map(([from, to]) => [short(from), short(to)]),
			);
		const save = async (id: string | null, slug: string, parentId = root, alsoUnder: string[] = []) =>
			(
				await saveCategoryForm(
					at(TaxonomyService),
					id,
					AdminCategoryWrite.parse({
						name: { en: slug },
						description: {},
						seoTitle: {},
						seoDescription: {},
						slug: `${slug}-${cases}`,
						imageId: null,
						iconId: null,
						parentId: parentId || null,
						alsoUnder,
					}),
				)
			).id;
		beforeEach(async () => {
			cases += 1;
			root = await save(null, 'case', '');
		});

		it('is a page again, and the address between leads to it', async () => {
			const silk = await save(null, 'silk');
			await save(silk, 'pure-silk');
			expect(await said(save(silk, 'silk'))).toBe('saved');
			expect(await here()).toEqual({ '/pure-silk': '/silk' });
			await save(silk, 'pure-silk');
			expect(await here()).toEqual({ '/silk': '/pure-silk' });
		});

		it('comes with every address under it', async () => {
			const silk = await save(null, 'silk');
			const tussar = await save(null, 'tussar', silk);
			await save(null, 'dyed', tussar);
			await save(silk, 'pure-silk');
			expect(await said(save(silk, 'silk'))).toBe('saved');
			expect(await here()).toEqual({
				'/pure-silk': '/silk',
				'/pure-silk/tussar': '/silk/tussar',
				'/pure-silk/tussar/dyed': '/silk/tussar/dyed',
			});
		});

		it('is right for two that change places', async () => {
			const silk = await save(null, 'silk');
			const cotton = await save(null, 'cotton');
			await save(silk, 'for-now');
			await save(cotton, 'silk');
			// The old address of cotton leads to cotton's own page, never on to where silk once went.
			expect(await here()).toEqual({ '/cotton': '/silk' });
			await save(silk, 'cotton');
			expect(await here()).toEqual({ '/for-now': '/cotton' });
		});

		it('is right for a new one at an address another left', async () => {
			const silk = await save(null, 'silk');
			await save(silk, 'pure-silk');
			await save(null, 'silk');
			expect(await here()).toEqual({});
			// The new one moves on, and the address leads to it and not to the first.
			await save(silk, 'plain-silk');
			expect(await here()).toEqual({ '/pure-silk': '/plain-silk' });
		});

		it('is right for one that moves to a second place it had, and back', async () => {
			const [weaves, festive] = [await save(null, 'weaves'), await save(null, 'festive')];
			const silk = await save(null, 'silk', weaves, [festive]);
			await save(silk, 'silk', festive, [weaves]);
			// The shop shows it at its main place, so its second one still leads there.
			expect(await here()).toEqual({ '/weaves/silk': '/festive/silk' });
			expect(await said(save(silk, 'silk', weaves, [festive]))).toBe('saved');
			expect(await here()).toEqual({ '/festive/silk': '/weaves/silk' });
		});

		it('takes a row somebody typed for it, and the edit log says where that led', async () => {
			const silk = await save(null, 'silk');
			await typed(full('/pure-silk'), '/offers');
			await save(silk, 'pure-silk');
			expect(await here()).toEqual({ '/silk': '/pure-silk' });
			expect(await removed(full('/pure-silk'))).toEqual([
				{ sourcePath: full('/pure-silk'), statusCode: 301, targetPath: '/offers', because: 'page_live' },
			]);
			// A row the shop had made goes without a line.
			await save(silk, 'silk');
			expect(await removed(full('/silk'))).toEqual([]);
		});

		it('is saved with its old address, or stays as it was', async () => {
			const silk = await save(null, 'silk');
			interrupted();
			expect(await said(save(silk, 'pure-silk'))).toBe('Error: connection lost');
			expect((await new MongoCategoryRepository().findById(silk))?.slug).toBe(`silk-${cases}`);
			expect((await new MongoCategoryPlacementRepository().findCanonical(silk))?.pathSlugs.at(-1)).toBe(
				`silk-${cases}`,
			);
			expect(await here()).toEqual({});
		});
	});

	describe('to a product', () => {
		const { tant, kurta } = CATALOGUE;
		/** As every product that was saved by the form has it. */
		const media = { gallery: [], compound: [], altOverrides: {} };
		const product = async (id: string) => (await new MongoProductRepository().findById(id, 'admin')) as Product;
		const save = async (item: typeof tant | typeof kurta, slug: string, over: object = {}) => {
			const { status, title } = await product(item.productId);
			const form = ProductMerchandisingWrite.parse({
				sku: item.sku,
				status,
				featured: false,
				madeToOrder: false,
				estimatedDeliveryText: null,
				lowStockThreshold: null,
				pinnedBadges: [],
				hiddenBadges: [],
				addonPriceINR: null,
				shipping: { weightGrams: 450, lengthCm: null, widthCm: null, heightCm: null },
				hsnCode: item.hsn,
				variants: [
					{
						id: item.variantId,
						sku: item.sku,
						mrpINR: null,
						sellingINR: item.priceINR,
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
				slug,
				content: {
					title,
					shortDescription: {},
					description: {},
					metaTitle: {},
					metaDescription: {},
					estimatedDeliveryText: {},
					categoryIds: ['cat_acc_sarees'],
					optionGroups: [],
					addonTemplateCode: null,
					imageMode: 'simple',
					gallery: [],
					compound: [],
					altOverrides: {},
				},
				...over,
			});
			return at(CatalogService).updateMerchandising(item.productId, form, OWNER_ID);
		};
		beforeEach(async () => {
			// The case before may have left either at the other's address, and no two products share one.
			await ProductModel.updateOne({ _id: kurta.productId }, { $set: { slug: 'on-its-way' } });
			await ProductModel.updateOne(
				{ _id: tant.productId },
				{ $set: { slug: 'tant', status: 'live', showOnShop: true, media } },
			);
			await ProductModel.updateOne({ _id: kurta.productId }, { $set: { slug: 'kurta', status: 'live', media } });
			for (const { sourcePath } of await addresses.list())
				if (sourcePath.startsWith('/product/')) await addresses.remove(sourcePath);
		});

		it('is a page again, and the address between leads to it', async () => {
			await save(tant, 'shantipur-tant');
			expect(await said(save(tant, 'tant'))).toBe('saved');
			expect(await rows('/product/')).toEqual({ '/product/shantipur-tant': '/product/tant' });
		});

		it('is right for two that change places', async () => {
			await save(tant, 'for-now');
			await save(kurta, 'tant');
			expect(await rows('/product/')).toEqual({ '/product/kurta': '/product/tant' });
			await save(tant, 'kurta');
			expect(await rows('/product/')).toEqual({ '/product/for-now': '/product/kurta' });
		});

		it('ends the "gone" of a product taken off sale there', async () => {
			await addresses.save({
				id: 'redir_archived',
				sourcePath: '/product/old-tant',
				statusCode: 410,
				reason: 'product_archived',
				entityType: 'product',
				entityId: 'prd_discontinued',
			});
			await save(tant, 'old-tant');
			// Kept, it would have made the address left behind answer "gone" too.
			expect(await rows('/product/')).toEqual({ '/product/tant': '/product/old-tant' });
		});

		it('leaves a row alone while the product is not on the shop, and ends it once it is', async () => {
			await ProductModel.updateOne({ _id: tant.productId }, { $set: { showOnShop: false } });
			await typed('/product/festive-tant', '/product/kurta');
			await save(tant, 'festive-tant');
			expect(await rows('/product/')).toEqual({
				'/product/festive-tant': '/product/kurta',
				'/product/tant': '/product/kurta',
			});
			await save(tant, 'festive-tant', { showOnShop: true });
			expect(await rows('/product/')).toEqual({ '/product/tant': '/product/kurta' });
			expect(await removed('/product/festive-tant')).toHaveLength(1);
		});

		it('is given back to a product that is not on the shop as well', async () => {
			await ProductModel.updateOne({ _id: tant.productId }, { $set: { showOnShop: false } });
			await save(tant, 'festive-tant');
			expect(await said(save(tant, 'tant'))).toBe('saved');
			expect(await rows('/product/')).toEqual({ '/product/festive-tant': '/product/tant' });
		});

		it('leaves a row for each address it was given, also by two people at once', async () => {
			meanwhile(MongoProductRepository.prototype, 'change', 'before', () => save(tant, 'first'));
			await save(tant, 'second');
			expect((await product(tant.productId)).slug).toBe('second');
			expect(await rows('/product/')).toEqual({
				'/product/first': '/product/second',
				'/product/tant': '/product/second',
			});
		});
	});

	describe('to a blog post', () => {
		const posts = new MongoBlogPostRepository();
		const form = (slug: string) => BlogPostWrite.parse({ title: { en: 'Looms of Phulia' }, slug });
		const blog = () => at(BlogAdminService);
		/** The form of a post at another address, filled from the post as it is now. */
		const moved = async (id: string, slug: string) =>
			BlogPostUpdate.parse({ ...form(slug), expectedUpdatedAt: (await posts.findById(id))?.updatedAt });
		const added = async (slug: string) => (await blog().create(form(slug), OWNER_ID)).post.id;

		it('is a page again, and the address between leads to it', async () => {
			const id = await added('looms');
			await blog().update(id, await moved(id, 'phulia'), OWNER_ID);
			expect(await said(blog().update(id, await moved(id, 'looms'), OWNER_ID))).toBe('saved');
			expect(await rows('/blog/')).toEqual({ '/blog/phulia': '/blog/looms' });
			await blog().remove(id, OWNER_ID);
		});

		it('is saved with its old address, or stays as it was', async () => {
			const id = await added('weavers');
			const weavers = await moved(id, 'weavers-of-bengal');
			interrupted();
			expect(await said(blog().update(id, weavers, OWNER_ID))).toBe('Error: connection lost');
			expect((await posts.findById(id))?.slug).toBe('weavers');
		});

		it('leaves the row of another post alone while it is a draft', async () => {
			const first = await added('jamdani');
			await blog().update(first, await moved(first, 'jamdani-of-bengal'), OWNER_ID);
			await added('jamdani');
			expect(await rows('/blog/jamdani')).toEqual({ '/blog/jamdani': '/blog/jamdani-of-bengal' });
		});

		it('leaves a row for each address it was given, and keeps one given while another form was being saved', async () => {
			const id = await added('kantha');
			const [stitch, work] = [await moved(id, 'kantha-stitch'), await moved(id, 'kantha-work')];
			meanwhile(MongoBlogPostRepository.prototype, 'save', 'before', () => blog().update(id, stitch, OWNER_ID));
			await expect(blog().update(id, work, OWNER_ID)).rejects.toMatchObject({
				response: { issues: [{ code: 'stale_revision' }] },
			});
			expect(await rows('/blog/kantha')).toEqual({ '/blog/kantha': '/blog/kantha-stitch' });
			await blog().update(id, await moved(id, 'kantha-work'), OWNER_ID);
			expect(await rows('/blog/kantha')).toEqual({
				'/blog/kantha': '/blog/kantha-work',
				'/blog/kantha-stitch': '/blog/kantha-work',
			});
		});
	});
});
