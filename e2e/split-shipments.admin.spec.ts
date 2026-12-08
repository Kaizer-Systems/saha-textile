import { expect, test, type Page } from '@playwright/test';

import { COOKIE_POLICY_VERSION } from '../apps/storefront/src/app/core/consent/cookie-catalogue';
import { withDatabase } from './database';
import { ADMIN, API_URL, SHOP } from './support';

/**
 * Split shipments on the real screens (owner OD11, picture brief approved 28 Nov): an order of two pieces ships
 * one now and one later, the order page and the shop's order page show each parcel, and Delivered for the whole
 * order waits for the last parcel. `OD11_SHOTS` (a folder) also saves each screen for comparing with the brief.
 */

const run = Date.now().toString(36);
const SHOTS = process.env['OD11_SHOTS'];

async function shot(page: Page, name: string, fullPage = true): Promise<void> {
	if (!SHOTS) return;
	// A popup fades in: let it finish so the picture shows it, not the page through it.
	await page.waitForTimeout(600);
	await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage });
}

/**
 * A seeded shopper who can sign in to the shop with a one-time code, with a saved address, and whom no other spec
 * uses. A customer made in the admin can't sign in until they activate their account.
 */
const BUYER = { name: 'Kavya Sharma', email: 'kavya.sharma.013@example.com' };

async function typeInPicker(page: Page, text: string): Promise<void> {
	const field = page.locator('.select2-search__field');
	for (const key of text) {
		await field.press(key);
		await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => setTimeout(done, 0))));
	}
	await expect(field).toHaveValue(text);
}

const popup = (page: Page) => page.locator('.modal-content');

async function moveTo(page: Page, status: string): Promise<void> {
	await page.getByRole('button', { name: /Update status/i }).click();
	await popup(page)
		.locator('.dropdown-item', { hasText: new RegExp(`^\\s*${status}`) })
		.click();
	await popup(page)
		.locator('.modal-footer .btn', { hasText: new RegExp(`Mark as ${status}`, 'i') })
		.click();
	await expect(popup(page)).toHaveCount(0);
}

test.describe('Split shipments (OD11)', () => {
	test.describe.configure({ mode: 'serial' });

	test('ships two pieces in two parcels and shows each on the admin and shop order pages', async ({
		page,
		browser,
	}) => {
		test.setTimeout(240_000);
		const buyer = BUYER;

		// An order of two products, paid by UPI, packed.
		await page.goto(`${ADMIN}/order/create`);
		await page.waitForLoadState('networkidle');
		await page.locator('app-order-buyer-card .select2-selection').click();
		await typeInPicker(page, buyer.email);
		await page.locator('.select2-results__option', { hasText: buyer.name }).click();
		const add = page.locator('app-order-product-card button.add-button:not([disabled])');
		await add.nth(0).click();
		await expect(page.locator('.cart-listing li')).toHaveCount(1);
		await add.nth(1).click();
		await expect(page.locator('.cart-listing li')).toHaveCount(2);
		await page.locator('a.payment-btn', { hasText: /checkout/i }).click();
		await expect(page.locator('.delivery-address-box').first()).toBeVisible();
		await page.locator('#pay_upi').check();
		await page.locator('#pay_ref_ck').fill('402112345678');
		await page.locator('button.payment-btn').click();
		await expect(page).toHaveURL(/\/order\/details\//);
		const orderNumber = ((await page.locator('body').innerText()).match(/ST-\d{4}-\d{6}/) ?? [''])[0];
		// Demo stock is seeded with no cost, and a piece with no recorded cost is never shipped at ₹0: these two get
		// a cost as if bought (test data in this database only).
		const orderId = new URL(page.url()).pathname.split('/').at(-1) ?? '';
		const detail = (await (await page.request.get(`${API_URL}/admin/orders/${orderId}`)).json()) as {
			order: { lines: { productId: string }[] };
		};
		await withDatabase(async (db) => {
			const productIds = detail.order.lines.map((line) => line.productId);
			const variants = await db
				.collection('productVariants')
				.find({ productId: { $in: productIds } })
				.toArray();
			expect(variants.length).toBeGreaterThan(0);
			await db.collection('inventoryCostLayers').insertMany(
				variants.map((variant) => ({
					_id: `layer_od11_${run}_${String(variant['_id'])}`,
					variantId: String(variant['_id']),
					sourceType: 'purchase_invoice',
					sourceNumber: `OD11-TEST-${run}`,
					unitCostINR: 4_200,
					quantityReceived: 20,
					quantityRemaining: 20,
					receivedAt: new Date('2026-11-01T00:00:00.000Z'),
				})) as never[],
			);
		});
		await moveTo(page, 'Processing');
		// Every piece is ticked on the Pack list, one at a time (each tick saves and redraws the list).
		const boxes = page.getByRole('checkbox', { name: /^Packed: / });
		await expect(boxes).toHaveCount(2);
		for (let i = 0; i < 2; i += 1) {
			await boxes.nth(i).check();
			await expect(page.getByText(`${i + 1} of 2 ticked`)).toBeVisible();
		}
		await moveTo(page, 'Packed');

		// A1: every piece still here is filled in; A2: lowering one splits the order and shows the ₹0 charge.
		await page.getByRole('button', { name: /Update status/i }).click();
		await popup(page)
			.locator('.dropdown-item', { hasText: /^\s*Shipped/ })
			.click();
		const counts = popup(page).locator('input[id^="parcel_count_"]');
		await expect(counts).toHaveCount(2);
		await expect(popup(page)).toContainText('Pieces in this parcel');
		await expect(popup(page).locator('#parcel_extra')).toHaveCount(0);
		await page.locator('#ship_courier').fill('DTDC');
		await page.locator('#ship_tracking').fill('D47512398');
		await shot(page, 'a1-ship-one-parcel', false);
		await counts.nth(1).fill('0');
		await expect(popup(page).locator('#parcel_extra')).toHaveValue('0');
		await expect(popup(page)).toContainText('1 of 2 items shipped');
		await shot(page, 'a2-ship-split', false);
		await popup(page)
			.locator('.modal-footer .btn', { hasText: /Mark as Shipped/i })
			.click();
		await expect(popup(page)).toHaveCount(0);

		// A8: the order page after the split; A5: Delivered waits for the piece still here.
		await expect(page.locator('body')).toContainText('1 of 2 items shipped');
		await expect(page.locator('body')).toContainText('Waiting for a parcel');
		await expect(page.getByRole('button', { name: /Send another parcel/i })).toBeVisible();
		await expect(page.getByText('Still at the shop')).toBeVisible();
		await shot(page, 'a8-order-page-split');
		await page.setViewportSize({ width: 820, height: 1180 });
		await shot(page, 'a8t-order-page-tablet');
		await page.setViewportSize({ width: 1440, height: 1000 });
		await page.getByRole('button', { name: /Update status/i }).click();
		await expect(popup(page)).toContainText('Some pieces aren’t in a parcel yet');
		await shot(page, 'a5-delivered-waits', false);
		await popup(page).locator('.btn-close').click();

		// A11 (Q2 B): the cancel popup for pieces still here, opened and left.
		await page.getByRole('button', { name: /Cancel these pieces/i }).click();
		await expect(popup(page)).toContainText('Cancel pieces still at the shop');
		await shot(page, 'a11-cancel-pieces-popup', false);
		await popup(page).locator('.btn-close').click();

		// A3: send the other piece as parcel 2.
		await page.getByRole('button', { name: /Send another parcel/i }).click();
		await page.locator('#ship_courier').fill('Delhivery');
		await page.locator('#ship_tracking').fill('14329987650012');
		await expect(popup(page)).toContainText('2 of 2 shipped');
		await shot(page, 'a3-send-another-parcel', false);
		await popup(page)
			.locator('.modal-footer .btn', { hasText: /Send parcel P2/i })
			.click();
		await expect(popup(page)).toHaveCount(0);
		await expect(page.locator('body')).toContainText('2 of 2 items shipped');

		// v5 § 7.3: the orders list's line under the status says where the pieces are.
		await page.goto(`${ADMIN}/order`);
		await page.waitForLoadState('networkidle');
		await expect(page.locator('body')).toContainText('2 on the way');
		await shot(page, 'a9-orders-list', false);
		await page.goBack();
		await page.waitForLoadState('networkidle');

		// A4: update parcel 1 and mark it delivered; the order stays Shipped with parcel 2 still out.
		await page.getByTitle('Update this parcel').first().click();
		await expect(popup(page)).toContainText('This parcel’s status');
		await shot(page, 'a4-update-parcel', false);
		// Delivered is chosen unless staff may set Out for delivery (the setting), which then comes first.
		const footer = popup(page).locator('.modal-footer .btn').last();
		if (!/Mark P1 delivered/i.test(await footer.innerText()))
			await popup(page)
				.locator('.dropdown-item', { hasText: /^\s*Delivered/ })
				.click();
		await popup(page)
			.locator('.modal-footer .btn', { hasText: /Mark P1 delivered/i })
			.click();
		await expect(popup(page)).toHaveCount(0);
		await expect(page.locator('body')).toContainText('1 of 2 delivered');

		// S2 on the shop: the shopper's own order page, part delivered, at three sizes.
		const shop = await browser.newContext({ ignoreHTTPSErrors: true, viewport: { width: 1440, height: 1000 } });
		await shop.addCookies([
			{
				name: 'st_consent',
				value: encodeURIComponent(
					JSON.stringify({
						id: '3f0e8f6e-7f1b-4c55-9a55-1d9f6e1a0002',
						version: COOKIE_POLICY_VERSION,
						savedAt: '2026-11-07T00:00:00.000Z',
						categories: {
							functional: true,
							analytics: false,
							targeting: false,
							marketing: false,
							promotional: false,
						},
					}),
				),
				domain: 'localhost',
				path: '/',
			},
		]);
		const shopper = await shop.newPage();
		await shopper.addInitScript(() => sessionStorage.setItem('st_newsletter_shown', '1'));
		await shopper.goto(`${SHOP}/en/auth/login`);
		await shopper.waitForLoadState('networkidle');
		await shopper.locator('#email').fill(buyer.email);
		await shopper.getByRole('button', { name: /one-time code/i }).click();
		await shopper.locator('#login_btn').click();
		await shopper.locator('input[formcontrolname="code"]').fill('123456');
		await shopper.locator('#login_btn').click();
		await expect(shopper).not.toHaveURL(/auth\/login/);
		await shopper.goto(`${SHOP}/en/account/order/details/${orderNumber}`);
		await expect(shopper.locator('body')).toContainText('Parcel 1 of 2');
		await expect(shopper.locator('body')).toContainText('1 of 2 items delivered · 2 parcels');
		await shot(shopper, 's2-shop-computer');
		await shopper.setViewportSize({ width: 820, height: 1180 });
		await shot(shopper, 's2-shop-tablet');
		await shopper.setViewportSize({ width: 390, height: 844 });
		await shot(shopper, 's2-shop-phone');
		await shop.close();

		// The last parcel delivered makes the order Delivered by itself.
		await page.getByTitle('Update this parcel').first().click();
		if (!/Mark P2 delivered/i.test(await popup(page).locator('.modal-footer .btn').last().innerText()))
			await popup(page)
				.locator('.dropdown-item', { hasText: /^\s*Delivered/ })
				.click();
		await popup(page)
			.locator('.modal-footer .btn', { hasText: /Mark P2 delivered/i })
			.click();
		await expect(popup(page)).toHaveCount(0);
		await expect(page.locator('body')).toContainText('2 of 2 delivered');
		await shot(page, 'a8-order-page-delivered');
	});
});
