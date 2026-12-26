import { expect, test } from '@playwright/test';

import { ADMIN } from './support';
import { wordKeysOn } from './word-keys';

/**
 * The admin's words are one file, and on a slow connection it arrives after the page's own data. Whatever arrives
 * first, a page shows words and never their keys. Every page of the menu is read for keys at normal speed in
 * `phone-width.admin.spec.ts`; these pages, which put most of their words together in code, are opened with the file
 * held back.
 */

test.skip(!process.env['E2E_ADMIN_EMAIL'], 'needs `pnpm e2e:stack`');

/** How long the file is held back: longer than these pages' own reads take. */
const HELD_MS = 3000;

for (const path of ['/order', '/coupon', '/accounts/vouchers', '/purchase-entries', '/stock', '/insights/sales']) {
	test(`${path} shows its words when they arrive after its data`, async ({ page }) => {
		await page.route('**/assets/i18n/*.json', async (route) => {
			await new Promise((held) => setTimeout(held, HELD_MS));
			await route.continue();
		});
		const words = page.waitForResponse('**/assets/i18n/en.json');
		await page.goto(`${ADMIN}${path}`);
		await words;
		await page.waitForLoadState('networkidle');
		await expect(page.locator('.page-body')).toContainText(/\p{L}/u);
		await expect.poll(() => wordKeysOn(page)).toEqual([]);
	});
}
