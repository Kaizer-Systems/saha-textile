import { expect, test } from '@playwright/test';

import { AdminApi, ensureShopMakesTaxInvoices, indianToday, type Json } from './business-setup';
import { withDatabase } from './database';
import { copyProduct } from './product-copy';
import { ADMIN } from './support';

/**
 * Opening stock (purchases brief o01; its day, owner, 26 Dec 2026): what the shop held on the day before the books
 * start, loaded once per item from a sheet. It needs the books' start, so it runs after the specs that sell.
 */

/** A day as the page writes it: "31 Mar 2026". */
const shortDay = (day: string) =>
	new Date(`${day}T12:00:00+05:30`).toLocaleDateString('en-IN', {
		timeZone: 'Asia/Kolkata',
		day: 'numeric',
		month: 'short',
		year: 'numeric',
	});

/** The day before the books start: the first of last month, unless another spec started them already. */
async function dayBeforeBooks(api: AdminApi): Promise<string> {
	await ensureShopMakesTaxInvoices(api);
	const company = await api.ok<Json & { pan: string; booksStartOn: string | null; updatedAt: string | null }>(
		'GET',
		'/admin/company',
	);
	const first = new Date(`${indianToday().slice(0, 7)}-01T00:00:00Z`);
	first.setUTCMonth(first.getUTCMonth() - 1);
	const start = company.booksStartOn ?? first.toISOString().slice(0, 10);
	if (!company.booksStartOn)
		await api.ok('PUT', '/admin/company', {
			profile: {
				...company,
				kind: 'proprietorship',
				proprietor: { name: 'Dilip Sarkar', pan: company.pan },
				booksStartOn: start,
			},
			expectedUpdatedAt: company.updatedAt,
		});
	return new Date(Date.parse(`${start}T00:00:00Z`) - 24 * 60 * 60_000).toISOString().slice(0, 10);
}

test.describe('Opening stock (o01)', () => {
	test('keeps Post off until every row is ready, takes a cost in the row, and posts once per SKU', async ({
		page,
	}) => {
		const eve = await dayBeforeBooks(new AdminApi(page.request));
		const fresh = await copyProduct('opening', 0);
		const stocked = await withDatabase(async (db) =>
			db.collection('productVariants').findOne({ 'stock.quantity': { $gt: 0 } }),
		);
		await page.goto(`${ADMIN}/opening-stock`);
		await expect(page.getByText(/For stock already in the shop/)).toBeVisible();
		const sheet = [
			'SKU,Quantity,Cost each,Received on,Note',
			`${fresh.sku},3,,14/03/2026,first shelf`,
			'NO-SUCH-SKU-E2E,2,500,,',
			`${String(stocked?.['sku'])},1,100,,`,
		].join('\n');
		await page
			.locator('#opening_file')
			.setInputFiles({ name: 'opening.csv', mimeType: 'text/csv', buffer: Buffer.from(sheet) });
		const table = page.locator('table').first();
		// Goods with no day of their own came by the day before the books start.
		await expect(table.locator('tbody tr').nth(1)).toContainText(shortDay(eve));
		await expect(table).toContainText('Cost missing');
		await expect(table).toContainText('Unknown SKU');
		await expect(table).toContainText('Already has stock');
		await expect(page.locator('#opening_post')).toBeDisabled();
		// A cost typed in the row checks again at once; the other rows still hold Post back.
		await table.locator('tbody tr').first().locator('input').fill('450');
		await table.locator('tbody tr').first().locator('input').press('Tab');
		await expect(table.locator('tbody tr').first()).toContainText('Ready');
		await expect(page.locator('#opening_post')).toBeDisabled();
		// Goods that came once the books had started belong on a purchase entry.
		await page.locator('#opening_file').setInputFiles({
			name: 'opening-late.csv',
			mimeType: 'text/csv',
			buffer: Buffer.from(
				['SKU,Quantity,Cost each,Received on', `${fresh.sku},3,450,${indianToday()}`].join('\n'),
			),
		});
		await expect(table.locator('tbody tr').first()).toContainText('Date wrong');
		await expect(page.getByRole('alert')).toContainText(`those goods came after ${shortDay(eve)}`);
		await expect(page.locator('#opening_post')).toBeDisabled();
		// A clean sheet posts and gets an OS number.
		await page.locator('#opening_file').setInputFiles({
			name: 'opening-clean.csv',
			mimeType: 'text/csv',
			buffer: Buffer.from(['SKU,Quantity,Cost each', `${fresh.sku},3,450`].join('\n')),
		});
		await expect(page.locator('#opening_post')).toBeEnabled();
		await expect(page.getByText(/Gets number OS\//)).toBeVisible();
		await page.locator('#opening_post').click();
		await expect(page.getByText(/Posted OS\//).first()).toBeVisible();
		await expect(page.getByText('Opening stock posted so far')).toBeVisible();
		// Its pieces stand on that day, whenever they were keyed.
		const [move, layer] = await withDatabase((db) =>
			Promise.all([
				db.collection('inventoryLedger').findOne({ variantId: fresh.variantId }),
				db.collection('inventoryCostLayers').findOne({ variantId: fresh.variantId }),
			]),
		);
		expect([move?.['docDate'], layer?.['docDate']]).toEqual([eve, eve]);
		// The same SKU again: it now has stock.
		await page.locator('#opening_file').setInputFiles({
			name: 'again.csv',
			mimeType: 'text/csv',
			buffer: Buffer.from(['SKU,Quantity,Cost each', `${fresh.sku},1,450`].join('\n')),
		});
		await expect(page.locator('table').first()).toContainText('Already has stock');
		await expect(page.locator('#opening_post')).toBeDisabled();
	});

	test('names the sheet rows whose date cannot be read', async ({ page }) => {
		await page.goto(`${ADMIN}/opening-stock`);
		// The message is put into words when the file is chosen, so the page's own words come first.
		await expect(page.getByText(/For stock already in the shop/)).toBeVisible();
		await page.locator('#opening_file').setInputFiles({
			name: 'dates.csv',
			mimeType: 'text/csv',
			buffer: Buffer.from(['SKU,Quantity,Cost each,Received on', 'ANY-1,1,10,31/02/2026'].join('\n')),
		});
		await expect(page.getByRole('alert')).toContainText('sheet rows: 2');
	});
});
