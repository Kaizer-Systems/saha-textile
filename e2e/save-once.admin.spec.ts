import { expect, test, type Page } from '@playwright/test';

import { AdminApi, ensureShopDetails } from './business-setup';
import { withDatabase } from './database';
import { cutAfterSending, said } from './lost-answer';
import { copyProduct } from './product-copy';
import { ADMIN } from './support';

/**
 * A form that adds something adds it once, on a laptop and on a phone: the API saves it, the network goes before the
 * answer is in, and the person presses Save again. With something changed in between, the page says what stands and adds
 * nothing.
 */

test.skip(!process.env['E2E_ADMIN_EMAIL'], 'needs `pnpm e2e:stack`');

/** Letters only, as a name takes them. */
const run = [...String(Date.now())].map((digit) => 'abcdefghij'[Number(digit)]).join('');
const saved = (collection: string, filter: Record<string, unknown>) =>
	withDatabase((db) => db.collection(collection).find(filter).toArray());

async function fillSupplier(page: Page, legalName: string): Promise<void> {
	await page.goto(`${ADMIN}/suppliers/create`, { waitUntil: 'networkidle' });
	await page.locator('#supplier_kind').selectOption('unregistered');
	await page.locator('#supplier_legal_name').fill(legalName);
	await page.locator('#supplier_line').fill('14 Tantipara Lane');
	await page.locator('#supplier_city').fill('Shantipur');
	await page.locator('#supplier_state').selectOption('19');
	await page.locator('#supplier_pin').fill('741404');
}

for (const { at, width, height, language } of [
	{ at: 'a laptop', width: 1440, height: 900, language: 'en' },
	{ at: 'a phone', width: 390, height: 844, language: 'bn' },
] as const) {
	test.describe(`Saved once, on ${at}`, () => {
		test.use({ viewport: { width, height }, contextOptions: { reducedMotion: 'reduce' } });
		const tag = `${run} ${language}`;

		test.beforeEach(async ({ page }) => {
			await page.addInitScript(
				(code) => localStorage.setItem('language', JSON.stringify({ code })),
				language as string,
			);
			// A supplier is saved against the shop's own State, which its details give.
			await ensureShopDetails(new AdminApi(page.request));
		});

		test('a supplier whose answer got lost is there once after Save is pressed again', async ({ page }) => {
			const legalName = `Lost Answer Looms ${tag}`;
			await fillSupplier(page, legalName);
			const cut = await cutAfterSending(page, '/admin/suppliers');
			await page.locator('#supplier_save').click();
			await expect(page.locator('.toast-error .toast-message').first()).toHaveText(
				said('admin', language, 'no_answer_once'),
			);
			const [first] = await saved('suppliers', { legalName: new RegExp(`^${legalName}$`, 'i') });
			expect([cut.sent(), Boolean(first)]).toEqual([1, true]);

			await page.locator('#supplier_save').click();
			await expect(page).toHaveURL(`${ADMIN}/suppliers/${String(first?._id)}`);
			expect(await saved('suppliers', { legalName: first?.['legalName'] })).toHaveLength(1);
		});

		test('an order changed after its answer got lost says which one was saved, and adds nothing', async ({
			page,
		}) => {
			const api = new AdminApi(page.request);
			const item = await copyProduct(`once-${language}`, 0);
			const supplier = await api.ok<{ id: string }>('POST', '/admin/suppliers', {
				legalName: `Changed Order Looms ${tag}`,
				shortName: '',
				kind: 'unregistered',
				gstin: null,
				pan: null,
				stateCode: '19',
				address: { line: '14 Tantipara Lane', city: 'Shantipur', pin: '741404' },
				contactName: null,
				phone: null,
				email: null,
				paymentTermsDays: 15,
				notes: null,
			});
			const orders = () => saved('purchaseOrders', { supplierId: supplier.id });

			await page.goto(`${ADMIN}/purchase-orders/create?supplier=${supplier.id}`, { waitUntil: 'networkidle' });
			await page.locator('app-line-search input').fill(item.sku);
			await page.locator('app-line-search [role="option"]', { hasText: item.sku }).click();
			const line = page.locator('tbody tr', { hasText: item.sku });
			await line.locator('input').nth(0).fill('4');
			await line.locator('input').nth(1).fill('1500');
			await page.locator('#po_note').fill('In bales of two');
			await cutAfterSending(page, '/admin/purchase-orders');
			await page.locator('#po_save').click();
			await expect(page.locator('.toast-error .toast-message').first()).toHaveText(
				said('admin', language, 'no_answer_once'),
			);
			const [first] = await orders();
			expect(first).toBeTruthy();

			await line.locator('input').nth(0).fill('6');
			await page.locator('#po_save').click();
			const words = said('admin', language, 'refused_once_saved_already', { number: String(first?.['number']) });
			await expect(page.locator('.toast-error', { hasText: words })).toBeVisible();
			expect(await orders()).toEqual([first]);
		});

		test('a matching rule, which its page saves with PUT, is there once too after its answer got lost', async ({
			page,
		}) => {
			const words = `LOST ANSWER ${tag}`;
			const rules = () => saved('bankMatchRules', { words: new RegExp(`^${words}$`, 'i') });
			await page.goto(`${ADMIN}/accounts/banks/matching-rules`, { waitUntil: 'networkidle' });
			await page.locator('#bank_rule_add').click();
			await page.locator('#bank_rule_words').fill(words);
			const cut = await cutAfterSending(page, '/admin/accounts/banks/matching-rules', 'PUT');
			await page.locator('#bank_rule_save').click();
			await expect(page.locator('.toast-error').first()).toBeVisible();
			expect([cut.sent(), (await rules()).length]).toEqual([1, 1]);

			await page.locator('#bank_rule_save').click();
			await expect(page.locator('#bank_rule_words')).toBeHidden();
			await expect(page.locator('tbody tr', { hasText: new RegExp(words, 'i') })).toHaveCount(1);
			expect(await rules()).toHaveLength(1);
		});

		test('a new form is another save, with the same words in it', async ({ page }) => {
			const legalName = `Twice Meant Looms ${tag}`;
			for (const times of [1, 2]) {
				await fillSupplier(page, legalName);
				await page.locator('#supplier_save').click();
				await expect(page).toHaveURL(/\/suppliers\/sup_[^/]+$/);
				const found = await saved('suppliers', { legalName: new RegExp(`^${legalName}$`, 'i') });
				expect(found).toHaveLength(times);
			}
		});
	});
}
