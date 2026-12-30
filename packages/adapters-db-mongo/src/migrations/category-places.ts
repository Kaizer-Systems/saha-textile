import { type Category, mainCategoryId, type Product, type ProductVariant } from '@saha-textile/contracts';
import {
	categoryPlaces,
	type CategoryPlace,
	chargeableGrams,
	placesToCorrect,
	resolveSaleRule,
	resolveShippingBox,
	resolveShippingCharges,
	routeShippingLine,
	salePriceINR,
	sellingPriceINR,
	zonePriceFor,
} from '@saha-textile/core-domain';

import { CategoryPlacementModel, type CategoryPlacementDoc, ProductModel } from '../models/index';
import { MongoCategoryRepository } from '../repositories/category.repository';
import { MongoProductVariantRepository } from '../repositories/merchandising.repository';
import { MongoPriceZoneRepository } from '../repositories/orders-build.repository';
import { MongoProductRepository } from '../repositories/product.repository';
import { MongoSearchOutboxRepository } from '../repositories/search-outbox.repository';
import { MongoShippingRuleRepository } from '../repositories/shipping.repository';
import { MongoShopEventRepository } from '../repositories/shop-event.repository';
import { MongoTransactionManager, sessionFrom } from '../transaction-manager';

const PAGE = 200;

/** A category with the ones above it, nearest first: the line a price or a delivery charge is looked for along. */
type LineOf = (categoryId: string) => readonly string[];

/** The rules that look at the categories above a product's own, as they are now. */
async function rulesNow() {
	const shipping = new MongoShippingRuleRepository();
	return {
		settings: await shipping.getSettings(),
		exceptions: await shipping.listExceptions(),
		zones: (await new MongoPriceZoneRepository().list()).filter((zone) => !zone.system && zone.status === 'live'),
		sales: (await new MongoShopEventRepository().listPublished()).map((event) => event.sale),
	};
}
type Rules = Awaited<ReturnType<typeof rulesNow>>;

/** One product as it is priced: with its variants, by one line for each category. */
interface Asked {
	product: Product;
	variants: readonly ProductVariant[];
	lineOf: LineOf;
}

/** What delivery is charged by: the way each zone sends it, with the charges and the weight that way reads. */
function deliveryOf({ product, variants, lineOf }: Asked, rules: Rules, categories: ReadonlyMap<string, Category>) {
	const { settings, exceptions } = rules;
	if (!settings) return null;
	// Every product asked about was found by a category it is filed in.
	const main = mainCategoryId(product.categoryIds) as string;
	const line = lineOf(main);
	const nodes = line.flatMap((id) => categories.get(id) ?? []);
	const { charges } = resolveShippingCharges(
		product.shippingCharges ?? null,
		nodes.map((node) => ({ id: node.id, shipping: node.shipping ?? null })),
		settings.defaultCharges,
	);
	const grams = variants.map((variant) =>
		chargeableGrams(
			resolveShippingBox([
				variant.shippingProfile,
				product.shippingDefaults,
				...nodes.map((node) => node.shipping),
			]),
		),
	);
	const sold = {
		productId: product.id,
		mainCategoryId: main,
		mainCategoryAncestorIds: line.slice(1),
		freeShipping: product.freeShipping ?? false,
	};
	return (['domestic', 'international'] as const).map((zone) => {
		const { via: _via, ...route } = routeShippingLine(sold, zone, settings, exceptions);
		if (route.kind !== 'ruleSet' && route.kind !== 'courier') return route;
		const read =
			zone === 'domestic' ? [charges.domestic] : [charges.internationalFirst, charges.internationalFurther];
		return { ...route, read, grams };
	});
}

/** Every least quantity a zone's rules name, at any depth: a price is compared at each, and for one piece. */
function leastQuantities(held: unknown): number[] {
	if (!held || typeof held !== 'object') return [];
	return Object.entries(held).flatMap(([name, value]) =>
		typeof value === 'number' && name.startsWith('minQuantity') ? [value] : leastQuantities(value),
	);
}

/** The price of each variant in every live zone, with no sale running and no purchase cost known. */
function zonePricesOf({ product, variants, lineOf }: Asked, { zones }: Rules, now: Date) {
	const categoryPaths = product.categoryIds.map(lineOf);
	return zones.flatMap((zone) =>
		[...new Set([1, ...leastQuantities(zone.rules)])].flatMap((quantity) =>
			variants.map((variant) => {
				const regularSellingINR = sellingPriceINR(variant.priceINR, variant.salePriceINR);
				const { price, trace } = zonePriceFor(
					{ retail: false, live: true, rules: zone.rules },
					{
						productId: product.id,
						sku: variant.sku,
						categoryPaths,
						regularSellingINR,
						currentSaleINR: null,
						mrpINR: variant.compareAtPriceINR ?? (variant.salePriceINR !== null ? variant.priceINR : null),
						purchaseCostINR: null,
						quantity,
						metres: product.soldBy === 'metre' ? quantity : null,
						orderGoodsINR: regularSellingINR * quantity,
					},
					now,
				);
				return price.kind === 'priced' ? [price.unitPriceINR, price.addOns] : trace;
			}),
		),
	);
}

/** The price of each variant in every sale that runs or is planned. */
function salePricesOf({ product, variants, lineOf }: Asked, { sales }: Rules) {
	const above = new Set(product.categoryIds.flatMap(lineOf));
	const groups = {
		inCategory: (categoryId: string) => above.has(categoryId),
		hasTag: (tagId: string) => product.tags.includes(tagId),
	};
	return sales
		.filter((sale) => product.type !== 'bundle' || sale.includeSets)
		.map((sale) => {
			const candidates = resolveSaleRule(sale, product.id, groups)?.candidates ?? [];
			return variants.map((variant) =>
				salePriceINR(candidates, sellingPriceINR(variant.priceINR, variant.salePriceINR), variant.sku),
			);
		});
}

const differ = (a: unknown, b: unknown): boolean => JSON.stringify(a) !== JSON.stringify(b);

/** How many live products of one category pay something else once its line is `place`. */
async function changedBy(
	place: CategoryPlace,
	stored: ReadonlyMap<string, Category>,
	rules: Rules,
	now: Date,
): Promise<{ products: number; delivery: number; zone: number; sale: number }> {
	const before: LineOf = (id) => [...(stored.get(id)?.ancestors ?? []), id].reverse();
	const after: LineOf = (id) => (id === place.id ? [...place.path].reverse() : before(id));
	const counted = { products: 0, delivery: 0, zone: 0, sale: 0 };
	for (let page = 1; ; page += 1) {
		const { items } = await new MongoProductRepository().list({
			audience: 'admin',
			status: 'live',
			categoryId: place.id,
			page,
			pageSize: PAGE,
		});
		const rows = await new MongoProductVariantRepository().listForProducts(
			items.map((product) => product.id),
			'admin',
		);
		for (const product of items) {
			const variants = rows.filter((row) => row.productId === product.id);
			const was = { product, variants, lineOf: before };
			const is = { product, variants, lineOf: after };
			counted.products += 1;
			if (differ(deliveryOf(was, rules, stored), deliveryOf(is, rules, stored))) counted.delivery += 1;
			if (differ(zonePricesOf(was, rules, now), zonePricesOf(is, rules, now))) counted.zone += 1;
			if (differ(salePricesOf(was, rules), salePricesOf(is, rules))) counted.sale += 1;
		}
		if (items.length < PAGE) return counted;
	}
}

/** Main places in the menu that don't stand where the category's own parents and addresses say, each with both. */
async function placesInMenuToCheck(
	categories: ReadonlyMap<string, Category>,
	places: ReadonlyMap<string, CategoryPlace>,
	nameOf: (id: string) => string,
): Promise<string[]> {
	const rows = await CategoryPlacementModel.find({ isCanonical: true }).lean<CategoryPlacementDoc[]>().exec();
	const main = new Map(rows.map((row) => [row.categoryId, row]));
	return [...places.values()].flatMap(({ id, path }) => {
		const slugs = path.map((step) => (categories.get(step) as Category).slug);
		const row = main.get(id);
		if (!row) return [`${nameOf(id)} has none, and belongs at ${slugs.join('/')}`];
		const right = {
			parentCategoryId: path.at(-2) ?? null,
			pathCategoryIds: path,
			pathSlugs: slugs,
			pathKey: slugs.join('/'),
			depth: path.length - 1,
		};
		const held = {
			parentCategoryId: row.parentCategoryId ?? null,
			pathCategoryIds: row.pathCategoryIds,
			pathSlugs: row.pathSlugs,
			pathKey: row.pathKey,
			depth: row.depth,
		};
		return differ(held, right) ? [`${nameOf(id)} is at ${row.pathKey}, its category says ${right.pathKey}`] : [];
	});
}

/** Second places in the menu under a category that is not there: a category deleted before its delete asked for them. */
async function secondPlacesLeftBehind(
	categories: ReadonlyMap<string, Category>,
	nameOf: (id: string) => string,
): Promise<string[]> {
	const rows = await CategoryPlacementModel.find({ isCanonical: false, parentCategoryId: { $ne: null } })
		.sort({ pathKey: 1 })
		.lean<Array<CategoryPlacementDoc & { parentCategoryId: string }>>()
		.exec();
	return rows
		.filter((row) => !categories.has(row.parentCategoryId))
		.map((row) => `${nameOf(row.categoryId)} at ${row.pathKey}`);
}

const counted = (count: number, one: string, many: string): string => `${count} ${count === 1 ? one : many}`;

/**
 * Migration 0149 (27 Dec 2026). A category keeps the line of the categories above it (`ancestors`, `path`, `depth`). A
 * category given another parent took the new line itself, and those under it kept the old one, so their products went on
 * taking the delivery charges, zone prices and sales of the parent the branch had left. A category's save takes those
 * under it along now. This step puts the others right: the line of every category is worked out from `parentId` alone,
 * and only one that says something else is written.
 *
 * Prices change here with nobody pressing anything, so each corrected category is named with its old and its new line
 * and with how many of its live products pay something else. The search entries of its products and the Insights rows of
 * the orders that sold from it follow by their own queues, asked for in the same transaction.
 *
 * Left alone and named, for a person to decide: categories that stand under one another in a circle, one whose parent
 * is not there (and what is under these), a place in the menu that stands somewhere else than its category says, and a
 * second place ("Also appears under") left behind under a category that was deleted.
 *
 * With `dryRun` it says the same and writes nothing. Safe to run twice: a line already right is left alone.
 */
export async function putCategoryPlacesRight(options: { dryRun?: boolean; now?: Date } = {}): Promise<string> {
	const now = options.now ?? new Date();
	const repository = new MongoCategoryRepository();
	const read = await new MongoTransactionManager().withTransaction(async (context) => {
		const tree = await repository.tree(context);
		const { places, circles, parentGone } = categoryPlaces(tree);
		const wrong = placesToCorrect(tree, places).filter((place) => !parentGone.includes(place.path[0] as string));
		if (wrong.length && !options.dryRun) {
			await repository.hold([...new Set(wrong.flatMap((place) => place.ancestors))], context);
			await repository.savePlaces(wrong, context);
			const products = await ProductModel.find(
				{ categoryIds: { $in: wrong.map((place) => place.id) } },
				{ _id: 1 },
				{ session: sessionFrom(context) },
			)
				.lean<Array<{ _id: string }>>()
				.exec();
			await new MongoSearchOutboxRepository().request(
				products.map((product) => product._id),
				now,
			);
		}
		return { tree, places, circles, parentGone, wrong };
	});
	const { places, circles, parentGone, wrong } = read;
	const stored = new Map(read.tree.map((row) => [row.id, row]));
	const nameOf = (id: string): string => stored.get(id)?.name['en'] ?? id;
	const lineOf = (ids: readonly string[]): string => ids.map(nameOf).join(' › ') || 'no parent';
	const said: string[] = [];
	if (wrong.length) {
		const rules = await rulesNow();
		const named: string[] = [];
		for (const place of wrong) {
			const row = stored.get(place.id) as Category;
			const moved = differ(row.ancestors, place.ancestors)
				? `was under ${lineOf(row.ancestors)}, is under ${lineOf(place.ancestors)}`
				: `under ${lineOf(place.ancestors)} as before, its own path or depth was wrong`;
			const count = await changedBy(place, stored, rules, now);
			named.push(
				`${nameOf(place.id)} (${place.id}): ${moved}; of ${counted(count.products, 'live product', 'live products')}, ${count.delivery} with another delivery charge, weight or method, ${count.zone} with another zone price, ${count.sale} with another sale price`,
			);
		}
		said.push(
			`${counted(wrong.length, 'category', 'categories')} not standing where the parent says, ${options.dryRun ? 'would be put right' : 'put right'}: ${named.join(' | ')}`,
		);
	} else said.push('every category stands where its parent says');
	if (circles.length)
		said.push(
			`TO DECIDE: ${counted(circles.length, 'circle', 'circles')} of categories standing under one another, left alone with what is under them: ${circles.map((ids) => `${lineOf([...ids].reverse())} › ${nameOf(ids.at(-1) as string)}`).join(' | ')}`,
		);
	if (parentGone.length)
		said.push(
			`TO DECIDE: ${counted(parentGone.length, 'category', 'categories')} under a parent that is not there, left alone with what is under them: ${parentGone.map((id) => `${nameOf(id)} (${id})`).join(' | ')}`,
		);
	const settled = new Map([...places].filter(([, place]) => !parentGone.includes(place.path[0] as string)));
	const inMenu = await placesInMenuToCheck(stored, settled, nameOf);
	if (inMenu.length)
		said.push(
			`TO DECIDE: ${counted(inMenu.length, 'place', 'places')} in the menu not where the category says, left alone. Open the category, choose the parent that is meant and save it: ${inMenu.join(' | ')}`,
		);
	const leftBehind = await secondPlacesLeftBehind(stored, nameOf);
	if (leftBehind.length)
		said.push(
			`TO DECIDE: ${counted(leftBehind.length, 'place', 'places')} in the menu from "Also appears under", under a category that is not there, left alone. Open what stands there and save it, and the place is gone: ${leftBehind.join(' | ')}`,
		);
	return `${options.dryRun ? 'DRY RUN, nothing is written. ' : ''}${said.join('. ')}`;
}
