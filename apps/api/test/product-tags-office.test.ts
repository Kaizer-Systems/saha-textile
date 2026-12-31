import { ConflictException, NotFoundException, RequestMethod } from '@nestjs/common';
import { type AuditLog, Product, type ProductTag, type ProductTagUse, ProductTagWrite } from '@saha-textile/contracts';
import { describe, expect, it, vi } from 'vitest';

import { PERMISSIONS_KEY } from '../src/auth/session.guard';
import { AdminProductTagsController } from '../src/catalog/admin-product-tags.controller';
import { ProductTagsService } from '../src/catalog/product-tags.service';

/**
 * Staff's tags on products (owner, 2026-12-25), one copy at a time: what the Tags page reads, what each change records,
 * and what a change of tags for many products answers. Two copies at once are in `product-tags-replica-set.test.ts`.
 */

const puja: ProductTag = { id: 'ptag_puja', name: 'Puja 2027', description: 'For October', revision: 3 };
const slow: ProductTag = { id: 'ptag_slow', name: 'Slow movers', description: '', revision: 0 };
const saree = (id: string, tags: string[], over: Record<string, unknown> = {}) =>
	Product.parse({
		id,
		type: 'simple',
		sku: id.toUpperCase(),
		slug: id,
		title: { en: `Saree ${id}` },
		basePriceINR: 1000,
		status: 'live',
		tags,
		...over,
	});

function office(options: { uses?: Record<string, ProductTagUse[]>; products?: Product[] } = {}) {
	const stored = new Map([puja, slow].map((tag) => [tag.id, tag]));
	const shelf = new Map((options.products ?? []).map((product) => [product.id, product]));
	const usesOf = (ids: readonly string[]) =>
		new Map(ids.flatMap((id) => (options.uses?.[id] ? [[id, options.uses[id]] as const] : [])));
	const tags = {
		list: vi.fn(async () => ({ items: [...stored.values()], total: stored.size, page: 1, pageSize: 20 })),
		options: vi.fn(async () => [...stored.values()].map(({ id, name }) => ({ id, name }))),
		findById: vi.fn(async (id: string) => stored.get(id) ?? null),
		productCounts: vi.fn(async () => new Map([[puja.id, 7]])),
		uses: vi.fn(async (ids: readonly string[]) => usesOf(ids)),
		save: vi.fn(async (tag: ProductTag) => {
			stored.set(tag.id, tag);
			return { saved: true, tag };
		}),
		remove: vi.fn(async (id: string) => (stored.delete(id) ? 7 : 0)),
		hold: vi.fn(async (ids: readonly string[]) => ids.filter((id) => stored.has(id))),
		changeOnProduct: vi.fn(async (id: string, change: { putOn: string[]; takeOff: string[] }) => {
			const product = shelf.get(id) as Product;
			const after = [
				...new Set([...product.tags.filter((tag) => !change.takeOff.includes(tag)), ...change.putOn]),
			];
			shelf.set(id, { ...product, tags: after });
			return after.join() !== product.tags.join();
		}),
	};
	const products = { findById: vi.fn(async (id: string) => shelf.get(id) ?? null) };
	const transactions = { withTransaction: vi.fn(async (work: () => Promise<unknown>) => work()) };
	const catalog = {
		pricesMoved: vi.fn(async (_products: Product[]) => undefined),
		askForSearch: vi.fn(async (_productIds: readonly string[]) => undefined),
	};
	const written: AuditLog[] = [];
	const audit = { append: vi.fn(async (entry: AuditLog) => void written.push(entry)) };
	const service = new ProductTagsService(
		tags as never,
		products as never,
		transactions as never,
		catalog as never,
		audit as never,
	);
	return { service, tags, products, catalog, written, shelf };
}

describe('the Tags page', () => {
	it('lists each tag with how many products have it and what uses it, and names them all for a picker', async () => {
		const uses = { [puja.id]: [{ kind: 'sale' as const, id: 'evt_1', name: 'Puja sale' }] };
		const { service } = office({ uses });
		expect(await service.list({ sort: 'name', direction: 'asc', page: 1, pageSize: 20 })).toEqual({
			items: [
				{ ...puja, products: 7, usedIn: uses[puja.id] },
				{ ...slow, products: 0, usedIn: [] },
			],
			total: 2,
			page: 1,
			pageSize: 20,
		});
		expect(await service.options()).toEqual([
			{ id: puja.id, name: 'Puja 2027' },
			{ id: slow.id, name: 'Slow movers' },
		]);
	});

	it('opens one tag for its form, and says when there is none', async () => {
		const { service } = office();
		expect(await service.detail(puja.id)).toEqual({ ...puja, products: 7, usedIn: [] });
		const none = { response: { issues: [{ code: 'product_tag_not_found', path: 'id' }] } };
		await expect(service.detail('ptag_gone')).rejects.toMatchObject(none);
		await expect(service.save('ptag_gone', ProductTagWrite.parse({ name: 'Eid' }), 'adm')).rejects.toMatchObject(
			none,
		);
		await expect(service.remove('ptag_gone', 'adm')).rejects.toBeInstanceOf(NotFoundException);
	});

	it('does not delete a tag something still uses: the refusal names the first use, and the page of a layout', async () => {
		const layout = { kind: 'page' as const, id: 'lay_1', name: 'Winter weddings', pageType: 'home' };
		const { service, tags, written } = office({
			uses: {
				[puja.id]: [layout, { ...layout, id: 'lay_2' }],
				[slow.id]: [{ kind: 'coupon', id: 'cpn_1', name: 'CLEAR10' }],
			},
		});
		const refused = async (id: string) => {
			const error = (await service.remove(id, 'adm').catch((caught: unknown) => caught)) as ConflictException;
			expect(error).toBeInstanceOf(ConflictException);
			return (error.getResponse() as { issues: unknown[] }).issues;
		};
		expect(await refused(puja.id)).toEqual([
			{
				path: 'id',
				message: 'Winter weddings uses Puja 2027',
				code: 'product_tag_in_use',
				params: {
					tag: 'Puja 2027',
					use: 'Winter weddings',
					kind: 'page',
					useId: 'lay_1',
					others: 1,
					pageType: 'home',
				},
			},
		]);
		expect(await refused(slow.id)).toMatchObject([
			{ params: { tag: 'Slow movers', use: 'CLEAR10', kind: 'coupon', useId: 'cpn_1', others: 0 } },
		]);
		expect([tags.remove.mock.calls, written]).toEqual([[], []]);
	});

	it('records who added, renamed and deleted a tag, with the old name of a rename only', async () => {
		const { service, written } = office();
		const added = await service.save(null, ProductTagWrite.parse({ name: 'Eid 2027' }), 'adm');
		await service.save(puja.id, { name: 'Durga Puja 2027', description: 'For October', revision: 3 }, 'adm');
		await service.save(slow.id, { name: 'Slow movers', description: 'Over a year', revision: 0 }, null);
		expect(await service.remove(slow.id, 'adm')).toEqual({ products: 7 });
		expect(
			written.map(({ action, entityId, actorUserId, metadata }) => [action, entityId, actorUserId, metadata]),
		).toEqual([
			['catalog.product_tag.create', added.id, 'adm', { name: 'Eid 2027' }],
			['catalog.product_tag.save', puja.id, 'adm', { name: 'Durga Puja 2027', from: 'Puja 2027' }],
			['catalog.product_tag.save', slow.id, null, { name: 'Slow movers' }],
			['catalog.product_tag.delete', slow.id, 'adm', { name: 'Slow movers', products: 7 }],
		]);
		expect(written[0]).toMatchObject({
			entityType: 'product_tag',
			audience: 'admin',
			retentionTier: 'catalog_admin',
		});
	});
});

describe('tags for many products at once', () => {
	const shelf = () => [
		saree('p1', [slow.id]),
		saree('p2', [puja.id]),
		saree('p3', [puja.id, slow.id], { title: { en: '', bn: 'শাড়ি' } }),
	];
	const ids = ['p1', 'p2', 'p3', 'gone'];

	it('says before the change what each product would get, and which tags they have now, changing nothing', async () => {
		const { service, tags, written } = office({ products: shelf() });
		const put = await service.change({ ids, putOn: [puja.id], takeOff: [], dryRun: true }, 'adm');
		expect(put.tagsOnThem).toEqual([slow.id, puja.id]);
		expect(put.rows.map(({ id, title, outcome, reason }) => [id, title, outcome, reason])).toEqual([
			['p1', 'Saree p1', 'done', null],
			['p2', 'Saree p2', 'skipped', 'tags_same'],
			// No English name: known by its SKU.
			['p3', 'P3', 'skipped', 'tags_same'],
			['gone', '', 'refused', 'not_found'],
		]);
		const off = await service.change({ ids, putOn: [], takeOff: [slow.id], dryRun: true }, 'adm');
		expect(off.rows.map((row) => row.outcome)).toEqual(['done', 'skipped', 'done', 'refused']);
		expect(tags.changeOnProduct).not.toHaveBeenCalled();
		expect(written).toEqual([]);
	});

	it('changes them, records which, and has a sale that picks by the tag price them again', async () => {
		const { service, catalog, written, products } = office({
			products: shelf(),
			uses: { [puja.id]: [{ kind: 'sale', id: 'evt_1', name: 'Puja sale' }] },
		});
		const result = await service.change({ ids, putOn: [puja.id], takeOff: [slow.id], dryRun: false }, 'adm');
		expect(result.rows.map((row) => row.outcome)).toEqual(['done', 'skipped', 'done', 'refused']);
		expect(written).toEqual([
			expect.objectContaining({
				action: 'catalog.product_tag.bulk',
				entityId: null,
				metadata: { products: ['p1', 'p3'], putOn: [puja.id], takeOff: [slow.id] },
			}),
		]);
		expect(catalog.pricesMoved).toHaveBeenCalledTimes(1);
		expect(catalog.pricesMoved.mock.calls[0]?.[0].map((product) => [product.id, product.tags])).toEqual([
			['p1', [puja.id]],
			['p3', [puja.id]],
		]);
		// One deleted between the change and the new prices has none to work out.
		products.findById.mockClear();
		products.findById.mockImplementation(async (id: string) =>
			products.findById.mock.calls.length > 2 ? null : saree(id, []),
		);
		await service.change({ ids: ['p1', 'p3'], putOn: [], takeOff: [puja.id], dryRun: false }, 'adm');
		expect(catalog.pricesMoved).toHaveBeenLastCalledWith([]);
	});

	it('leaves prices alone when only a coupon or a launch picks by the tag', async () => {
		const { service, catalog } = office({
			products: shelf(),
			uses: {
				[puja.id]: [
					{ kind: 'coupon', id: 'cpn_1', name: 'PUJA10' },
					{ kind: 'launch', id: 'evt_2', name: 'New arrivals' },
				],
			},
		});
		await service.change({ ids: ['p1'], putOn: [puja.id], takeOff: [], dryRun: false }, 'adm');
		expect(catalog.pricesMoved).not.toHaveBeenCalled();
	});

	it('changes no product when one of the tags to put on was deleted meanwhile', async () => {
		const { service, tags, written } = office({ products: shelf() });
		await expect(
			service.change({ ids, putOn: [puja.id, 'ptag_gone'], takeOff: [], dryRun: false }, 'adm'),
		).rejects.toMatchObject({
			status: 400,
			response: { issues: [{ code: 'product_tag_missing', path: 'putOn' }] },
		});
		expect(tags.changeOnProduct).not.toHaveBeenCalled();
		expect(written).toEqual([]);
	});
});

describe('the routes of the Tags page', () => {
	const route = (name: keyof AdminProductTagsController) => {
		const handler = AdminProductTagsController.prototype[name] as object;
		return [
			RequestMethod[Reflect.getMetadata('method', handler) as number],
			Reflect.getMetadata('path', handler),
			Reflect.getMetadata(PERMISSIONS_KEY, handler),
		];
	};

	it('ask for the permission of each step; the names alone open for whoever may pick one', () => {
		expect((['list', 'options', 'detail', 'create', 'update', 'remove'] as const).map(route)).toEqual([
			['GET', '/', ['tag.index']],
			['GET', 'options', [['tag.index', 'product.index', 'event.index', 'coupon.index']]],
			['GET', ':id', ['tag.index']],
			['POST', '/', ['tag.create']],
			['POST', ':id', ['tag.edit']],
			['DELETE', ':id', ['tag.destroy']],
		]);
	});

	it('hand each step on, with who did it', async () => {
		const tags = {
			list: vi.fn(async () => 'list'),
			options: vi.fn(async () => 'options'),
			detail: vi.fn(async () => 'detail'),
			save: vi.fn(async () => 'saved'),
			remove: vi.fn(async () => 'removed'),
		};
		const controller = new AdminProductTagsController(tags as never);
		const query = { sort: 'name', direction: 'asc', page: 2, pageSize: 20 } as const;
		const body = ProductTagWrite.parse({ name: 'Eid 2027' });
		const person = { userId: 'usr_1' } as never;
		expect(await controller.list(query)).toBe('list');
		expect(tags.list).toHaveBeenCalledWith(query);
		expect(await controller.options()).toBe('options');
		expect(await controller.detail(puja.id)).toBe('detail');
		expect(tags.detail).toHaveBeenCalledWith(puja.id);
		await controller.create(body, person);
		await controller.update(puja.id, body, person);
		await controller.update(puja.id, body, undefined);
		expect(tags.save.mock.calls).toEqual([
			[null, body, 'usr_1'],
			[puja.id, body, 'usr_1'],
			[puja.id, body, null],
		]);
		expect(await controller.remove(puja.id, person)).toBe('removed');
		expect(tags.remove).toHaveBeenCalledWith(puja.id, 'usr_1');
	});
});
