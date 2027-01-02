import { expect, test as base, type APIRequestContext, type Locator, type Page } from '@playwright/test';

import { COOKIE_POLICY_VERSION } from '../apps/storefront/src/app/core/consent/cookie-catalogue';
import { withDatabase } from './database';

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
export const ACCEPTED_COOKIES = {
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
 * For a case that reads what only a production build of the shop has (`sw.js` tells the two apart): a development
 * server skips it, saying why. The stack says its builds are production ones, so there it is never skipped.
 */
export async function needsShopBuild(request: APIRequestContext, why: string): Promise<void> {
	const worker = await request.get(`${SHOP}/sw.js`);
	needsBuild(worker.ok(), 'the production stack must serve its service worker', why);
}

/** The same for the admin: only a development server puts Vite's own script in the page. */
export async function needsAdminBuild(request: APIRequestContext, why: string): Promise<void> {
	const page = await (await request.get(`${ADMIN}/`, { ignoreHTTPSErrors: true })).text();
	needsBuild(!page.includes('/@vite/client'), 'the production stack must serve the admin as built', why);
}

function needsBuild(built: boolean, onTheStack: string, why: string): void {
	if (process.env['E2E_PRODUCTION_BUILDS'] === '1') expect(built, onTheStack).toBe(true);
	else base.skip(!built, `needs a production build: ${why}`);
}

/**
 * Waits until the one-time code asked for at `askedAt` or later is stored. The API answers a code's request before it
 * looks the account up, makes the code and sends it, so the answer says nothing about the address; a shopper then has
 * to read the email. The specs know the code already (the stack's fixed 123456), so they wait for the code itself: one
 * typed before it is stored is refused as a wrong code, and every refused code spends one of the address's tries.
 */
export async function signInCodeStored(email: string, askedAt: Date): Promise<void> {
	await expect
		.poll(
			() =>
				withDatabase(async (db) => {
					const customer = await db.collection('customers').findOne({ email: email.toLowerCase() });
					if (!customer) return `no customer ${email}`;
					const code = await db.collection('otpChallenges').findOne({
						userId: String(customer._id),
						purpose: 'login',
						consumedAt: null,
						createdAt: { $gte: askedAt },
					});
					return code ? 'stored' : 'not stored yet';
				}),
			{ message: `the sign-in code of ${email}` },
		)
		.toBe('stored');
}

/**
 * On the shop's login page: signs a seeded shopper in with the one-time code (the stack's fixed 123456) once it is
 * stored, waits for the sign-in's own answer, then for the shop to leave the login page.
 *
 * Each wait is for the thing itself, not for a number of seconds. After the answer the shop opens the page the
 * shopper was headed for, by default the account dashboard, whose code comes in several files from the shop's server;
 * the address changes when they are in. While a whole run keeps that server drawing pages, one small file took up to
 * 2.7 s on a 16-core computer (24 Dec 2026), and on CI's runners "the login page is left within ten seconds" failed
 * for a sign-in that had worked, with nothing on the page to say why. So the wait for the answer says what the
 * API answered (CI keeps no screenshots), and the last wait lasts as long as the test may.
 */
export async function signInWithCode(page: Page, email: string): Promise<void> {
	await page.waitForLoadState('networkidle');
	await page.locator('#email').fill(email);
	await page.getByRole('button', { name: /one-time code/i }).click();
	const askedAt = new Date();
	await page.locator('#login_btn').click();
	await signInCodeStored(email, askedAt);
	await page.locator('input[formcontrolname="code"]').fill('123456');
	const [answer] = await Promise.all([
		page.waitForResponse((response) => response.url().includes('/auth/storefront/login/email-otp/verify')),
		page.locator('#login_btn').click(),
	]);
	expect(answer.status(), `the sign-in answered ${answer.status()}: ${await answer.text()}`).toBe(200);
	await page.waitForURL((url) => !url.pathname.includes('/auth/login'), { timeout: 0 });
}

/**
 * Signs a seeded shopper in without the login page, for a case about something else: the same one-time code, asked for
 * and given at the API by this browser, so the session is its own. Signing in itself is `signInWithCode`'s.
 */
export async function signedIn(page: Page, email: string): Promise<void> {
	const login = `${API_URL}/auth/storefront/login/email-otp`;
	const askedAt = new Date();
	const asked = await page.request.post(`${login}/request`, { data: { email, purpose: 'login' } });
	expect(asked.status(), `asking for the code answered ${asked.status()}: ${await asked.text()}`).toBe(202);
	await signInCodeStored(email, askedAt);
	const answer = await page.request.post(`${login}/verify`, { data: { email, code: '123456', rememberMe: false } });
	expect(answer.status(), `the sign-in answered ${answer.status()}: ${await answer.text()}`).toBe(200);
}

/**
 * Opens a theme dropdown. A pop-up that reads its record again keeps the field off until the answer is in, and a press
 * before that does nothing, so the field is waited for first.
 */
export async function openDropdown(field: Locator): Promise<void> {
	await expect(field.locator('.select2-selection')).toBeVisible();
	await expect(field.locator('.select2-container--disabled')).toHaveCount(0);
	await field.locator('.select2-selection').click();
	await expect(field.locator('.select2-container--open').first()).toBeAttached();
}

/** Picks a row of a theme dropdown: the one holding these words, the one a pattern finds, or the nth (the first is 0). */
export async function pickFrom(field: Locator, row: string | RegExp | number): Promise<void> {
	await openDropdown(field);
	const rows = field.locator('.select2-results__option');
	await (typeof row === 'number' ? rows.nth(row) : rows.filter({ hasText: row })).click();
	await expect(field.locator('.select2-container--open')).toHaveCount(0);
}

/** What a theme dropdown shows as picked. */
export const pickedIn = (field: Locator): Locator => field.locator('.select2-selection__rendered');

/**
 * Types into a select2 search box one key at a time, letting a frame pass after each key. The box
 * takes its text on key-up and Angular refreshes it on the next frame; Playwright's own typing puts
 * the next key-down in that same frame, so the box would write the older text back over it. A page with several
 * pickers of many has a search box in each: name the one that is meant.
 */
export async function typeInPicker(
	page: Page,
	text: string,
	field = page.locator('.select2-search__field'),
): Promise<void> {
	for (const key of text) {
		await field.press(key);
		await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => setTimeout(done, 0))));
	}
	await expect(field).toHaveValue(text);
}

export const cards = (page: Page) => page.locator('app-collection-products app-product-box');

export async function buyBoxReady(page: Page) {
	const buyBox = page.locator('app-buy-box');
	await expect(buyBox).toBeVisible();
	// The server-rendered controls are visible before Angular claims the component.
	await expect(buyBox).not.toHaveAttribute('ngh', /.*/);
	return buyBox;
}

/** Leaves a button and comes back to it with the Tab key, as a person without a mouse does. */
export async function reachWithTab(button: Locator): Promise<void> {
	const { keyboard } = button.page();
	await button.focus();
	await keyboard.press('Shift+Tab');
	await expect(button).not.toBeFocused();
	await keyboard.press('Tab');
	await expect(button).toBeFocused();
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
