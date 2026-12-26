import { expect, test } from '@playwright/test';

import { withDatabase } from './database';
import { copyProduct } from './product-copy';
import { ADMIN } from './support';

/**
 * Purchases and stock on the real admin screens (purchases brief x02, F01–F03). Items the
 * tests need are copies of a live demo product with their own SKU, so nothing another spec reads
 * is changed. The e2e test administrator is the first administrator: the super admin.
 */

test.describe('Settings › Purchases and stock (x02)', () => {
	test('shows the four steps, lets the super admin change them, and refuses a figure out of range', async ({
		page,
	}) => {
		await page.goto(`${ADMIN}/setting/purchases`);
		for (const step of ['draft', 'check', 'post', 'payment']) {
			await expect(page.locator(`#step_role_${step}`)).toBeEnabled();
		}
		await expect(page.locator('#step_different_draft')).toHaveCount(0);
		await expect(page.locator('#step_different_post')).toBeEnabled();
		const floor = page.locator('#set_margin_floor');
		await floor.fill('140');
		await expect(page.locator('#purchase_settings_save')).toBeDisabled();
		await floor.fill('25');
		await page.locator('#purchase_settings_save').click();
		await expect(page.locator('.toast-success, .toast-message').first()).toBeVisible();
		await page.reload();
		await expect(page.locator('#set_margin_floor')).toHaveValue('25');
		await page.locator('#set_margin_floor').fill('20');
		await page.locator('#purchase_settings_save').click();
	});
});

test.describe('Product and category forms (F01–F03)', () => {
	test('the Inventory tab shows stock as figures with its buttons, and Sold by is fixed once there is stock', async ({
		page,
	}) => {
		const item = await copyProduct('inventory', 7);
		await page.goto(`${ADMIN}/product/edit/${item.id}?tab=inventory`);
		await expect(page.locator('#stock_figures')).toContainText('7');
		await expect(page.locator('#stock_figures')).toContainText('free to sell');
		await expect(page.locator('#sold_by')).toBeDisabled();
		await expect(page.locator('#stock_status_shown')).toHaveValue('In stock');
		// Adjust opens the stock popup in place.
		await page
			.locator('#stock_figures')
			.getByRole('button', { name: /Adjust/ })
			.click();
		await expect(page.locator('#adjust_popup_title')).toBeVisible();
	});

	test('refuses an HSN that is not 4, 6 or 8 digits before saving', async ({ page }) => {
		const item = await copyProduct('hsn', 0);
		await page.goto(`${ADMIN}/product/edit/${item.id}?tab=setup`);
		// Type only once the saved product has filled the form; on a slow run its answer otherwise
		// lands after the typing and puts the saved HSN back.
		await page.waitForLoadState('networkidle');
		const hsn = page.locator('#hsn_code');
		await expect(hsn).toBeEditable();
		await hsn.fill('54');
		await expect(page.getByText('An HSN has 4, 6 or 8 digits.').first()).toBeVisible();
		await hsn.fill('520811');
		await expect(page.getByText('An HSN has 4, 6 or 8 digits.')).toHaveCount(0);
	});

	test('Can be returned is a switch that follows the main category until flipped; the Status tab has none (H2)', async ({
		page,
	}) => {
		const item = await copyProduct('ret', 0);
		await page.goto(`${ADMIN}/product/edit/${item.id}?tab=setup`);
		await page.waitForLoadState('networkidle');
		const note = page.locator('#can_be_returned_note');
		await expect(note).toContainText('Follows');
		await expect(page.locator('#returnable_follow_again')).toHaveCount(0);
		const before = await page.locator('#can_be_returned').isChecked();
		await page.locator('label.switch:has(#can_be_returned)').click();
		await expect(page.locator('#can_be_returned')).toBeChecked({ checked: !before });
		await expect(note).toContainText('Set for this product');
		await page.locator('#returnable_follow_again').click();
		await expect(note).toContainText('Follows');
		await expect(page.locator('#can_be_returned')).toBeChecked({ checked: before });
		await page.goto(`${ADMIN}/product/edit/${item.id}?tab=status`);
		await expect(page.getByText('Enable to make the product eligible for returns')).toHaveCount(0);
	});

	test('a metre product asks for its cut and weight per metre', async ({ page }) => {
		const item = await copyProduct('metre-form', 0);
		await page.goto(`${ADMIN}/product/edit/${item.id}?tab=inventory`);
		// Choose only once the saved product has loaded: its arrival fills every field again, "sold by" too. Its SKU
		// shows when it has; on CI's slower machine an idle network came first and the choice was undone (5 Dec).
		await expect(page.locator('#sku')).toHaveValue(item.sku);
		await expect(async () => {
			await page.locator('#sold_by').selectOption('metre');
			await expect(page.locator('#shortest_cut')).toBeVisible({ timeout: 1_000 });
		}).toPass({ timeout: 15_000 });
		await expect(page.locator('#shortest_cut')).toHaveValue('1.0');
		await expect(page.locator('#weight_per_metre')).toBeVisible();
		await page.locator('#add_quick_length').click();
		await expect(page.locator('#quick_length_0')).toBeVisible();
	});

	test('a changed category HSN asks about the products that follow it', async ({ page }) => {
		const category = await withDatabase(async (db) => {
			const product = await db.collection('products').findOne({ 'categoryIds.0': { $exists: true } });
			const id = (product?.['categoryIds'] as string[])[0] as string;
			await db.collection('categories').updateOne({ _id: id as never }, { $set: { hsnCode: '5007' } });
			await db.collection('products').updateMany({ 'categoryIds.0': id }, { $set: { hsnCode: '5007' } });
			return id;
		});
		await page.goto(`${ADMIN}/category/edit/${category}`);
		await expect(page.locator('#category_hsn')).toHaveValue('5007');
		await page.locator('#category_hsn').fill('5208');
		await page.locator('#category_btn button, button#category_btn').first().click();
		await expect(page.locator('#confirm_popup_title')).toHaveText('Also update the products?');
		await expect(page.locator('#confirm_popup_no')).toHaveText('Only the category');
		await page.locator('#confirm_popup_no').click();
		await expect
			.poll(() =>
				withDatabase(
					async (db) => (await db.collection('categories').findOne({ _id: category as never }))?.['hsnCode'],
				),
			)
			.toBe('5208');
	});
});
