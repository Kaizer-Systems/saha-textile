import { BadRequestException, NotFoundException } from '@nestjs/common';
import { Product, ProductVariant } from '@saha-textile/contracts';
import { describe, expect, it, vi } from 'vitest';
import type { z } from 'zod';

import { AdminAddonTemplatesController } from '../src/catalog/admin-addon-templates.controller';
import { AdminProductsController } from '../src/catalog/admin-products.controller';
import { AdminRedirectsController } from '../src/catalog/admin-redirects.controller';
import { CatalogService } from '../src/catalog/catalog.service';
import { SearchInsightsService } from '../src/catalog/search-insights.service';
import { TRENDING_TOPIC } from '../src/common/change-topics';
import { CategoriesController } from '../src/catalog/categories.controller';
import { ProductsController } from '../src/catalog/products.controller';
import { LegacyAddressesService } from '../src/catalog/legacy-addresses.service';
import { StockAlertsController } from '../src/catalog/stock-alerts.controller';
import { StorefrontCatalogController } from '../src/catalog/storefront-catalog.controller';
import { clusterHarness } from './cluster-harness';
import { changeThrough } from './change-through';

type Row = z.output<typeof Product>;
type VariantRow = z.output<typeof ProductVariant>;

const product = (overrides: Record<string, unknown> = {}): Row =>
	Product.parse({
		id: 'prd_1',
		type: 'simple',
		sku: 'SKU-1',
		title: { en: 'Red saree' },
		slug: 'red-saree',
		basePriceINR: 1000,
		status: 'live',
		lifecycle: { liveAt: '2026-10-01T00:00:00.000Z' },
		...overrides,
	});

const variant = (overrides: Record<string, unknown> = {}): VariantRow =>
	ProductVariant.parse({
		id: 'var_1',
		productId: 'prd_1',
		sku: 'V1',
		status: 'live',
		optionSelections: [{ attributeCode: 'size', termCode: 's' }],
		optionSelectionHash: 'size:s',
		isBaseVariant: true,
		priceINR: 1000,
		stock: { quantity: 2 },
		...overrides,
	});

const write = (overrides: Record<string, unknown> = {}) =>
	({
		id: 'var_1',
		sku: 'V1',
		mrpINR: 1200,
		sellingINR: 1000,
		quantity: 2,
		available: true,
		weightGrams: 100,
		lengthCm: 1,
		widthCm: 2,
		heightCm: 3,
		barcode: 'b',
		hsnCode: 'h',
		...overrides,
	}) as never;

const form = (overrides: Record<string, unknown> = {}) =>
	({
		sku: 'SKU-1',
		status: 'live',
		featured: true,
		madeToOrder: false,
		estimatedDeliveryText: null,
		lowStockThreshold: 1,
		pinnedBadges: [],
		hiddenBadges: [],
		addonPriceINR: null,
		shipping: { weightGrams: null, lengthCm: null, widthCm: null, heightCm: null },
		hsnCode: null,
		variants: [write()],
		...overrides,
	}) as never;

const STEP = { step: 1 } as never;

interface Options {
	row?: Row | null;
	rows?: VariantRow[];
	bare?: boolean;
	taken?: Row | null;
	placement?: unknown;
	relations?: unknown[];
	redirects?: unknown[];
	assets?: unknown[];
	outbox?: unknown;
	attributes?: unknown;
}

const build = (options: Options = {}) => {
	const row = options.row === undefined ? product() : options.row;
	const rows = options.rows ?? [variant()];
	const stored = [...(options.redirects ?? [])] as Array<{
		id: string;
		sourcePath: string;
		targetPath?: string;
		statusCode: number;
	}>;
	const save = vi.fn(async (saved: unknown) => saved);
	const products = {
		findById: vi.fn(async (id: string) => (row && id === row.id ? row : null)),
		findBySlug: vi.fn(async (slug: string) => (row && slug === row.slug ? row : (options.taken ?? null))),
		list: vi.fn(async () => ({ items: row ? [row] : [], total: row ? 1 : 0, page: 1, pageSize: 20 })),
		save,
		change: changeThrough(save),
		leaveCollection: vi.fn(async () => {}),
		followReplacements: vi.fn(async () => {}),
		usingAddonTemplate: vi.fn(async () => ({ count: 0, skus: [] as string[] })),
	};
	const categories = {
		tree: vi.fn(async () => TREE as unknown[]),
		findBySlug: vi.fn(async (slug: string) => (slug === 'silk' ? { id: 'c1' } : null)),
		hold: vi.fn(async (ids: readonly string[]) => [...ids]),
		findById: vi.fn(async (id: string) => (id === 'c1' ? { name: { en: 'Silk', bn: 'সিল্ক' } } : null)),
	};
	const variants = {
		listForProduct: vi.fn(async () => rows),
		listForProducts: vi.fn(async () => rows),
		save: vi.fn(async (saved: unknown) => saved),
	};
	const redirects = {
		list: vi.fn(async () => stored),
		findBySource: vi.fn(
			async (sourcePath: string) => stored.find((entry) => entry.sourcePath === sourcePath) ?? null,
		),
		save: vi.fn(async (saved: (typeof stored)[number]) => {
			const index = stored.findIndex((entry) => entry.sourcePath === saved.sourcePath);
			if (index >= 0) stored[index] = saved;
			else stored.push(saved);
			return saved;
		}),
		remove: vi.fn(async () => {}),
	};
	const addons = {
		list: vi.fn(async () => ['template']),
		findByCode: vi.fn(async (): Promise<unknown> => null),
		save: vi.fn(async (saved: unknown) => saved),
		remove: vi.fn(async () => {}),
	};
	const audit = { append: vi.fn(async () => {}) };
	const transactions = { withTransaction: vi.fn(async (work: () => Promise<void>) => work()) };
	const relations = {
		listForProduct: vi.fn(async () => options.relations ?? []),
		deleteById: vi.fn(async () => {}),
		save: vi.fn(async (saved: unknown) => saved),
		disableForTarget: vi.fn(async () => 0),
	};
	const placements = {
		findByPath: vi.fn(async () => options.placement ?? null),
		listLivePaths: vi.fn(async () => ['sarees']),
	};
	const media = { findManyByIds: vi.fn(async () => options.assets ?? []) };
	const storage = { getUrl: (key: string) => `https://cdn.test/${key}` };
	const search = { indexProducts: vi.fn(async () => {}), removeProduct: vi.fn(async () => {}) };
	const stockAlerts = { save: vi.fn(async () => {}) };
	const service = options.bare
		? new CatalogService(products as never, categories as never, variants as never, redirects as never)
		: new CatalogService(
				products as never,
				categories as never,
				variants as never,
				redirects as never,
				addons as never,
				audit as never,
				transactions as never,
				relations as never,
				placements as never,
				media as never,
				storage as never,
				search as never,
				stockAlerts as never,
				options.attributes as never,
				undefined,
				(options as { faqs?: unknown }).faqs as never,
				undefined,
				options.outbox as never,
			);
	return {
		service,
		products,
		categories,
		variants,
		redirects,
		addons,
		audit,
		relations,
		search,
		stockAlerts,
		transactions,
		stored,
	};
};

const actions = (audit: { append: ReturnType<typeof vi.fn> }) =>
	audit.append.mock.calls.map((call: unknown[]) => (call[0] as { action: string }).action);

const TREE = [{ id: 'c1', name: { en: 'Silk', bn: 'সিল্ক' }, ancestors: [] }];

describe('reads', () => {
	it('defaults the audience to public', async () => {
		const { service, products } = build();
		await service.listProducts({} as never);
		expect(products.list).toHaveBeenCalledWith({ audience: 'public' });
		await service.listProducts({ audience: 'admin' } as never);
		expect(products.list).toHaveBeenLastCalledWith({ audience: 'admin' });
	});

	it('finds a product by id or slug, and refuses a stranger', async () => {
		const { service } = build();
		expect((await service.getProduct('prd_1')).id).toBe('prd_1');
		expect((await service.getProduct('red-saree')).id).toBe('prd_1');
		await expect(service.getProduct('none')).rejects.toBeInstanceOf(NotFoundException);
	});

	it('reads the category tree and one category', async () => {
		const { service } = build();
		expect(await service.getCategoryTree()).toEqual(TREE);
		expect(await service.getCategory('silk')).toEqual({ id: 'c1' });
		await expect(service.getCategory('none')).rejects.toBeInstanceOf(NotFoundException);
	});

	it('shows no selection for a product with no rows', async () => {
		expect((await build({ rows: [] }).service.productRead('red-saree')).selected).toBeNull();
	});
});

describe('redirects', () => {
	const SAVED = '2027-01-01T04:30:00.000Z';
	const typed = { sourcePath: '/Old/', statusCode: 301, targetPath: '/en/new' } as const;
	const row = { ...typed, expectedUpdatedAt: null };

	it('saves by normalised source, audits, and keeps an edit on the same row', async () => {
		const { service, audit, redirects } = build({
			redirects: [{ id: 'redir_1', sourcePath: '/old', statusCode: 410, updatedAt: SAVED }],
		});
		const saved = await service.saveRedirect({ ...typed, expectedUpdatedAt: SAVED }, 'a1');
		expect(saved).toMatchObject({ id: 'redir_1', sourcePath: '/old' });
		expect(redirects.save).toHaveBeenCalledTimes(1);
		expect(actions(audit)).toEqual(['catalog.redirect.save']);
	});

	it('refuses one made from an older copy, a new one for an address that has one, and one whose row is gone', async () => {
		const older = { response: { issues: [{ code: 'stale_revision', path: 'expectedUpdatedAt' }] } };
		const kept = build({ redirects: [{ id: 'redir_1', sourcePath: '/old', statusCode: 410, updatedAt: SAVED }] });
		for (const expectedUpdatedAt of ['2026-12-31T00:00:00.000Z', null])
			await expect(kept.service.saveRedirect({ ...typed, expectedUpdatedAt })).rejects.toMatchObject(older);
		const gone = build();
		await expect(gone.service.saveRedirect({ ...typed, expectedUpdatedAt: SAVED })).rejects.toMatchObject(older);
		expect([kept, gone].map(({ redirects }) => redirects.save.mock.calls.length)).toEqual([0, 0]);
	});

	it('keeps what a row was written for, whatever a request written by hand says; one typed by a person is manual', async () => {
		const own = { reason: 'slug_change', entityType: 'product', entityId: 'prd_1' } as const;
		const { service } = build({
			redirects: [{ id: 'redir_1', sourcePath: '/old', statusCode: 410, updatedAt: SAVED, ...own }],
		});
		const byHand = { ...typed, reason: 'category_move', entityType: 'category', entityId: 'cat_1' };
		expect(await service.saveRedirect({ ...byHand, expectedUpdatedAt: SAVED })).toMatchObject({
			id: 'redir_1',
			targetPath: '/en/new',
			...own,
		});
		const added = await service.saveRedirect({ ...byHand, sourcePath: '/other', expectedUpdatedAt: null });
		expect(added).toMatchObject({ sourcePath: '/other', reason: 'manual' });
		expect([added.entityType, added.entityId]).toEqual([undefined, undefined]);
	});

	it('records a row with no target', async () => {
		const { service, audit } = build();
		const gone = { sourcePath: '/gone', statusCode: 410, expectedUpdatedAt: null } as const;
		await service.saveRedirect(gone);
		const entry = audit.append.mock.calls[0]?.[0 as never] as unknown as {
			metadata: { targetPath: unknown };
			actorUserId: unknown;
		};
		expect(entry.metadata.targetPath).toBeNull();
		expect(entry.actorUserId).toBeNull();
	});

	it('repoints rows that went through this one', async () => {
		const { service, stored } = build({
			redirects: [{ id: 'r1', sourcePath: '/older', statusCode: 301, targetPath: '/old', reason: 'legacy_woo' }],
		});
		await service.saveRedirect(row);
		expect(stored.find((entry) => entry.sourcePath === '/older')?.targetPath).toBe('/en/new');
	});

	it('turns a loop into a clear refusal, and passes on anything else', async () => {
		const looping = build();
		looping.redirects.save.mockRejectedValue(new Error('redirect loop'));
		await expect(looping.service.saveRedirect(row)).rejects.toBeInstanceOf(BadRequestException);
		const broken = build();
		broken.redirects.save.mockRejectedValue(new Error('disk full'));
		await expect(broken.service.saveRedirect(row)).rejects.toThrow('disk full');
		const odd = build();
		odd.redirects.save.mockRejectedValue('not an error');
		await expect(odd.service.saveRedirect(row)).rejects.toBe('not an error');
	});

	it('works without a transaction manager or audit log', async () => {
		const { service } = build({ bare: true });
		await expect(service.saveRedirect(row)).resolves.toMatchObject({ sourcePath: '/old' });
		await expect(service.removeRedirect('/old')).resolves.toBeUndefined();
	});

	it('lists the rows', async () => {
		const { service } = build({ redirects: [{ id: 'r', sourcePath: '/a', statusCode: 410 }] });
		expect(await service.listRedirects()).toHaveLength(1);
	});

	it('goes when Show on shop puts the product of its address there, and one typed by hand is named in the edit log', async () => {
		const { service, redirects, audit } = build({
			row: product({ showOnShop: false }),
			redirects: [
				{ id: 'r1', sourcePath: '/product/red-saree', statusCode: 302, targetPath: '/sale', reason: 'manual' },
			],
		});
		await service.updateMerchandising('red-saree', form({ showOnShop: true }), 'a1');
		expect(redirects.remove).toHaveBeenCalledExactlyOnceWith('/product/red-saree', undefined);
		expect(redirects.save).not.toHaveBeenCalled();
		const lines = audit.append.mock.calls.map((call: unknown[]) => call[0]);
		expect(lines).toContainEqual(
			expect.objectContaining({
				action: 'catalog.redirect.remove',
				entityId: '/product/red-saree',
				metadata: expect.objectContaining({ targetPath: '/sale', because: 'page_live' }),
			}),
		);
	});

	it('is left from the old address of a product that is not on the shop, and its new one keeps its own', async () => {
		const { service, stored, redirects } = build({
			row: product({ status: 'disabled' }),
			redirects: [
				{ id: 'r1', sourcePath: '/product/blue', statusCode: 302, targetPath: '/sale', reason: 'manual' },
			],
		});
		await service.updateMerchandising('red-saree', form({ status: 'disabled', slug: 'blue' }), 'a1');
		expect(redirects.remove).not.toHaveBeenCalled();
		expect(stored.map(({ sourcePath, targetPath }) => [sourcePath, targetPath])).toEqual([
			['/product/blue', '/sale'],
			['/product/red-saree', '/product/blue'],
		]);
	});

	it('removes a row', async () => {
		const { service, redirects, audit } = build();
		await service.removeRedirect('/old', 'a1');
		expect(redirects.remove).toHaveBeenCalledWith('/old', undefined);
		expect(actions(audit)).toEqual(['catalog.redirect.remove']);
	});
});

describe('discontinue', () => {
	it('writes a 410 with no replacement, and takes the product out of search', async () => {
		const { service, products, search, stored, relations, transactions } = build();
		expect(await service.discontinue('red-saree', null, 'a1')).toEqual({
			slug: 'red-saree',
			statusCode: 410,
			targetPath: null,
		});
		expect((products.save.mock.calls[0] as unknown as [Row])[0]).toMatchObject({
			status: 'discontinued',
			replacementTarget: null,
		});
		expect(stored[0]).toMatchObject({ sourcePath: '/product/red-saree', statusCode: 410 });
		expect(search.removeProduct).toHaveBeenCalledWith('prd_1');
		expect(relations.disableForTarget).toHaveBeenCalledWith('prd_1');
		expect(transactions.withTransaction).toHaveBeenCalledTimes(1);
	});

	it('ends the address the product has by then, and finds nothing when it was deleted since it was read', async () => {
		const renamed = build();
		renamed.products.change.mockImplementationOnce(async (_before, after) => ({
			...(after as Row),
			slug: 'crimson-saree',
		}));
		expect(await renamed.service.discontinue('red-saree', null)).toMatchObject({ slug: 'crimson-saree' });
		expect(renamed.stored[0]).toMatchObject({ sourcePath: '/product/crimson-saree', statusCode: 410 });
		const deleted = build();
		deleted.products.change.mockResolvedValueOnce(null);
		await expect(deleted.service.discontinue('red-saree', null)).rejects.toMatchObject({
			status: 404,
			response: { issues: [{ code: 'product_not_found' }] },
		});
		expect([deleted.stored, deleted.audit.append.mock.calls]).toEqual([[], []]);
	});

	it('writes a 301 to a live product', async () => {
		const { service } = build({ taken: product({ id: 'prd_2', slug: 'blue' }) });
		expect(await service.discontinue('red-saree', '/product/blue')).toMatchObject({
			statusCode: 301,
			targetPath: '/product/blue',
		});
	});

	it('writes a 301 to a live collection', async () => {
		const { service, products } = build({ placement: { id: 'plc' } });
		await service.discontinue('red-saree', '/collections/sarees/silk');
		expect((products.save.mock.calls[0] as unknown as [Row])[0].replacementTarget).toEqual({
			kind: 'collection',
			path: '/collections/sarees/silk',
		});
	});

	it('holds the collection in its step, and refuses one that was deleted meanwhile', async () => {
		const { service, categories, transactions } = build({ placement: { id: 'plc', categoryId: 'c1' } });
		transactions.withTransaction.mockImplementation((work: (context?: unknown) => Promise<void>) => work(STEP));
		await service.discontinue('red-saree', '/collections/silk');
		expect(categories.hold).toHaveBeenCalledExactlyOnceWith(['c1'], STEP);
		categories.hold.mockResolvedValueOnce([]);
		await expect(service.discontinue('red-saree', '/collections/silk')).rejects.toMatchObject({
			response: { issues: [{ code: 'replacement_not_live' }] },
		});
	});

	it('stands as with no replacement once the collection its visitors go to is deleted, as every old address does', async () => {
		const row = (sourcePath: string, targetPath: string | undefined, over: object = {}) => ({
			id: sourcePath,
			sourcePath,
			statusCode: targetPath ? 301 : 410,
			targetPath,
			reason: 'discontinued',
			entityType: 'product',
			entityId: 'prd_1',
			...over,
		});
		const { service, products, redirects } = build({
			redirects: [
				row('/product/red-saree', '/collections/silk'),
				// An earlier address of it, one of no product known, one sent somewhere else, one typed, and the
				// address the collection had before it was renamed.
				row('/product/older', '/collections/home/silk'),
				row('/product/unknown', '/collections/silk', { entityId: undefined }),
				row('/product/blue', '/collections/tant'),
				row('/product/over', undefined),
				row('/typed', '/collections/silk', { entityType: undefined }),
				row('/collections/old-silk', '/collections/silk', { entityType: 'category', entityId: 'c1' }),
			],
		});
		await service.leaveCollections(['/collections/silk', '/collections/home/silk'], STEP);
		expect(redirects.save.mock.calls).toEqual([
			[{ ...row('/product/red-saree', undefined), targetPath: undefined }, STEP],
			[{ ...row('/product/older', undefined), targetPath: undefined }, STEP],
			[{ ...row('/product/unknown', undefined, { entityId: undefined }), targetPath: undefined }, STEP],
			[{ ...row('/typed', undefined, { entityType: undefined }), targetPath: undefined }, STEP],
			[
				{
					...row('/collections/old-silk', undefined, { entityType: 'category', entityId: 'c1' }),
					targetPath: undefined,
				},
				STEP,
			],
		]);
		expect(products.leaveCollection).toHaveBeenCalledExactlyOnceWith(['prd_1', 'prd_1'], STEP);
	});

	it.each([
		['itself', '/product/red-saree'],
		['a missing product', '/product/none'],
		['a bare product path', '/product'],
		['a missing collection', '/collections/none'],
		['anything else', '/about'],
	])('refuses %s as a replacement', async (_label, path) => {
		await expect(build().service.discontinue('red-saree', path)).rejects.toMatchObject({
			response: { issues: [{ code: 'replacement_not_live' }] },
		});
	});

	it('refuses a collection when placements are not wired in', async () => {
		await expect(build({ bare: true }).service.discontinue('red-saree', '/collections/x')).rejects.toBeInstanceOf(
			BadRequestException,
		);
	});
});

describe('admin list and detail', () => {
	const asset = {
		id: 'm1',
		visibility: 'public',
		width: 10,
		height: 10,
		dominantColor: null,
		thumbHash: null,
		text: { alt: {}, title: {}, caption: {} },
		derivatives: [
			{ role: 'card', storageKey: 'k', width: 10, height: 10, byteSize: 1, format: 'image/webp', roleVersion: 1 },
		],
	};

	it('prices from the cheapest variant and shows a thumbnail', async () => {
		const row = product({ media: { gallery: ['m1'] } });
		const list = await build({
			row,
			rows: [
				variant({ priceINR: 900 }),
				variant({ id: 'v2', sku: 'V2', isBaseVariant: false, optionSelectionHash: 'x', priceINR: 800 }),
			],
			assets: [asset],
		}).service.adminList({ page: 1, pageSize: 20 } as never);
		expect(list.items[0]).toMatchObject({
			sellingFromINR: 800,
			stock: 4,
			variantCount: 2,
			thumbnailUrl: 'https://cdn.test/k',
		});
	});

	it('gives the form a picture for each image it can show', async () => {
		const row = product({ media: { gallery: ['m1', 'gone'], compound: [], altOverrides: {} } });
		const detail = await build({ row, rows: [variant()], assets: [asset] }).service.adminDetail('red-saree');
		expect(detail.images).toMatchObject([{ assetId: 'm1', url: 'https://cdn.test/k' }]);
	});

	it('names a switched-off variant by its value, also when the product or the attribute has it no more', async () => {
		const term = (code: string, en: string) => ({ code, label: { en }, slug: code });
		const row = product({
			type: 'variable',
			optionGroups: [
				{
					attributeCode: 'color',
					label: { en: 'Colour' },
					semanticRole: 'variation_axis',
					displayStyle: 'rectangle',
					terms: [{ code: 'red', label: { en: 'Crimson' } }],
				},
			],
		});
		const colour = (termCode: string, status = 'disabled') =>
			variant({
				id: termCode,
				sku: termCode,
				status,
				optionSelections: [{ attributeCode: 'color', termCode }],
				optionSelectionHash: `color:${termCode}`,
				isBaseVariant: false,
			});
		const rows = [colour('red', 'live'), colour('blue'), colour('maroon')];
		const attributes = {
			findByCode: vi.fn(async (code: string) => ({ code, terms: [term('red', 'Red'), term('blue', 'Blue')] })),
		};
		const named = async (options: Options) =>
			(await build({ row, ...options }).service.adminDetail('red-saree')).variants.map((one) => one.label);

		expect(await named({ rows, attributes })).toEqual(['Crimson', 'Blue', 'maroon']);
		// One look for the attribute, however many of its values are gone; none while the product has them all.
		expect(attributes.findByCode.mock.calls).toEqual([['color']]);
		expect(await named({ rows: rows.slice(0, 1), attributes })).toEqual(['Crimson']);
		expect(attributes.findByCode).toHaveBeenCalledTimes(1);
		// Nothing to ask.
		expect(await named({ rows })).toEqual(['Crimson', 'Red saree', 'Red saree']);
	});

	it('calls the one variant of a product without options by the product’s name', async () => {
		const base = variant({ optionSelections: [{ attributeCode: 'base', termCode: 'base' }] });
		const attributes = { findByCode: vi.fn(async () => null) };
		const detail = await build({ rows: [base], attributes }).service.adminDetail('red-saree');
		expect(detail.variants.map((one) => one.label)).toEqual(['Red saree']);
		expect(attributes.findByCode).toHaveBeenCalledWith('base');
	});

	it('gives the form the FAQ switch and the product’s own questions', async () => {
		const faqs = {
			listForProduct: vi.fn(async () => [{ id: 'f1', question: { en: 'Q?' }, answer: { en: 'A' } }]),
		};
		const row = product({ faqEnabled: true });
		const detail = await build({ row, rows: [variant()], faqs } as never).service.adminDetail('red-saree');
		expect(detail.content).toMatchObject({
			faqEnabled: true,
			faq: [{ id: 'f1', question: { en: 'Q?' }, answer: { en: 'A' } }],
		});
		const none = await build({ row: product(), rows: [variant()] }).service.adminDetail('red-saree');
		expect(none.content).toMatchObject({ faqEnabled: false, faq: [] });
	});

	it('falls back to the base price, and to no thumbnail', async () => {
		const list = await build({ rows: [] }).service.adminList({ page: 1, pageSize: 20 } as never);
		expect(list.items[0]).toMatchObject({ sellingFromINR: 1000, thumbnailUrl: null });
		const hidden = await build({
			row: product({ media: { gallery: ['m1'] } }),
			assets: [{ ...asset, visibility: 'private' }],
		}).service.adminList({ page: 1, pageSize: 20 } as never);
		expect(hidden.items[0]?.thumbnailUrl).toBeNull();
		const noRole = await build({
			row: product({ media: { gallery: ['m1'] } }),
			assets: [{ ...asset, derivatives: [{ ...asset.derivatives[0], role: 'zoom' }] }],
		}).service.adminList({ page: 1, pageSize: 20 } as never);
		expect(noRole.items[0]?.thumbnailUrl).toBeNull();
		const bare = await build({ bare: true, row: product({ media: { gallery: ['m1'] } }) }).service.adminList({
			page: 1,
			pageSize: 20,
		} as never);
		expect(bare.items[0]?.thumbnailUrl).toBeNull();
	});

	it('reads a full form', async () => {
		const row = product({
			estimatedDeliveryText: { en: 'Soon' },
			pinnedBadges: ['sale', 'not-a-badge'],
			hiddenBadges: ['featured', 'nope'],
			replacementTarget: { kind: 'product', path: '/product/blue' },
			optionGroups: [
				{
					attributeCode: 'size',
					label: { en: 'Size' },
					semanticRole: 'variation_axis',
					displayStyle: 'circle',
					requiredSelection: true,
					terms: [{ code: 's', label: { en: 'Small' } }],
				},
			],
		});
		const detail = await build({
			row,
			rows: [
				variant({
					shippingProfile: { weightGrams: 1, lengthCm: 2, widthCm: 3, heightCm: 4 },
					taxProfile: { hsnCode: '5007', taxClassId: null },
					barcode: 'b',
					compareAtPriceINR: 1200,
				}),
				variant({
					id: 'v2',
					sku: 'V2',
					isBaseVariant: false,
					status: 'disabled',
					optionSelections: [{ attributeCode: 'gone', termCode: 'x' }],
					optionSelectionHash: 'x',
				}),
			],
			relations: [
				{ source: 'manual', targetId: 'prd_2' },
				{ source: 'insight_set', targetId: 'prd_3' },
			],
		}).service.adminDetail('red-saree');
		expect(detail).toMatchObject({
			estimatedDeliveryText: 'Soon',
			pinnedBadges: ['sale'],
			hiddenBadges: ['featured'],
			replacementPath: '/product/blue',
			relatedProductIds: ['prd_2'],
			published: true,
		});
		expect(detail.variants[0]).toMatchObject({
			label: 'Small',
			weightGrams: 1,
			hsnCode: '5007',
			barcode: 'b',
			mrpINR: 1200,
		});
		expect(detail.variants[1]).toMatchObject({
			label: 'Red saree',
			available: false,
			weightGrams: null,
			lengthCm: null,
			widthCm: null,
			heightCm: null,
			barcode: null,
			hsnCode: null,
		});
	});

	it('reads a draft with nothing filled in', async () => {
		const detail = await build({
			bare: true,
			row: product({ status: 'draft', lifecycle: { liveAt: null } }),
			rows: [],
		}).service.adminDetail('red-saree');
		expect(detail).toMatchObject({
			published: false,
			estimatedDeliveryText: null,
			replacementPath: null,
			relatedProductIds: [],
		});
	});

	it('lists replacement targets, with or without placements', async () => {
		const targets = await build().service.replacementTargets();
		expect(targets.map((target) => target.kind)).toEqual(['product', 'collection']);
		expect((await build({ bare: true }).service.replacementTargets()).map((target) => target.kind)).toEqual([
			'product',
		]);
	});
});

describe('saving the product form', () => {
	it('refuses a discontinued product', async () => {
		await expect(
			build({ row: product({ status: 'discontinued' }) }).service.updateMerchandising('red-saree', form()),
		).rejects.toMatchObject({ response: { issues: [{ code: 'product_discontinued' }] } });
	});

	it('judges the form again when the product was taken off or discontinued while it was saved', async () => {
		const { service, products, variants, audit } = build();
		products.change.mockImplementationOnce(async () => {
			products.findById.mockResolvedValue(product({ status: 'discontinued' }));
			return null;
		});
		await expect(service.updateMerchandising('red-saree', form())).rejects.toMatchObject({
			response: { issues: [{ code: 'product_discontinued' }] },
		});
		expect(products.change.mock.calls[0]?.[2]).toMatchObject({ while: { status: 'live' } });
		expect([variants.save.mock.calls, audit.append.mock.calls]).toEqual([[], []]);
	});

	it('keeps a published SKU, on the product and on a variant', async () => {
		await expect(build().service.updateMerchandising('red-saree', form({ sku: 'NEW' }))).rejects.toMatchObject({
			response: { issues: [{ code: 'published_sku_kept' }] },
		});
		await expect(
			build().service.updateMerchandising('red-saree', form({ variants: [write({ sku: 'NEW' })] })),
		).rejects.toMatchObject({ response: { issues: [{ code: 'published_sku_kept' }] } });
	});

	it('lets a draft change its SKUs', async () => {
		const row = product({ status: 'draft', lifecycle: { liveAt: null } });
		const { service, products } = build({ row });
		await service.updateMerchandising(
			'red-saree',
			form({ sku: 'NEW', status: 'disabled', variants: [write({ sku: 'NEW-V' })] }),
		);
		const saved = (products.save.mock.calls[0] as unknown as [Row])[0];
		expect(saved.sku).toBe('NEW');
		expect(saved.lifecycle).toMatchObject({ liveAt: null, disabledAt: expect.any(String) });
	});

	it('refuses an unknown variant', async () => {
		await expect(
			build().service.updateMerchandising('red-saree', form({ variants: [write({ id: 'nope' })] })),
		).rejects.toMatchObject({ response: { issues: [{ code: 'variant_not_found' }] } });
	});

	it('writes prices, stock, shipping and tax', async () => {
		const { service, variants, products, search, audit } = build();
		expect(await service.updateMerchandising('red-saree', form(), 'a1')).toEqual({
			id: 'prd_1',
			slug: 'red-saree',
		});
		const saved = (variants.save.mock.calls[0] as unknown as [VariantRow])[0];
		expect(saved).toMatchObject({
			priceINR: 1200,
			compareAtPriceINR: 1200,
			salePriceINR: 1000,
			status: 'live',
			barcode: 'b',
			shippingProfile: { weightGrams: 100 },
			taxProfile: { hsnCode: 'h', taxClassId: null },
		});
		expect((products.save.mock.calls[0] as unknown as [Row])[0]).toMatchObject({
			basePriceINR: 1000,
			onSale: true,
			featured: true,
		});
		expect(search.indexProducts).toHaveBeenCalledTimes(1);
		expect(actions(audit)).toEqual(['catalog.product.save']);
	});

	it('uses the selling price when there is no MRP, and no discount at MRP', async () => {
		const { service, variants } = build();
		await service.updateMerchandising(
			'red-saree',
			form({ variants: [write({ mrpINR: null, sellingINR: 900, available: false })] }),
		);
		expect((variants.save.mock.calls[0] as unknown as [VariantRow])[0]).toMatchObject({
			priceINR: 900,
			compareAtPriceINR: null,
			salePriceINR: null,
			status: 'disabled',
		});
		const same = build();
		await same.service.updateMerchandising(
			'red-saree',
			form({ variants: [write({ mrpINR: 1000, sellingINR: 1000 })] }),
		);
		expect((same.variants.save.mock.calls[0] as unknown as [VariantRow])[0].salePriceINR).toBeNull();
	});

	it('keeps a tax class and a delivery text in other languages', async () => {
		const row = product({ estimatedDeliveryText: { en: 'Old', bn: 'শিগগিরই' } });
		const { service, variants, products } = build({
			row,
			rows: [variant({ taxProfile: { hsnCode: 'x', taxClassId: 'gst' } })],
		});
		await service.updateMerchandising('red-saree', form({ estimatedDeliveryText: 'New' }));
		expect((variants.save.mock.calls[0] as unknown as [VariantRow])[0].taxProfile?.taxClassId).toBe('gst');
		expect((products.save.mock.calls[0] as unknown as [Row])[0].estimatedDeliveryText).toEqual({
			en: 'New',
			bn: 'শিগগিরই',
		});
	});

	it('starts a delivery text from nothing', async () => {
		const { service, products } = build();
		await service.updateMerchandising('red-saree', form({ estimatedDeliveryText: 'New' }));
		expect((products.save.mock.calls[0] as unknown as [Row])[0].estimatedDeliveryText).toEqual({ en: 'New' });
	});

	it('marks the first time a product goes live', async () => {
		const row = product({ status: 'live', lifecycle: { liveAt: null } });
		const { service, products } = build({ row });
		await service.updateMerchandising('red-saree', form());
		expect((products.save.mock.calls[0] as unknown as [Row])[0].lifecycle.liveAt).toEqual(expect.any(String));
	});

	it('keeps the disabled date on a product already disabled', async () => {
		const row = product({
			status: 'disabled',
			lifecycle: { liveAt: '2026-01-01T00:00:00.000Z', disabledAt: '2026-02-01T00:00:00.000Z' },
		});
		const { service, products, search } = build({ row });
		await service.updateMerchandising('red-saree', form({ status: 'disabled' }));
		expect((products.save.mock.calls[0] as unknown as [Row])[0].lifecycle.disabledAt).toBe(
			'2026-02-01T00:00:00.000Z',
		);
		expect(search.removeProduct).toHaveBeenCalledWith('prd_1');
	});

	it('never changes stock from the form: stock moves only through stock documents (F01)', async () => {
		const { service, products, variants } = build({ rows: [variant({ stock: { quantity: 0 } })] });
		await service.updateMerchandising('red-saree', form({ variants: [write({ quantity: 5 })] }));
		const saved = (products.save.mock.calls[0] as unknown as [Row])[0];
		// Receiving and the back-in-stock date belong to posting a purchase entry now.
		expect(saved.lifetimeUnitsReceived).toBe(0);
		expect(saved.backInStockAt).toBeNull();
		const row = (variants.save.mock.calls[0] as unknown as [{ stock: { quantity: number } }])[0];
		expect(row.stock.quantity).toBe(0);
	});

	it('counts nothing for stock going down', async () => {
		const { service, products } = build();
		await service.updateMerchandising('red-saree', form({ variants: [write({ quantity: 0 })] }));
		const saved = (products.save.mock.calls[0] as unknown as [Row])[0];
		expect(saved.lifetimeUnitsReceived).toBe(0);
		expect(saved.backInStockAt).toBeNull();
	});

	it('prices from all rows when none is live, and keeps the price with no rows', async () => {
		const { service, products } = build();
		await service.updateMerchandising(
			'red-saree',
			form({ variants: [write({ available: false, mrpINR: null, sellingINR: 700 })] }),
		);
		expect((products.save.mock.calls[0] as unknown as [Row])[0].basePriceINR).toBe(700);
		const empty = build({ rows: [] });
		await empty.service.updateMerchandising('red-saree', form({ variants: [] }));
		expect((empty.products.save.mock.calls[0] as unknown as [Row])[0].basePriceINR).toBe(1000);
	});

	it('leaves a variant the form did not send, and prices from it too', async () => {
		const rows = [
			variant(),
			variant({ id: 'v2', sku: 'V2', isBaseVariant: false, optionSelectionHash: 'x', priceINR: 400 }),
		];
		const { service, products } = build({ rows });
		await service.updateMerchandising('red-saree', form());
		expect((products.save.mock.calls[0] as unknown as [Row])[0].basePriceINR).toBe(400);
	});

	it('forwards a renamed address, and refuses one already in use', async () => {
		const { service, stored } = build();
		expect((await service.updateMerchandising('red-saree', form({ slug: 'crimson' }))).slug).toBe('crimson');
		expect(stored[0]).toMatchObject({
			sourcePath: '/product/red-saree',
			targetPath: '/product/crimson',
			reason: 'slug_change',
		});
		await expect(
			build({ taken: product({ id: 'prd_2', slug: 'crimson' }) }).service.updateMerchandising(
				'red-saree',
				form({ slug: 'crimson' }),
			),
		).rejects.toMatchObject({ response: { issues: [{ code: 'web_address_taken' }] } });
	});

	it('gives search the names of its categories', async () => {
		const { service, search } = build();
		await service.syncSearch(product({ status: 'live', categoryIds: ['c1', 'gone'] }));
		expect(search.indexProducts).toHaveBeenLastCalledWith([
			expect.objectContaining({ categoryNames: ['Silk', 'সিল্ক'], searchTerms: [], showFirst: false }),
		]);
	});

	it('re-indexes many products at once, leaving out those not on the shop', async () => {
		const { service, search, products } = build();
		const both = [product({ id: 'prd_1', status: 'live' }), product({ id: 'prd_2', status: 'draft' })];
		products.list.mockResolvedValueOnce({ items: both, total: 2, page: 1, pageSize: 2 });
		await service.searchNow(['prd_1', 'prd_2', 'prd_1']);
		expect(products.list).toHaveBeenLastCalledWith({
			audience: 'admin',
			ids: ['prd_1', 'prd_2'],
			page: 1,
			pageSize: 2,
		});
		expect(search.indexProducts).toHaveBeenLastCalledWith([
			expect.objectContaining({ product: expect.objectContaining({ id: 'prd_1' }) }),
		]);
	});

	describe('through the search change queue', () => {
		const queue = () => ({
			requestStockMoved: vi.fn(async () => {}),
			request: vi.fn(async () => {}),
			markDone: vi.fn(async () => {}),
			markFailed: vi.fn(async () => {}),
		});
		/** What the database answers when the products are read again. */
		const shelf = (...items: Row[]) => ({ items, total: items.length, page: 1, pageSize: 20 });

		it('asks for each product once, and for nothing where there is no queue', async () => {
			const outbox = queue();
			await build({ outbox }).service.askForSearch(['prd_1', 'prd_2', 'prd_1']);
			expect(outbox.request.mock.calls).toEqual([[['prd_1', 'prd_2'], expect.any(Date)]]);
			await expect(build().service.askForSearch(['prd_1'])).resolves.toBeUndefined();
		});

		it('queues inside the save transaction, then sends and marks the change done', async () => {
			const outbox = queue();
			const { service, search, transactions, products } = build({ outbox });
			// What is saved is what is read back.
			products.save.mockImplementation(async (saved) => {
				products.list.mockResolvedValue(shelf(saved as Row));
				return saved;
			});
			await service.updateMerchandising('red-saree', form());
			expect(transactions.withTransaction).toHaveBeenCalled();
			// In the transaction with the sets that hold it; then its own entry, sent at once.
			expect(outbox.requestStockMoved.mock.calls).toEqual([[['prd_1'], expect.any(Date), undefined, []]]);
			expect(outbox.request).toHaveBeenCalledTimes(1);
			expect(search.indexProducts).toHaveBeenCalled();
			expect(outbox.markDone).toHaveBeenCalledWith(
				[{ productId: 'prd_1', changedAt: expect.any(Date) }],
				expect.any(Date),
			);
			await service.discontinue('red-saree', null, 'a1');
			expect(search.removeProduct).toHaveBeenCalledWith('prd_1');
		});

		it('sends a product as it stands by then, not as the save that asks for it had it', async () => {
			const { service, search, products } = build({ outbox: queue() });
			products.list.mockResolvedValueOnce(shelf(product({ title: { en: 'Crimson saree' } })));
			await service.syncSearch(product());
			expect(products.list).toHaveBeenLastCalledWith({
				audience: 'admin',
				ids: ['prd_1'],
				page: 1,
				pageSize: 1,
			});
			expect(search.indexProducts).toHaveBeenLastCalledWith([
				expect.objectContaining({ product: expect.objectContaining({ title: { en: 'Crimson saree' } }) }),
			]);
			// Somebody took it off the shop a moment after the save.
			products.list.mockResolvedValueOnce(shelf(product({ status: 'disabled' })));
			await service.syncSearch(product());
			expect(search.indexProducts).toHaveBeenCalledTimes(1);
			expect(search.removeProduct).toHaveBeenCalledWith('prd_1');
		});

		it('removes products not on the shop, and one that is gone', async () => {
			const outbox = queue();
			const { service, search, products } = build({ outbox });
			products.list.mockResolvedValueOnce(shelf(product({ id: 'prd_2', status: 'draft' })));
			await service.searchNow(['prd_2']);
			expect(search.removeProduct).toHaveBeenCalledWith('prd_2');
			await service.syncSearch(product({ id: 'prd_gone' }));
			expect(search.removeProduct).toHaveBeenLastCalledWith('prd_gone');
			outbox.request.mockClear();
			await service.searchNow([]);
			expect(outbox.request).not.toHaveBeenCalled();
		});

		it('reads and sends the first few hundred of a large ask, and leaves the rest to the worker', async () => {
			const outbox = queue();
			const { service, search, products } = build({ outbox });
			const ids = Array.from({ length: 30_000 }, (_, at) => `prd_${at}`);
			products.list.mockClear();
			products.list.mockResolvedValueOnce(shelf(product({ id: 'prd_0' })));
			await service.searchNow(ids);
			expect(products.list.mock.calls).toEqual([
				[{ audience: 'admin', ids: ids.slice(0, 200), page: 1, pageSize: 200 }],
			]);
			expect(outbox.request.mock.calls).toEqual([[ids.slice(0, 200), expect.any(Date)]]);
			expect(search.indexProducts).toHaveBeenCalledTimes(1);
		});

		it('leaves a change waiting when search is down, and never fails the save', async () => {
			const outbox = queue();
			const { service, search } = build({ outbox });
			search.indexProducts.mockRejectedValue(new Error('search down'));
			await expect(service.updateMerchandising('red-saree', form())).resolves.toMatchObject({ id: 'prd_1' });
			expect(outbox.markFailed).toHaveBeenCalledWith(expect.any(Array), 'search down', expect.any(Date));
		});

		it('still saves when even the queue is unreachable', async () => {
			const outbox = queue();
			outbox.request.mockRejectedValueOnce(new Error('mongo blip'));
			const { service } = build({ outbox });
			await expect(service.updateMerchandising('red-saree', form())).resolves.toMatchObject({ id: 'prd_1' });
		});

		it('does nothing without a search index', async () => {
			const outbox = queue();
			const { service } = build({ outbox });
			(service as unknown as { search: null }).search = null;
			await service.syncSearch(product({ status: 'live' }));
			expect(outbox.request).not.toHaveBeenCalled();
		});
	});

	it('saves even when the search index is down', async () => {
		const { service, search } = build();
		search.indexProducts.mockRejectedValue(new Error('search down'));
		await expect(service.updateMerchandising('red-saree', form())).resolves.toMatchObject({ id: 'prd_1' });
	});

	it('saves with no search wired in', async () => {
		await expect(build({ bare: true }).service.updateMerchandising('red-saree', form())).resolves.toMatchObject({
			id: 'prd_1',
		});
		await expect(
			build({ bare: true }).service.updateMerchandising('red-saree', form({ status: 'disabled' })),
		).resolves.toMatchObject({ id: 'prd_1' });
	});

	it('replaces manual relations, keeps automatic ones, and skips itself', async () => {
		const { service, relations } = build({
			relations: [
				{ id: 'keep', source: 'insight_set' },
				{ id: 'drop', source: 'manual' },
			],
		});
		await service.updateMerchandising('red-saree', form({ relatedProductIds: ['prd_2', 'prd_1', ''] }));
		expect(relations.deleteById).toHaveBeenCalledTimes(1);
		expect(relations.deleteById).toHaveBeenCalledWith('drop');
		expect(relations.save).toHaveBeenCalledTimes(1);
		expect((relations.save.mock.calls[0] as unknown as [{ targetId: string }])[0].targetId).toBe('prd_2');
	});
});

describe('stock alerts', () => {
	it('needs a signed-in customer and a real variant', async () => {
		await expect(build().service.requestStockAlert('red-saree', 'V1', null)).rejects.toThrow('Sign in');
		await expect(build().service.requestStockAlert('red-saree', 'NOPE', 'c1')).rejects.toMatchObject({
			response: { issues: [{ code: 'variant_not_found' }] },
		});
	});

	it('saves the request, and still answers with no store', async () => {
		const { service, stockAlerts } = build();
		expect(await service.requestStockAlert('red-saree', 'V1', 'c1')).toEqual({ ok: true });
		expect(stockAlerts.save).toHaveBeenCalledWith(
			expect.objectContaining({ customerId: 'c1', variantId: 'var_1' }),
		);
		expect(await build({ bare: true }).service.requestStockAlert('red-saree', 'V1', 'c1')).toEqual({ ok: true });
	});
});

describe('add-on templates', () => {
	it('lists, saves and removes with an audit row', async () => {
		const { service, audit, addons } = build();
		expect(await service.listAddonTemplates()).toEqual(['template']);
		await service.saveAddonTemplate(
			{ code: 'fall', label: { en: 'Fall' }, priceINR: 1, fields: [], sizeGuide: [], expectedUpdatedAt: null },
			'a1',
		);
		expect(addons.save).toHaveBeenCalledExactlyOnceWith({
			...{ code: 'fall', label: { en: 'Fall' }, priceINR: 1 },
			...{ fields: [], sizeGuide: [] },
		});
		await service.removeAddonTemplate('fall');
		expect(addons.remove).toHaveBeenCalledWith('fall');
		expect(actions(audit)).toEqual(['catalog.addon-template.save', 'catalog.addon-template.remove']);
	});

	it('refuses one made from an older copy, and a new one under a code that is taken', async () => {
		const { service, addons } = build();
		const row = { code: 'fall', label: { en: 'Fall' }, priceINR: 1, fields: [], sizeGuide: [] };
		const saved = '2027-01-01T04:30:00.000Z';
		addons.findByCode.mockResolvedValue({ ...row, updatedAt: saved });
		for (const expectedUpdatedAt of ['2026-12-31T00:00:00.000Z', null])
			await expect(service.saveAddonTemplate({ ...row, expectedUpdatedAt })).rejects.toMatchObject({
				response: { issues: [{ code: 'stale_revision', path: 'expectedUpdatedAt' }] },
			});
		expect(addons.save).not.toHaveBeenCalled();
		await service.saveAddonTemplate({ ...row, priceINR: 2, expectedUpdatedAt: saved });
		expect(addons.save).toHaveBeenCalledExactlyOnceWith({ ...row, priceINR: 2 });
	});

	it('keeps a template that products still use, and says how many (B-18)', async () => {
		const { service, audit, addons, products } = build();
		products.usingAddonTemplate.mockResolvedValue({ count: 5, skus: ['A', 'B', 'C', 'D'] });
		await expect(service.removeAddonTemplate('blouse')).rejects.toMatchObject({
			response: {
				issues: [{ code: 'addon_template_in_use', path: 'code', params: { count: 5, sku: 'A, B, C' } }],
			},
		});
		expect(addons.remove).not.toHaveBeenCalled();
		expect(actions(audit)).toEqual([]);
	});

	it('answers nothing, or refuses, with no store', async () => {
		const { service } = build({ bare: true });
		expect(await service.listAddonTemplates()).toEqual([]);
		await expect(
			service.saveAddonTemplate({
				...{ code: 'x', label: { en: 'X' }, priceINR: 1 },
				...{ fields: [], sizeGuide: [], expectedUpdatedAt: null },
			}),
		).rejects.toBeInstanceOf(NotFoundException);
		await expect(service.removeAddonTemplate('x')).rejects.toBeInstanceOf(NotFoundException);
	});
});

describe('catalogue controllers', () => {
	const signedIn = { userId: 'u1', permissions: ['product.edit', 'product.price'] } as never;

	it('hands admin product work to the service', async () => {
		const catalog = {
			adminList: vi.fn(async () => 'list'),
			replacementTargets: vi.fn(async () => 'targets'),
			adminDetail: vi.fn(async () => 'detail'),
			discontinue: vi.fn(async () => 'gone'),
			updateMerchandising: vi.fn(async () => 'saved'),
		};
		const controller = new AdminProductsController(catalog as never, {} as never, {} as never, {} as never);
		expect(await controller.list({ page: 1 } as never)).toBe('list');
		expect(await controller.replacementTargets()).toBe('targets');
		expect(await controller.detail('p')).toBe('detail');
		await controller.discontinue('p', { replacementPath: '/x' } as never, signedIn);
		expect(catalog.discontinue).toHaveBeenLastCalledWith('p', '/x', 'u1');
		await controller.discontinue('p', {} as never, undefined);
		expect(catalog.discontinue).toHaveBeenLastCalledWith('p', null, null);
		await controller.update('p', { sku: 's' } as never, signedIn);
		await controller.update('p', { sku: 's' } as never, undefined);
		// The rights a save is checked against field by field travel with it.
		expect(catalog.updateMerchandising).toHaveBeenNthCalledWith(1, 'p', { sku: 's' }, 'u1', {
			price: true,
			publish: false,
		});
		expect(catalog.updateMerchandising).toHaveBeenNthCalledWith(2, 'p', { sku: 's' }, null, {
			price: false,
			publish: false,
		});
	});

	it('adds a product with a price only for someone who may change prices', async () => {
		const builder = { create: vi.fn(async () => 'made') };
		const controller = new AdminProductsController({} as never, builder as never, {} as never, {} as never);
		const priced = { sku: 's', basePriceINR: 900 } as never;
		expect(await controller.create(priced, signedIn)).toBe('made');
		expect(builder.create).toHaveBeenLastCalledWith(priced, 'u1');
		const editor = { userId: 'u2', permissions: ['product.create'] } as never;
		const refused = (() => {
			try {
				return controller.create(priced, editor);
			} catch (error) {
				return (error as { getStatus(): number; getResponse(): unknown }).getResponse();
			}
		})();
		expect(refused).toMatchObject({
			issues: [
				{ code: 'product_price_not_allowed', path: 'basePriceINR', params: { permission: 'product.price' } },
			],
		});
		// Without a price it starts at nothing, and anyone who may add products adds it.
		const free = { sku: 's', basePriceINR: 0 } as never;
		await controller.create(free, editor);
		await controller.create(free, undefined);
		expect(builder.create).toHaveBeenLastCalledWith(free, null);
		expect(builder.create).toHaveBeenCalledTimes(3);
	});

	it('hands add-on and redirect work to the service', async () => {
		const catalog = {
			listAddonTemplates: vi.fn(async () => 'templates'),
			saveAddonTemplate: vi.fn(async () => 'saved'),
			removeAddonTemplate: vi.fn(async () => undefined),
			listRedirects: vi.fn(async () => 'redirects'),
			saveRedirect: vi.fn(async () => 'saved'),
			removeRedirect: vi.fn(async () => undefined),
		};
		const addons = new AdminAddonTemplatesController(catalog as never);
		expect(await addons.list()).toBe('templates');
		await addons.save({ code: 'x' } as never, signedIn);
		await addons.save({ code: 'x' } as never, undefined);
		expect(catalog.saveAddonTemplate).toHaveBeenLastCalledWith({ code: 'x' }, null);
		await addons.remove('x', signedIn);
		await addons.remove('x', undefined);
		expect(catalog.removeAddonTemplate).toHaveBeenNthCalledWith(1, 'x', 'u1');
		expect(catalog.removeAddonTemplate).toHaveBeenNthCalledWith(2, 'x', null);
		const redirects = new AdminRedirectsController(catalog as never);
		expect(await redirects.list()).toBe('redirects');
		await redirects.save({ sourcePath: '/a' } as never, signedIn);
		await redirects.save({ sourcePath: '/a' } as never, undefined);
		expect(catalog.saveRedirect).toHaveBeenLastCalledWith({ sourcePath: '/a' }, null);
		await redirects.remove('/a', signedIn);
		await redirects.remove('/a', undefined);
		expect(catalog.removeRedirect).toHaveBeenNthCalledWith(1, '/a', 'u1');
		expect(catalog.removeRedirect).toHaveBeenNthCalledWith(2, '/a', null);
	});

	it('serves categories', async () => {
		const catalog = { getCategoryTree: vi.fn(async () => 'tree'), getCategory: vi.fn(async () => 'one') };
		const publicCatalog = { menu: vi.fn(async () => []) };
		const controller = new CategoriesController(catalog as never, publicCatalog as never);
		expect(await controller.menu()).toEqual([]);
		expect(await controller.tree()).toBe('tree');
		expect(await controller.get('silk')).toBe('one');
	});

	it('serves public product reads', async () => {
		const catalog = {
			listProducts: vi.fn(async () => ({
				items: [{ id: 'p', tags: ['ptag_1'] }],
				total: 1,
				page: 2,
				pageSize: 10,
			})),
			getProduct: vi.fn(async () => ({ id: 'p', slug: 'red', tags: ['ptag_1', 'ptag_2'] })),
			listRedirects: vi.fn(async () => [
				{ sourcePath: '/saved', statusCode: 301, targetPath: '/x', id: 'hidden' },
			]),
		};
		const publicCatalog = {
			retiredCollectionRows: vi.fn(async () => [
				{ sourcePath: '/saved', statusCode: 410 },
				{ sourcePath: '/auto', statusCode: 410 },
			]),
			relationCards: vi.fn(async () => 'relations'),
			gallery: vi.fn(async () => 'gallery'),
			page: vi.fn(async () => 'page'),
		};
		const insights = { trendingFor: vi.fn(async () => ({ kind: 'popular', items: [] })) };
		const legacy = new LegacyAddressesService(catalog as never, publicCatalog as never);
		const controller = new ProductsController(catalog as never, publicCatalog as never, insights as never, legacy);
		expect(await controller.trending('red', { limit: 4 })).toEqual({ kind: 'popular', items: [] });
		expect(insights.trendingFor).toHaveBeenCalledWith('red', 4);
		// Tags are for staff only (owner, 2026-12-25): no public answer carries them, and none is asked for by one.
		expect(await controller.list('2', '10', 'c', 's')).toEqual({
			items: [{ id: 'p' }],
			total: 1,
			page: 2,
			pageSize: 10,
		});
		expect(catalog.listProducts).toHaveBeenLastCalledWith({
			audience: 'public',
			page: 2,
			pageSize: 10,
			categoryId: 'c',
			search: 's',
		});
		await controller.list();
		expect(catalog.listProducts).toHaveBeenLastCalledWith(
			expect.objectContaining({ page: undefined, pageSize: undefined }),
		);
		expect(await controller.legacyRedirects()).toEqual([
			{ sourcePath: '/saved', statusCode: 301, targetPath: '/x' },
			{ sourcePath: '/auto', statusCode: 410 },
		]);
		expect(await controller.relations('p')).toBe('relations');
		expect(await controller.gallery('p')).toBe('gallery');
		expect(await controller.view('p', 'V1')).toBe('page');
		expect(publicCatalog.page).toHaveBeenCalledWith('p', 'V1');
		expect(await controller.get('p')).toEqual({ id: 'p', slug: 'red' });
	});

	it('serves storefront reads', async () => {
		const catalog = {
			home: vi.fn(async () => 'home'),
			placement: vi.fn(async () => 'placement'),
			cardsForSlugs: vi.fn(async () => 'cards'),
			seoRoute: vi.fn(async () => 'route'),
			livePaths: vi.fn(async () => 'paths'),
			slugForCode: vi.fn(async (code: string) => (code === 'KATA-1001' ? 'red-saree' : null)),
		};
		const recent = { list: vi.fn(async () => 'recent') };
		const addresses = { part: vi.fn(async (part: number) => ({ paths: ['/en/'], parts: part })) };
		const share = { get: vi.fn(async () => 'share settings') };
		const controller = new StorefrontCatalogController(
			catalog as never,
			recent as never,
			addresses as never,
			share as never,
			new LegacyAddressesService({} as never, catalog as never),
		);
		expect(await controller.home()).toBe('home');
		expect(await controller.placement({ path: 'x' } as never)).toBe('placement');
		await controller.cards({ slug: 'a' } as never);
		expect(catalog.cardsForSlugs).toHaveBeenLastCalledWith(['a']);
		await controller.cards({ slug: ['a', 'b'] } as never);
		expect(catalog.cardsForSlugs).toHaveBeenLastCalledWith(['a', 'b']);
		await controller.cards({} as never);
		expect(catalog.cardsForSlugs).toHaveBeenLastCalledWith([]);
		expect(await controller.recent()).toBe('recent');
		expect(await controller.seoRoute({ path: '/x', locale: 'en' } as never)).toEqual({ route: 'route' });
		expect(await controller.sitemap({ part: 2 })).toEqual({ paths: ['/en/'], parts: 2 });
		expect(await controller.livePaths()).toBe('paths');
		expect(await controller.byCode('KATA-1001')).toEqual({ slug: 'red-saree' });
		expect(await controller.shareSettings()).toBe('share settings');
		await expect(controller.byCode('NOPE')).rejects.toThrow('Not Found');
	});

	it('rate limits a stock alert by person', async () => {
		const catalog = { requestStockAlert: vi.fn(async () => ({ ok: true })) };
		const limits = { enforce: vi.fn(async () => {}) };
		const controller = new StockAlertsController(catalog as never, limits as never);
		const request = { ip: '1.2.3.4' } as never;
		await controller.stockAlert('p', { variantSku: 'V1' } as never, signedIn, request);
		expect(limits.enforce).toHaveBeenLastCalledWith('stock_alert', { identifier: 'u1', ip: '1.2.3.4' });
		expect(catalog.requestStockAlert).toHaveBeenLastCalledWith('p', 'V1', 'u1');
		await controller.stockAlert('p', { variantSku: 'V1' } as never, undefined, request);
		expect(limits.enforce).toHaveBeenLastCalledWith('stock_alert', { identifier: '', ip: '1.2.3.4' });
		expect(catalog.requestStockAlert).toHaveBeenLastCalledWith('p', 'V1', null);
	});
});

describe('Trending in every API copy', () => {
	it('starts afresh in the other copy when a product leaves or joins the shop, and not on other saves', async () => {
		const a = clusterHarness('copy-a');
		const b = clusterHarness('copy-b', Date.now, a.shared);
		a.signals.start();
		b.signals.start();
		try {
			const listProductClicks = vi.fn(async () => []);
			const there = new SearchInsightsService(
				{ listProductClicks } as never,
				{} as never,
				{ cardsForIds: async () => [], home: async () => ({ bestsellers: [] }) } as never,
				b.signals,
			);
			await there.trending(6);
			await there.trending(6);
			expect(listProductClicks).toHaveBeenCalledTimes(1);
			// A save that keeps the product on the shop leaves every copy's lists alone.
			const kept = build();
			Object.assign(kept.service, { signals: a.signals });
			await kept.service.updateMerchandising('red-saree', form());
			expect(a.records.versionsOf.get(TRENDING_TOPIC)).toBeUndefined();
			// Switching it off, discontinuing it or taking it off the shop raises the change record copy B follows.
			await kept.service.updateMerchandising('red-saree', form({ status: 'disabled' }));
			expect(a.records.versionsOf.get(TRENDING_TOPIC)).toBe(1);
			await vi.waitFor(async () => {
				await there.trending(6);
				expect(listProductClicks).toHaveBeenCalledTimes(2);
			});
			const gone = build();
			Object.assign(gone.service, { signals: a.signals });
			await gone.service.discontinue('red-saree', null, 'a1');
			expect(a.records.versionsOf.get(TRENDING_TOPIC)).toBe(2);
			const off = build();
			Object.assign(off.service, { signals: a.signals });
			await off.service.takeOff(product(), 'a1');
			expect(a.records.versionsOf.get(TRENDING_TOPIC)).toBe(3);
		} finally {
			await Promise.all([a.signals.stop(), b.signals.stop()]);
		}
	});
});
