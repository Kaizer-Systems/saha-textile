import { type Page, expect } from '@playwright/test';

/**
 * Signing in, for every browser test (brief "Console Sign-in and Access", 25 Dec 2026): the email or login ID, then the
 * PIN under the person's picture. The first test to open an empty console chooses its PIN and names its first account.
 */
export const PIN = '135790';
export const DEV = { name: 'Dev Sen', email: 'dev@example.com', login: 'dev' };

/** The PIN's step is drawn: the boxes take what is typed. */
export async function pinAsked(page: Page): Promise<void> {
	await expect(page.getByText(/Enter your 6-digit console PIN/)).toBeVisible();
}

/** The first step, with this email or login ID. */
export async function typeId(page: Page, id: string): Promise<void> {
	const box = page.getByLabel('Email or login ID');
	await expect(box).toBeVisible();
	await box.fill(id);
	await box.press('Enter');
}

/** Opens the console: the first run chooses the PIN and names the account; later ones sign in as it. */
export async function unlock(page: Page): Promise<void> {
	await page.goto('/');
	const first = page.getByText('First time: choose a 6-digit console PIN.');
	await expect(first.or(page.getByLabel('Email or login ID'))).toBeVisible();
	if (await first.isVisible()) {
		await page.keyboard.type(PIN);
		await expect(page.getByText('Type the same 6 digits again.')).toBeVisible();
		await page.keyboard.type(PIN);
		await expect(page.getByText('One more step: make this PIN yours.')).toBeVisible();
		await page.getByLabel('Your name').fill(DEV.name);
		await page.getByLabel('Email').fill(DEV.email);
		await page.getByLabel('Login ID').fill(DEV.login);
		await page.getByRole('button', { name: 'Save and open' }).click();
	} else {
		await typeId(page, DEV.login);
		await pinAsked(page);
		await page.keyboard.type(PIN);
	}
	await expect(page.getByRole('heading', { name: 'All projects' })).toBeVisible();
}

/** After "Lock now", or in a tab of its own: the last ID is filled in, so Enter is enough; then the PIN is asked. */
export async function lastIdToPin(page: Page): Promise<void> {
	const box = page.getByLabel('Email or login ID');
	await expect(box).toHaveValue(DEV.login);
	await expect(box).toBeFocused();
	await page.keyboard.press('Enter');
	await pinAsked(page);
}
