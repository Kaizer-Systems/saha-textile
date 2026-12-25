import { expect, test, type Page } from '@playwright/test';

import { menu } from '../apps/admin/src/app/shared/data/menu';

import { longData, tableFaults } from './table-columns';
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

/** The menu's pages, and the lists that stand behind a tab of one of them. */
const PAGES = [
	...new Set([
		...pathsOf(menu),
		...['paymentVouchers', 'journal', 'creditNotes', 'refundVouchers', 'selfInvoices', 'stockAdjustments'].map(
			(list) => `/accounts/vouchers/${list}`,
		),
		...['age', 'gst', 'register', 'movements', 'due'].map((tab) => `/stock/reports?tab=${tab}`),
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
		// The theme moves the page to its new width over a moment: measured where it comes to rest.
		await page.evaluate(async () => {
			const frames = () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
			await frames();
			for (const move of document.getAnimations()) if (move instanceof CSSTransition) move.finish();
			await frames();
		});
		const found = await tableFaults(page, { whole: whole || width < 1200 });
		faults.push(...found.map((fault) => `${width}: ${fault}`));
	}
	return faults;
}

/** The home page's Recent orders has half a row: an order of a crore scrolls inside its card. */
const HALF_A_ROW = ['/dashboard'];

test('a table too wide for a phone shows its rows as cards, and is a table again on a desktop', async ({ page }) => {
	await openPage(page, '/payroll/employees');
	const table = page.locator('table.theme-table').first();
	const heading = table.locator('thead th').filter({ hasText: 'PAN' });
	const pan = table.locator('tbody td[data-label="PAN"]').first();
	await page.setViewportSize({ width: 390, height: 900 });
	await expect(table).toHaveClass(/\brow-cards\b/);
	await expect(heading).toBeHidden();
	expect(await pan.evaluate((cell) => getComputedStyle(cell, '::before').content)).toBe('"PAN"');
	await page.setViewportSize({ width: 1440, height: 900 });
	await expect(table).not.toHaveClass(/\brow-cards\b/);
	await expect(heading).toBeVisible();
	expect(await pan.evaluate((cell) => getComputedStyle(cell, '::before').content)).toBe('none');
});

test.describe('Every table’s columns fit what they hold', () => {
	for (const path of PAGES) {
		test(path, async ({ page }) => {
			await openPage(page, path);
			expect(await faultsOf(page)).toEqual([]);
		});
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
