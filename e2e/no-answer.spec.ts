import { withDatabase } from './database';
import { cutAfterSending, cutBeforeSending, said } from './lost-answer';
import { expect, signedIn, test } from './support';

/**
 * The shop's forms when the network goes, in English on a laptop and in Bengali on a phone: what to do next in plain
 * words, what was typed still there, the button back, and an address added once.
 */

const LANGUAGE = { desktop: 'en', phone: 'bn' } as const;
/** Each has one saved address and is used by no other case. */
const SHOPPER = { desktop: 'tanya.gupta.055@example.com', phone: 'nikhil.gupta.067@example.com' } as const;

const screen = () => test.info().project.name as keyof typeof LANGUAGE;
const words = (key: string) => said('storefront', LANGUAGE[screen()], key);

test('a sign-in without an answer is not called a wrong password', async ({ page }) => {
	await page.goto(`/${LANGUAGE[screen()]}/auth/login`);
	await page.waitForLoadState('networkidle');
	await page.locator('#email').fill('somebody@example.test');
	await page.locator('#password').fill('not-a-real-password');
	await cutBeforeSending(page, '/auth/storefront/login/password');
	await page.locator('#login_btn').click();
	await expect(page.getByRole('alert').filter({ hasText: words('no_answer_again') })).toBeVisible();
	await expect(page.locator('#email')).toHaveValue('somebody@example.test');
	await expect(page.locator('#login_btn')).toBeEnabled();
});

test.describe('a saved address', () => {
	const stored = async () => {
		const customer = await withDatabase((db) => db.collection('customers').findOne({ email: SHOPPER[screen()] }));
		return customer?.['addresses'] as { id: string; label: string; line1: string }[];
	};

	test.beforeEach(async ({ page }) => {
		await signedIn(page, SHOPPER[screen()]);
	});

	test('added without its answer is there once after Save is pressed again', async ({ page }) => {
		const before = (await stored()).length;
		await page.goto(`/${LANGUAGE[screen()]}/account/addresses`);
		await page.waitForLoadState('networkidle');
		await page.locator('#add_address').click();
		const popup = page.locator('ngb-modal-window', { has: page.locator('app-shop-address-popup') });
		await popup.locator('#shop_address_label').fill('Weaving shed');
		await popup.locator('#shop_address_name').fill('Tanya Gupta');
		await popup.locator('#shop_address_mobile').fill('9000000055');
		await popup.locator('#shop_address_line1').fill('14 Tantipara Lane');
		await popup.locator('#shop_address_postal').fill('700016');
		await expect(popup.locator('#shop_address_city')).toHaveValue(/Kolkata/i);
		await cutAfterSending(page, '/storefront/account/address-book');
		const save = popup.locator('.modal-footer button').last();
		await save.click();
		await expect(popup.locator('.text-danger', { hasText: words('no_answer_once') })).toBeVisible();
		await expect(popup.locator('#shop_address_line1')).toHaveValue('14 Tantipara Lane');
		await expect(save).toBeEnabled();

		await save.click();
		await expect(popup).toHaveCount(0);
		expect((await stored()).map(({ label }) => label).filter((label) => label === 'Weaving shed')).toHaveLength(1);
		expect(await stored()).toHaveLength(before + 1);
	});

	test('changed without an answer keeps what was typed, and Save pressed again saves it', async ({ page }) => {
		const [address] = await stored();
		const line1 = `${address?.line1} 2nd floor`;
		await page.goto(`/${LANGUAGE[screen()]}/account/addresses`);
		await page.waitForLoadState('networkidle');
		await page.locator('.address-box').first().locator('.button-group button').first().click();
		const popup = page.locator('ngb-modal-window', { has: page.locator('app-shop-address-popup') });
		await expect(popup.locator('#shop_address_line1')).toHaveValue(String(address?.line1));
		await popup.locator('#shop_address_line1').fill(line1);
		await cutBeforeSending(page, `/storefront/account/address-book/${address?.id}`, 'PUT');
		const save = popup.locator('.modal-footer button').last();
		await save.click();
		await expect(popup.locator('.text-danger', { hasText: words('no_answer_save') })).toBeVisible();
		await expect(popup.locator('#shop_address_line1')).toHaveValue(line1);
		expect((await stored())[0]?.line1).toBe(address?.line1);

		await save.click();
		await expect(popup).toHaveCount(0);
		expect((await stored())[0]?.line1).toBe(line1);
	});
});
