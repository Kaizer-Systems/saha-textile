import { describe, expect, it, vi } from 'vitest';

import { TaxonomyService } from '../src/catalog/taxonomy.service';

/**
 * Copy check 8 (brief "Refunds, fees and draft entries" §5, owner C1, 19 Dec 2026): a product's shop search entry holds
 * the names of its categories. Renaming a category (any language) queues those products' search refresh in the same
 * transaction as the save, as a product save does, and sends it at once after the save.
 */

const category = (over: Record<string, unknown> = {}) => ({
	id: 'cat_1',
	name: { en: 'Sarees', bn: 'শাড়ি' },
	slug: 'sarees',
	parentId: null,
	path: ['cat_1'],
	ancestors: [],
	depth: 0,
	isBannerCollection: false,
	displayOrder: 0,
	description: {},
	...over,
});
const body = (over: Record<string, unknown> = {}) =>
	({
		name: { en: 'Sarees', bn: 'শাড়ি' },
		description: {},
		seoTitle: {},
		seoDescription: {},
		slug: 'sarees',
		parentId: null,
		alsoUnder: [],
		displayOrder: 0,
		...over,
	}) as never;
const placement = {
	id: 'plc_1',
	categoryId: 'cat_1',
	parentCategoryId: null,
	pathCategoryIds: ['cat_1'],
	pathSlugs: ['sarees'],
	pathLabel: 'Sarees',
	depth: 0,
	isCanonical: true,
	displayOrder: 0,
	status: 'live',
};

function build(options: { products?: number; outbox?: boolean } = {}) {
	const steps: string[] = [];
	const all = Array.from({ length: options.products ?? 3 }, (_, index) => ({ id: `prd_${index + 1}` }));
	const catalog = {
		inTransaction: vi.fn(async (write: () => Promise<void>) => {
			steps.push('begin');
			await write();
			steps.push('commit');
		}),
		record: vi.fn(async () => undefined),
		upsertRedirect: vi.fn(async () => undefined),
		syncSearchMany: vi.fn(async (products: readonly unknown[]) => {
			steps.push(`send ${products.length}`);
			return products.length;
		}),
	};
	const rows = [category()];
	const products = {
		list: vi.fn(async (query: { page: number; pageSize: number }) => ({
			items: all.slice((query.page - 1) * query.pageSize, query.page * query.pageSize),
			total: all.length,
		})),
		save: vi.fn(),
		listByMainCategory: vi.fn(async () => []),
	};
	const outbox = {
		request: vi.fn(async (ids: readonly string[]) => {
			steps.push(`queue ${ids.length}`);
		}),
	};
	const service = new TaxonomyService(
		catalog as never,
		{
			findById: async (id: string) => rows.find((row) => row.id === id) ?? null,
			findBySlug: async (slug: string) => rows.find((row) => row.slug === slug) ?? null,
			save: async (row: unknown) => {
				steps.push('save');
				return row;
			},
		} as never,
		{
			findCanonical: async () => placement,
			listForCategory: async () => [placement],
			listSubtree: async () => [placement],
			findById: async () => placement,
			save: async (row: unknown) => row,
			moveSubtree: async () => [],
			deleteById: async () => undefined,
		} as never,
		{} as never,
		products as never,
		{} as never,
		null,
		options.outbox === false ? null : (outbox as never),
	);
	return { service, steps, catalog, products, outbox, rows };
}

describe('renaming a category refreshes its products’ search entries (copy check 8)', () => {
	it('queues every product in it with the save, then sends them at once', async () => {
		const h = build({ products: 3 });
		await h.service.saveCategory('cat_1', body({ name: { en: 'Saris', bn: 'শাড়ি' } }), 'adm_1');
		expect(h.steps).toEqual(['begin', 'save', 'queue 3', 'commit', 'send 3']);
		expect(h.outbox.request).toHaveBeenCalledWith(['prd_1', 'prd_2', 'prd_3'], expect.any(Date));
		expect(h.products.list).toHaveBeenCalledWith({
			audience: 'admin',
			categoryId: 'cat_1',
			page: 1,
			pageSize: 200,
		});
	});

	it('reads a large category page by page', async () => {
		const h = build({ products: 450 });
		await h.service.saveCategory('cat_1', body({ name: { en: 'Sarees', bn: 'শাড়ী' } }), null);
		expect(h.products.list).toHaveBeenCalledTimes(3);
		expect(h.steps).toEqual(['begin', 'save', 'queue 450', 'commit', 'send 450']);
	});

	it('counts a name in a new language as a rename too', async () => {
		const h = build({ products: 1 });
		h.rows[0] = category({ name: { en: 'Sarees' } });
		await h.service.saveCategory('cat_1', body(), null);
		expect(h.steps).toEqual(['begin', 'save', 'queue 1', 'commit', 'send 1']);
	});

	it('sends at once even without the change queue', async () => {
		const h = build({ products: 2, outbox: false });
		await h.service.saveCategory('cat_1', body({ name: { en: 'Saris', bn: 'শাড়ি' } }), null);
		expect(h.steps).toEqual(['begin', 'save', 'commit', 'send 2']);
	});

	it('refreshes nothing when the names stay, a new category is made, or no product is in it', async () => {
		const same = build();
		await same.service.saveCategory('cat_1', body({ slug: 'sarees', displayOrder: 4 }), null);
		const fresh = build();
		await fresh.service.saveCategory(null, body({ name: { en: 'Lehengas' }, slug: 'lehengas' }), null);
		const empty = build({ products: 0 });
		await empty.service.saveCategory('cat_1', body({ name: { en: 'Saris', bn: 'শাড়ি' } }), null);
		for (const h of [same, fresh, empty]) {
			expect(h.outbox.request).not.toHaveBeenCalled();
			expect(h.catalog.syncSearchMany).not.toHaveBeenCalled();
		}
		expect(fresh.products.list).not.toHaveBeenCalled();
	});
});
