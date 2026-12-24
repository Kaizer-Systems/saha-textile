import { withDatabase } from './database';
import { ADMIN, SHOP, expect, signInWithCode, test } from './support';

/**
 * Staff change the email a shopper signs in with, on the customer's own admin page: whoever was signed in with the old
 * one is signed out at once, and the new one signs in (audit A-54).
 */

/** A seeded shopper no other spec signs in; the email is put back at the end. */
const BEFORE = 'dev.gupta.061@example.com';
const AFTER = 'dev.gupta.061.new@example.com';

test('staff change a customer’s email: the customer’s open shop is signed out, and the new email signs in', async ({
	page,
	browser,
}) => {
	const customer = await withDatabase((db) => db.collection('customers').findOne({ email: BEFORE }));
	const shop = await browser.newContext({ ignoreHTTPSErrors: true, baseURL: SHOP });
	try {
		const tab = await shop.newPage();
		await tab.goto('/en/auth/login');
		await signInWithCode(tab, BEFORE);
		await tab.goto('/en/account/addresses');
		await expect(tab.locator('.address-box')).toHaveCount(1);

		await page.goto(`${ADMIN}/customer/edit/${String(customer?._id)}`);
		await expect(page.locator('input[name="email"]')).toHaveValue(BEFORE);
		await page.locator('input[name="email"]').fill(AFTER);
		await page.locator('#customer_btn').click();
		await expect
			.poll(() =>
				withDatabase((db) =>
					db.collection<{ _id: string }>('customers').findOne({ _id: String(customer?._id) }),
				),
			)
			.toMatchObject({ email: AFTER, emailVerified: false });

		// The tab that was signed in asks to sign in again, whatever it still had on screen.
		await tab.goto('/en/account/addresses');
		await expect(tab).toHaveURL(/\/auth\/login/);
		await signInWithCode(tab, AFTER);
		await tab.goto('/en/account/addresses');
		await expect(tab.locator('.address-box')).toHaveCount(1);
	} finally {
		await shop.close();
		await withDatabase((db) =>
			db
				.collection<{ _id: string }>('customers')
				.updateOne({ _id: String(customer?._id) }, { $set: { email: BEFORE, emailVerified: true } }),
		);
	}
});
