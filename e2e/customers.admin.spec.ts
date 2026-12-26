import type { Page } from '@playwright/test';

import { withDatabase } from './database';
import { ACCEPTED_COOKIES, ADMIN, SHOP, expect, signedIn, signInWithCode, test as base } from './support';

/**
 * Staff change the email a shopper signs in with, on the customer's own admin page: whoever was signed in with the old
 * one is signed out at once, and the new one signs in (audit A-54).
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
