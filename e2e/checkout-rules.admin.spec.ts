import type { Page } from '@playwright/test';

import { AdminApi, ensurePounds, ensureSahaTextileShipping, piecesLeft } from './business-setup';
import { withDatabase } from './database';
import { ADMIN, API_URL, buyBoxReady, expect, signInWithCode, test } from './support';
import { emptyBag } from './test-gateway';

/**
 * The shop checkout's rules for every address and currency case (orders brief S1–S8, shipping brief
 * shop01–shop09), on the shop's own quote for a signed-in shopper: which shipping rule prices the
 * bag, when the optional Address in India step shows, the "Paying from India?" note, the currency
 * choice before the INR gateway takes cards issued abroad, and foreign prices with the markup.
 * Runs with the admin's session so it sets up Saha Textile's shipping rules and the pound itself
 * (`business-setup.ts`, whichever spec runs first). The test stack has no gateway keys, so Pay is pressed only for an
 * order with nothing to pay, which needs no gateway.
 */

const SHOPPER = 'anjali.sharma.002@example.com';
/** Places an order, so it is a shopper of its own (one-time codes are one at a time, and its bag is emptied). */
const FREE_ORDER_SHOPPER = 'isha.gupta.049@example.com';
/** A piece no other spec sells or counts. */
const FREE_ORDER_PRODUCT = 'prd_1013';
const SAREE = 'katan-banarasi-saree';

const kolkata = {
	fullName: 'Anjali Sharma',
	line1: '3 Southern Avenue',
	city: 'Kolkata',
	state: 'West Bengal',
	subdivisionCode: 'WB',
	postalCode: '700029',
	countryCode: 'IN',
	mobile: { countryCallingCode: '91', number: '9830012345' },
};
const london = {
	fullName: 'Anjali Sharma',
	line1: '221B Baker Street',
	city: 'London',
	state: 'Greater London',
	subdivisionCode: 'LND',
	postalCode: 'NW1 6XE',
	countryCode: 'GB',
	mobile: { countryCallingCode: '44', number: '7946000000' },
};

interface Quote {
	currency: string;
	shipping: { zone: string; chargeINR: number };
	totals: { total: number; totalINR: number };
	showAddressInIndia: boolean;
	notes: string[];
	currencyPicker: { first: string } | null;
	payBlocked: string | null;
}

async function signInAndFillBag(page: Page, shopper = SHOPPER, slug = SAREE): Promise<void> {
	await page.goto('/en/auth/login');
	await signInWithCode(page, shopper);
	await expect(page).not.toHaveURL(/auth\/login/);
	await emptyBag(page);
	await addToBag(page, slug);
}

/** One piece more in the bag, from its product page. */
async function addToBag(page: Page, slug = SAREE): Promise<void> {
	await page.goto(`/en/product/${slug}`);
	// A tap before Angular has taken over the buy box is lost: the bag stayed empty under a full local run (24 Nov).
	const add = (await buyBoxReady(page)).locator('button', { hasText: /add to cart/i }).first();
	const [saved] = await Promise.all([
		page.waitForResponse((response) => response.url().includes('/cart/current/lines')),
		add.click(),
	]);
	expect(saved.status(), `the cart answered ${saved.status()}: ${await saved.text()}`).toBeLessThan(300);
}

async function quote(page: Page, body: Record<string, unknown>): Promise<Quote> {
	const token = ((await (await page.request.get(`${API_URL}/auth/csrf`)).json()) as { csrfToken: string }).csrfToken;
	const response = await page.request.post(`${API_URL}/storefront/checkout/quote`, {
		headers: { 'x-csrf-token': token },
		data: { billing: null, addressInIndia: null, couponCodes: [], ...body },
	});
	expect(response.status(), await response.text()).toBeLessThan(300);
	return (await response.json()) as Quote;
}

const fresh = (address: typeof kolkata) => ({ kind: 'new', address, saveAs: null });

test.describe('Shop checkout rules for every address and currency', () => {
	test.describe.configure({ mode: 'serial' });

	test('prices each case by where the parcel goes, never by the currency', async ({ page }) => {
		await ensurePounds();
		await ensureSahaTextileShipping(new AdminApi(page.request), Date.now().toString(36));
		await signInAndFillBag(page);

		// S1: India to India in ₹: the domestic rule, the INR gateway, no extra step.
		const s1 = await quote(page, { delivery: fresh(kolkata), currency: 'INR' });
		expect(s1).toMatchObject({ currency: 'INR', showAddressInIndia: false, currencyPicker: null });
		expect(s1.shipping.zone).toBe('domestic');

		// S2: billed in India but paying in US$: a quiet "Pay in ₹ instead" note (K2), still domestic.
		const s2 = await quote(page, { delivery: fresh(kolkata), currency: 'USD' });
		expect(s2.notes).toContain('payFromIndiaInRupees');
		expect(s2.shipping.zone).toBe('domestic');
		expect(s2.totals.totalINR).toBe(s1.totals.totalINR);
		expect(s2.totals.total).toBeLessThan(s2.totals.totalINR);

		// S6: billed abroad, delivered in India, paying in £: still the domestic rule.
		const s6 = await quote(page, { delivery: fresh(kolkata), billing: fresh(london), currency: 'GBP' });
		expect(s6.shipping.zone).toBe('domestic');
		expect(s6.showAddressInIndia).toBe(false);

		// S8: both abroad, paying in £: the international rule (first piece ₹2,000) and the optional
		// Address in India step.
		const s8 = await quote(page, { delivery: fresh(london), currency: 'GBP' });
		expect(s8.shipping.zone).toBe('international');
		expect(s8.shipping.chargeINR).toBeGreaterThanOrEqual(2_000);
		expect(s8.showAddressInIndia).toBe(true);

		// S7: both abroad, paying in ₹ before the INR gateway takes cards issued abroad: the currency
		// choice opens with the billing country's currency first, while the shop sells it. With rupees
		// alone (PayPal's keys missing, as on CI) there is nothing to choose, so it stays shut and the
		// shopper can try paying in ₹ (owner, 6 Dec: "Both cases"). The API's own list of what it sells.
		const sold = ((await (await page.request.get(`${API_URL}/currency`)).json()) as Array<{ code: string }>).map(
			(row) => row.code,
		);
		const s7 = await quote(page, { delivery: fresh(london), currency: 'INR' });
		expect(s7.currencyPicker).toEqual(sold.includes('GBP') ? { first: 'GBP' } : null);

		// The test stack has no gateway keys, so Pay stays off for that reason and no other.
		expect(s1.payBlocked).toBe('noGateway');

		// The page itself (one sign-in per run: a second code within 30 seconds is refused by design):
		// the shipping reason and Pay naming the total.
		await page.goto('/en/checkout');
		await page.waitForLoadState('networkidle');
		if (await page.locator('#chk_delivery_name').isVisible()) {
			await page.locator('#chk_delivery_name').fill('Anjali Sharma');
			await page.locator('#chk_delivery_mobile').fill('9830012345');
			await page.locator('#chk_delivery_postal').fill('700029');
			await expect(page.locator('#chk_delivery_city')).toHaveValue(/Kolkata/i);
			await page.locator('#chk_delivery_line1').fill('3 Southern Avenue');
			if (await page.locator('#chk_delivery_label').isVisible())
				await page.locator('#chk_delivery_label').fill('Home');
		}
		// No gateway keys on the test stack: the notice says online payment isn't open yet, and Pay keeps
		// its amount and stays off (revision 6, C5, 29 Nov).
		await expect(page.locator('.summary-total')).toContainText(/₹[\d,]+/);
		await expect(page.locator('#chk_pay_not_open')).toContainText('Online payment isn’t open yet');
		await expect(page.locator('button.proceed-btn')).toHaveText(/Pay ₹[\d,]+/);
		await expect(page.locator('button.proceed-btn')).toBeDisabled();
		await expect(page.locator('body')).toContainText(/discounted piece|ships free|Every piece ships free/);
	});

	/** Two coupons that combine take the whole price and the delivery: ₹0. Their codes, new for each case. */
	const couponsForNothingToPay = async (api: AdminApi): Promise<string[]> => {
		const run = Date.now().toString(36).toUpperCase();
		const shared = { usesPerCustomer: null, combines: true };
		await api.ok('POST', '/admin/coupons', {
			...shared,
			code: `ALL${run}`,
			title: 'Everything off',
			kind: 'percentOff',
			value: 100,
			includeSaleItems: true,
		});
		await api.ok('POST', '/admin/coupons', {
			...shared,
			code: `SHIP${run}`,
			title: 'Free delivery',
			kind: 'freeDelivery',
			value: 0,
		});
		return [`ALL${run}`, `SHIP${run}`];
	};

	/** The checkout with both codes typed in: no gateway is needed, so this stack's missing keys stop nothing. */
	const checkoutForNothing = async (tab: Page, codes: string[]): Promise<void> => {
		await tab.goto('/en/checkout');
		await tab.waitForLoadState('networkidle');
		for (const code of codes) {
			await tab.locator('.coupon-box input').fill(code);
			await tab.locator('.coupon-box .btn-apply').click();
			await expect(tab.locator('.coupon-cart')).toContainText(code);
		}
		await expect(tab.locator('.summary-total')).toContainText(/₹0(?![\d,])/);
		await expect(tab.locator('body')).toContainText('Nothing to pay: your discount covers the whole order.');
		await expect(tab.locator('#chk_pay_not_open')).toHaveCount(0);
		await expect(tab.locator('button.proceed-btn')).toHaveText('Place order');
		await expect(tab.locator('button.proceed-btn')).toBeEnabled();
	};

	const ordersOfFreeShopper = () =>
		withDatabase(async (db) => {
			const customer = await db.collection('customers').findOne({ email: FREE_ORDER_SHOPPER });
			return db
				.collection('orders')
				.find({ userId: String(customer?._id) })
				.toArray();
		});

	test('an order with nothing to pay: a bag that grew in another tab is shown first, and nothing is placed', async ({
		page,
	}) => {
		const codes = await couponsForNothingToPay(new AdminApi(page.request));
		await signInAndFillBag(page, FREE_ORDER_SHOPPER);
		await checkoutForNothing(page, codes);
		const before = (await ordersOfFreeShopper()).length;

		const other = await page.context().newPage();
		await addToBag(other);
		await page.locator('button.proceed-btn').click();
		const changed = page.locator('.modal.theme-modal .modal-body');
		await expect(changed.locator('.modal-title')).toHaveText('Your order changed');
		await expect(changed).toContainText('You now pay ₹0.');
		await changed.locator('.button-box .btn').click();
		await expect(changed).toHaveCount(0);
		expect(await ordersOfFreeShopper(), 'orders placed by the refused press').toHaveLength(before);
	});

	test('an order with nothing to pay is placed with no payment step, once, whatever tab it is pressed in', async ({
		page,
	}) => {
		// The last piece of its kind: the second press must find the order the first one made, not a piece sold.
		const piece = await piecesLeft(FREE_ORDER_PRODUCT, 1);
		const codes = await couponsForNothingToPay(new AdminApi(page.request));
		await signInAndFillBag(page, FREE_ORDER_SHOPPER, piece.slug);
		const before = (await ordersOfFreeShopper()).length;

		// The checkout open in two tabs, and Place order pressed in both at the same moment.
		const other = await page.context().newPage();
		await Promise.all([page, other].map((tab) => checkoutForNothing(tab, codes)));
		await Promise.all([page, other].map((tab) => tab.locator('button.proceed-btn').click()));
		const numbers: Array<string | undefined> = [];
		for (const tab of [page, other]) {
			await expect(tab.locator('h3', { hasText: 'Thank you! Your order is placed' })).toBeVisible();
			numbers.push((await tab.locator('.pos-detail-card').innerText()).match(/ST-\d{4}-\d{6}/)?.[0]);
		}
		expect(numbers[0]).toBeTruthy();
		expect(numbers[1], 'both tabs name the one order').toBe(numbers[0]);
		const after = await ordersOfFreeShopper();
		expect(after.length - before, 'orders made by the two presses').toBe(1);
		const order = after.find((row) => row['orderNumber'] === numbers[0]);
		expect(order).toMatchObject({ status: 'placed', paymentStatus: 'paid' });
		await other.close();

		// The admin's order page says why there is no payment on it.
		await page.goto(`${ADMIN}/order/details/${String(order?._id)}`);
		await expect(page.locator('body')).toContainText('Nothing to pay: the discounts cover the whole order');
	});
});
