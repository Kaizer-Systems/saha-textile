import { expect, test, type Page } from '@playwright/test';

import { AdminApi, ensureShopMakesTaxInvoices, giveHsnAndCost } from './business-setup';
import { withDatabase } from './database';
import { moveOrder, packFromNotes, placeOrder } from './order-steps';
import { ADMIN, API_URL } from './support';

/**
 * Stock as staff read it (Order to Invoice, picture 19): a piece sold on a tax invoice and still in the building shows
 * under "Sold, to ship" on the stock list and in a count, at every screen size; and the Stock by location search keeps
 * what is typed while its list loads. A sold and waiting piece needs a stock-out note's tax invoice, so this runs with
 * the specs that pack (`admin-tax-invoices`).
 */

const PRODUCT = 'prd_1002';
/** A seeded shopper with a saved address, for whom no other spec orders. */
const BUYER = { customerId: 'cus_seed_043', savedAddressId: 'addr_seed_043' };

interface StockRow {
	sku: string;
	title: string;
	soldToShip: number;
}

/** The stock list's row of one item, as the API gives it. */
async function stockRow(api: AdminApi, sku: string): Promise<StockRow> {
	const { items } = await api.ok<{ items: StockRow[] }>('GET', `/admin/stock?q=${encodeURIComponent(sku)}`);
	const row = items.find((item) => item.sku === sku);
	expect(row, `${sku} on the stock list`).toBeTruthy();
	return row as StockRow;
}

/** The stock list, showing only what is sold and waiting to ship. */
async function openSoldToShip(page: Page, width: number, height: number): Promise<void> {
	await page.setViewportSize({ width, height });
	await page.goto(`${ADMIN}/stock`);
	await page.waitForLoadState('networkidle');
	await page.locator('#stock_filter_sold_to_ship').click();
	await expect(page.locator('#stock_filter_sold_to_ship')).toHaveAttribute('aria-pressed', 'true');
}

test.describe('Stock as staff read it', () => {
	test('a piece sold on a tax invoice shows as Sold, to ship on the list at every size, and in a count', async ({
		page,
	}) => {
		const api = new AdminApi(page.request);
		await ensureShopMakesTaxInvoices(api);
		await giveHsnAndCost([PRODUCT], `stock_${Date.now().toString(36)}`);
		const variant = await withDatabase((db) => db.collection('productVariants').findOne({ productId: PRODUCT }));
		const sku = String(variant?.['sku']);
		const before = await stockRow(api, sku);

		const orderId = await placeOrder(api, {
			buyer: { kind: 'person', customerId: BUYER.customerId },
			savedAddressId: BUYER.savedAddressId,
			productId: PRODUCT,
		});
		await moveOrder(api, orderId, 'processing');
		await packFromNotes(api, orderId);
		const waiting = before.soldToShip + 1;
		expect((await stockRow(api, sku)).soldToShip).toBe(waiting);

		// A desktop draws the table, with the column of its own, and it fits the screen.
		await openSoldToShip(page, 1440, 900);
		const heads = page.locator('.datatable-wrapper thead th');
		await expect(heads.filter({ hasText: 'Sold, to ship' })).toBeVisible();
		const place = (await heads.allInnerTexts()).findIndex((text) => text.includes('Sold, to ship'));
		const row = page.locator('.datatable-wrapper tbody tr', { hasText: sku });
		await expect(row.locator('td').nth(place)).toHaveText(new RegExp(`^\\s*${waiting}(?!\\d)`));
		await expect(page.locator('#table_cards')).toBeHidden();
		expect(
			await page.locator('.datatable-wrapper').evaluate((box) => box.scrollWidth - box.clientWidth),
			'the columns fit without scrolling sideways',
		).toBeLessThanOrEqual(1);

		// A tablet and a phone draw a card for each row, two beside each other and one, with the same figure.
		for (const [width, height, beside] of [
			[820, 1180, 2],
			[390, 844, 1],
		] as const) {
			await openSoldToShip(page, width, height);
			await expect(page.locator('.datatable-wrapper table')).toBeHidden();
			const card = page.locator('#table_cards > div', { hasText: sku });
			await expect(card).toBeVisible();
			await expect(card.locator('.col', { hasText: 'Sold, to ship' })).toContainText(String(waiting));
			const [cardBox, listBox] = [await card.boundingBox(), await page.locator('#table_cards').boundingBox()];
			expect(
				Math.round((listBox?.width ?? 0) / (cardBox?.width ?? 1)),
				`cards beside each other at ${width}`,
			).toBe(beside);
		}

		// Whoever counts the shelf is told to leave the sold piece out.
		const count = await api.ok<{ id: string }>('POST', '/admin/stock-counts', {
			scope: { kind: 'skus', variantIds: [String(variant?._id)] },
			label: 'Sold and waiting',
		});
		await page.setViewportSize({ width: 1440, height: 900 });
		await page.goto(`${ADMIN}/stock-counts/${count.id}`);
		await expect(page.locator('small.text-warning:visible')).toContainText(
			new RegExp(`${waiting}\\D*sold and waiting to ship: leave them out`),
		);
	});

	test('the Stock by location search keeps every letter typed while its list loads', async ({ page }) => {
		await page.goto(`${ADMIN}/transfers/stock`);
		await page.waitForLoadState('networkidle');
		const box = page.locator('#tr_stock_search');
		await box.click();
		const asked = (search: string) =>
			page.waitForResponse((response) => {
				const url = new URL(response.url());
				return url.origin === new URL(API_URL).origin && url.searchParams.get('search') === search;
			});
		// Each letter waits for the list the one before it asked for: the box stays, and stays in hand.
		let typed = '';
		for (const letter of 'Katan') {
			typed += letter;
			const listed = asked(typed);
			await page.keyboard.press(letter);
			expect((await listed).status()).toBe(200);
			await expect(box).toHaveValue(typed);
			await expect(box).toBeFocused();
		}
		const rows = page.locator('table.theme-table tbody tr');
		await expect(rows.first()).toContainText('Katan');
		await expect(rows.filter({ hasNotText: /katan/i })).toHaveCount(0);
	});
});
