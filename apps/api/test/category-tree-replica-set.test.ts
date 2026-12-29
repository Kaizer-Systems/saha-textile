import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import {
	AuditLogModel,
	CategoryPlacementModel,
	DATA_MIGRATIONS,
	MongoCategoryPlacementRepository,
	MongoCategoryRepository,
	MongoShippingRuleRepository,
	MongoShopEventRepository,
	ProductModel,
	ProductVariantModel,
} from '@saha-textile/adapters-db-mongo';
import {
	AdminCategoryWrite,
	ShippingCartTryRequest,
	ShippingSettings,
	ShopEvent,
	ZoneRule,
} from '@saha-textile/contracts';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { TaxonomyService } from '../src/catalog/taxonomy.service';
import type { SalePriceBook } from '../src/events/sale-price-book';
import { SALE_PRICE_BOOK } from '../src/infra/tokens';
import { ZonePricingService } from '../src/orders-setup/zone-pricing.service';
import { ShippingAdminService } from '../src/shipping/shipping-admin.service';
import { bootOn, canRun, OWNER_ID, service, shutDown } from './accuracy/boot';

/**
 * A category given another parent, as the customer meets it, on the whole API and the replica set. A saree of ₹2,000 is
 * filed in Ghicha, two levels under Silk, and Silk moves from Everyday to Festive:
 *
 *                 delivery   wholesale zone   sale on Festive
 *   Everyday      ₹60        10% off: 1,800   none
 *   Festive       ₹250       20% off: 1,600   25% off: 1,500
 *
 *   MONGODB_URI=... MONGODB_DB_NAME=saha_textile_category_tree_test RUN_DB_IT=1 pnpm --filter @saha-textile/api exec vitest run test/category-tree-replica-set.test.ts
 */
const DATABASE = process.env.MONGODB_DB_NAME ?? 'saha_textile_category_tree_test';
const DAY_MS = 86_400_000;

/** Lets one step stand still until the other is done. */
function gate() {
	let open!: () => void;
	const opened = new Promise<void>((resolve) => {
		open = resolve;
	});
	return { open, opened };
}

describe.skipIf(!canRun())('a category given another parent', { timeout: 120_000 }, () => {
	let app: NestFastifyApplication;
	let round = 0;
	const categories = new MongoCategoryRepository();
	const placements = new MongoCategoryPlacementRepository();
	const form = (name: string, parentId: string | null, over: Record<string, unknown> = {}) =>
		AdminCategoryWrite.parse({
			name: { en: name },
			description: {},
			seoTitle: {},
			seoDescription: {},
			slug: `${name.toLowerCase()}-${round}`,
			imageId: null,
			iconId: null,
			parentId,
			alsoUnder: [],
			...over,
		});
	const save = (id: string | null, body: AdminCategoryWrite) =>
		service(app, TaxonomyService).saveCategory(id, body, OWNER_ID);
	const added = async (...given: Parameters<typeof form>) => (await save(null, form(...given))).id;
	const remove = (id: string) => service(app, TaxonomyService).deleteCategory(id, OWNER_ID);
	const line = async (id: string) => {
		const { ancestors, path, depth } = (await categories.findById(id))!;
		return { ancestors, path, depth };
	};
	const under =
		(...above: string[]) =>
		(id: string) => ({
			ancestors: above,
			path: [...above, id],
			depth: above.length,
		});
	const addresses = async (id: string) =>
		(await placements.listForCategory(id))
			.map((row) => `${row.isCanonical ? 'main' : 'second'} ${row.pathSlugs.join('/')}`)
			.sort();

	beforeAll(async () => {
		app = await bootOn(DATABASE);
		await DATA_MIGRATIONS.find((step) => step.id === '0008-shipping-premade-rule-sets')!.up();
		await new MongoShippingRuleRepository().saveSettings(
			ShippingSettings.parse({
				domestic: { kind: 'ruleSet', ruleSetId: 'premade-add-per-unit' },
				international: { kind: 'ruleSet', ruleSetId: 'premade-add-per-unit' },
				defaultCharges: { domestic: 0, internationalFirst: 2_000, internationalFurther: 900 },
				revision: 1,
			}),
			0,
		);
	}, 240_000);
	afterAll(() => shutDown(app));
	beforeEach(() => {
		vi.restoreAllMocks();
		round += 1;
	});

	it('changes what a product two levels under it is delivered and sold for, at once', async () => {
		const charge = (domesticINR: number) => ({
			shipping: {
				domesticINR,
				internationalFirstINR: null,
				internationalFurtherINR: null,
				weightGrams: null,
				lengthCm: null,
				widthCm: null,
				heightCm: null,
			},
		});
		const everyday = await added('Everyday', null, charge(60));
		const festive = await added('Festive', null, charge(250));
		const silk = await added('Silk', everyday);
		const tussar = await added('Tussar', silk);
		const ghicha = await added('Ghicha', tussar);
		await ProductModel.collection.insertOne({
			_id: 'prd_tree' as never,
			type: 'simple',
			sku: 'TREE-01',
			title: { en: 'Ghicha Saree' },
			slug: 'ghicha-saree',
			status: 'live',
			basePriceINR: 2_000,
			categoryIds: [ghicha],
			tags: [],
			hsnCode: '500720',
		});
		await ProductVariantModel.collection.insertOne({
			_id: 'var_tree' as never,
			productId: 'prd_tree',
			sku: 'TREE-01',
			status: 'live',
			optionSelections: [{ attributeCode: 'base', termCode: 'base' }],
			optionSelectionHash: 'h_tree',
			isBaseVariant: true,
			priceINR: 2_000,
			compareAtPriceINR: null,
			salePriceINR: null,
			stock: { tracked: true, quantity: 5, held: 0, lowStockThreshold: null, allowBackorder: false },
		});
		await new MongoShopEventRepository().create(
			ShopEvent.parse({
				id: 'evt_festive',
				type: 'sale',
				name: 'Festive',
				title: { en: 'Festive', bn: 'Festive' },
				status: 'live',
				startsAt: new Date(Date.now() - DAY_MS).toISOString(),
				endsAt: new Date(Date.now() + DAY_MS).toISOString(),
				sale: { categories: [{ categoryId: festive, rule: { kind: 'percent', value: 25, skuPrices: {} } }] },
			}),
		);
		const book = app.get<SalePriceBook>(SALE_PRICE_BOOK, { strict: false });
		await book.refresh();
		const rule = (id: string, categoryId: string, percent: number) =>
			ZoneRule.parse({
				id,
				scope: { tier: 'category', categoryIds: [categoryId] },
				price: { kind: 'percentOffBase', base: 'regularSelling', percent },
			});
		const zone = { retail: false, live: true, rules: [rule('r1', everyday, 10), rule('r2', festive, 20)] };
		const paid = async () => {
			const cart = await service(app, ShippingAdminService).tryCart(
				ShippingCartTryRequest.parse({
					lines: [{ productId: 'prd_tree', quantity: 1 }],
					delivery: { country: 'IN', state: 'West Bengal', pincode: '700001' },
				}),
			);
			const zones = service(app, ZonePricingService);
			const [item] = await zones.factsFor([{ productId: 'prd_tree', variantId: null, quantity: 1 }]);
			const { price } = zones.price(zone, item!.facts);
			return {
				delivery: cart.amountINR,
				zone: price.kind === 'priced' ? price.unitPriceINR : price.reason,
				sale: item!.facts.currentSaleINR,
			};
		};

		expect(await paid()).toEqual({ delivery: 60, zone: 1_800, sale: null });
		await save(silk, form('Silk', festive));
		expect(await paid()).toEqual({ delivery: 250, zone: 1_600, sale: 1_500 });
		expect(await line(silk)).toEqual(under(festive)(silk));
		expect(await line(tussar)).toEqual(under(festive, silk)(tussar));
		expect(await line(ghicha)).toEqual(under(festive, silk, tussar)(ghicha));

		// The parent it left can stand under it now; the one it stands under can't.
		await expect(save(festive, form('Festive', ghicha))).rejects.toThrow('under itself');
		await save(everyday, form('Everyday', ghicha, charge(60)));
		expect(await line(everyday)).toEqual(under(festive, silk, tussar, ghicha)(everyday));
	});

	it('takes only what stands under its main place, and leaves its second place where it is', async () => {
		const [one, two, three] = [await added('One', null), await added('Two', null), await added('Three', null)];
		const moved = await added('Moved', one, { alsoUnder: [two] });
		const child = await added('Child', moved);
		await placements.save({
			...(await placements.findCanonical(child))!,
			id: `plc_second_${round}`,
			pathCategoryIds: [two, moved, child],
			pathSlugs: [`two-${round}`, `moved-${round}`, `child-${round}`],
			isCanonical: false,
		});
		await save(moved, form('Moved', three, { alsoUnder: [two] }));
		expect(await addresses(moved)).toEqual([
			`main three-${round}/moved-${round}`,
			`second two-${round}/moved-${round}`,
		]);
		expect(await addresses(child)).toEqual([
			`main three-${round}/moved-${round}/child-${round}`,
			`second two-${round}/moved-${round}/child-${round}`,
		]);
		// Its main place goes where its second one was: that one, and what stood under it, make way.
		await save(moved, form('Moved', two, { alsoUnder: [two] }));
		expect(await addresses(moved)).toEqual([`main two-${round}/moved-${round}`]);
		expect(await addresses(child)).toEqual([`main two-${round}/moved-${round}/child-${round}`]);
	});

	it('is refused, with nothing saved, where a new parent also stands under it', async () => {
		const top = await added('Top', null);
		const other = await added('Other', null, { alsoUnder: [top] });
		await expect(save(top, form('Top', other))).rejects.toThrow('under itself');
		expect(await line(top)).toEqual(under()(top));
		expect(await addresses(other)).toEqual([`main other-${round}`, `second top-${round}/other-${round}`]);
		// A second parent that is not there: the place it would have replaced stays too.
		await expect(save(other, form('Other', null, { alsoUnder: ['cat_none'] }))).rejects.toThrow('no address yet');
		expect(await addresses(other)).toEqual([`main other-${round}`, `second top-${round}/other-${round}`]);
	});

	it('never makes a circle of two moves at the same moment, and a category added meanwhile stands right', async () => {
		const [a, b, c] = [await added('Aa', null), await added('Bb', null), await added('Cc', null)];
		const both = await Promise.allSettled([save(a, form('Aa', b)), save(b, form('Bb', a))]);
		expect(both.map((one) => one.status).sort()).toEqual(['fulfilled', 'rejected']);
		const [, fresh] = await Promise.all([save(c, form('Cc', a)), added('Dd', c)]);
		const above = (await line(c)).path;
		expect(await line(fresh)).toEqual(under(...above)(fresh));
		expect((await placements.findCanonical(fresh))!.pathCategoryIds).toEqual([...above, fresh]);
	});

	it('is not deleted while a category is put under it: the delete had found none there, and looks again', async () => {
		const parent = await added('Parent', null);
		const [looked, saved] = [gate(), gate()];
		const real = MongoCategoryPlacementRepository.prototype.listForCategory;
		// The delete's own call, right after it has looked for child categories and products.
		vi.spyOn(MongoCategoryPlacementRepository.prototype, 'listForCategory').mockImplementationOnce(async function (
			this: MongoCategoryPlacementRepository,
			id,
		) {
			looked.open();
			await saved.opened;
			return real.call(this, id);
		});
		const deleting = expect(remove(parent)).rejects.toThrow('Move or delete its child categories first');
		await looked.opened;
		const child = await added('Child', parent);
		saved.open();
		await deleting;
		expect(await line(child)).toEqual(under(parent)(child));
		expect(await addresses(parent)).toEqual([`main parent-${round}`]);
		expect(await addresses(child)).toEqual([`main parent-${round}/child-${round}`]);
	});

	it('takes no category under it once it is deleted: the save had found it there, and looks again', async () => {
		const [parent, child] = [await added('Parent', null), await added('Child', null)];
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
		const saving = expect(save(child, form('Child', parent))).rejects.toThrow('The parent category does not exist');
		await looked.opened;
		await remove(parent);
		deleted.open();
		await saving;
		expect(await categories.findById(parent)).toBeNull();
		expect(await line(child)).toEqual(under()(child));
		expect(await addresses(child)).toEqual([`main child-${round}`]);
	});

	it('is deleted once when Delete is pressed twice, with one line in the edit log', async () => {
		const id = await added('Twice', null);
		const both = await Promise.allSettled([remove(id), remove(id)]);
		expect(both.map((one) => one.status).sort()).toEqual(['fulfilled', 'rejected']);
		expect(both.find((one) => one.status === 'rejected')?.reason).toMatchObject({
			message: `Category not found: ${id}`,
		});
		expect(await addresses(id)).toEqual([]);
		expect(await AuditLogModel.countDocuments({ action: 'catalog.category.delete', entityId: id })).toBe(1);
	});

	it('puts a place that stands wrong right when the category is saved, and takes a form without pictures', async () => {
		const parent = await added('Parent', null);
		const id = await added('Wrong', parent);
		await CategoryPlacementModel.updateOne(
			{ categoryId: id },
			{
				$set: {
					parentCategoryId: null,
					pathCategoryIds: [id],
					pathSlugs: ['old'],
					pathKey: `old-${round}`,
					depth: 0,
				},
			},
		).exec();
		await save(id, form('Wrong', parent, { imageId: undefined, iconId: undefined }));
		expect(await placements.findCanonical(id)).toMatchObject({
			parentCategoryId: parent,
			pathCategoryIds: [parent, id],
			pathSlugs: [`parent-${round}`, `wrong-${round}`],
			depth: 1,
		});
	});
});
