import { expect, test, type Page } from '@playwright/test';

import { AdminApi } from './business-setup';
import { freshBrowser, secondAdmin, signInSecondAdmin } from './second-admin';
import { ADMIN } from './support';

/**
 * Signing in with a staff ID and a PIN. The ID is short and easy to guess, so in a browser this person has never
 * signed in from the PIN opens nothing, not even the right one: the password comes first, once.
 */

test.skip(!process.env['E2E_ADMIN_EMAIL'], 'needs `pnpm e2e:stack`');

const PIN = '739214';

async function signInWithPin(page: Page, staffId: string): Promise<void> {
	await page.goto(`${ADMIN}/auth/login`);
	await page.waitForLoadState('networkidle');
	await page.locator('input[formcontrolname="identifier"]').fill(staffId);
	await page.getByRole('button', { name: 'Use your PIN instead' }).click();
	// The sixth digit sends it.
	for (const digit of PIN)
		await page.locator('app-pin-pad').getByRole('button', { name: digit, exact: true }).click();
}

test('a staff ID’s PIN works only in a browser its password has opened before', async ({ browser }) => {
	const admin = await secondAdmin();
	const office = await freshBrowser(browser);
	const api = await signInSecondAdmin(office, admin);
	await api.ok('POST', '/auth/admin/pin', { currentPassword: admin.password, pin: PIN });
	await office.close();

	const context = await freshBrowser(browser);
	const page = await context.newPage();
	await signInWithPin(page, admin.staffId);
	await expect(page.getByRole('alert')).toContainText('Invalid credentials');
	await expect(page.getByRole('alert')).toContainText(
		'If your PIN is locked, or you have not signed in on this device before, sign in with your password.',
	);
	await expect(page).toHaveURL(/\/auth\/login/);

	await page.getByRole('button', { name: 'Use your password instead' }).click();
	await page.locator('input[formcontrolname="password"]').fill(admin.password);
	await page.locator('app-button button').first().click();
	await expect(page).toHaveURL(/\/dashboard/);

	// Signed out, this browser is still one the person has signed in from: now the same PIN opens it.
	await new AdminApi(context.request).ok('POST', '/auth/admin/logout');
	await signInWithPin(page, admin.staffId);
	await expect(page).toHaveURL(/\/dashboard/);
	await context.close();
});
