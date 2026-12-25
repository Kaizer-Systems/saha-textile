import type { Page } from '@playwright/test';

import { withDatabase } from './database';
import { API_URL, buyBoxReady, expect, signedIn, signInWithCode, test } from './support';

/**
 * The shop checkout (shipping brief shop01–shop06, orders brief shop07–shop17): a guest signs in
 * first (OD6), and a signed-in shopper's address is priced by the server with the shipping line and
 * the Pay button worded as drawn. Pay itself hands over to the gateway, which this stack has no
 * test keys for, so the run stops at the button.
 */

const SAREE = 'katan-banarasi-saree';
// Its own shopper: cart.spec.ts empties Meera's bag while these run in parallel.
const SHOPPER = 'isha.sharma.009@example.com';
/** Back from a gateway, with an address saved; no other spec signs in as her or fills her bag. */
const RETURNING_SHOPPER = 'diya.sharma.007@example.com';

async function signIn(page: Page, email = SHOPPER): Promise<void> {
	await page.goto('/en/auth/login');
	await signInWithCode(page, email);
	await expect(page).not.toHaveURL(/auth\/login/);
}

async function addToBag(page: Page): Promise<void> {
	await page.goto(`/en/product/${SAREE}`);
	const buyBox = await buyBoxReady(page);
	const [saved] = await Promise.all([
		page.waitForResponse((response) => response.url().includes('/cart/current/lines')),
		buyBox
			.getByRole('button', { name: /add to cart/i })
			.first()
			.click(),
	]);
	expect(saved.status()).toBe(201);
}

// One shopper account, so these run once (on the laptop project).
test.describe('Shop checkout', { tag: '@desktop-only' }, () => {
	// The newsletter pop-up opens after 30 seconds on the site, mid-checkout here; this shopper said "never".
	test.beforeEach(async ({ context }) => {
		await context.addCookies([{ name: 'st_newsletter', value: 'never', domain: 'localhost', path: '/' }]);
	});

	// One account means one one-time code at a time, so one after another; none of them needs another's end.
	test.describe.configure({ mode: 'default' });

	test('the top bar offers only the currencies the shop sells', async ({ page }) => {
		const offered = (await (await page.request.get(`${API_URL}/currency`)).json()) as Array<{ code: string }>;
		await page.goto('/en');
		await page.waitForLoadState('networkidle');
		await page.locator('app-currency button.dropdown-toggle').first().click();
		await expect(page.locator('app-currency .dropdown-menu.show .dropdown-item')).toHaveText(
			offered.map((row) => row.code),
		);
	});

	test('asks a guest to sign in first, in both languages', async ({ page }) => {
		await page.goto('/en/checkout');
		await expect(page).toHaveURL(/\/auth\/login/);
		await expect(page.locator('#email')).toBeVisible();
		await page.goto('/bn/checkout');
		await expect(page).toHaveURL(/\/bn\/auth\/login/);
	});

	test('prices an Indian address with the shipping line and the Pay button (shop01, shop15, shop17)', async ({
		page,
	}) => {
		await signIn(page);
		await addToBag(page);
		await page.goto('/en/checkout');
		await page.waitForLoadState('networkidle');
		await expect(page).toHaveURL(/\/en\/checkout/);

		// A saved address is chosen by default; with none, the shopper types one and the PIN fills
		// the city and State.
		if (await page.locator('#chk_delivery_name').isVisible()) {
			await page.locator('#chk_delivery_name').fill('Meera Sharma');
			await page.locator('#chk_delivery_mobile').fill('9830012345');
			await page.locator('#chk_delivery_postal').fill('700029');
			await expect(page.locator('#chk_delivery_city')).toHaveValue(/Kolkata/i);
			await page.locator('#chk_delivery_line1').fill('3 Southern Avenue');
			// "Save to my addresses" starts ticked, with its own "Name this address" box (shop17).
			if (await page.locator('#chk_delivery_label').isVisible())
				await page.locator('#chk_delivery_label').fill('Home');
		}

		// The server's quote: the piece, the shipping line and the total. A stack without INR gateway
		// keys (`noGateway`) says online payment isn't open yet, and Pay keeps its amount and stays off
		// (revision 6, C5, 29 Nov: replaced "Choose another currency to pay" for this case).
		await expect(page.locator('body')).toContainText(/Katan Banarasi Saree/);
		await expect(page.locator('body')).toContainText(/Shipping/);
		await expect(page.locator('.summary-total')).toContainText(/₹[\d,]+/);
		await expect(page.locator('#chk_pay_not_open')).toContainText('Online payment isn’t open yet');
		const pay = page.locator('button.proceed-btn');
		await expect(pay).toHaveText(/Pay ₹[\d,]+/);
		await expect(pay).toBeDisabled();
	});

	test.describe('back from a payment that didn’t go through (shop04, shop05)', () => {
		const popup = (page: Page) => page.locator('.modal.theme-modal .modal-body');

		/**
		 * A signed-in shopper with one saree in the bag comes back from the gateway to the shop's return page, which
		 * sends them on to the checkout. No gateway keys on this stack, so the server's answer to that page is stood in
		 * for: the INR gateway refused a card from abroad (shop05), or, with no `kind`, a plain failure.
		 */
		async function comesBack(page: Page, kind: 'switchToRegionCurrency' | null): Promise<void> {
			await signedIn(page, RETURNING_SHOPPER);
			const { csrfToken } = (await (await page.request.get(`${API_URL}/auth/csrf`)).json()) as {
				csrfToken: string;
			};
			const bag = (await (await page.request.get(`${API_URL}/cart/current`)).json()) as { lines: unknown[] };
			if (!bag.lines.length) {
				const saree = await withDatabase((db) => db.collection('products').findOne({ slug: SAREE }));
				const saved = await page.request.post(`${API_URL}/cart/current/lines`, {
					headers: { 'x-csrf-token': csrfToken },
					data: { productId: String(saree?._id), variationId: null, quantity: 1 },
				});
				expect(saved.status(), await saved.text()).toBe(201);
			}
			await page.route('**/storefront/checkout/attempts/*/confirm', (route) =>
				route.fulfill({
					json: {
						orderId: 'ord_e2e_return',
						orderNumber: 'ST-2611-000001',
						result: 'failed',
						popup: kind,
						firstCurrency: kind ? 'USD' : null,
						soldOutLineIds: [],
					},
				}),
			);
			await page.goto('/en/checkout/payment-return?attempt=ST2611000001-1');
			await expect(page).toHaveURL(/\/en\/checkout\/?(\?.*)?$/);
		}

		// The popup lists what the shop sells (`GET /currency`). Without PayPal's keys, as on CI, the shop sells
		// only ₹ (revision 6, C5), so the seeded US$ is stood in for too, as the confirm answer is.
		test.beforeEach(({ page }) =>
			page.route(
				(url) => url.origin === new URL(API_URL).origin && url.pathname === '/currency',
				async (route) => {
					const response = await route.fetch();
					const sold = (await response.json()) as Array<Record<string, unknown> & { code: string }>;
					const inr = sold.find((row) => row.code === 'INR');
					const usd = {
						...inr,
						code: 'USD',
						symbol: 'US$',
						rateFromINR: 0.012,
						shopRateFromINR: 0.012 * 1.06,
					};
					await route.fulfill({
						response,
						json: sold.some((row) => row.code === 'USD') ? sold : [...sold, usd],
					});
				},
			),
		);

		test('a card refused for its currency opens the popup over the checkout, which goes on in the one chosen', async ({
			page,
		}) => {
			await comesBack(page, 'switchToRegionCurrency');
			// No ₹ after a refused card, the billing country's currency first and named, and Continue in that currency.
			await expect(popup(page).locator('.modal-title')).toHaveText(/Switch to your region.s currency/);
			await expect(popup(page).getByRole('button', { name: /Indian Rupee/ })).toHaveCount(0);
			await expect(popup(page).locator('button[aria-pressed="true"]')).toContainText(
				/US Dollar\s*From your billing address/,
			);
			await popup(page).getByRole('button', { name: 'Continue in US$' }).click();
			await expect(popup(page)).toHaveCount(0);

			// Then the checkout quotes in the shop's currency. With PayPal's keys (as on this Mac) every list the shop
			// reads sells US$, so that is US$. Without them (as on CI) the browser holds two lists: the top bar checks
			// the choice against the server render's (₹ only, so it falls back to ₹: C5) when that render finished
			// fetching it first, and against the stand-in above (so it keeps US$) when not. Which one is a race, so
			// there only the summary following the top bar's currency is checked. The API's own list, not the
			// stand-in (`page.request` is not routed).
			const sold = (await (await page.request.get(`${API_URL}/currency`)).json()) as Array<{ code: string }>;
			if (sold.some((row) => row.code === 'USD')) {
				await expect(page.locator('.summary-total')).toContainText('US$');
			} else {
				const shopCurrency = page.locator('app-currency button.dropdown-toggle').first();
				await expect
					.poll(
						async () => {
							const code = (await shopCurrency.innerText()).trim();
							const total = await page.locator('.summary-total').innerText();
							return code === 'USD'
								? total.includes('US$')
								: code === 'INR' && total.includes('₹') && !total.includes('US$');
						},
						{ message: 'the summary is priced in the top bar’s currency' },
					)
					.toBe(true);
			}
		});

		test('a reload of the checkout never opens the popup again', async ({ page }) => {
			await comesBack(page, 'switchToRegionCurrency');
			await expect(popup(page)).toBeVisible();
			// The return page was replaced in the history, so this is the checkout alone.
			await page.reload();
			await expect(page.locator('.summary-total')).toContainText(/\d/);
			await expect(popup(page)).toHaveCount(0);
		});

		test('a failure with no popup says so above Pay instead', async ({ page }) => {
			await comesBack(page, null);
			await expect(page.locator('.text-danger', { hasText: 'The payment didn’t go through' })).toBeVisible();
			await expect(popup(page)).toHaveCount(0);
		});
	});

	test('a saved address that no longer fits its State says so, and prices the order once it is corrected', async ({
		page,
	}) => {
		const shopper = { email: 'ira.sharma.038@example.com' };
		const saved = await withDatabase((db) => db.collection('customers').findOne(shopper));
		type Saved = { postalCode: string; fullName: string; line1: string; mobile: { number: string } };
		const [address] = saved?.['addresses'] as [Saved];
		const pin = address.postalCode;
		const setPin = (postalCode: string) =>
			withDatabase((db) =>
				db.collection('customers').updateOne(shopper, { $set: { 'addresses.0.postalCode': postalCode } }),
			);
		await signIn(page, shopper.email);
		await addToBag(page);
		// Saved before the country rules: Chennai, with a PIN code of Mumbai's.
		await setPin('400001');
		try {
			await page.goto('/en/checkout');
			await expect(
				page.locator('.text-danger', { hasText: 'This saved address needs a correction before we can use it' }),
			).toBeVisible();
			await expect(page.locator('.summary-total')).toHaveCount(0);
			await expect(page.locator('button.proceed-btn')).toHaveCount(0);

			// Corrected where the words send the shopper: My Addresses.
			await page.goto('/en/account/addresses');
			await page.waitForLoadState('networkidle');
			await page.locator('.address-box').getByRole('button', { name: 'Edit' }).click();
			// The form opens filled from the saved address: only the PIN code needs typing.
			await expect(page.locator('#shop_address_name')).toHaveValue(address.fullName);
			await expect(page.locator('#shop_address_line1')).toHaveValue(address.line1);
			await expect(page.locator('#shop_address_mobile')).toHaveValue(address.mobile.number);
			await expect(page.locator('#shop_address_postal')).toHaveValue('400001');
			await page.locator('#shop_address_postal').fill(pin);
			await expect(page.locator('#shop_address_city')).toHaveValue(/Chennai/i);
			await page.getByRole('button', { name: 'Save address' }).click();
			await expect(page.locator('app-shop-address-popup')).toHaveCount(0);

			await page.goto('/en/checkout');
			await expect(page.locator('.summary-total')).toContainText(/₹[\d,]+/);
			await expect(page.locator('button.proceed-btn')).toHaveText(/Pay ₹[\d,]+/);
		} finally {
			await setPin(pin);
		}
	});
});
