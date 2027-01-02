import type { Page } from '@playwright/test';

import { AdminApi, ensureWarehouse } from './business-setup';
import { withDatabase } from './database';
import { ADMIN, ADMIN_STATE, SHOP, expect, test } from './support';

/**
 * Back in stock on the real screens (owner, 2026-12-05): a sold-out product that gets pieces through the admin's
 * Adjust popup shows Back in stock on its shop card; a product that has never received stock does not (its first
 * stock is not "back"). Stock changes at a location, and only a warehouse that ships online sells on the website, so
 * the spec sets one up when a fresh database has none. Two simple products from the Ikkat listing are borrowed and put
 * back as they were; the three that `proof.spec.ts` badges are left alone. Every other way back to sale is proven on a
 * real database in `apps/api/test/purchasing-flow.test.ts` and in `back-in-stock-movement.test.ts`.
 */

const LISTING = '/en/collections/sarees/pure-silk/ikkat';
const TAKEN = new Set(['bridal-ikkat-saree', 'classic-ikkat-saree', 'festive-ikkat-saree']);

interface Borrowed {
	id: string;
	slug: string;
	fields: { lifetimeUnitsReceived: unknown; backInStockAt: unknown; lowStockThreshold: unknown };
	stock: Array<{ id: string; stock: unknown }>;
	/** What each location held of it; empty while the stock had no location yet. */
	places: Array<Record<string, unknown>>;
}

const card = (page: Page, slug: string) =>
	page.locator('app-product-box', { has: page.locator(`a[href*="${slug}"]`) }).first();

/** The listing's simple products, in card order, that no other spec badges. */
async function simpleSlugs(page: Page): Promise<string[]> {
	await page.goto(`${SHOP}${LISTING}`);
	await page.waitForLoadState('networkidle');
	const hrefs = await page
		.locator('app-product-box a[href*="/product/"]')
		.evaluateAll((links) =>
			links.map((link) => (link.getAttribute('href') ?? '').split('/product/')[1]?.split(/[?#]/)[0] ?? ''),
		);
	const slugs = [...new Set(hrefs.filter((slug) => slug && !TAKEN.has(slug)))];
	return withDatabase(async (db) => {
		const simple = await db
			.collection('products')
			.find(
				{ slug: { $in: slugs }, type: 'simple', status: 'live', madeToOrder: { $ne: true } },
				{ projection: { slug: 1 } },
			)
			.toArray();
		const found = new Set(simple.map((row) => row['slug'] as string));
		return slugs.filter((slug) => found.has(slug));
	});
}

/** Sells the product out, at every location too, and sets how many units it has ever received; remembers what it was. */
async function borrow(slug: string, received: number): Promise<Borrowed> {
	return withDatabase(async (db) => {
		const product = await db.collection('products').findOne({ slug });
		if (!product) throw new Error(`No product ${slug}`);
		const id = String(product['_id']);
		const variants = await db.collection('productVariants').find({ productId: id }).toArray();
		const places = await db.collection('locationStock').find({ productId: id }).toArray();
		await db
			.collection('productVariants')
			.updateMany({ productId: id }, { $set: { 'stock.quantity': 0, 'stock.held': 0, 'stock.reserved': 0 } });
		await db
			.collection('locationStock')
			.updateMany({ productId: id }, { $set: { onHand: 0, held: 0, reserved: 0 } });
		await db
			.collection('products')
			.updateOne(
				{ _id: id as never },
				{ $set: { lifetimeUnitsReceived: received, backInStockAt: null, lowStockThreshold: null } },
			);
		return {
			id,
			slug,
			fields: {
				lifetimeUnitsReceived: product['lifetimeUnitsReceived'] ?? 0,
				backInStockAt: product['backInStockAt'] ?? null,
				lowStockThreshold: product['lowStockThreshold'] ?? null,
			},
			stock: variants.map((row) => ({ id: String(row['_id']), stock: row['stock'] })),
			places,
		};
	});
}

async function giveBack(item: Borrowed): Promise<void> {
	await withDatabase(async (db) => {
		const locationStock = db.collection('locationStock');
		await db.collection('products').updateOne({ _id: item.id as never }, { $set: item.fields });
		for (const row of item.stock) {
			await db.collection('productVariants').updateOne({ _id: row.id as never }, { $set: { stock: row.stock } });
			const before = item.places.filter((place) => place['variantId'] === row.id);
			if (before.length) {
				await locationStock.deleteMany({
					variantId: row.id,
					_id: { $nin: before.map((place) => place['_id']) as never[] },
				});
				for (const { _id, ...place } of before)
					await locationStock.updateOne({ _id: _id as never }, { $set: place });
				continue;
			}
			// Stock that had no location yet now stands where the pieces were added, as the API would place it.
			const { quantity = 0, held = 0, reserved = 0 } = (row.stock ?? {}) as Record<string, number>;
			await locationStock.updateMany({ variantId: row.id }, { $set: { onHand: quantity, held, reserved } });
		}
	});
}

/** Adds pieces through the product's Inventory tab › Adjust › Add to stock, as staff would. */
async function addThroughAdjust(page: Page, item: Borrowed, quantity: number, warehouse: string): Promise<void> {
	await page.goto(`${ADMIN}/product/edit/${item.id}?tab=inventory`);
	await page.waitForLoadState('networkidle');
	await page
		.locator('#stock_figures')
		.getByRole('button', { name: /Adjust/ })
		.first()
		.click();
	await expect(page.locator('#adjust_popup_title')).toBeVisible();
	// The popup asks where among the locations the reader works at; with one, it is filled in already.
	await page.locator('#adjust_where').selectOption(warehouse);
	await page.getByRole('button', { name: 'Add to stock' }).click();
	await page.locator('#adjust_qty').fill(String(quantity));
	await page.locator('#adjust_reason').selectOption('manual_recount_correction');
	await page.locator('#adjust_save').click();
	// The popup closes and the figures read the new stock.
	await expect(page.locator('#adjust_popup_title')).toHaveCount(0);
	await expect(page.locator('#stock_figures')).toContainText(`${quantity} on hand`);
}

async function backInStockAt(item: Borrowed): Promise<unknown> {
	return withDatabase(
		async (db) => (await db.collection('products').findOne({ _id: item.id as never }))?.['backInStockAt'] ?? null,
	);
}

test.describe.serial('Back in stock from the admin to the shop card (owner, 2026-12-05)', () => {
	let slugs: string[] = [];
	let warehouse = '';

	test.beforeAll(async ({ browser }) => {
		const context = await browser.newContext({ storageState: ADMIN_STATE });
		try {
			warehouse = await ensureWarehouse(new AdminApi(context.request), '19');
			slugs = await simpleSlugs(await context.newPage());
		} finally {
			await context.close();
		}
		expect(slugs.length, 'two simple products on the Ikkat listing').toBeGreaterThanOrEqual(2);
	});

	test('pieces added to a sold-out product start Back in stock on its card, on desktop and phone', async ({
		page,
	}) => {
		const item = await borrow(slugs[0] as string, 4);
		try {
			expect(await backInStockAt(item)).toBeNull();
			await addThroughAdjust(page, item, 5, warehouse);
			expect(await backInStockAt(item)).not.toBeNull();

			await expect(async () => {
				await page.goto(`${SHOP}${LISTING}`);
				await page.waitForLoadState('networkidle');
				await expect(card(page, item.slug)).toContainText('Back in stock', { timeout: 3_000 });
			}).toPass({ timeout: 90_000 });
			await card(page, item.slug).scrollIntoViewIfNeeded();
			await card(page, item.slug).screenshot({ path: test.info().outputPath('back-in-stock-desktop.png') });

			await page.setViewportSize({ width: 390, height: 844 });
			await page.reload();
			await page.waitForLoadState('networkidle');
			await expect(card(page, item.slug)).toContainText('Back in stock');
			await card(page, item.slug).scrollIntoViewIfNeeded();
			await card(page, item.slug).screenshot({ path: test.info().outputPath('back-in-stock-phone.png') });
		} finally {
			await giveBack(item);
		}
	});

	test('a product that never received stock is not "back": its first pieces start no badge', async ({ page }) => {
		const item = await borrow(slugs[1] as string, 0);
		try {
			await addThroughAdjust(page, item, 5, warehouse);
			expect(await backInStockAt(item)).toBeNull();
			await page.goto(`${SHOP}${LISTING}`);
			await page.waitForLoadState('networkidle');
			await expect(card(page, item.slug)).toBeVisible();
			await expect(card(page, item.slug)).not.toContainText('Back in stock');
		} finally {
			await giveBack(item);
		}
	});
});
