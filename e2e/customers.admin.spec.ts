import type { Page } from '@playwright/test';

import { AdminApi } from './business-setup';
import { withDatabase } from './database';
import { ACCEPTED_COOKIES, ADMIN, SHOP, expect, signedIn, signInWithCode, test as base } from './support';

/**
 * Staff change the email a shopper signs in with, on the customer's own admin page: whoever was signed in with the old
 * one is signed out at once, and the new one signs in (audit A-54). And nobody but the customer finishes a sign-up:
 * staff who choose Active for one who never did are offered a new link (developer, 2 Jan 2027).
 */

/** A seeded shopper no other spec signs in; the email is put back at the end. */
const BEFORE = 'dev.gupta.061@example.com';
const AFTER = 'dev.gupta.061.new@example.com';

/** The shopper's own browser beside the administrator's: the cookie box answered, closed once the case is over. */
const test = base.extend<{ shop: Page }>({
	shop: async ({ browser }, use) => {
		const context = await browser.newContext({ ignoreHTTPSErrors: true, baseURL: SHOP });
		await context.addCookies([ACCEPTED_COOKIES]);
		await use(await context.newPage());
		await context.close();
	},
});

test.afterEach(() =>
	withDatabase((db) =>
		db.collection('customers').updateOne({ email: AFTER }, { $set: { email: BEFORE, emailVerified: true } }),
	),
);

test('staff change a customer’s email: the customer’s open shop is signed out, and the new email signs in', async ({
	page,
	shop,
}) => {
	const customer = await withDatabase((db) => db.collection('customers').findOne({ email: BEFORE }));
	await signedIn(shop, BEFORE);
	await shop.goto('/en/account/addresses');
	await expect(shop.locator('.address-box')).toHaveCount(1);

	await page.goto(`${ADMIN}/customer/edit/${String(customer?._id)}`);
	await expect(page.locator('input[name="email"]')).toHaveValue(BEFORE);
	await page.locator('input[name="email"]').fill(AFTER);
	await page.locator('#customer_btn').click();
	await expect
		.poll(() =>
			withDatabase((db) => db.collection<{ _id: string }>('customers').findOne({ _id: String(customer?._id) })),
		)
		.toMatchObject({ email: AFTER, emailVerified: false });

	// The tab that was signed in asks to sign in again, whatever it still had on screen.
	await shop.goto('/en/account/addresses');
	await expect(shop).toHaveURL(/\/auth\/login/);
	await signInWithCode(shop, AFTER);
	await shop.goto('/en/account/addresses');
	await expect(shop.locator('.address-box')).toHaveCount(1);
});

test('staff choose Active for a customer who never finished signing up: a new link is offered, and the account waits again', async ({
	page,
}) => {
	const tag = Date.now();
	// A name takes letters only, and a phone number belongs to one customer.
	const name = `Ananya ${[...String(tag)].map((digit) => 'abcdefghij'[Number(digit)]).join('')}`;
	const { id } = await new AdminApi(page.request).ok<{ id: string }>('POST', '/admin/customers', {
		displayName: name,
		email: `ananya-${tag}@example.test`,
		phone: `+91 9${String(tag).slice(-9)}`,
		activationChannels: ['email'],
	});
	const stands = () =>
		withDatabase(async (db) => {
			const customer = await db
				.collection<{ _id: string; status: string; activatedAt: Date | null }>('customers')
				.findOne({ _id: id });
			const open = { userId: id, consumedAt: null, usableUntil: { $gt: new Date() } };
			return [
				customer?.status,
				customer?.activatedAt,
				await db.collection('passwordResetTokens').countDocuments(open),
			];
		});
	const status = page.locator('app-form-fields', { hasText: /^\s*Status/ }).locator('select2');
	const choose = async (words: string) => {
		await status.locator('.select2-selection').click();
		await page.locator('.select2-results__option', { hasText: words }).click();
	};
	expect(await stands()).toEqual(['pending', null, 1]);

	await page.goto(`${ADMIN}/customer/edit/${id}`);
	await expect(status).toContainText('Pending');
	await choose('Disabled');
	await page.locator('#customer_btn').click();
	await expect.poll(stands).toEqual(['disabled', null, 0]);

	await page.goto(`${ADMIN}/customer/edit/${id}`);
	await expect(status).toContainText('Disabled');
	await choose('Active');
	const popup = page.locator('.modal-content');
	await expect(popup).toContainText(`${name} hasn’t finished signing up`);
	await popup.getByRole('button', { name: 'Cancel' }).click();
	await expect(popup).toHaveCount(0);
	await expect(status).toContainText('Disabled');

	await choose('Active');
	await popup.getByRole('button', { name: 'Send a new link' }).click();
	await expect(popup).toHaveCount(0);
	await expect(status).toContainText('Pending');
	expect(await stands()).toEqual(['pending', null, 1]);
});
