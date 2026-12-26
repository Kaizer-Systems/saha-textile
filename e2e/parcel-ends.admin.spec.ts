import { expect, test, type BrowserContext, type Locator, type Page } from '@playwright/test';

import { COOKIE_POLICY_VERSION } from '../apps/storefront/src/app/core/consent/cookie-catalogue';
import { AdminApi, ensureShopMakesTaxInvoices, giveHsnAndCost, indianToday } from './business-setup';
import { withDatabase } from './database';
import { moveOrder, packFromNotes, placeOrder } from './order-steps';
import { ADMIN, ADMIN_STATE, SHOP, signInWithCode } from './support';

/**
 * How a parcel ends when it never reaches the buyer (audit A-37, C4-3.12): it came back to us, or the courier lost or
 * damaged it. The order then reads Not delivered, on the order page, in the orders list and on the shopper's own order
 * page. A parcel marked so by mistake is set back to Shipped with a reason, once no credit note rests on it.
 *
 * It needs a parcel on its way, which only a stock-out note's tax invoice gives, so it runs with the specs that pack
 * (`admin-tax-invoices`).
 */

const PRODUCT = 'prd_1003';
/** A seeded shopper with a saved address, whom no other spec signs in or buys for. */
const BUYER = { customerId: 'cus_seed_050', savedAddressId: 'addr_seed_050', email: 'vikram.gupta.050@example.com' };

/** The Shipments card's row of the order's one parcel (the table, drawn from 768px up). */
const parcelRow = (page: Page): Locator =>
	page.locator('.card', { hasText: 'Shipments' }).locator('table tbody tr', { hasText: 'DTDC' });

/** The order's status strip: every box it draws, in order; the reached ones carry `active`. */
const lastBox = (page: Page): Locator => page.locator('.tracking-panel ul > li').last();

/** The order's History, newest first. A parcel's step and the order's status it changes are two rows of one moment. */
const history = (page: Page): Locator =>
	page.locator('.card-body', { has: page.locator('h5', { hasText: /^\s*History\s*$/ }) }).locator(':scope > ul > li');

/** "Set back to Shipped" on the parcel, with its reason; the pop-up stays open when the server refuses. */
async function setBack(page: Page, reason: string): Promise<Locator> {
	await parcelRow(page).getByTitle('Set back to Shipped').click();
	const popup = page.locator('.modal-content');
	await expect(popup.locator('#reason_popup_title')).toHaveText('Set back to Shipped');
	await popup.locator('#reason_popup_text').fill(reason);
	await popup.locator('#reason_popup_confirm').click();
	return popup;
}

test.describe('A parcel that never reaches the buyer', () => {
	test.describe.configure({ mode: 'serial' });

	let context: BrowserContext;
	let api: AdminApi;
	let orderId = '';
	let orderNumber = '';
	let shipmentId = '';

	test.beforeAll(async ({ browser }) => {
		context = await browser.newContext({ storageState: ADMIN_STATE });
		api = new AdminApi(context.request);
		await ensureShopMakesTaxInvoices(api);
		await giveHsnAndCost([PRODUCT], `ends_${Date.now().toString(36)}`);
		orderId = await placeOrder(api, {
			buyer: { kind: 'person', customerId: BUYER.customerId },
			savedAddressId: BUYER.savedAddressId,
			productId: PRODUCT,
		});
		await moveOrder(api, orderId, 'processing');
		await packFromNotes(api, orderId);
		await moveOrder(api, orderId, 'shipped', {
			shipped: { courierName: 'DTDC', trackingNumber: 'D47512399', shippedOn: indianToday() },
		});
		const detail = await api.ok<{ order: { status: string; orderNumber: string }; shipments: { id: string }[] }>(
			'GET',
			`/admin/orders/${orderId}`,
		);
		expect(detail.order.status).toBe('shipped');
		orderNumber = detail.order.orderNumber;
		shipmentId = detail.shipments[0]?.id as string;
	});

	test.afterAll(() => context.close());

	test('“Returned to us” drafts the credit note, and the order reads Not delivered on its page and in the list', async ({
		page,
	}) => {
		await page.goto(`${ADMIN}/order/details/${orderId}`);
		await expect(lastBox(page)).toContainText('Delivered');
		await page.getByRole('button', { name: 'Returned to us: make the credit note' }).click();
		// The credit note it drafted opens, for a person to check and issue.
		await expect(page).toHaveURL(/\/accounts\/credit-notes\//);
		await expect(page.locator('#cn_issue')).toBeVisible();

		await page.goto(`${ADMIN}/order/details/${orderId}`);
		await expect(parcelRow(page)).toContainText('Came back to us');
		await expect(parcelRow(page)).toContainText(/Came back \d{1,2} \w+/);
		await expect(parcelRow(page).getByTitle('Update this parcel')).toHaveCount(0);
		await expect(lastBox(page)).toContainText('Not delivered');
		await expect(lastBox(page)).toHaveClass(/active/);
		await expect(history(page).nth(0)).toContainText('Not delivered');
		await expect(history(page).nth(1)).toContainText(/\/P1 · Came back to us/);
		await expect(page.locator('.card', { hasText: 'Returns and credit notes' })).toContainText(
			/Credit note · parcel came back\s*Draft/,
		);
		await expect(page.getByRole('button', { name: 'Returned to us: make the credit note' })).toHaveCount(0);

		await page.goto(`${ADMIN}/order`);
		await page.waitForLoadState('networkidle');
		await page.locator('#role-search').fill(orderNumber);
		await expect(page.locator('table tbody tr', { hasText: orderNumber })).toContainText('Not delivered');
	});

	test('the shopper’s own order page ends at Not delivered, with no step still to come', async ({ browser }) => {
		const shop = await browser.newContext({ ignoreHTTPSErrors: true });
		try {
			await shop.addCookies([
				{
					name: 'st_consent',
					value: encodeURIComponent(
						JSON.stringify({
							id: '3f0e8f6e-7f1b-4c55-9a55-1d9f6e1a0003',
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
			const page = await shop.newPage();
			await page.addInitScript(() => sessionStorage.setItem('st_newsletter_shown', '1'));
			await page.goto(`${SHOP}/en/auth/login`);
			await signInWithCode(page, BUYER.email);
			await expect(page).not.toHaveURL(/auth\/login/);
			await page.goto(`${SHOP}/en/account/order/details/${orderNumber}`);
			// The order's own strip, then the parcel's, which says how it ended.
			const strips = page.locator('.tracking-panel');
			const ends = (strip: Locator) => strip.locator('ul > li').last();
			await expect(ends(strips.nth(0))).toContainText('Not delivered');
			await expect(ends(strips.nth(0))).toHaveClass(/cancelled-box/);
			await expect(ends(strips.nth(1))).toContainText('Came back to us');
			await expect(page.locator('.tracking-panel ul > li', { hasText: /^\s*Delivered\s*$/ })).toHaveCount(0);
		} finally {
			await shop.close();
		}
	});

	test('it is set back to Shipped with a reason, once its credit note is gone', async ({ page }) => {
		await page.goto(`${ADMIN}/order/details/${orderId}`);
		// The draft still stands: the pop-up says what to undo first, and nothing changes.
		const refused = await setBack(page, 'The courier scanned the wrong parcel');
		await expect(refused).toContainText('A credit note was made for this parcel. Undo that credit note first');
		await refused.locator('.btn-close').click();
		await expect(parcelRow(page)).toContainText('Came back to us');

		await page
			.locator('.card', { hasText: 'Returns and credit notes' })
			.locator('tr', { hasText: 'parcel came back' })
			.locator('a')
			.click();
		await page.locator('#cn_delete').click();
		await expect(page).toHaveURL(new RegExp(`/order/details/${orderId}`));

		const popup = await setBack(page, 'The courier scanned the wrong parcel');
		await expect(popup).toHaveCount(0);
		await expect(parcelRow(page)).toContainText('Shipped');
		await expect(parcelRow(page)).not.toContainText('Came back');
		await expect(parcelRow(page).getByTitle('Update this parcel')).toBeVisible();
		await expect(parcelRow(page).getByTitle('Set back to Shipped')).toHaveCount(0);
		await expect(lastBox(page)).toContainText('Delivered');
		await expect(lastBox(page)).not.toHaveClass(/active/);
		await expect(history(page).nth(0)).toContainText('Shipped');
		await expect(history(page).nth(1)).toContainText('set back from “Came back to us”');
		await expect(history(page).nth(1)).toContainText('The courier scanned the wrong parcel');
		const order = await withDatabase((db) => db.collection('orders').findOne({ _id: orderId as never }));
		expect(order?.['status']).toBe('shipped');
	});

	test('a parcel the courier lost ends the order the same way, in its own words', async ({ page }) => {
		// No button starts it yet; the server's step is what the claim against the courier uses.
		await api.ok('POST', `/admin/orders/${orderId}/parcels/${shipmentId}/lost`, { cause: 'lost' });
		await page.goto(`${ADMIN}/order/details/${orderId}`);
		await expect(parcelRow(page)).toContainText('Lost or damaged by the courier');
		await expect(parcelRow(page)).toContainText(/Marked lost or damaged \d{1,2} \w+/);
		await expect(lastBox(page)).toContainText('Not delivered');
		await expect(history(page).nth(0)).toContainText('Not delivered');
		await expect(history(page).nth(1)).toContainText(/\/P1 · Lost or damaged by the courier/);
		await expect(page.getByRole('button', { name: 'Returned to us: make the credit note' })).toHaveCount(0);
	});
});
