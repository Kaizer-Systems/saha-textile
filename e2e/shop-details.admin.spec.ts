import { type Page, expect, test } from '@playwright/test';

import { AdminApi, SHOP_GSTIN, ensureShopDetails } from './business-setup';
import { withDatabase } from './database';
import { ADMIN, ADMIN_STATE } from './support';

/**
 * Settings › Shop details and the pages its details are typed on, on the real admin (purchases brief R3-1, X04–X04D;
 * "When a detail changes", approved 2026-12-31, picture 10): the names, the GSTIN and the address are text with the page
 * they are changed on, the phone and the email are typed here. The e2e administrator holds Edit shop details. The GSTINs
 * are real-format test numbers (right check digits).
 */

const HOME_OTHER_ENTITY = '19AAPFS4821K2ZL';
const MAHARASHTRA = '27AAPFS4821K1ZP';

const save = (page: Page) => page.locator('#shop_details_save');
const toast = (page: Page) => page.locator('.toast-success, .toast-message').first();
const popup = (page: Page) => page.locator('ngb-modal-window');

test.describe('Settings › Shop details (x04–x04d)', () => {
	test.describe.configure({ mode: 'serial' });

	test.beforeAll(async ({ browser }) => {
		const context = await browser.newContext({ storageState: ADMIN_STATE });
		await ensureShopDetails(new AdminApi(context.request));
		await context.close();
		// What is typed on the page itself starts empty.
		await withDatabase((db) => db.collection('shopDetails').deleteMany({}));
	});

	test('shows what is typed elsewhere with the way there, and keeps the phone and the email', async ({ page }) => {
		await page.goto(`${ADMIN}/setting/shop-details`);
		await expect(page.locator('#shop_gstin')).toHaveText(SHOP_GSTIN);
		await expect(page.locator('#shop_state')).toHaveText('West Bengal (19)');
		await expect(page.locator('#shop_pan')).toHaveText('AAPFS4821K');
		await expect(page.locator('.mega-form input')).toHaveCount(2);
		await expect(save(page)).toBeDisabled();

		await page.locator('#shop_phone').fill('4000');
		await page.locator('#shop_phone').blur();
		await expect(page.getByText('with 8 to 15 digits')).toBeVisible();
		await expect(save(page)).toBeDisabled();
		await page.locator('#shop_phone').fill('+91 33 4000 0000');
		await page.locator('#shop_email').fill('accounts@shop.example.test');
		await save(page).click();
		await expect(toast(page)).toBeVisible();
		await page.reload();
		await expect(page.locator('#shop_phone')).toHaveValue('+91 33 4000 0000');
		await expect(page.locator('#shop_details_history')).toContainText('Last changed');

		// Cancel puts back what is saved.
		await page.locator('#shop_email').fill('');
		await page.locator('#shop_details_cancel').click();
		await expect(page.locator('#shop_email')).toHaveValue('accounts@shop.example.test');

		await page.getByRole('link', { name: 'Changed in Settings › Locations' }).click();
		await expect(page).toHaveURL(/\/setting\/locations$/);
	});

	test('another GSTIN asks where it is typed (x04b), and Cancel keeps the old one', async ({ page }) => {
		const ask = async (gstin: string) => {
			await page.goto(`${ADMIN}/setting/gst-registrations`);
			await page.locator('tr', { hasText: SHOP_GSTIN }).getByTitle('Edit').click();
			await page.locator('#gst_gstin').fill(gstin);
			await page.locator('#gst_save').click();
			await expect(popup(page)).toContainText("Change the shop's GSTIN?");
			await expect(popup(page)).toContainText(`${SHOP_GSTIN} → ${gstin}`);
		};
		// Same State, new registration: the question says the State and tax stay.
		await ask(HOME_OTHER_ENTITY);
		await expect(popup(page)).toContainText('West Bengal (19), unchanged');
		await expect(popup(page)).toContainText('Documents already sent: keep the old details');
		await popup(page).getByRole('button', { name: 'Cancel' }).click();
		await expect(popup(page)).toHaveCount(0);
		// What was typed stays in the form; nothing is saved.
		await expect(page.locator('#gst_gstin')).toHaveValue(HOME_OTHER_ENTITY);

		// Another State: the question names the move.
		await ask(MAHARASHTRA);
		await expect(popup(page)).toContainText('West Bengal (19) → Maharashtra (27)');
		await popup(page).getByRole('button', { name: 'Cancel' }).click();
		await page.goto(`${ADMIN}/setting/shop-details`);
		await expect(page.locator('#shop_gstin')).toHaveText(SHOP_GSTIN);
	});

	test('a save over a newer copy is refused with who saved, and keeps what was typed', async ({ page, browser }) => {
		await page.goto(`${ADMIN}/setting/shop-details`);
		await expect(page.locator('#shop_phone')).toHaveValue('+91 33 4000 0000');

		// A second tab saves first; this page, still holding the older copy, is then refused.
		const other = await browser.newPage({ storageState: await page.context().storageState() });
		await other.goto(`${ADMIN}/setting/shop-details`);
		await other.locator('#shop_phone').fill('+91 33 4000 1111');
		await save(other).click();
		await expect(toast(other)).toBeVisible();
		await other.close();

		await page.locator('#shop_email').fill('office@shop.example.test');
		await save(page).click();
		await expect(page.locator('#shop_details_error')).toContainText('Reload the page to see it');
		await expect(page.locator('#shop_email')).toHaveValue('office@shop.example.test');
		await page.reload();
		await expect(page.locator('#shop_phone')).toHaveValue('+91 33 4000 1111');
	});

	test('without Edit shop details the page is read only (x04d)', async ({ page }) => {
		await page.route('**/admin/settings/shop-details', async (route) => {
			const response = await route.fetch();
			const body = (await response.json()) as Record<string, unknown>;
			await route.fulfill({ response, json: { ...body, canEdit: false } });
		});
		await page.goto(`${ADMIN}/setting/shop-details`);
		await expect(page.locator('#shop_details_read_only')).toContainText('Read only.');
		await expect(page.locator('#shop_phone')).toHaveAttribute('readonly', '');
		await expect(save(page)).toHaveCount(0);
		await expect(page.locator('#shop_gstin')).toHaveText(SHOP_GSTIN);
	});
});
