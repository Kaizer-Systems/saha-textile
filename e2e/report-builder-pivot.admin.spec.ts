import { expect, test, type Page } from '@playwright/test';

import { ADMIN, pickedIn, pickFrom } from './support';

/**
 * Accounts › Reports grown into a pivot (Business Insights brief B3): the sales sources from Insights, counts beside
 * sums, a month Columns pivot with heat colours, the rows behind a number, "Chart this" into the chart builder, and
 * the chart builder's "Save as report" back again. Needs a person who sees Insights › Reports and sales in the
 * last twelve months.
 */

async function signIn(page: Page): Promise<void> {
	await page.goto(`${ADMIN}/accounts/reports/new?data=orderLines`);
	await page.waitForLoadState('networkidle');
	if (!page.url().includes('/auth/login')) return;
	const email = process.env['E2E_ADMIN_EMAIL'];
	const password = process.env['E2E_ADMIN_PASSWORD'];
	test.skip(!email || !password, 'needs the test administrator (E2E_ADMIN_EMAIL, E2E_ADMIN_PASSWORD)');
	await page.locator('input[formcontrolname="identifier"]').fill(email as string);
	await page.locator('input[formcontrolname="password"]').fill(password as string);
	await page.locator('app-button button').first().click();
	await expect(page).toHaveURL(/\/dashboard/);
	await page.goto(`${ADMIN}/accounts/reports/new?data=orderLines`);
	await page.waitForLoadState('networkidle');
}

/** Sales lines of the last twelve months, grouped by kind of saree. */
async function salesByKind(page: Page): Promise<void> {
	await expect(pickedIn(page.locator('#report_dataset'))).toHaveText('Sales: order lines');
	const add = page.locator('#report_add_column');
	for (const column of ['Kind of saree', 'Sales', 'Customer']) {
		await pickFrom(add, new RegExp(`^\\s*${column}\\s*$`));
		// It starts again for the next column.
		await expect(pickedIn(add)).toHaveText('Add a column');
	}
	const groupBy = page.locator('select2', { has: page.getByRole('combobox', { name: 'Group by' }) });
	await pickFrom(groupBy.first(), 'Kind of saree');
	await page.locator('app-period-picker').getByRole('button').first().click();
	await page.getByRole('button', { name: 'Last 12 months' }).click();
	await expect(page.locator('.col-xl-5 tbody tr').first()).toBeVisible();
}

test.describe('Accounts › Reports, grown into a pivot', () => {
	test.beforeEach(async ({ page }) => {
		await signIn(page);
	});

	test('counts beside sums, a month pivot with heat colours, and the rows behind a number', async ({ page }) => {
		await salesByKind(page);
		await pickFrom(page.locator('#report_agg_customer'), 'Distinct');
		await pickFrom(page.locator('#report_pivot'), /^\s*Date\s*$/);
		await pickFrom(page.locator('#report_bucket_pivot'), 'Month');
		const head = page.locator('.col-xl-5 thead tr');
		await expect(head).toHaveCount(2);
		await expect(head.nth(1)).toContainText(/\d{4}-\d{2}/);
		await expect(page.locator('.col-xl-5 table')).toHaveClass(/ins-pivot/);
		// Heat colours on, then plain.
		const cells = page.locator('.col-xl-5 tbody tr').first().locator('td');
		const shaded = async () =>
			cells.evaluateAll((tds) => tds.filter((td) => (td as HTMLElement).style.backgroundColor).length);
		await expect.poll(shaded).toBeGreaterThan(0);
		await page.locator('#report_plain').click();
		await expect.poll(shaded).toBe(0);
		await page.locator('#report_heat').click();
		await expect.poll(shaded).toBeGreaterThan(0);
		// Right-click a number: the lines behind it.
		const count = await cells.count();
		let number = 0;
		for (let i = 1; i < count && !number; i++) if (/\d/.test((await cells.nth(i).textContent()) ?? '')) number = i;
		expect(number).toBeGreaterThan(0);
		await cells.nth(number).click({ button: 'right' });
		await page.locator('#ins_menu_behind').click();
		const behind = page.locator('#report_behind_table');
		await expect(behind).toBeVisible();
		await expect(behind.locator('tbody tr').first()).toBeVisible();
		await expect(behind.locator('thead')).toContainText('Order');
		await page.locator('.modal-content .btn-close').click();
		await expect(behind).toHaveCount(0);
	});

	test('Chart this, then the chart builder’s Save as report, and back', async ({ page }) => {
		await salesByKind(page);
		const chart = page.locator('#report_chart_this');
		await expect(chart).toBeEnabled();
		await chart.click();
		await expect(page).toHaveURL(/\/insights\/builder\?measure=sales&dim=kind/);
		const save = page.locator('#ins_chart_save_report');
		await expect(save).toBeEnabled({ timeout: 20_000 });
		await save.click();
		await expect(page).toHaveURL(/\/accounts\/reports\/saved\/rpt_/);
		await expect(pickedIn(page.locator('#report_dataset'))).toHaveText('Sales: order lines');
		await expect(page.locator('.col-xl-5 tbody tr').first()).toBeVisible();
		// Leave nothing behind.
		// Deleting re-reads the gone report (and its retries) before leaving the page.
		await page.locator('#report_delete').click();
		await expect(page).toHaveURL(/\/accounts\/reports$/, { timeout: 20_000 });
	});
});
