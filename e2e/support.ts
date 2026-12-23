import { expect, test as base, type Page } from '@playwright/test';

import { COOKIE_POLICY_VERSION } from '../apps/storefront/src/app/core/consent/cookie-catalogue';

/**
 * Where the stack runs. The defaults are the ports `pnpm e2e:stack` and the local servers use;
 * `E2E_API_URL`, `E2E_BASE_URL` and `E2E_ADMIN_URL` point the tests at another copy, such as a
 * worktree's on its own ports, so the local servers can keep running.
 */
export const API_URL = process.env['E2E_API_URL'] ?? 'https://localhost:4000';
export const SHOP = process.env['E2E_BASE_URL'] ?? 'https://localhost:4200';
export const ADMIN = process.env['E2E_ADMIN_URL'] ?? 'https://localhost:4300';

/** The API a shop page talks to. Tests stub or block it by this pattern. */
export const API = new RegExp(new URL(API_URL).host.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));

/** The signed-in test administrator, written by `admin.setup.ts`. */
export const ADMIN_STATE = 'node_modules/.cache/playwright/admin-state.json';

/**
 * A visitor who has already answered, so the cookie box stays out of flows it has no part in. The
 * version is the shop's own, so raising it (a new tool in a category) does not silently switch
 * Functional off for every test, as YouTube joining the list did on 2026-11-10.
 */
const ACCEPTED_COOKIES = {
	name: 'st_consent',
	value: encodeURIComponent(
		JSON.stringify({
			id: '3f0e8f6e-7f1b-4c55-9a55-1d9f6e1a0001',
			version: COOKIE_POLICY_VERSION,
			savedAt: '2026-11-07T00:00:00.000Z',
			categories: { functional: true, analytics: false, targeting: false, marketing: false, promotional: false },
		}),
	),
	domain: 'localhost',
	path: '/',
};

/** Everything the shop shouldn't do on a healthy page, collected per test. */
interface Problems {
	errors: string[];
	failed: string[];
}

export const test = base.extend<{ problems: Problems }>({
	page: async ({ page }, use) => {
		// A visitor who has seen the newsletter popup this visit. It opens 30 s into a visit, and a slow test reaches
		// that mid-click: the click lands on the popup and is lost (listing.spec, CI 23 Nov), which closing the popup
		// afterwards cannot undo. Its own test (consent.spec) does not use this page.
		await page.addInitScript(() => sessionStorage.setItem('st_newsletter_shown', '1'));
		await page.context().addCookies([ACCEPTED_COOKIES]);
		await use(page);
	},
	problems: async ({ page }, use) => {
		const problems: Problems = { errors: [], failed: [] };
		page.on('pageerror', (error) => problems.errors.push(error.message));
		page.on('response', (response) => {
			if (response.status() >= 500) problems.failed.push(`${response.status()} ${response.url()}`);
		});
		await use(problems);
	},
});

export { expect };

/**
 * On the shop's login page: signs a seeded shopper in with the one-time code (the stack's fixed 123456) and waits for
 * the sign-in's own answer. With its 200 the session's cookies are set, so the test opens its next page signed in.
 *
 * It does not wait for the shop to open the account dashboard afterwards. That page's code comes in several files
 * from the shop's server, which serves files between the pages it draws; while a whole run keeps it drawing, one small
 * file took up to 2.7 s on a 16-core computer (24 Dec 2026), and on CI's runners "the login page is left within ten
 * seconds" failed for a sign-in that had worked, with nothing on the page to say why. A test whose subject is where
 * the shop sends the shopper after a sign-in checks that itself.
 */
export async function signInWithCode(page: Page, email: string): Promise<void> {
	await page.waitForLoadState('networkidle');
	await page.locator('#email').fill(email);
	await page.getByRole('button', { name: /one-time code/i }).click();
	await page.locator('#login_btn').click();
	await page.locator('input[formcontrolname="code"]').fill('123456');
	const [answer] = await Promise.all([
		page.waitForResponse((response) => response.url().includes('/auth/storefront/login/email-otp/verify')),
		page.locator('#login_btn').click(),
	]);
	// CI keeps no screenshots: a refused sign-in says what the API answered.
	expect(answer.status(), `the sign-in answered ${answer.status()}: ${await answer.text()}`).toBe(200);
}

export const cards = (page: Page) => page.locator('app-collection-products app-product-box');

export async function buyBoxReady(page: Page) {
	const buyBox = page.locator('app-buy-box');
	await expect(buyBox).toBeVisible();
	// The server-rendered controls are visible before Angular claims the component.
	await expect(buyBox).not.toHaveAttribute('ngh', /.*/);
	return buyBox;
}

export async function openFilter(page: Page, title: string): Promise<void> {
	const header = page.locator('.accordion-button', { hasText: title }).first();
	if ((await header.getAttribute('class'))?.includes('collapsed')) await header.click();
}

/** On a phone the filters live in a drawer behind the Filter button. */
export async function showFilters(page: Page): Promise<void> {
	const open = page.locator('.filter-button a').first();
	if (!(await open.isVisible())) return;
	const drawer = page.locator('.left-box.show');
	// A tap before the page is interactive is lost, so wait for it to settle, then tap until the drawer really opens.
	await page.waitForLoadState('networkidle');
	await expect(async () => {
		if (!(await drawer.count())) await open.click();
		await expect(drawer).toHaveCount(1, { timeout: 1000 });
	}).toPass();
}
