import { expect, test, type Locator, type Page } from '@playwright/test';

import { AdminApi } from './business-setup';
import { withDatabase } from './database';
import { pastTheScreen } from './phone-width';
import { copyProduct } from './product-copy';
import { ADMIN, openDropdown, typeInPicker } from './support';

/**
 * What a form was saved with stays when somebody opens it, picks one more and saves. Each record names an older product
 * that is out of stock and one that was deleted since, neither of which the picker's own list shows; the form shows
 * both, one more is picked by its name, and the API then answers all of them with what was said of each.
 */

test.skip(!process.env['E2E_ADMIN_EMAIL'], 'needs `pnpm e2e:stack`');

const SCREENS = { desktop: { width: 1440, height: 900 }, phone: { width: 390, height: 844 } };
const GONE = 'A product that is no longer there';
const box = (page: Page, id: string) => page.locator(`[id="${id}"]`);
const chips = (page: Page, id: string) => box(page, id).locator('.select2-selection__choice');

/** Opens a form and, when its picker stands on one, a tab. */
async function open(page: Page, path: string, tab?: RegExp): Promise<void> {
	await page.goto(`${ADMIN}${path}`, { waitUntil: 'networkidle' });
	if (tab) await page.locator('a.nav-link', { hasText: tab }).click();
}

/** Types a name into a picker and picks what is found, as a person does. */
async function pick(page: Page, id: string, name: string): Promise<void> {
	await openDropdown(box(page, id));
	await typeInPicker(page, name, page.locator(`[id="${id}-search-field"]`));
	// A closed picker keeps its list on the page, so the line is looked for in this one's own.
	await box(page, id).locator('.select2-results__option', { hasText: name }).click();
	await page.keyboard.press('Escape');
	await expect(chips(page, id).filter({ hasText: name })).toHaveCount(1);
}

/** Presses a save button and waits for the API's answer to it. */
async function save(page: Page, button: string, path: string): Promise<void> {
	const [answer] = await Promise.all([
		page.waitForResponse((response) => response.url().includes(path) && response.request().method() !== 'GET'),
		page.locator(button).first().click(),
	]);
	expect(answer.status(), await answer.text()).toBeLessThan(300);
}

for (const [screen, viewport] of Object.entries(SCREENS))
	test.describe(`Saved picks on a ${screen}`, () => {
		test.describe.configure({ mode: 'default' });
		test.use({ viewport, contextOptions: { reducedMotion: 'reduce' } });

		const run = `${screen} ${Date.now().toString(36)}`;
		const names = { kept: `Kept ${run}`, gone: `Gone ${run}`, more: `More ${run}`, draft: `Unsold ${run}` };
		const ids = { kept: '', gone: '', more: '', draft: '', form: '' };
		let api: AdminApi;

		test.beforeAll(async () => {
			for (const key of ['kept', 'gone', 'more', 'draft', 'form'] as const) {
				const { id } = await copyProduct(`${key}-${run.replace(' ', '-')}`, key === 'more' ? 5 : 0);
				ids[key] = id;
				await withDatabase((db) =>
					db.collection('products').updateOne(
						{ _id: id as never },
						{
							$set: {
								hsnCode: '5007',
								...(key === 'form' ? {} : { title: { en: names[key], bn: names[key] } }),
								// Older than everything the lists show before anything is typed.
								...(key === 'kept' ? { createdAt: new Date('2020-01-01T00:00:00.000Z') } : {}),
								...(key === 'draft' ? { status: 'draft' } : {}),
							},
						},
					),
				);
			}
		});
		test.beforeEach(({ page }) => {
			api = new AdminApi(page.request);
		});
		test.afterAll(() =>
			withDatabase(async (db) => {
				const mine = Object.values(ids);
				await db.collection('products').deleteMany({ _id: { $in: mine as never[] } });
				await db.collection('productVariants').deleteMany({ productId: { $in: mine } });
				await db.collection('productRelations').deleteMany({ sourceProductId: { $in: mine } });
				await db.collection('shopEvents').deleteMany({ name: { $regex: run } });
				await db.collection('coupons').deleteMany({ title: { $regex: run } });
				await db.collection('customers').deleteMany({ email: { $regex: `-${run.replace(' ', '-')}@` } });
				await db.collection('priceZones').deleteMany({ name: { $regex: run } });
				await db.collection('faqEntries').deleteMany({ 'question.en': { $regex: run } });
				await db.collection('searchDictionary').deleteMany({ 'name.en': { $regex: run } });
			}),
		);

		/** One picked product is deleted while the record names it, and comes back for the next case. */
		const withoutGone = async (work: () => Promise<void>): Promise<void> => {
			const row = await withDatabase((db) =>
				db.collection('products').findOneAndDelete({ _id: ids.gone as never }),
			);
			try {
				await work();
			} finally {
				if (row) await withDatabase((db) => db.collection('products').insertOne(row as never));
			}
		};
		/** Its chips are the kept product by its name and the deleted one in words; one more is picked. */
		const pickOneMore = async (page: Page, id: string, more = names.more): Promise<void> => {
			await expect(chips(page, id)).toHaveCount(2);
			await expect(chips(page, id).nth(0)).toContainText(names.kept);
			await expect(chips(page, id).nth(1)).toContainText(GONE);
			await pick(page, id, more);
			await expect(chips(page, id)).toHaveCount(3);
		};
		const event = (type: 'sale' | 'launch', setup: object) =>
			api.ok<{ id: string }>('POST', '/admin/events', {
				type,
				name: `${type} ${run}`,
				title: { en: `Offer ${run}`, bn: `Offer ${run}` },
				...setup,
			});

		test('a sale keeps every product with its own rule', async ({ page }) => {
			const rule = (value: number) => ({ kind: 'percent', value });
			const products = [
				{ productId: ids.kept, rule: rule(12) },
				{ productId: ids.gone, rule: rule(15) },
			];
			const { id } = await event('sale', { sale: { products } });
			await withoutGone(async () => {
				await open(page, `/event/edit/${id}`, /Discounts/);
				await pickOneMore(page, 'sale_products');
				await save(page, '#event_btn button, button#event_btn', `/admin/events/${id}`);
			});
			const { sale } = await api.ok<{ sale: { products: typeof products } }>('GET', `/admin/events/${id}`);
			expect(sale.products.slice(0, 2)).toMatchObject(products);
			expect(sale.products.map((line) => line.productId)).toEqual([ids.kept, ids.gone, ids.more]);
		});

		test('a launch keeps a product that is live already', async ({ page }) => {
			const { id } = await event('launch', { launch: { productIds: [ids.kept, ids.gone] } });
			await withoutGone(async () => {
				await open(page, `/event/edit/${id}`, /Items/);
				await pickOneMore(page, 'launch_products', names.draft);
				await save(page, '#event_btn button, button#event_btn', `/admin/events/${id}`);
			});
			const { launch } = await api.ok<{ launch: { productIds: string[] } }>('GET', `/admin/events/${id}`);
			expect(launch.productIds).toEqual([ids.kept, ids.gone, ids.draft]);
		});

		test('a product keeps what it is offered with', async ({ page }) => {
			// Three pickers, each searched, on the longest form there is: on CI's machine about a minute.
			test.setTimeout(120_000);
			const path = `/admin/catalog/products/${ids.form}`;
			const lists = ['relatedProductIds', 'upsellProductIds', 'crossSellProductIds'] as const;
			const form = await api.ok('GET', path);
			const { shippingCharges: _charges, metre: _metre, ...write } = form;
			await api.ok('POST', path, {
				...write,
				...Object.fromEntries(lists.map((list) => [list, [ids.kept, ids.gone]])),
			});
			await withoutGone(async () => {
				await open(page, `/product/edit/${ids.form}`, /Setup/);
				for (const list of ['related_products', 'upsell_products', 'cross_sell_products'])
					await pickOneMore(page, list);
				await save(page, '#product_btn button, button#product_btn', path);
			});
			const saved = await api.ok('GET', path);
			for (const list of lists) expect(saved[list], list).toEqual([ids.kept, ids.gone, ids.more]);
		});

		test('a product keeps a hidden option value with its pieces, and a lost one goes back on sale', async ({
			page,
		}) => {
			const { id } = await copyProduct(`shades-${run.replace(' ', '-')}`, 0);
			const code = `shade-${run.replace(' ', '-')}`;
			const value = (name: string, more: object = {}) => ({
				code: name.toLowerCase(),
				label: { en: name, bn: name },
				slug: name.toLowerCase(),
				...more,
			});
			/** The attribute's page, opened now and saved: it names the copy it read. */
			const settings = async (blue: object) => {
				const rows = await api.ok<{ code: string; updatedAt?: string }[]>('GET', '/admin/catalog/attributes');
				return api.ok('POST', '/admin/catalog/attributes', {
					expectedUpdatedAt: rows.find((row) => row.code === code)?.updatedAt ?? null,
					code,
					label: { en: `Shade ${run}`, bn: `Shade ${run}` },
					defaultRole: 'variation_axis',
					terms: [value('Red'), value('Blue', blue), value('Green')],
				});
			};
			const path = `/admin/catalog/products/${id}`;
			let blue = '';
			const now = async () => {
				const saved = await api.ok<{
					content: { optionGroups: { terms: { code: string }[] }[] };
					variants: { sku: string; available: boolean; quantity: number }[];
				}>('GET', path);
				return {
					values: saved.content.optionGroups[0]?.terms.map((term) => term.code),
					blue: saved.variants.find((row) => row.sku === blue),
				};
			};
			try {
				await settings({});
				await withDatabase((db) =>
					db
						.collection('products')
						.updateOne({ _id: id as never }, { $set: { type: 'variable', hsnCode: '5007' } }),
				);
				const { shippingCharges: _charges, metre: _metre, ...write } = await api.ok('GET', path);
				const term = (name: string, sortOrder: number) => ({
					code: name.toLowerCase(),
					label: { en: name, bn: name },
					isBase: false,
					addonTemplateIds: [],
					requiresMeasurements: false,
					sortOrder,
				});
				const optionGroups = [
					{
						attributeCode: code,
						label: { en: `Shade ${run}`, bn: `Shade ${run}` },
						semanticRole: 'variation_axis',
						displayStyle: 'rectangle',
						requiredSelection: true,
						defaultTermCode: null,
						terms: [term('Red', 0), term('Blue', 1)],
					},
				];
				await api.ok('POST', path, { ...write, content: { ...(write['content'] as object), optionGroups } });
				const row = await withDatabase((db) =>
					db
						.collection('productVariants')
						.findOneAndUpdate(
							{ productId: id, 'optionSelections.termCode': 'blue' },
							{ $set: { 'stock.quantity': 5 } },
						),
				);
				blue = String(row?.['sku']);
				await settings({ hidden: true });

				// The hidden value has its chip, and a save with one value more keeps it and its five pieces on sale.
				await open(page, `/product/edit/${id}`, /Inventory/);
				await expect(chips(page, 'values_0')).toHaveCount(2);
				await expect(chips(page, 'values_0').nth(1)).toContainText('Blue: hidden');
				const choose = async (picker: Locator, name: RegExp) => {
					await openDropdown(picker);
					await picker.locator('.select2-results__option', { hasText: name }).click();
					await page.keyboard.press('Escape');
				};
				await choose(box(page, 'values_0'), /^\s*Green\s*$/);
				await save(page, '#product_btn button, button#product_btn', path);
				expect(await now()).toMatchObject({
					values: ['red', 'blue', 'green'],
					blue: { available: true, quantity: 5 },
				});

				// Taken out on purpose, the pieces go off the shop.
				await open(page, `/product/edit/${id}`, /Inventory/);
				await chips(page, 'values_0')
					.filter({ hasText: 'Blue' })
					.locator('.select2-selection__choice__remove')
					.click();
				await save(page, '#product_btn button, button#product_btn', path);
				expect(await now()).toMatchObject({
					values: ['red', 'green'],
					blue: { available: false, quantity: 5 },
				});

				// Shown again in Attributes, picked again, and its variant set to Available: one save sells them again.
				await settings({});
				await open(page, `/product/edit/${id}`, /Inventory/);
				await choose(box(page, 'values_0'), /^\s*Blue\s*$/);
				// The switched-off variant is on the same tab all along; its SKU says which one it is.
				let at = '';
				await expect
					.poll(async () => {
						at = await page
							.locator('.accordion-item input[id^="sku"]')
							.evaluateAll(
								(all, sku) => all.find((one) => (one as HTMLInputElement).value === sku)?.id ?? '',
								blue,
							);
						return at;
					})
					.not.toBe('');
				const variant = page.locator('.accordion-item', { has: page.locator(`[id="${at}"]`) });
				const availability = variant.locator('app-form-fields', { hasText: 'Availability' }).locator('select2');
				await expect(availability).toContainText('Not available');
				await choose(availability, /^\s*Available\s*$/);
				await save(page, '#product_btn button, button#product_btn', path);
				expect(await now()).toMatchObject({
					values: ['red', 'green', 'blue'],
					blue: { available: true, quantity: 5 },
				});
			} finally {
				await withDatabase(async (db) => {
					await db.collection('products').deleteOne({ _id: id as never });
					await db.collection('productVariants').deleteMany({ productId: id });
					await db.collection('attributeDefinitions').deleteOne({ code });
				});
			}
		});

		test('a coupon keeps its products and its customers', async ({ page }) => {
			// A customer's name takes letters only, and a phone number belongs to one customer.
			const surname = run.replace(/[^a-z]/g, (one) => (one === ' ' ? '' : String.fromCharCode(97 + Number(one))));
			const customer = async (name: string, place: number) =>
				(
					await api.ok('POST', '/admin/customers', {
						displayName: `${name} ${surname}`,
						email: `${name.toLowerCase()}-${run.replace(' ', '-')}@example.test`,
						phone: `+91 9${String(Date.now() + place * 7_919).slice(-9)}`,
						activationChannels: ['email'],
					})
				).id as string;
			const [first, left, more] = [
				await customer('Asha', 1),
				await customer('Bina', 2),
				await customer('Chitra', 3),
			];
			const { id } = await api.ok<{ id: string }>('POST', '/admin/coupons', {
				code: `KEEP${Date.now().toString(36).toUpperCase()}`,
				title: `Coupon ${run}`,
				kind: 'percentOff',
				value: 10,
				enabled: false,
				scope: { kind: 'products', productIds: [ids.kept, ids.gone] },
				audience: { kind: 'customers', customerIds: [first, left] },
			});
			await withDatabase((db) =>
				db
					.collection('customers')
					.updateOne(
						{ email: `bina-${run.replace(' ', '-')}@example.test` },
						{ $set: { status: 'disabled' } },
					),
			);
			await withoutGone(async () => {
				await open(page, `/coupon/edit/${id}`, /Items/);
				await pickOneMore(page, 'cpn_products');
				await page.locator('a.nav-link', { hasText: /Who/ }).click();
				await expect(chips(page, 'cpn_buyers')).toHaveCount(2);
				await expect(chips(page, 'cpn_buyers').nth(0)).toContainText(`Asha ${surname}`);
				await expect(chips(page, 'cpn_buyers').nth(1)).toContainText('A customer who was deleted or disabled');
				await pick(page, 'cpn_buyers', `Chitra ${surname}`);
				await save(page, 'button:has-text("Save as draft")', `/admin/coupons/${id}`);
			});
			expect(await api.ok('GET', `/admin/coupons/${id}`)).toMatchObject({
				scope: { productIds: [ids.kept, ids.gone, ids.more] },
				audience: { customerIds: [first, left, more] },
			});
		});

		test('a price zone keeps the products of a rule', async ({ page }) => {
			const { id } = await api.ok<{ id: string }>('POST', '/admin/zones', {
				code: `KEEP-${run.replace(' ', '-').toUpperCase()}`.slice(0, 24),
				name: `Zone ${run}`,
				rules: [
					{
						id: 'r1',
						name: '10% off three products',
						enabled: true,
						scope: { tier: 'product', productIds: [ids.kept, ids.gone] },
						when: null,
						price: { kind: 'percentOffBase', base: 'regularSelling', percent: 10 },
						rounding: 'none',
						floorINR: null,
						ceilingINR: null,
						minQuantityPerLine: null,
						validFrom: null,
						validUntil: null,
					},
				],
			});
			await withoutGone(async () => {
				await open(page, `/zones/${id}`);
				await pickOneMore(page, 'zone_products_r1');
				// Three long names on the rule's card, and its switch and its bin are still within the screen.
				const card = page.locator('#zone_rule_r1');
				// The card is taller than a phone: its head is what is looked at.
				await card.locator('.srb-step-head').evaluate((element) => element.scrollIntoView({ block: 'center' }));
				await expect(card.locator('.srb-step-head .switch')).toBeInViewport({ ratio: 1 });
				await expect(card.locator('.srb-step-head [title="Delete"]')).toBeInViewport({ ratio: 1 });
				// Beside a long name the switch keeps the width of the card's other one, and so stays off the handle.
				const [inHead, below] = await card
					.locator('label.switch')
					.evaluateAll((all) => all.map((one) => one.clientWidth));
				expect(inHead).toBe(below);
				expect(await pastTheScreen(page)).toEqual([]);
				await save(page, 'button.btn-outline:has-text("Save")', `/admin/zones/${id}`);
			});
			const { rules } = await api.ok<{ rules: { scope: object }[] }>('GET', `/admin/zones/${id}`);
			expect(rules[0]?.scope).toMatchObject({ productIds: [ids.kept, ids.gone, ids.more] });
		});

		test('a question keeps its products', async ({ page }) => {
			const text = { en: `Question ${run}`, bn: `Question ${run}` };
			const { id } = await api.ok<{ id: string }>('POST', '/admin/catalog/faq', {
				question: text,
				answer: text,
				scope: 'product',
				productIds: [ids.kept, ids.gone],
			});
			await withoutGone(async () => {
				await open(page, '/faq');
				// The list is a table on a desktop and cards on a phone.
				const row = page.locator('tbody tr, #table_cards > *', { hasText: text.en });
				await row.locator('[title="Edit"]').click();
				await pickOneMore(page, 'productIds');
				await save(page, '#faq_btn button, button#faq_btn', `/admin/catalog/faq/${id}`);
			});
			const saved = await withDatabase((db) => db.collection('faqEntries').findOne({ _id: id as never }));
			expect(saved?.['productIds']).toEqual([ids.kept, ids.gone, ids.more]);
		});

		test('a search word names the deleted product, and is saved once it is taken out', async ({ page }) => {
			const { id } = await api.ok<{ id: string }>('POST', '/admin/search-terms', {
				name: { en: `Word ${run}`, bn: `Word ${run}` },
				productIds: [ids.kept, ids.gone],
			});
			const path = `/admin/search-terms/${id}`;
			await withoutGone(async () => {
				await open(page, `/search-term/edit/${id}`);
				await pickOneMore(page, 'products');
				const button = page.locator('#search_word_btn button, button#search_word_btn').first();
				const [refused] = await Promise.all([
					page.waitForResponse((one) => one.url().includes(path) && one.request().method() === 'POST'),
					button.click(),
				]);
				expect(refused.status()).toBe(400);
				await chips(page, 'products')
					.filter({ hasText: GONE })
					.locator('.select2-selection__choice__remove')
					.click();
				await expect(chips(page, 'products')).toHaveCount(2);
				await save(page, '#search_word_btn button, button#search_word_btn', path);
			});
			const { term } = await api.ok<{ term: { productIds: string[] } }>('GET', path);
			expect(term.productIds).toEqual([ids.kept, ids.more]);
		});
	});
