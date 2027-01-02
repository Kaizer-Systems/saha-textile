import { expect, test, type Locator, type Page } from '@playwright/test';

import { menu } from '../apps/admin/src/app/shared/data/menu';
import type { AccountsListRow } from '../packages/contracts/src/accounts-lists';

import { atRest, longData, tableFaults } from './table-columns';
import { ADMIN, API_URL } from './support';

/**
 * Every table of the admin has columns as wide as what they hold: nothing runs past its cell, no word, figure, date,
 * document number or pill breaks, a name takes two lines at most with its thumbnail beside it, and a desktop screen
 * shows the whole table. Every page of the admin's own menu is opened, so a list added later is covered by being in the
 * menu; with the records of the test shop, then with the longest names and crores, in English and in Bengali.
 */

test.skip(!process.env['E2E_ADMIN_EMAIL'], 'needs `pnpm e2e:stack`');
test.use({ viewport: { width: 820, height: 900 }, contextOptions: { reducedMotion: 'reduce' } });

type MenuItem = (typeof menu)[number];
const pathsOf = (items: readonly MenuItem[]): string[] =>
	items.flatMap((item) => [...(item.path ? [item.path] : []), ...pathsOf(item.children ?? [])]);

/** The reports opened from Accounts › Reports, which the menu doesn't name. */
const REPORTS = [
	'ageing/customers',
	'ageing/suppliers',
	'audit',
	'caro-stock',
	'cash-flow',
	'cash-paid-over-limit',
	'customer-money',
	'form-3cd-quantities',
	'pl-by-location',
	'ratios',
	'small-supplier-dues',
	'statement/balanceSheet',
	'statement/profitLoss',
	'statutory-dues',
	'trial-balance',
];

/** The menu's pages, the reports, and the lists that stand behind a tab of one of them. */
const PAGES = [
	...new Set([
		...pathsOf(menu),
		...['paymentVouchers', 'journal', 'creditNotes', 'refundVouchers', 'selfInvoices', 'stockAdjustments'].map(
			(list) => `/accounts/vouchers/${list}`,
		),
		...['age', 'gst', 'register', 'movements', 'due'].map((tab) => `/stock/reports?tab=${tab}`),
		...REPORTS.map((report) => `/accounts/reports/${report}`),
		'/accounts/assets/depreciation',
		'/accounts/gst/annual',
		'/accounts/sales-and-purchases/purchaseBills',
		'/accounts/sales-and-purchases/taxInvoices',
		'/page-builder/home',
		'/setting/image-profiles',
		'/setting/accounts-templates',
	]),
];

async function openPage(page: Page, path: string): Promise<void> {
	await page.goto(`${ADMIN}${path}`, { waitUntil: 'networkidle' });
	await expect(page.locator('.table-loader')).toHaveCount(0);
	expect(new URL(page.url()).pathname.startsWith(new URL(path, ADMIN).pathname)).toBe(true);
	await expect(page.locator('.page-body')).toContainText(/\p{L}/u);
}

/**
 * What is wrong with the tables on a tablet, on a desktop and on a phone, and with the tablet page's own width (a phone's
 * is `phone-width.admin.spec.ts`). The page opens on the tablet. A table too wide for a tablet or a phone shows its rows as
 * cards, so every width shows whole tables; `whole` false leaves that out on a desktop.
 */
async function faultsOf(page: Page, whole = true): Promise<string[]> {
	const sideways = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
	const faults = sideways > 0 ? [`820: the page scrolls ${sideways} px sideways`] : [];
	for (const width of [820, 1440, 390]) {
		await page.setViewportSize({ width, height: 900 });
		// A list turns from cards into its table, and the page settles, before anything is measured.
		if (width === 1440) await expect(page.locator('#table_cards')).toHaveCount(0);
		await atRest(page);
		const found = await tableFaults(page, { whole: whole || width < 1200 });
		faults.push(...found.map((fault) => `${width}: ${fault}`));
	}
	return faults;
}

/** The home page's Recent orders has half a row: an order of a crore scrolls inside its card. */
const HALF_A_ROW = ['/dashboard'];

test('a table too wide for a phone shows its rows as cards, and is a table again on a desktop', async ({ page }) => {
	await openPage(page, '/payroll/employees');
	// The schemes that may apply: rows every shop has, with an employee or without one.
	const table = page.locator('table.theme-table').filter({ hasText: 'Provident fund' });
	const heading = table.locator('thead th').filter({ hasText: 'Starts at' });
	const start = table.locator('tbody tr').first().locator('td').nth(1);
	await page.setViewportSize({ width: 390, height: 900 });
	await expect(table).toHaveClass(/\brow-cards\b/);
	await expect(heading).toBeHidden();
	expect(await start.evaluate((cell) => getComputedStyle(cell, '::before').content)).toBe('"Starts at"');
	await page.setViewportSize({ width: 1440, height: 900 });
	await expect(table).not.toHaveClass(/\brow-cards\b/);
	await expect(heading).toBeVisible();
	expect(await start.evaluate((cell) => getComputedStyle(cell, '::before').content)).toBe('none');
});

/**
 * Nothing of these stands past the edge of the screen, where a frame that doesn't scroll would leave it. A row can end
 * between two pixels and the page scrolls by whole ones, so less than half a pixel is not past it.
 */
async function expectReached(pieces: Locator): Promise<void> {
	for (const piece of await pieces.all()) {
		await piece.scrollIntoViewIfNeeded();
		const { width, height } = (await piece.boundingBox()) as { width: number; height: number };
		await expect(piece).toBeInViewport({ ratio: 1 - 0.5 / Math.min(width, height) });
	}
}

test('a phone shows all of a file’s link, and its end can be changed and the link stopped there', async ({ page }) => {
	await openPage(page, '/media/files');
	await page.locator('tr[data-file]').first().click({ button: 'right' });
	await page.locator('#fm_menu_share').click();
	await page.locator('#fm_share_create').click();
	const active = page.locator('#fm_share_links tr[data-link="active"]');
	const link = active.first();
	await expect(link).toBeVisible();
	await page.setViewportSize({ width: 390, height: 900 });
	await expect(page.locator('#fm_share_links')).toHaveClass(/\brow-cards\b/);
	await expectReached(link.locator('td, [data-action]'));
	await link.locator('[data-action="change-date"]').click();
	await expectReached(link.locator('select2, button'));
	const before = await active.count();
	await link.locator('[data-action="stop"]').click();
	await page.locator('#fm_stop_yes').click();
	await expect(active).toHaveCount(before - 1);
});

test('a tablet and a phone show each file of an upload as a card, inside the pop-up', async ({ page }) => {
	await openPage(page, '/media/files');
	await page.locator('#fm_pick_files').setInputFiles({
		name: 'size chart of the handloom sarees.pdf',
		mimeType: 'application/pdf',
		buffer: Buffer.from('%PDF-1.4\n%%EOF\n'),
	});
	const card = page.locator('#fm_review_cards [data-row]');
	for (const width of [820, 390]) {
		await page.setViewportSize({ width, height: 900 });
		await expect(card).toBeVisible();
		await expectReached(card.locator('input, button'));
	}
	await page.setViewportSize({ width: 1440, height: 900 });
	await expect(page.locator('#fm_review_table')).toBeVisible();
	await expect(card).toHaveCount(0);
});

test.describe('Every table’s columns fit what they hold', () => {
	for (const path of PAGES) {
		test(path, async ({ page }) => {
			await openPage(page, path);
			expect(await faultsOf(page)).toEqual([]);
		});
	}
});

/** A refund of a crore as Accounts' lists have it, in the state given: the longest statuses of both languages are its. */
const refund = (status: string): AccountsListRow => ({
	id: `refund_${status}`,
	tab: 'refundVouchers',
	number: 'RF/26-27/000001',
	date: '2027-01-02',
	party: 'Ananya Sen',
	against: 'RCPT/26-27/000012',
	detail: 'sold_out_before_payment',
	reference: null,
	amountINR: 1_00_00_000,
	moneyInINR: null,
	moneyOutINR: 1_00_00_000,
	stock: null,
	soldBy: null,
	by: 'Dilip Kumar Sarkar',
	approvedBy: null,
	status,
	extra: { orderNumber: 'ST-2701-057416', orderId: 'order_1', how: 'gateway' },
});

for (const language of ['en', 'bn'] as const)
	test(`Accounts’ widest lists hold a refund in every state, whatever the shop’s own rows are (${language})`, async ({
		page,
	}) => {
		const items = ['refunded', 'waiting_for_gateway', 'failed'].map(refund);
		await page.addInitScript((code) => localStorage.setItem('language', JSON.stringify({ code })), language);
		await page.route(/\/admin\/accounts\/(day-book|lists\/refundVouchers)\?/, (route) =>
			route.fulfill({ json: { items, total: items.length, counts: {}, totals: {} } }),
		);
		for (const path of ['/accounts/day-book', '/accounts/vouchers/refundVouchers']) {
			await openPage(page, path);
			await expect(page.locator('#table_cards')).toContainText('RF/26-27/000001');
			expect(await faultsOf(page), path).toEqual([]);
			await page.setViewportSize({ width: 820, height: 900 });
		}
	});

for (const language of ['en', 'bn'] as const) {
	test.describe(`Every table holds the longest names and crores (${language})`, () => {
		test.beforeEach(async ({ page }) => {
			await page.addInitScript((code) => localStorage.setItem('language', JSON.stringify({ code })), language);
			await page.route(`${API_URL}/**`, longData(language));
		});
		// A page's own requests may still be on their way when its test ends.
		test.afterEach(({ page }) => page.unrouteAll({ behavior: 'ignoreErrors' }));

		for (const path of PAGES) {
			test(path, async ({ page }) => {
				await openPage(page, path);
				await expect(page.locator('html')).toHaveAttribute('lang', language);
				expect(await faultsOf(page, !HALF_A_ROW.includes(path))).toEqual([]);
			});
		}
	});
}
