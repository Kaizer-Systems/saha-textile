import { withDatabase } from './database';
import { expect, signInWithCode, test } from './support';

const PRODUCT = '/en/product/designer-potli-bag';
const VARIANT = 'var_904_base';

const alerts = () => withDatabase((db) => db.collection('stockAlerts').countDocuments({ variantId: VARIANT }));
const tidy = () =>
	withDatabase(async (db) => {
		await db.collection('stockAlerts').deleteMany({ variantId: VARIANT });
	});

// One account, so the flow runs once (on the laptop project).
test.describe.serial('Notify Me', { tag: '@desktop-only' }, () => {
	test.beforeEach(tidy);
	test.afterAll(tidy);

	test('a guest click becomes one saved row after sign-in', async ({ page }) => {
		// Clicked once the page has loaded, so the button's handler is in place.
		await page.goto(PRODUCT, { waitUntil: 'networkidle' });
		await page.locator('[id^="notifybtn-"]').click();
		await expect(page).toHaveURL(/auth\/login/);

		// The sign-in page asks for the alert itself once the sign-in has answered, before it sends the shopper on.
		await signInWithCode(page, 'priya.sharma.001@example.com');
		await expect.poll(alerts).toBe(1);
	});

	test('a signed-in click saves one row, and a repeat changes nothing', async ({ page }) => {
		await page.goto('/en/auth/login');
		// Its own shopper: checkout-rules.admin.spec.ts signs Anjali in on a parallel worker, and one account
		// takes one one-time code at a time, so a shared one left this sign-in on the login page in CI.
		await signInWithCode(page, 'kabir.sharma.008@example.com');

		await page.goto(PRODUCT);
		await page.waitForLoadState('networkidle');
		const notify = page.locator('[id^="notifybtn-"]');
		await notify.click();
		await expect(page.locator('.toast-success')).toContainText('email you');
		await expect.poll(alerts).toBe(1);

		await notify.click();
		await expect(page.locator('.toast-success').first()).toBeVisible();
		expect(await alerts()).toBe(1);
	});
});
