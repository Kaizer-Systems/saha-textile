import { randomInt, randomUUID } from 'node:crypto';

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
	const email = aNewEmail('signup');
	const asked: number[] = [];
	page.on('response', (response) => {
		if (response.url().endsWith('/auth/storefront/signup/otp/request')) asked.push(response.status());
	});
	await openSignUp(page, email);
	await page.locator('#phone').fill(aNewMobile());

	await verifyEmail(page).dblclick();
	await expect(page.getByText(`Enter the code we sent to ${email}`)).toBeVisible();
	expect(asked, 'codes asked for by the two presses').toEqual([201]);
	expect(await sendsTo(email), 'codes sent to the address').toBe(1);

	await submitCode(page);
	await expect(verified(page)).toHaveCount(1);
});

test('a second tab goes on with the open sign-up: no second code, and the first one proves the address @desktop-only', async ({
	page,
}) => {
	const email = aNewEmail('two-tabs');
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
	await expect(verified(other)).toHaveCount(1);
	expect(await sendsTo(email), 'codes sent to the address').toBe(1);
});

test('the name typed last goes with Sign Up, and the account carries it @desktop-only', async ({ page }) => {
	const email = aNewEmail('name-last');
	await openSignUp(page, email, '');
	await page.locator('#phone').fill(aNewMobile());
	await verifyEmail(page).click();
	await submitCode(page);
	await expect(verified(page)).toHaveCount(1);
	await verifyPhone(page).click();
	await submitCode(page);
	await expect(verified(page)).toHaveCount(2);
	await choosePassword(page);

	// Everything else is done: the name's own box says it is missing, and Sign Up waits for it.
	await expect(page.getByText('Name is required')).toBeVisible();
	await expect(signUp(page)).toBeDisabled();
	await page.locator('#name').fill('Ishita Roy');
	await signUp(page).click();
	await expect(page).toHaveURL(/\/account\/dashboard/);
	await expect(page.locator('.dashboard-user-name')).toContainText('Ishita Roy');
});

test('one of two sign-up tabs is left, and the other finishes the sign-up @desktop-only', async ({ page }) => {
	const email = aNewEmail('one-left');
	await openSignUp(page, email);
	await page.locator('#phone').fill(aNewMobile());
	await verifyEmail(page).click();
	await expect(page.getByText(`Enter the code we sent to ${email}`)).toBeVisible();
	const other = await page.context().newPage();
	await other.goto('/en/auth/register');
	await expect(other.locator('#email')).toHaveValue(email);

	const ended: string[] = [];
	page.on('request', (request) => {
		if (request.method() === 'DELETE') ended.push(request.url());
	});
	await page.locator('header').getByRole('link', { name: 'Home' }).first().click();
	await expect(page).toHaveURL(/\/en\/?$/);
	await page.waitForLoadState('networkidle');
	expect(ended, 'sign-ups ended by the tab that was left').toEqual([]);

	await submitCode(other);
	await expect(verified(other)).toHaveCount(1);
	await verifyPhone(other).click();
	await submitCode(other);
	await expect(verified(other)).toHaveCount(2);
	expect(await sendsTo(email), 'codes sent to the address').toBe(1);
	await choosePassword(other);
	await signUp(other).click();
	await expect(other).toHaveURL(/\/account\/dashboard/);
});

test('Verify begins a new sign-up with the same press once the first one is gone @desktop-only', async ({ page }) => {
	const email = aNewEmail('started-again');
	const mobile = aNewMobile();
	await openSignUp(page, email);
	await page.locator('#phone').fill(mobile);
	await verifyEmail(page).click();
	await submitCode(page);
	await expect(verified(page)).toHaveCount(1);

	// Its time ran out on the server while the page stayed open.
	const gone = await withDatabase((db) => db.collection('pendingSignups').deleteOne({ 'email.value': email }));
	expect(gone.deletedCount).toBe(1);
	await verifyPhone(page).click();
	await expect(page.getByText(`Enter the code we sent to +91${mobile}`)).toBeVisible();
	await expect(page.getByRole('alert')).toHaveCount(0);
	// The new one holds what is typed and proves both anew.
	await expect(verified(page)).toHaveCount(0);
	await submitCode(page);
	await expect(verified(page)).toHaveCount(1);
	await verifyEmail(page).click();
	await submitCode(page);
	await expect(verified(page)).toHaveCount(2);
});

/** The sign-up page with an email typed, and a name unless it is left for later; the phone is left empty. */
async function openSignUp(page: Page, email: string, name = 'Ishita Roy'): Promise<void> {
	await page.goto('/en/auth/register');
	await page.waitForLoadState('networkidle');
	await page.locator('#name').fill(name);
	await page.locator('#email').fill(email);
}

/** An address and an Indian mobile number no account and no other case has: two cases can start in the same millisecond. */
const aNewEmail = (what: string) => `e2e-${what}-${randomUUID()}@example.test`;
const aNewMobile = () => `9${String(randomInt(1_000_000_000)).padStart(9, '0')}`;

/** The fields the server has a proof for. */
const verified = (page: Page) => page.locator('.badge', { hasText: 'Verified' });

const signUp = (page: Page) => page.getByRole('button', { name: 'Sign Up' });

/** A password typed twice and the terms accepted: what Sign Up needs beside the proofs and the name. */
async function choosePassword(page: Page): Promise<void> {
	for (const field of ['#password', '#password_confirmation']) await page.locator(field).fill('a-long-e2e-phrase');
	await page.locator('#flexCheckDefault').check();
}

/** The email's Verify; the phone has its own below it. */
const verifyEmail = (page: Page) => page.getByRole('button', { name: 'Verify', exact: true }).first();

/** The phone's Verify, the last on the page: the email's is gone once the email is proven. */
const verifyPhone = (page: Page) => page.getByRole('button', { name: 'Verify', exact: true }).last();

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
