import { devices, type Browser, type BrowserContext, type Page } from '@playwright/test';

import { COOKIE_POLICY_VERSION } from '../apps/storefront/src/app/core/consent/cookie-catalogue';
import { todayInIndia } from '../packages/core-domain/src/days/days';
import { routeGatewaysToSimulator } from '../packages/gateway-simulator/src/gateway-hosts';
import { API_URL, SHOP, expect, signInWithCode } from './support';

import type { AdminApi, Json } from './business-setup';

/**
 * The test gateway, the one place the specs know how a payment is taken in a browser test: today the gateway simulator
 * at `E2E_GATEWAY_SIMULATOR_URL`, whose payment page has one button per outcome. The shop sends the browser to CCAvenue's
 * own billing page, which the shopper's browser routes to the simulator (`testGatewayRoutes`). A change to how the
 * simulator is reached changes only these.
 */
const TEST_GATEWAY = process.env['E2E_GATEWAY_SIMULATOR_URL'] ?? '';
export const SIMULATOR = !!TEST_GATEWAY;
export const NEEDS_SIMULATOR =
	'waits for the gateway simulator: start the API on its settings with its redirect and set E2E_GATEWAY_SIMULATOR_URL (pnpm e2e:stack does, in its gateway round)';

/**
 * A shopper's browser sends CCAvenue's pages to the simulator. The return comes back to the API's https address; an API
 * on plain http (a copy on its own ports) is reached there through the same routing.
 */
export async function testGatewayRoutes(context: BrowserContext): Promise<void> {
	if (!SIMULATOR) return;
	const plain = API_URL.startsWith('http:');
	await routeGatewaysToSimulator(context, {
		simulator: TEST_GATEWAY,
		origins: plain ? { [new URL(API_URL.replace(/^http:/, 'https:')).origin]: API_URL } : {},
	});
}

/** The buyer pays a payment request whole, as they would from the gateway's own page for it. */
export async function payRequest(gateway: 'ccavenue' | 'paypal', gatewayRequestId: string): Promise<void> {
	const paid = await fetch(`${TEST_GATEWAY}/simulator/${gateway}/invoices/${gatewayRequestId}/pay`, {
		method: 'POST',
		headers: { 'content-type': 'application/json' },
		body: '{}',
	});
	expect(paid.status, await paid.text()).toBe(200);
}

/** The buyer disputes a PayPal payment, by its reference, and PayPal's notice of it reaches the API; the case's number. */
export async function disputeAtPaypal(paymentReference: string): Promise<string> {
	const told = await fetch(`${TEST_GATEWAY}/simulator/paypal/disputes`, {
		method: 'POST',
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify({ captureId: paymentReference, webhook: true }),
	});
	const { dispute, webhook } = (await told.json()) as {
		dispute?: { dispute_id: string };
		webhook?: { status: number };
	};
	expect([told.status, webhook?.status], 'the API takes the notice').toEqual([201, 200]);
	return dispute?.dispute_id ?? '';
}

/** Pays on the test gateway's page the shop sent the browser to; the browser then comes back to the shop. */
export async function payAtTestGateway(page: Page): Promise<void> {
	await expect(page).toHaveURL(/^https:\/\/[a-z]+\.ccavenue\.com\//);
	await page.getByRole('button', { name: 'Pay', exact: true }).click();
}

/** The shop's newest cookie answer, as `support.ts` gives its own pages, for the shoppers' own browsers. */
const CONSENT = {
	name: 'st_consent',
	value: encodeURIComponent(
		JSON.stringify({
			id: '3f0e8f6e-7f1b-4c55-9a55-1d9f6e1a0031',
			version: COOKIE_POLICY_VERSION,
			savedAt: '2026-11-07T00:00:00.000Z',
			categories: { functional: true, analytics: false, targeting: false, marketing: false, promotional: false },
		}),
	),
	domain: 'localhost',
	path: '/',
};

/** A shopper's own browser: no admin session, the cookie box answered, the newsletter seen. */
export async function shopperBrowser(browser: Browser): Promise<{ context: BrowserContext; page: Page }> {
	const context = await browser.newContext({ ...devices['Desktop Chrome'], ignoreHTTPSErrors: true });
	await context.addCookies([CONSENT, { name: 'st_newsletter', value: 'never', domain: 'localhost', path: '/' }]);
	await context.addInitScript(() => sessionStorage.setItem('st_newsletter_shown', '1'));
	await testGatewayRoutes(context);
	return { context, page: await context.newPage() };
}

/** Signs in with the one-time code (the local stack's fixed 123456), from wherever the shop sent the shopper. */
export async function signIn(page: Page, email: string, from = `${SHOP}/en/auth/login`): Promise<void> {
	if (!page.url().includes('/auth/login')) await page.goto(from);
	await signInWithCode(page, email);
	await expect(page).not.toHaveURL(/auth\/login/);
}

/** Empties the signed-in shopper's bag, so an earlier run's lines don't change the totals. */
export async function emptyBag(page: Page): Promise<void> {
	const csrf = await page.request.get(`${API_URL}/auth/csrf`);
	const token = ((await csrf.json()) as { csrfToken: string }).csrfToken;
	const cart = (await (await page.request.get(`${API_URL}/cart/current`)).json()) as {
		lines?: { id: string }[];
	} | null;
	for (const line of cart?.lines ?? [])
		await page.request.delete(`${API_URL}/cart/current/lines/${line.id}`, { headers: { 'x-csrf-token': token } });
}

/** Fills the delivery address when the shopper has none saved (a saved one is chosen by default). */
export async function addressIfNeeded(page: Page, name: string): Promise<void> {
	if (!(await page.locator('#chk_delivery_name').isVisible())) return;
	await page.locator('#chk_delivery_name').fill(name);
	await page.locator('#chk_delivery_mobile').fill('9830012345');
	await page.locator('#chk_delivery_postal').fill('700029');
	await expect(page.locator('#chk_delivery_city')).toHaveValue(/Kolkata/i);
	await page.locator('#chk_delivery_line1').fill('3 Southern Avenue');
	if (await page.locator('#chk_delivery_label').isVisible()) await page.locator('#chk_delivery_label').fill('Home');
}

/** What a payment at a gateway needs: the books, a warehouse online orders ship from, a bank, and both gateways on. */
export async function gatewayTakesPayments(admin: AdminApi): Promise<void> {
	const chart = await admin.ok<{ groups: unknown[] }>('GET', '/admin/accounts/chart');
	if (!chart.groups.length) {
		const books = await admin.try('POST', '/admin/accounts/templates/set-up-books');
		expect([200, 409], JSON.stringify(books.body)).toContain(books.status);
	}
	// A refund voucher is booked at a location: the warehouse online orders ship from. It holds no stock of its own
	// here, so what the website sells is unchanged.
	const places = await admin.ok<Json[] | { items: Json[] }>('GET', '/admin/locations');
	if (!(Array.isArray(places) ? places : places.items).some((row) => row['warehouse'] && row['shipsOnline']))
		await admin.ok('POST', '/admin/locations', {
			name: 'Warehouse e2e',
			shortCode: 'WHE2E',
			warehouse: true,
			shipsOnline: true,
			address: '29 KB Basu Road, Barasat',
			city: 'Kolkata',
			pin: '700124',
			stateCode: '19',
		});
	const banks = await admin.ok<Json[] | { items: Json[] }>('GET', '/admin/accounts/banks');
	const list = Array.isArray(banks) ? banks : banks.items;
	const bank: Json =
		list.find((row) => row['shortName'] === 'Gateway bank e2e') ??
		(await admin.ok<Json>('POST', '/admin/accounts/banks', {
			kind: 'current',
			ifsc: 'HDFC0001234',
			bankName: 'HDFC Bank',
			holder: 'K.R. Marketing',
			number: '50200012345678',
			shortName: 'Gateway bank e2e',
		}));
	const routing = await admin.ok<{ settings: Json & { paysInto: Record<string, unknown[]>; revision: number } }>(
		'GET',
		'/admin/payments/routing',
	);
	const { updatedAt: _at, updatedBy: _by, ...settings } = routing.settings;
	const into = [{ bankAccountId: bank.id, from: todayInIndia() }];
	const banksOf = (gateway: string) => (settings.paysInto[gateway]?.length ? settings.paysInto[gateway] : into);
	if (
		settings['activeInrGateway'] !== 'ccavenue' ||
		!settings['paypalTakesNewPayments'] ||
		['ccavenue', 'paypal'].some((gateway) => !settings.paysInto[gateway]?.length)
	)
		await admin.ok('POST', '/admin/payments/routing', {
			...settings,
			activeInrGateway: 'ccavenue',
			paypalTakesNewPayments: true,
			paysInto: { ...settings.paysInto, ccavenue: banksOf('ccavenue'), paypal: banksOf('paypal') },
		});
}
