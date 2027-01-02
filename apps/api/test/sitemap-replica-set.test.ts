import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { MongoSeoRouteRepository, ProductVariantModel } from '@saha-textile/adapters-db-mongo';
import type { AdminCategoryRow, CatalogSitemap, LanguageSettingsResponse, SeoRoute } from '@saha-textile/contracts';
import { resolveLegacyAddress, type SeoRedirectRow } from '@saha-textile/core-domain';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { ProductBuilderService } from '../src/catalog/product-builder.service';
import { canRun, OWNER_ID, service, shutDown } from './accuracy/boot';
import { ask, copiesOn, GUEST, signIn, type SignedIn } from './accuracy/over-http';
import { formKey } from './accuracy/saves-once';

/**
 * The sitemap's addresses follow every save of a product or a category made through the admin's requests, with nothing
 * stored about an address: on the whole API and a real replica set, as the shop asks for them.
 *
 *   RUN_DB_IT=1 MONGODB_URI=<a test replica set> MONGODB_DB_NAME=saha_textile_sitemap_test pnpm --filter @saha-textile/api exec vitest run test/sitemap-replica-set.test.ts
 */
const DATABASE = 'saha_textile_sitemap_test';

describe.skipIf(!canRun())('the sitemap after a save in the admin', { timeout: 120_000 }, () => {
	let copy: NestFastifyApplication;
	let person: SignedIn;

	const get = async <T>(url: string): Promise<T> => {
		const { status, body } = await ask(copy, GUEST, { method: 'GET', url });
		expect(status, url).toBe(200);
		return body as T;
	};
	const save = async <T>(url: string, body: unknown, method: 'POST' | 'PUT' = 'POST'): Promise<T> => {
		const answer = await ask(copy, person, { method, url, body, headers: formKey() });
		expect(answer.refusal, `${url} ${JSON.stringify(answer.body)}`).toBeNull();
		return answer.body as T;
	};
	const listed = async () => (await get<CatalogSitemap>('/catalog/sitemap')).paths;
	/** What the shop answers at an address before it draws a page: null where the page itself answers. */
	const answerAt = async (path: string) => {
		const rows = await get<SeoRedirectRow[]>('/catalog/products/legacy-redirects');
		const live = await get<{ products: string[]; collections: string[] }>('/catalog/live-paths');
		const pages = new Set([
			...live.products.map((slug) => `/product/${slug}`),
			...live.collections.map((collection) => `/collections/${collection}`),
		]);
		return resolveLegacyAddress(path, rows, (bare) => pages.has(bare));
	};
	/** The API keeps its list of live addresses for a few seconds (LEGACY_LISTS_MAX_AGE_MS), so the answer follows then. */
	const answersSoon = (path: string, answer: object | null) =>
		vi.waitFor(async () => expect(await answerAt(path), path).toEqual(answer), { timeout: 20_000, interval: 500 });
	const viewOf = async (slug: string) =>
		(await ask(copy, GUEST, { method: 'GET', url: `/catalog/products/${slug}/view` })).status;
	const head = async (path: string, locale = 'en') =>
		(await get<{ route: SeoRoute | null }>(`/catalog/seo-route?path=${encodeURIComponent(path)}&locale=${locale}`))
			.route;

	/** A product as "Add product" makes it, put on the shop by Go Live. */
	const addProduct = async (sku: string, name: string) => {
		const { id } = await save<{ id: string }>('/admin/catalog/products', {
			type: 'simple',
			sku,
			title: { en: name, bn: name },
			basePriceINR: 2_400,
		});
		return id;
	};
	const goLive = (id: string) => save(`/admin/catalog/products/${id}/go-live`, undefined);
	/** The product form, saved with a new address or another switch. */
	const saveForm = async (id: string, sku: string, over: object) => {
		const variants = await ProductVariantModel.find({ productId: id }).lean();
		await save(`/admin/catalog/products/${id}`, {
			sku,
			status: 'live',
			featured: false,
			madeToOrder: false,
			estimatedDeliveryText: null,
			lowStockThreshold: null,
			pinnedBadges: [],
			hiddenBadges: [],
			addonPriceINR: null,
			shipping: {},
			hsnCode: null,
			variants: variants.map((row) => ({
				id: row._id,
				sku: row.sku,
				mrpINR: null,
				sellingINR: 2_400,
				quantity: 0,
				available: true,
				weightGrams: null,
				lengthCm: null,
				widthCm: null,
				heightCm: null,
				barcode: null,
				hsnCode: null,
			})),
			...over,
		});
	};
	/** A new category, or one that is there, saved from the copy the admin's list shows. */
	const saveCategory = async (id: string | null, slug: string) => {
		const { body } = await ask(copy, person, { method: 'GET', url: '/admin/catalog/categories' });
		const shown = (body as AdminCategoryRow[]).find((row) => row.id === id);
		return save<{ id: string }>(`/admin/catalog/categories${id ? `/${id}` : ''}`, {
			...(shown ? { expectedUpdatedAt: shown.updatedAt } : {}),
			name: { en: 'Jamdani', bn: 'জামদানি' },
			description: {},
			seoTitle: {},
			seoDescription: { en: 'Jamdani sarees woven in Bengal' },
			slug,
			parentId: null,
			alsoUnder: [],
			hsnCode: null,
		});
	};

	beforeAll(async () => {
		[copy] = (await copiesOn(DATABASE, 1)) as [NestFastifyApplication];
		// Whether a product is ready for the shop (its photo, HSN and words) is another test's.
		vi.spyOn(service(copy, ProductBuilderService), 'gapsFor').mockResolvedValue([]);
		person = await signIn(copy, OWNER_ID);
	}, 300_000);
	afterAll(async () => {
		vi.restoreAllMocks();
		await shutDown(copy);
	});

	it('lists what is made, under the address it has now, and drops what leaves the shop', async () => {
		expect(await listed()).toEqual(['/bn/', '/en/']);

		const category = await saveCategory(null, 'jamdani');
		const tant = await addProduct('SM-1', 'Shantipur tant');
		const kurta = await addProduct('SM-2', 'Handloom kurta');
		// A new product is a draft: not a page yet.
		expect(await listed()).toEqual(['/bn/', '/bn/collections/jamdani', '/en/', '/en/collections/jamdani']);

		await goLive(tant);
		await goLive(kurta);
		expect(await listed()).toEqual([
			'/bn/',
			'/bn/collections/jamdani',
			'/bn/product/handloom-kurta',
			'/bn/product/shantipur-tant',
			'/en/',
			'/en/collections/jamdani',
			'/en/product/handloom-kurta',
			'/en/product/shantipur-tant',
		]);
		expect(await head('/product/shantipur-tant')).toMatchObject({ title: 'Shantipur tant', entityId: tant });
		expect(await head('/collections/jamdani', 'bn')).toMatchObject({
			title: 'জামদানি',
			description: 'Jamdani sarees woven in Bengal',
		});

		// Renamed: the new address at once, and the old one no more, whatever was stored about it.
		await new MongoSeoRouteRepository().save({
			id: 'seo_en_product_shantipur-tant',
			path: '/product/shantipur-tant',
			locale: 'en',
			title: 'Shantipur tant',
			description: '',
			canonicalPath: '/en/product/shantipur-tant',
			robots: 'index,follow',
			indexable: true,
			entityType: 'product',
			entityId: tant,
		});
		await saveForm(tant, 'SM-1', { slug: 'phulia-tant' });
		await saveCategory(category.id, 'jamdani-sarees');
		const renamed = [
			'/bn/',
			'/bn/collections/jamdani-sarees',
			'/bn/product/handloom-kurta',
			'/bn/product/phulia-tant',
			'/en/',
			'/en/collections/jamdani-sarees',
			'/en/product/handloom-kurta',
			'/en/product/phulia-tant',
		];
		expect(await listed()).toEqual(renamed);
		expect(await head('/product/shantipur-tant')).toBeNull();
		expect(await head('/product/phulia-tant')).toMatchObject({ canonicalPath: '/en/product/phulia-tant' });

		// Each address listed is a page of the shop: neither sent elsewhere, nor gone, nor unknown.
		const rows = await get<SeoRedirectRow[]>('/catalog/products/legacy-redirects');
		expect(rows.map((row) => row.sourcePath)).toEqual(
			expect.arrayContaining(['/product/shantipur-tant', '/collections/jamdani']),
		);
		for (const path of renamed) {
			expect(await answerAt(path), path).toBeNull();
			const [, , kind, name] = path.split('/');
			if (kind === 'product') await get(`/catalog/products/${name}/view`);
			if (kind === 'collections') await get(`/catalog/placements?path=${name}`);
		}

		// Settings › Languages counts the same addresses.
		const settings = await ask(copy, person, { method: 'GET', url: '/admin/languages/settings' });
		expect((settings.body as LanguageSettingsResponse).rows.map((row) => [row.code, row.addresses])).toEqual([
			['en', 4],
			['bn', 4],
		]);

		// Off the shop for now: not listed and not found, with a language (the page finds no product) and without one.
		await saveForm(tant, 'SM-1', { showOnShop: false });
		expect(await listed()).not.toContain('/en/product/phulia-tant');
		await answersSoon('/product/phulia-tant', { status: 404 });
		await answersSoon('/en/product/phulia-tant', null);
		expect(await viewOf('phulia-tant')).toBe(404);
		// Back, and its address is a page again.
		await saveForm(tant, 'SM-1', { showOnShop: true });
		expect(await listed()).toContain('/en/product/phulia-tant');
		await answersSoon('/product/phulia-tant', { status: 301, location: '/en/product/phulia-tant' });
		expect(await viewOf('phulia-tant')).toBe(200);

		// Gone for good, which a row says: the same answer with a language and without one.
		await save(`/admin/catalog/products/${kurta}/discontinue`, {});
		expect((await listed()).filter((path) => path.includes('kurta'))).toEqual([]);
		await answersSoon('/product/handloom-kurta', { status: 410 });
		await answersSoon('/en/product/handloom-kurta', { status: 410 });
	});

	it('refuses a part the addresses do not have', async () => {
		expect((await ask(copy, GUEST, { method: 'GET', url: '/catalog/sitemap?part=2' })).status).toBe(404);
		expect((await ask(copy, GUEST, { method: 'GET', url: '/catalog/sitemap?part=0' })).status).toBe(400);
	});
});
