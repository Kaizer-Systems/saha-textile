import type { Page } from '@playwright/test';

import { withDatabase } from './database';
import { expect, test } from './support';

const SIGN_IN = '**/auth/storefront/login/password';

test('a corrected address is the one sent after a refused sign-in', async ({ page }) => {
	const sent: string[] = [];
	await page.route(SIGN_IN, async (route) => {
		sent.push((route.request().postDataJSON() as { identifier: string }).identifier);
		await route.fulfill({
			status: 401,
			contentType: 'application/json',
			body: JSON.stringify({
				error: { code: 'unauthorized', message: 'Authentication is required.', issues: [] },
			}),
		});
	});
	await page.goto('/en/auth/login');
	await page.waitForLoadState('networkidle');

	await page.locator('#email').fill('first-typo@example.test');
	await page.locator('#password').fill('not-a-real-password');
	await page.locator('#login_btn').click();
	await expect.poll(() => sent.length).toBe(1);

	await page.locator('#email').fill('corrected@example.test');
	await page.locator('#login_btn').click();
	await expect.poll(() => sent.length).toBe(2);

	expect(sent).toEqual(['first-typo@example.test', 'corrected@example.test']);
});

test('Verify pressed twice while signing up sends one code, and it proves the address @desktop-only', async ({
	page,
}) => {
	const email = `e2e-signup-${Date.now()}@example.test`;
	const asked: number[] = [];
	page.on('response', (response) => {
		if (response.url().endsWith('/auth/storefront/signup/otp/request')) asked.push(response.status());
	});
	await openSignUp(page, email);
	await page.locator('#phone').fill(`9${String(Date.now()).slice(-9)}`);

	await verifyEmail(page).dblclick();
	await expect(page.getByText(`Enter the code we sent to ${email}`)).toBeVisible();
	expect(asked, 'codes asked for by the two presses').toEqual([201]);
	expect(await sendsTo(email), 'codes sent to the address').toBe(1);

	await submitCode(page);
	await expect(page.locator('.badge', { hasText: 'Verified' })).toHaveCount(1);
});

test('a second tab goes on with the open sign-up: no second code, and the first one proves the address @desktop-only', async ({
	page,
}) => {
	const email = `e2e-two-tabs-${Date.now()}@example.test`;
	await openSignUp(page, email);
	const other = await page.context().newPage();
	await openSignUp(other, email);

	// The phone is still empty: the email is verified by itself.
	await verifyEmail(page).click();
	await expect(page.getByText(`Enter the code we sent to ${email}`)).toBeVisible();

	await verifyEmail(other).click();
	await expect(other.getByRole('alert')).toContainText(
		'A code was just sent. Please wait a moment before asking for another.',
	);
	expect(await sendsTo(email), 'codes sent to the address').toBe(1);

	await submitCode(other);
	await expect(other.locator('.badge', { hasText: 'Verified' })).toHaveCount(1);
	expect(await sendsTo(email), 'codes sent to the address').toBe(1);
});

/** The sign-up page with a name and an email typed; the phone is left empty. */
async function openSignUp(page: Page, email: string): Promise<void> {
	await page.goto('/en/auth/register');
	await page.waitForLoadState('networkidle');
	await page.locator('#name').fill('Ishita Roy');
	await page.locator('#email').fill(email);
}

/** The email's Verify; the phone has its own below it. */
const verifyEmail = (page: Page) => page.getByRole('button', { name: 'Verify', exact: true }).first();

async function submitCode(page: Page): Promise<void> {
	const code = page.locator('div:has(> input[autocomplete="one-time-code"])');
	await code.locator('input').fill('123456');
	await code.getByRole('button', { name: 'Submit' }).click();
}

/** How many codes a sign-up has sent to an email address. */
const sendsTo = (email: string): Promise<number | undefined> =>
	withDatabase(async (db) => {
		const pending = await db.collection('pendingSignups').findOne({ 'email.value': email });
		return (pending?.['email'] as { sends?: number } | undefined)?.sends;
	});
