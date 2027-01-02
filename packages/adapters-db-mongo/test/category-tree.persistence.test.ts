import type { CategoryPlace } from '@saha-textile/core-domain';
import { beforeAll, describe, expect, it } from 'vitest';

import {
	AnalyticsDailyAggregateModel,
	CategoryModel,
	CategoryPlacementModel,
	InsightOrderChangeModel,
	OrderModel,
	ProductModel,
} from '../src/models/index';
import { MongoCategoryPlacementRepository } from '../src/repositories/catalog-structure.repository';
import { MongoCategoryRepository } from '../src/repositories/category.repository';
import { MongoInsightsRepository } from '../src/repositories/insights.repository';
import { MongoProductRepository } from '../src/repositories/product.repository';
import { MongoTransactionManager } from '../src/transaction-manager';

import { hasMongoEnv } from './mongo-test-env';
import { allStored, type Doc, meanwhile, ownDatabase, put, stored } from './own-database';
import { orderLineRow, orderRow } from './row-fixtures';

/** Where a category stands, written and read inside the step that moves it, on the real replica set. */
const row = (id: string, above: string[], over: Doc = {}): Doc => ({
	_id: id,
	name: { en: id },
	slug: id,
	parentId: above.at(-1) ?? null,
	ancestors: above,
	path: [...above, id],
	depth: above.length,
	displayOrder: 0,
	...over,
});
const place = (id: string, above: string[]): CategoryPlace => ({
	id,
	ancestors: above,
	path: [...above, id],
	depth: above.length,
});
const spot = (id: string, path: string[], isCanonical = true): Doc => ({
	_id: id,
	categoryId: path.at(-1),
	parentCategoryId: path.at(-2) ?? null,
	pathCategoryIds: path,
	pathSlugs: path,
	pathKey: path.join('/'),
	pathLabel: path.join(' / '),
	depth: path.length - 1,
	isCanonical,
	displayOrder: 0,
	status: 'live',
});
const sold = (id: string, categoryId: string, grain = 'sales', orderId = `order_${id}`): Doc => ({
	_id: `${grain}_${id}`,
	grain,
	date: '2026-12-01',
	dims: { orderId, categoryId },
	metrics: {},
});

describe.runIf(hasMongoEnv())('the category tree inside a step', () => {
	ownDatabase('category_tree');
	const categories = new MongoCategoryRepository();
	const tx = new MongoTransactionManager();
	const lineOf = async (id: string) => (await stored(CategoryModel as never, id))!['ancestors'];
	const listed = async () =>
		(await allStored(InsightOrderChangeModel as never)).map((change) => change['orderId']).sort();

	// Written inside transactions below: the collections are there before the first one.
	beforeAll(async () => {
		await InsightOrderChangeModel.createCollection();
		await CategoryModel.createCollection();
	});

	it('is read inside the step only when the step is named', async () => {
		await put(CategoryModel as never, row('a', []), row('b', ['a']));
		await tx.withTransaction(async (context) => {
			await categories.savePlaces([place('b', [])], context);
			const seen = async (tree: Promise<Array<{ id: string; ancestors: string[] }>>) =>
				(await tree).find((one) => one.id === 'b')?.ancestors;
			expect(await seen(categories.tree(context))).toEqual([]);
			expect(await seen(categories.tree())).toEqual(['a']);
		});
		expect((await categories.tree({} as never)).map((one) => one.id).sort()).toEqual(['a', 'b']);
	});

	it('reads the products and the places in the menu under a category as its step has left them', async () => {
		await put(ProductModel as never, { _id: 'p', sku: 'p', slug: 'p', status: 'draft', categoryIds: ['b'] });
		await put(CategoryPlacementModel as never, spot('second', ['a', 'b'], false));
		const [products, placements] = [new MongoProductRepository(), new MongoCategoryPlacementRepository()];
		await tx.withTransaction(async (context) => {
			expect([await products.anyInCategory('b', context), await products.anyInCategory('a', context)]).toEqual([
				true,
				false,
			]);
			expect((await placements.listChildren('a', 'admin')).map((place) => place.id)).toEqual(['second']);
			await products.deleteById('p');
			await placements.deleteById('second', context);
			expect(await products.anyInCategory('b', context)).toBe(false);
			expect(await placements.listChildren('a', 'admin')).toEqual([]);
		});
		// Of any status: one ended for good is still filed there.
		await put(ProductModel as never, { _id: 'q', sku: 'q', slug: 'q', status: 'discontinued', categoryIds: ['a'] });
		expect(await products.anyInCategory('a')).toBe(true);
	});

	it('writes only where they stand, and lists each order that sold from them once', async () => {
		await put(CategoryModel as never, row('a', []), row('b', ['a'], { hsnCode: '5007' }), row('c', ['a']));
		await put(
			AnalyticsDailyAggregateModel as never,
			sold('1', 'b'),
			sold('2', 'b', 'sales', 'order_1'),
			sold('3', 'c'),
			sold('4', 'b', 'returns'),
		);
		await categories.savePlaces([], undefined);
		expect(await listed()).toEqual([]);
		await expect(
			tx.withTransaction(async (context) => {
				await categories.savePlaces([place('b', [])], context);
				throw new Error('refused later in the same step');
			}),
		).rejects.toThrow('refused later');
		expect([await lineOf('b'), await listed()]).toEqual([['a'], []]);
		const before = (await stored(CategoryModel as never, 'b'))!;
		await categories.savePlaces([place('b', [])]);
		const { updatedAt: _at, ...after } = (await stored(CategoryModel as never, 'b'))!;
		expect(after).toEqual({ ...before, ancestors: [], path: ['b'], depth: 0 });
		expect(await listed()).toEqual(['order_1']);
	});

	it('is saved with the time of that save, never with the one it was read with', async () => {
		await put(CategoryModel as never, row('a', []));
		const read = (await categories.findById('a'))!;
		const saved = await categories.save({ ...read, slug: 'a-2', updatedAt: '2020-01-01T00:00:00.000Z' });
		expect(saved).toMatchObject({ id: 'a', slug: 'a-2' });
		const now = (await categories.findById('a'))!;
		expect(now.updatedAt).toBe(saved.updatedAt);
		expect(Date.now() - Date.parse(now.updatedAt!)).toBeLessThan(60_000);
	});

	it('holds a category without changing it: a step that moves it meanwhile runs again after the holder', async () => {
		await put(CategoryModel as never, row('a', []), row('b', []));
		let runs = 0;
		await tx.withTransaction(async (context) => {
			runs += 1;
			await categories.tree(context);
			// Another step moves "a" after this one read the tree: this one can't hold it as it was.
			if (runs === 1)
				await new Promise<void>((done, failed) => {
					CategoryModel.collection
						.updateOne({ _id: 'a' as never }, { $set: { ancestors: ['b'] } })
						.then(() => done(), failed);
				});
			// Those still there, each once, in the order asked for.
			expect(await categories.hold(['gone', 'a', 'a'], context)).toEqual(['a']);
			expect(await categories.hold([], context)).toEqual([]);
		});
		expect(runs).toBe(2);
		expect(await stored(CategoryModel as never, 'a')).toEqual({ ...row('a', []), ancestors: ['b'], claims: 1 });
	});

	it('moves what stands under the main place, never a second place or what stands under that', async () => {
		const placements = new MongoCategoryPlacementRepository();
		await put(
			CategoryPlacementModel as never,
			spot('a', ['a']),
			spot('b', ['b']),
			spot('c', ['c']),
			spot('main', ['a', 'x']),
			spot('main_child', ['a', 'x', 'y']),
			spot('second', ['b', 'x'], false),
			spot('second_child', ['b', 'x', 'y'], false),
		);
		const moved = await tx.withTransaction((context) =>
			placements.moveSubtree({ placementId: 'main', newParentCategoryId: 'c' }, context),
		);
		expect(moved.map((one) => one.id).sort()).toEqual(['main', 'main_child']);
		expect((await allStored(CategoryPlacementModel as never)).map((one) => [one['_id'], one['pathKey']])).toEqual([
			['a', 'a'],
			['b', 'b'],
			['c', 'c'],
			['main', 'c/x'],
			['main_child', 'c/x/y'],
			['second', 'b/x'],
			['second_child', 'b/x/y'],
		]);
	});

	it('makes the Insights rows again where the category stands now, also when it moves as a refresh begins', async () => {
		await put(CategoryModel as never, row('old', []), row('new', []), row('silk', ['old']));
		await put(
			OrderModel as never,
			orderRow('o1', {
				status: 'delivered',
				createdAt: new Date('2026-03-10T06:00:00.000Z'),
				updatedAt: new Date('2026-03-10T06:00:00.000Z'),
				lines: [orderLineRow('l1', { categoryIds: ['silk'], mainCategoryId: 'silk' })],
			}),
		);
		const insights = new MongoInsightsRepository();
		const settings = { ...(await insights.settings()), kindLevel: 1 };
		const refresh = (mode: 'changed' | 'all') =>
			insights.refresh({ mode, settings, now: new Date('2026-12-27T06:00:00.000Z') });
		const kind = async () => {
			const [sale] = await allStored(AnalyticsDailyAggregateModel as never, { grain: 'sales' });
			const dims = sale!['dims'] as Doc;
			return [dims['kindId'], dims['categoryPath']];
		};
		await refresh('all');
		expect(await kind()).toEqual(['old', ['old', 'silk']]);
		meanwhile(InsightOrderChangeModel, 'find', {
			before: () => categories.savePlaces([place('silk', ['new'])]),
		});
		await refresh('changed');
		expect(await kind()).toEqual(['new', ['new', 'silk']]);
		expect(await listed()).toEqual([]);
	});
});
