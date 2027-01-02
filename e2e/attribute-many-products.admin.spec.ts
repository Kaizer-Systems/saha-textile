import { createRequire } from 'node:module';
import { resolve } from 'node:path';

import { expect, test, type Page } from '@playwright/test';

import { AdminApi, type Json } from './business-setup';
import { withDatabase } from './database';
import { ADMIN, SHOP } from './support';

/**
 * An attribute that more products carry than follow it in one step: the save takes the first of them along, in the
 * order of their ids, and the worker takes the rest. So the last product's page in the shop shows the new names only
 * once the running worker has done its part. Every product is made through the API and wears one value.
 *
 * It adds more products than the product list shows on its first page, newest first, so it runs in a project of its own
 * (`admin-many-products`), beside no spec that opens the list.
 */

test.skip(!process.env['E2E_ADMIN_EMAIL'], 'needs `pnpm e2e:stack`');

/**
 * How many products follow in one step, as the API and the worker have it. Read while the test runs: a static import
 * would take the type check of these specs into packages that are not built yet there.
 */
const { ATTRIBUTE_PRODUCTS_AT_ONCE } = createRequire(__filename)(
	resolve(__dirname, '../packages/core-domain/src/catalog/attribute-changes.ts'),
) as { ATTRIBUTE_PRODUCTS_AT_ONCE: number };

/** One more than a step takes along. */
const PRODUCTS = ATTRIBUTE_PRODUCTS_AT_ONCE + 1;
/** Products made from the form; the others are copies of these, one of each in a request. */
const ORIGINALS = 50;

const run = Date.now().toString(36);
const code = `e2e-finish-${run}`;
const before = { attribute: `Finish ${run}`, value: 'Matte' };
const after = { attribute: `Surface ${run}`, value: 'Satin' };
const both = (text: string) => ({ en: text, bn: text });

/** The products made, in the order they follow the attribute: by id. */
let ids: string[] = [];

/** The product's page in the shop says this of the attribute, in English. */
async function shopShows(page: Page, slug: string, names: typeof before, timeout: number): Promise<void> {
	const fact = page.locator('app-attributes-info .attributes-pill', { hasText: run });
	await expect(async () => {
		await page.goto(`${SHOP}/en/product/${slug}`);
		await expect(fact.locator('.attr-label')).toHaveText(`${names.attribute}:`, { timeout: 2_000 });
		await expect(fact.locator('.attr-value')).toHaveText(names.value, { timeout: 2_000 });
	}).toPass({ timeout, intervals: [1_000, 2_000] });
}

/** How many of the products hold these names. */
const holding = (names: typeof before): Promise<number> =>
	withDatabase((db) =>
		db.collection('products').countDocuments({
			optionGroups: {
				$elemMatch: {
					attributeCode: code,
					'label.en': names.attribute,
					'terms.0.label.en': names.value,
				},
			},
		}),
	);

/** As many products as are needed, each with the attribute's one value, and the last of them live. */
async function makeProducts(api: AdminApi): Promise<{ id: string; slug: string }> {
	await api.ok('POST', '/admin/catalog/attributes', {
		expectedUpdatedAt: null,
		code,
		label: both(before.attribute),
		defaultRole: 'filter_only',
		terms: [{ code: 'matte', label: both(before.value), slug: 'matte' }],
	});
	const demo = await withDatabase((db) => db.collection('products').findOne({ status: 'live', type: 'simple' }));
	const { content } = await api.ok<{ content: Json }>('GET', `/admin/catalog/products/${String(demo?._id)}`);
	const optionGroups = [
		{
			attributeCode: code,
			label: both(before.attribute),
			semanticRole: 'filter_only',
			displayStyle: 'rectangle',
			requiredSelection: false,
			defaultTermCode: null,
			terms: [
				{
					code: 'matte',
					label: both(before.value),
					isBase: false,
					addonTemplateIds: [],
					requiresMeasurements: false,
					sortOrder: 0,
				},
			],
		},
	];
	for (let n = 1; n <= ORIGINALS; n += 1) {
		const title = both(`E2E many ${run} ${n}`);
		const { id } = await api.ok<{ id: string }>('POST', '/admin/catalog/products', {
			type: 'simple',
			sku: `E2E-MANY-${run}-${n}`.toUpperCase(),
			title,
			basePriceINR: 500,
		});
		ids.push(id);
		const path = `/admin/catalog/products/${id}`;
		const { shippingCharges: _charges, metre: _metre, ...write } = await api.ok('GET', path);
		await api.ok('POST', path, {
			...write,
			hsnCode: '5007',
			content: { ...content, title, optionGroups, faqEnabled: false, faq: [] },
		});
	}
	const originals = [...ids];
	while (ids.length < PRODUCTS) {
		const asked = originals.slice(0, PRODUCTS - ids.length);
		const { rows } = await api.ok<{ rows: { outcome: string; copyId: string }[] }>(
			'POST',
			'/admin/catalog/products/bulk/duplicate',
			{ ids: asked },
		);
		expect(rows.map((row) => row.outcome)).toEqual(asked.map(() => 'done'));
		ids.push(...rows.map((row) => row.copyId));
	}
	ids = ids.sort();
	const last = ids.at(-1) as string;
	// Test data in this database only: on sale without the checks of Go Live, which are not what this is about.
	const product = await withDatabase((db) =>
		db
			.collection('products')
			.findOneAndUpdate({ _id: last as never }, { $set: { status: 'live', 'lifecycle.liveAt': new Date() } }),
	);
	return { id: last, slug: String(product?.['slug']) };
}

test.afterAll(() =>
	withDatabase(async (db) => {
		await db.collection('products').deleteMany({ _id: { $in: ids as never[] } });
		await db.collection('productVariants').deleteMany({ productId: { $in: ids } });
		await db.collection('attributeDefinitions').deleteMany({ code });
		await db.collection('attributeChanges').deleteMany({ code });
	}),
);

test('an attribute renamed in the admin reaches the last of more products than one step takes', async ({ page }) => {
	// A product a few hundred times over, then the worker's next pass.
	test.setTimeout(300_000);
	const api = new AdminApi(page.request);
	const last = await makeProducts(api);
	expect(await holding(before)).toBe(PRODUCTS);
	await shopShows(page, last.slug, before, 30_000);

	await page.goto(`${ADMIN}/attribute/edit/${code}`, { waitUntil: 'networkidle' });
	await expect(page.locator('#name')).toHaveValue(before.attribute);
	await page.locator('#name').fill(after.attribute);
	await page.locator('#value_0').fill(after.value);
	await page.locator('#value_0').blur();
	await page.locator('#attribute_btn button, button#attribute_btn').first().click();
	await expect(page).toHaveURL(/\/attribute$/);
	// The save has answered, and the products of its own step have followed it.
	expect(await holding(after)).toBeGreaterThanOrEqual(ATTRIBUTE_PRODUCTS_AT_ONCE);

	// The worker starts a pass every 30 seconds.
	await shopShows(page, last.slug, after, 90_000);
	expect(await holding(after)).toBe(PRODUCTS);
	await expect.poll(() => withDatabase((db) => db.collection('attributeChanges').countDocuments({ code }))).toBe(0);

	// Off the shop again, so its search entry goes before the product does.
	await api.ok('POST', '/admin/catalog/products/bulk/take-off', { ids: [last.id] });
});
