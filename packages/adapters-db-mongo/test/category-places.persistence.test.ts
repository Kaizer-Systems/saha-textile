import { PriceZone, ShippingException, ShippingSettings, ShopEvent } from '@saha-textile/contracts';
import { beforeAll, describe, expect, it } from 'vitest';

import { putCategoryPlacesRight } from '../src/migrations/category-places';
import {
	AnalyticsDailyAggregateModel,
	CategoryModel,
	CategoryPlacementModel,
	InsightOrderChangeModel,
	ProductModel,
	ProductVariantModel,
} from '../src/models/index';
import { SearchOutboxModel } from '../src/models/search-outbox.model';
import { MongoPriceZoneRepository } from '../src/repositories/orders-build.repository';
import { MongoShippingRuleRepository } from '../src/repositories/shipping.repository';
import { MongoShopEventRepository } from '../src/repositories/shop-event.repository';

import { hasMongoEnv } from './mongo-test-env';
import { allStored, type Doc, everything, ownDatabase, put, stored } from './own-database';

/**
 * Release step 0149: Silk went from Everyday to Festive, and Tussar and Ghicha under it kept Everyday's line.
 *
 *              delivery   wholesale zone   sale
 *   Everyday   ₹60        10% off          none
 *   Festive    ₹250       20% off          25% off
 */
const NOW = new Date('2026-12-27T06:00:00.000Z');

const category = (id: string, parentId: string | null, above: string[], over: Doc = {}): Doc => ({
	_id: id,
	name: { en: `${id[0]!.toUpperCase()}${id.slice(1)}` },
	slug: id,
	parentId,
	ancestors: above,
	path: [...above, id],
	depth: above.length,
	displayOrder: 0,
	...over,
});
const charge = (domesticINR: number): Doc => ({ shipping: { domesticINR } });
const product = (id: string, categoryIds: string[], over: Doc = {}): Doc => ({
	_id: id,
	type: 'simple',
	sku: id,
	title: { en: id },
	slug: id,
	status: 'live',
	basePriceINR: 2_000,
	categoryIds,
	tags: [],
	...over,
});
const variant = (productId: string, over: Doc = {}): Doc => ({
	_id: `var_${productId}`,
	productId,
	sku: productId,
	status: 'live',
	optionSelections: [],
	optionSelectionHash: `h_${productId}`,
	isBaseVariant: true,
	priceINR: 2_000,
	compareAtPriceINR: null,
	salePriceINR: null,
	stock: { tracked: true, quantity: 1, held: 0, lowStockThreshold: null, allowBackorder: false },
	...over,
});
const spot = (id: string, path: string[], over: Doc = {}): Doc => ({
	_id: `plc_${id}`,
	categoryId: id,
	parentCategoryId: path.at(-2) ?? null,
	pathCategoryIds: path,
	pathSlugs: path,
	pathKey: path.join('/'),
	pathLabel: path.join(' / '),
	depth: path.length - 1,
	isCanonical: true,
	displayOrder: 0,
	status: 'live',
	...over,
});

/** The branch as an older save left it; every place in the menu is right. */
async function movedBranch(): Promise<void> {
	await put(
		CategoryModel as never,
		category('everyday', null, [], charge(60)),
		category('festive', null, [], charge(250)),
		category('silk', 'festive', ['festive']),
		category('tussar', 'silk', ['everyday', 'silk']),
		category('ghicha', 'tussar', ['everyday', 'silk', 'tussar']),
	);
	await put(
		CategoryPlacementModel as never,
		spot('everyday', ['everyday']),
		spot('festive', ['festive']),
		spot('silk', ['festive', 'silk']),
		spot('tussar', ['festive', 'silk', 'tussar']),
		spot('ghicha', ['festive', 'silk', 'tussar', 'ghicha']),
	);
}

async function rules(): Promise<void> {
	const shipping = new MongoShippingRuleRepository();
	await shipping.saveSettings(
		ShippingSettings.parse({
			domestic: { kind: 'ruleSet', ruleSetId: 'rs' },
			international: { kind: 'courier', courierId: 'any', fallbackRuleSetId: null },
			defaultCharges: { domestic: 0, internationalFirst: 2_000, internationalFurther: 900 },
			abroadPolicy: 'exportOffIndianInvoice',
			revision: 1,
		}),
		0,
	);
	const rule = (id: string, scope: Doc, percent: number, more: Doc = {}): Doc => ({
		id,
		scope,
		price: { kind: 'percentOffBase', base: 'regularSelling', percent },
		...more,
	});
	const zone = (id: string, status: string, rows: Doc[]) =>
		new MongoPriceZoneRepository().save(
			PriceZone.parse({ id, code: id.toUpperCase(), name: id, status, rules: rows }),
			null,
		);
	await zone('wholesale', 'live', [
		rule('own', { tier: 'product', productIds: ['own'] }, 50),
		rule('everyday', { tier: 'category', categoryIds: ['everyday'] }, 10),
		rule('festive', { tier: 'category', categoryIds: ['festive'] }, 20, { minQuantityPerLine: 5 }),
	]);
	await zone('draft', 'draft', [rule('all', { tier: 'allProducts' }, 1)]);
	await new MongoShopEventRepository().create(
		ShopEvent.parse({
			id: 'evt',
			type: 'sale',
			name: 'Sale',
			title: { en: 'Sale', bn: 'Sale' },
			status: 'live',
			startsAt: '2026-12-20T00:00:00.000Z',
			endsAt: '2026-12-31T00:00:00.000Z',
			sale: {
				categories: [{ categoryId: 'festive', rule: { kind: 'percent', value: 25, skuPrices: {} } }],
				tags: [{ tagId: 'tag', rule: { kind: 'percent', value: 5, skuPrices: {} } }],
				products: [{ productId: 'own', rule: { kind: 'percent', value: 30, skuPrices: {} } }],
			},
		}),
	);
}

describe.runIf(hasMongoEnv())('release step 0149: categories under a moved one', () => {
	ownDatabase('category_places');
	beforeAll(async () => {
		for (const model of [CategoryModel, InsightOrderChangeModel, SearchOutboxModel]) await model.createCollection();
	});

	it('names each with its old and its new line and what its products pay otherwise, and then writes it', async () => {
		await movedBranch();
		await rules();
		await put(
			ProductModel as never,
			product('plain', ['ghicha']),
			// Everything of its own: no category above it says what it is sold or delivered for.
			product('own', ['ghicha'], { shippingCharges: { domesticINR: 99 } }),
			// A set the sale leaves out, sent free, and also filed in a category that is gone.
			product('set', ['tussar', 'gone'], { type: 'bundle', freeShipping: true }),
			product('cut', ['tussar'], { soldBy: 'metre', status: 'draft' }),
		);
		await put(
			ProductVariantModel as never,
			variant('plain'),
			variant('own', { salePriceINR: 1_800 }),
			variant('set'),
			variant('cut'),
		);
		await put(
			AnalyticsDailyAggregateModel as never,
			{ _id: 's1', grain: 'sales', date: '2026-12-01', dims: { orderId: 'o1', categoryId: 'ghicha' } },
			{ _id: 's2', grain: 'sales', date: '2026-12-01', dims: { orderId: 'o2', categoryId: 'silk' } },
		);
		const before = await everything();
		const said =
			'Tussar (tussar): was under Everyday › Silk, is under Festive › Silk; of 1 live product, 0 with another delivery charge, weight or method, 1 with another zone price, 0 with another sale price | ' +
			'Ghicha (ghicha): was under Everyday › Silk › Tussar, is under Festive › Silk › Tussar; of 2 live products, 1 with another delivery charge, weight or method, 1 with another zone price, 1 with another sale price';

		expect(await putCategoryPlacesRight({ dryRun: true, now: NOW })).toBe(
			`DRY RUN, nothing is written. 2 categories not standing where the parent says, would be put right: ${said}`,
		);
		expect(await everything()).toEqual(before);

		expect(await putCategoryPlacesRight({ now: NOW })).toBe(
			`2 categories not standing where the parent says, put right: ${said}`,
		);
		expect(await stored(CategoryModel as never, 'ghicha')).toMatchObject({
			ancestors: ['festive', 'silk', 'tussar'],
			path: ['festive', 'silk', 'tussar', 'ghicha'],
			depth: 3,
		});
		expect(await stored(CategoryModel as never, 'everyday')).toEqual(category('everyday', null, [], charge(60)));
		expect((await allStored(SearchOutboxModel as never)).map((row) => row['_id'])).toEqual([
			'cut',
			'own',
			'plain',
			'set',
		]);
		expect((await allStored(InsightOrderChangeModel as never)).map((row) => row['orderId'])).toEqual(['o1']);

		const after = await everything();
		expect(await putCategoryPlacesRight()).toBe('every category stands where its parent says');
		expect(await everything()).toEqual(after);
	});

	it('counts fabric by the metre, a delivery exception, and more products than one page holds', async () => {
		await movedBranch();
		await rules();
		await new MongoShippingRuleRepository().saveException(
			ShippingException.parse({
				id: 'exc',
				target: { kind: 'category', categoryId: 'everyday' },
				domestic: { kind: 'free' },
				international: { kind: 'siteWide' },
			}),
		);
		const many = Array.from({ length: 200 }, (_, index) => `many_${index}`);
		await put(ProductModel as never, ...[...many, 'cut'].map((id) => product(id, ['ghicha'], { soldBy: 'metre' })));
		await put(ProductVariantModel as never, variant('cut', { compareAtPriceINR: 2_500 }));
		expect(await putCategoryPlacesRight({ dryRun: true, now: NOW })).toContain(
			'of 201 live products, 201 with another delivery charge, weight or method, 1 with another zone price, 1 with another sale price',
		);
	});

	it('reads an old line that names a category deleted since', async () => {
		await movedBranch();
		await rules();
		await put(CategoryModel as never, category('patola', 'festive', ['gone']));
		await put(ProductModel as never, product('plain', ['patola']));
		await put(ProductVariantModel as never, variant('plain'));
		expect(await putCategoryPlacesRight({ dryRun: true, now: NOW })).toContain(
			'Patola (patola): was under gone, is under Festive; of 1 live product, 1 with another delivery charge, weight or method, 1 with another zone price, 1 with another sale price',
		);
	});

	it('says so when delivery is not set up, and when only the own path of a category is wrong', async () => {
		await movedBranch();
		await CategoryModel.collection.updateOne(
			{ _id: 'ghicha' as never },
			{
				$set: { ancestors: ['festive', 'silk', 'tussar'], path: [], depth: 0 },
			},
		);
		await CategoryModel.collection.updateOne(
			{ _id: 'tussar' as never },
			{ $set: { ancestors: [], path: ['tussar'] } },
		);
		await put(ProductModel as never, product('plain', ['tussar']));
		await put(ProductVariantModel as never, variant('plain'));
		const said = await putCategoryPlacesRight({ now: NOW });
		expect(said).toContain(
			'Tussar (tussar): was under no parent, is under Festive › Silk; of 1 live product, 0 with another delivery charge',
		);
		expect(said).toContain(
			'Ghicha (ghicha): under Festive › Silk › Tussar as before, its own path or depth was wrong',
		);
	});

	it('names a circle, a parent that is gone, and places in the menu that are wrong or left behind, and changes none', async () => {
		await put(
			CategoryModel as never,
			category('ring', 'loop', ['old']),
			category('loop', 'ring', []),
			category('below', 'ring', ['old', 'ring']),
			category('orphan', 'gone', ['gone']),
			category('leaf', 'orphan', ['gone', 'orphan']),
			category('top', null, [], { name: {} }),
			category('moved', 'top', ['top']),
			category('absent', null, []),
		);
		await put(
			CategoryPlacementModel as never,
			spot('top', ['top']),
			spot('moved', ['moved'], { parentCategoryId: undefined }),
			spot('moved', ['deleted', 'moved'], { _id: 'plc_left', isCanonical: false }),
			spot('moved', ['absent', 'moved'], { _id: 'plc_second', isCanonical: false }),
		);
		const before = await everything();
		expect(await putCategoryPlacesRight({ now: NOW })).toBe(
			'every category stands where its parent says. ' +
				'TO DECIDE: 1 circle of categories standing under one another, left alone with what is under them: Ring › Loop › Ring. ' +
				'TO DECIDE: 1 category under a parent that is not there, left alone with what is under them: Orphan (orphan). ' +
				'TO DECIDE: 2 places in the menu not where the category says, left alone. Open the category, choose the parent that is meant and save it: ' +
				'Absent has none, and belongs at absent | Moved is at moved, its category says top/moved. ' +
				'TO DECIDE: 1 place in the menu from "Also appears under", under a category that is not there, left alone. Open what stands there and save it, and the place is gone: ' +
				'Moved at deleted/moved',
		);
		expect(await everything()).toEqual(before);
	});
});
