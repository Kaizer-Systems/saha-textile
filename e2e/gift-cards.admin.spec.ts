import { createHmac, hkdfSync } from 'node:crypto';

import { devices, type Browser, type BrowserContext, type Page } from '@playwright/test';

import { COOKIE_POLICY_VERSION } from '../apps/storefront/src/app/core/consent/cookie-catalogue';
import { routeGatewaysToSimulator } from '../packages/gateway-simulator/src/gateway-hosts';
import { AdminApi, type Json } from './business-setup';
import { withDatabase } from './database';
import { ADMIN, API_URL, SHOP, expect, test } from './support';

/**
 * A gift card from start to end (brief "Gift cards", approved 7 Dec 2026; the card face, 11 Dec), on the shop and the
 * admin: a shopper buys a card for someone on the gift card page and pays at the INR gateway; the paid order issues the
 * card, which the admin's Customers › Gift cards lists, not yet added; the recipient opens the card's own link (the
 * email's button) as a guest, signs in and it is added; she spends it on a stole, the balance paying the whole order with
 * no gateway; staff cancel that order and the money comes back to her card as a refund lot with its own date.
 *
 * The payment is taken by the gateway simulator (`packages/gateway-simulator`, a test-only stand-in for CCAvenue on this
 * computer), named by `E2E_GATEWAY_SIMULATOR_URL`, with the API on CCAvenue's test settings and the simulator's
 * test-only redirect (`pnpm e2e:stack` runs this spec so in its gateway round). A stack without it skips the paid steps
 * and says so; the page's own checks still run.
 *
 * Setup through the admin API, each step checked first: the books (a card sale posts a journal), a warehouse that ships
 * online orders (a refund voucher is booked at one), a bank the gateway pays into, CCAvenue switched on, and an occasion
 * with one design. Uploading art needs the media storage this stack does not run, so the design's art is a stand-in row
 * whose files do not exist (as `ensureHomeBanners` does); the shop then draws the card's words over an empty picture.
 * The card's link is signed as the API signs it, so the test needs the stack's `CSRF_SECRET` (or `JWT_REFRESH_SECRET`)
 * in its environment, as `pnpm e2e:stack` gives it through `apps/api/.env`.
 */

const BUYER = { email: 'harsh.sharma.031@example.com', name: 'Harsh' };
const RECIPIENT = { email: 'megha.sharma.032@example.com', name: 'Megha', mobile: '9830012345' };
const STOLE = 'handwoven-cotton-stole';
/**
 * The test gateway, the one place this spec knows how a payment is taken in a browser test: today the gateway simulator
 * at `E2E_GATEWAY_SIMULATOR_URL`, whose payment page has one button per outcome. The shop sends the browser to CCAvenue's
 * own billing page, which the shopper's browser routes to the simulator (`testGatewayRoutes`). A change to how the
 * simulator is reached changes only these.
 */
const TEST_GATEWAY = process.env['E2E_GATEWAY_SIMULATOR_URL'] ?? '';
const SIMULATOR = !!TEST_GATEWAY;
const NEEDS_SIMULATOR =
	'waits for the gateway simulator: start the API on its settings with its redirect and set E2E_GATEWAY_SIMULATOR_URL (pnpm e2e:stack does, in its gateway round)';

/**
 * A shopper's browser sends CCAvenue's pages to the simulator. The return comes back to the API's https address; an API
 * on plain http (a copy on its own ports) is reached there through the same routing.
 */
async function testGatewayRoutes(context: BrowserContext): Promise<void> {
	if (!SIMULATOR) return;
	const plain = API_URL.startsWith('http:');
	await routeGatewaysToSimulator(context, {
		simulator: TEST_GATEWAY,
		origins: plain ? { [new URL(API_URL.replace(/^http:/, 'https:')).origin]: API_URL } : {},
	});
}

/** Pays on the test gateway's page the shop sent the browser to; the browser then comes back to the shop. */
async function payAtTestGateway(page: Page): Promise<void> {
	await expect(page).toHaveURL(/^https:\/\/[a-z]+\.ccavenue\.com\//);
	await page.getByRole('button', { name: 'Pay', exact: true }).click();
}

const run = Date.now().toString(36);
/** Names take English letters only, so the run's tag is spelt in letters (3 → d). */
const word = (text: string) => text.replace(/\d/g, (digit) => 'abcdefghij'[Number(digit)] ?? 'x');
const OCCASION = `Anniversary ${word(run)}`;
/** The big card beside the form (the design tiles below it are small cards too). */
const CARD = '#gc_preview .gc-preview-box app-gift-card-preview';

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
async function shopperBrowser(browser: Browser): Promise<{ context: BrowserContext; page: Page }> {
	const context = await browser.newContext({ ...devices['Desktop Chrome'], ignoreHTTPSErrors: true });
	await context.addCookies([CONSENT, { name: 'st_newsletter', value: 'never', domain: 'localhost', path: '/' }]);
	await context.addInitScript(() => sessionStorage.setItem('st_newsletter_shown', '1'));
	await testGatewayRoutes(context);
	return { context, page: await context.newPage() };
}

/** Signs in with the one-time code (the local stack's fixed 123456), from wherever the shop sent the shopper. */
async function signIn(page: Page, email: string, from = `${SHOP}/en/auth/login`): Promise<void> {
	if (!page.url().includes('/auth/login')) await page.goto(from);
	await page.waitForLoadState('networkidle');
	await page.locator('#email').fill(email);
	await page.getByRole('button', { name: /one-time code/i }).click();
	await page.locator('#login_btn').click();
	await page.locator('input[formcontrolname="code"]').fill('123456');
	await page.locator('#login_btn').click();
	await expect(page).not.toHaveURL(/auth\/login/);
}

/** Empties the signed-in shopper's bag, so an earlier run's lines don't change the totals. */
async function emptyBag(page: Page): Promise<void> {
	const csrf = await page.request.get(`${API_URL}/auth/csrf`);
	const token = ((await csrf.json()) as { csrfToken: string }).csrfToken;
	const cart = (await (await page.request.get(`${API_URL}/cart/current`)).json()) as {
		lines?: { id: string }[];
	} | null;
	for (const line of cart?.lines ?? [])
		await page.request.delete(`${API_URL}/cart/current/lines/${line.id}`, { headers: { 'x-csrf-token': token } });
}

/** The signed-in shopper's gift card balance, as the API holds it. */
async function balanceOf(page: Page): Promise<number> {
	const answer = await page.request.get(`${API_URL}/storefront/gift-cards`);
	expect(answer.status(), await answer.text()).toBe(200);
	return ((await answer.json()) as { balanceINR: number }).balanceINR;
}

/** "₹4,250.00": a balance as the account page writes it. */
const rupees2 = (amount: number) =>
	`₹${amount.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/** The words of an element as a person reads them: the dot between the names is spaced by its margin. */
const words = async (page: Page, selector: string) =>
	(await page.locator(selector).first().innerText())
		.replace(/\s*·\s*/g, ' · ')
		.replace(/\s+/g, ' ')
		.trim();

/** Today in India, as the API dates a gateway's bank. */
const indianToday = () => new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);

/** Books, a shipping warehouse, a bank and CCAvenue on when the simulator runs; an occasion with a live design always. */
async function setUp(admin: AdminApi): Promise<void> {
	if (SIMULATOR) {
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
		if (settings['activeInrGateway'] !== 'ccavenue' || !settings.paysInto['ccavenue']?.length)
			await admin.ok('POST', '/admin/payments/routing', {
				...settings,
				activeInrGateway: 'ccavenue',
				paysInto: { ...settings.paysInto, ccavenue: [{ bankAccountId: bank.id, from: indianToday() }] },
			});
	}
	const occasion = await admin.ok('POST', '/admin/gift-card-designs/occasions', {
		name: { en: OCCASION, bn: `বিবাহবার্ষিকী ${word(run)}` },
		kind: 'any_time',
		live: true,
	});
	const design = await admin.ok('POST', '/admin/gift-card-designs/designs', {
		occasionId: occasion.id,
		name: {},
		textTone: 'light',
		wordsSide: 'left',
		live: true,
	});
	const cdn = 'https://saha-textile-media.sgp1.cdn.digitaloceanspaces.com/e2e/gift-card-art';
	await withDatabase((db) =>
		db.collection('giftCardDesigns').updateOne(
			{ _id: design.id as never },
			{
				$set: {
					art: {
						version: 1,
						assetId: `med_e2e_gift_card_${run}`,
						masterKey: `e2e/gift-card-art/${run}/master.webp`,
						width: 2048,
						height: 1292,
						sizes: [512, 1024].flatMap((width) =>
							(['avif', 'webp'] as const).map((format) => ({
								width,
								format,
								url: `${cdn}/${run}-${width}.${format}`,
								key: `e2e/gift-card-art/${run}-${width}.${format}`,
							})),
						),
						at: new Date().toISOString(),
						by: null,
					},
				},
			},
		),
	);
}

/** The card the buyer's order issued, as Customers › Gift cards lists it. */
async function cardOf(admin: AdminApi, orderNumber: string): Promise<Json & { id: string; last4: string }> {
	const list = await admin.ok<{ rows: (Json & { id: string; last4: string; orderNumber: string })[] }>(
		'GET',
		`/admin/gift-cards?search=${encodeURIComponent(orderNumber)}`,
	);
	const card = list.rows.find((row) => row.orderNumber === orderNumber);
	expect(card, `no card for ${orderNumber}`).toBeTruthy();
	return card as Json & { id: string; last4: string };
}

/**
 * The card's own link, the token the recipient's email button carries. This stack's notifier (NOTIFICATION_PROVIDER=
 * console) sends nothing and keeps no copy of a message, so the token is made here as the API signs it
 * (apps/api/src/gift-cards/gift-card-codes.ts, `link`), without importing API source: the card id and an HMAC under a
 * key drawn from the stack's token key (CSRF_SECRET, else JWT_REFRESH_SECRET). Should the API sign differently, the
 * link page answers "No such card" and the add step fails on its first check.
 */
function linkOf(cardId: string): string {
	const tokenKey = process.env['CSRF_SECRET'] || process.env['JWT_REFRESH_SECRET'] || '';
	const key = Buffer.from(hkdfSync('sha256', tokenKey, 'saha-textile-gift-card', 'gift card code sealing', 32));
	const signature = createHmac('sha256', key).update(`gift-card-link:${cardId}`).digest('base64url').slice(0, 32);
	return `${cardId}.${signature}`;
}

/** Fills the delivery address when the shopper has none saved (a saved one is chosen by default). */
async function addressIfNeeded(page: Page, name: string): Promise<void> {
	if (!(await page.locator('#chk_delivery_name').isVisible())) return;
	await page.locator('#chk_delivery_name').fill(name);
	await page.locator('#chk_delivery_mobile').fill('9830012345');
	await page.locator('#chk_delivery_postal').fill('700029');
	await expect(page.locator('#chk_delivery_city')).toHaveValue(/Kolkata/i);
	await page.locator('#chk_delivery_line1').fill('3 Southern Avenue');
	if (await page.locator('#chk_delivery_label').isVisible()) await page.locator('#chk_delivery_label').fill('Home');
}

test.describe('Gift cards: buy → issue → add → spend → refund (brief "Gift cards")', () => {
	// One card moves through every step, each on the one before.
	test.describe.configure({ mode: 'serial' });
	test.setTimeout(180_000);

	let orderNumber = '';
	let card: Json & { id: string; last4: string } = { id: '', last4: '' };
	let spentOrder = '';
	/** The last four of the card the balance drew from for the stole. */
	let drawn = '';
	/** The recipient's balance once the card is added (an earlier run's cards may still hold money). */
	let balance = 0;

	/** The recipient's own browser, signed in once in the add step and kept for the steps after (one code at a time). */
	let recipient: { context: BrowserContext; page: Page } | null = null;
	const recipientPage = (): Page => {
		expect(recipient, 'the recipient signed in at the add step').not.toBeNull();
		return (recipient as { page: Page }).page;
	};
	test.afterAll(async () => {
		await recipient?.context.close();
	});

	test.beforeAll(async ({ browser }) => {
		const context = await browser.newContext({ storageState: 'node_modules/.cache/playwright/admin-state.json' });
		try {
			await setUp(new AdminApi(context.request));
		} finally {
			await context.close();
		}
	});

	test('the gift card page shows Piya and Shinjan on the card until the buyer types, in English and বাংলা', async ({
		browser,
	}) => {
		const { context, page } = await shopperBrowser(browser);
		await page.goto(`${SHOP}/en/gift-cards`);
		await page.waitForLoadState('networkidle');
		await page.locator('label.gc-occ-chip', { hasText: OCCASION }).click();
		// The names the owner chose stand in on the card and in the boxes until something is typed (11 Dec 2026).
		await expect(page.locator('#gc_to')).toHaveAttribute('placeholder', 'Piya');
		await expect(page.locator('#gc_from')).toHaveAttribute('placeholder', 'Shinjan');
		await expect.poll(() => words(page, `${CARD} .gc-face-names`)).toBe('For Piya · from Shinjan');
		await expect(page.locator(`${CARD} .gc-face-title`)).toHaveText('Gift card');
		// The shop never shows a real code: the placeholder in four groups, and the month a card bought today lasts to.
		await expect(page.locator(`${CARD} .gc-band-code`)).toHaveText('XXXX XXXX XXXX XXXX');
		await expect(page.locator(`${CARD} .gc-band-valid`)).toContainText(/Valid till [A-Z][a-z]{2} \d{4}/);
		await page.locator('#gc_to').pressSequentially('Ri');
		await expect.poll(() => words(page, `${CARD} .gc-face-names`)).toBe('For Ri · from Shinjan');
		await page.locator('#gc_to').fill('');
		await expect.poll(() => words(page, `${CARD} .gc-face-names`)).toBe('For Piya · from Shinjan');

		// বাংলা: the face's own words, and the serif lines drawn upright (no slant made up for Bengali letters, 3cc1fdf70).
		await page.goto(`${SHOP}/bn/gift-cards`);
		await page.waitForLoadState('networkidle');
		await expect(page.locator(`${CARD} .gc-face-title`)).toHaveText('গিফট কার্ড');
		await expect.poll(() => words(page, `${CARD} .gc-face-names`)).toBe('পাবেন Piya · দিচ্ছেন Shinjan');
		for (const line of ['.gc-face-title', '.gc-face-names']) {
			const synthesis = await page
				.locator(`${CARD} ${line}`)
				.evaluate((element) => getComputedStyle(element).getPropertyValue('font-synthesis'));
			expect(synthesis, `${line} font-synthesis`).toBe('none');
		}
		await context.close();
	});

	test('buys a card for someone and pays at the gateway; the paid order issues it (buy, issue)', async ({
		browser,
		page,
	}) => {
		test.skip(!SIMULATOR, NEEDS_SIMULATOR);
		const shopper = await shopperBrowser(browser);
		const shop = shopper.page;
		await signIn(shop, BUYER.email);
		await emptyBag(shop);
		await shop.goto(`${SHOP}/en/gift-cards`);
		await shop.waitForLoadState('networkidle');
		await shop.locator('label.gc-occ-chip', { hasText: OCCASION }).click();
		await shop.locator('#gc_amount label', { hasText: '₹2,500' }).click();
		await shop.locator('#gc_to').fill(RECIPIENT.name);
		await shop.locator('#gc_reach').fill(RECIPIENT.email);
		// Their mobile number as well, with India's calling code as the page opens (owner, 23 Dec 2026: both asked for,
		// the card goes by email and, to an Indian mobile, by SMS).
		await shop.locator('#gc_mobile').fill(RECIPIENT.mobile);
		await shop.locator('#gc_from').fill(BUYER.name);
		await shop.locator('#gc_msg').fill('Happy anniversary!');
		await expect
			.poll(() => words(shop, `${CARD} .gc-face-names`))
			.toBe(`For ${RECIPIENT.name} · from ${BUYER.name}`);
		await expect(shop.locator(`${CARD} .gc-face-amount`)).toHaveText('₹2,500');

		// Add to Cart opens the bag, whose line says who it is for and that it goes once paid.
		await shop.locator('#gc_add_to_cart').click();
		await expect(shop.locator('body')).toContainText(`Gift card · ₹2,500 for ${RECIPIENT.name}, sent once paid`);

		// The checkout: a bag of gift cards alone pays its amount at the gateway (no balance on a card, owner 7 Dec).
		await shop.goto(`${SHOP}/en/checkout`);
		await shop.waitForLoadState('networkidle');
		await addressIfNeeded(shop, 'Harsh Sharma');
		const pay = shop.locator('button.proceed-btn');
		await expect(pay).toHaveText(/Pay ₹2,500/);
		await pay.click();

		// The test gateway's payment page: Pay, and the browser comes back through the API to the shop.
		await payAtTestGateway(shop);
		await expect(shop.getByRole('heading', { name: 'Thank you! Your order is placed' })).toBeVisible({
			timeout: 30_000,
		});
		orderNumber = ((await shop.locator('body').innerText()).match(/ST-\d{4}-\d{6}/) ?? [''])[0];
		expect(orderNumber).toMatch(/^ST-\d{4}-\d{6}$/);
		await shopper.context.close();

		// Issued at once and listed in Customers › Gift cards, its code masked, not yet added by anyone.
		const admin = new AdminApi(page.request);
		await expect.poll(async () => (await cardOf(admin, orderNumber)).id).toMatch(/^gc_/);
		card = await cardOf(admin, orderNumber);
		expect(card).toMatchObject({ kind: 'sold', status: 'not_added', amountINR: 2500, leftINR: 2500 });
		await page.goto(`${ADMIN}/gift-cards`);
		const row = page.locator('#gc_table tbody tr', { hasText: card.last4 });
		// Sold, bought by the buyer, not added yet, its whole ₹2,500 left.
		await expect(row).toContainText('Sold');
		await expect(row).toContainText('Harsh Sharma');
		await expect(row).toContainText('not added yet');
		await expect(row).toContainText('2,500.00');
		await row.click();
		await expect(page).toHaveURL(new RegExp(`/gift-cards/${card.id}`));
		await expect(page.locator('body')).toContainText(`•••• •••• •••• ${card.last4}`);
	});

	test('the recipient opens the card’s link as a guest, signs in, and it is added (add)', async ({ browser }) => {
		test.skip(!SIMULATOR, NEEDS_SIMULATOR);
		expect(card.id, 'the card bought in the step before').toMatch(/^gc_/);
		recipient = await shopperBrowser(browser);
		const { page } = recipient;
		await page.goto(`${SHOP}/en/gift-cards/add/${encodeURIComponent(linkOf(card.id))}`);
		await page.waitForLoadState('networkidle');
		await expect(page.locator('#gc_link_page h1')).toHaveText(`${BUYER.name} sent you a gift card`);
		await expect(page.locator('#gc_link_page')).toContainText('“Happy anniversary!”');
		await expect
			.poll(() => words(page, '#gc_link_page .gc-face-names'))
			.toBe(`For ${RECIPIENT.name} · from ${BUYER.name}`);
		// One press: a guest is sent to sign in and brought back, and the card is added without a second press.
		await page.locator('#gc_link_add').click();
		await expect(page).toHaveURL(/\/auth\/login/);
		await signIn(page, RECIPIENT.email);
		await expect(page).toHaveURL(/\/gift-cards\/add\//);
		await expect(page.locator('#gc_link_page .alert-success')).toContainText(
			/₹2,500 added, usable until \d+ \w+ \d{4}/,
		);

		// Account › Gift cards and wallet: the balance with the card in it, and the card with its whole amount.
		balance = await balanceOf(page);
		expect(balance).toBeGreaterThanOrEqual(2500);
		await page.goto(`${SHOP}/en/account/gift-cards`);
		await page.waitForLoadState('networkidle');
		await expect(page.locator('#gc_balcards')).toContainText(rupees2(balance));
		const row = page.locator('#gc_cards .gc-row', { hasText: card.last4 });
		await expect(row).toContainText('₹2,500');
		await expect(row.locator('.gc-chip')).toContainText(/expires \d+ \w+ \d{4}/);
	});

	test('the balance pays a whole order with no gateway, and the order page says so (spend)', async () => {
		test.skip(!SIMULATOR, NEEDS_SIMULATOR);
		const page = recipientPage();
		await emptyBag(page);
		await page.goto(`${SHOP}/en/product/${STOLE}`);
		const buyBox = page.locator('app-buy-box');
		await expect(buyBox).not.toHaveAttribute('ngh', /.*/);
		const [saved] = await Promise.all([
			page.waitForResponse((response) => response.url().includes('/cart/current/lines')),
			buyBox
				.getByRole('button', { name: /add to cart/i })
				.first()
				.click(),
		]);
		expect(saved.status()).toBeLessThan(300);
		await page.goto(`${SHOP}/en/checkout`);
		await page.waitForLoadState('networkidle');
		await addressIfNeeded(page, 'Megha Sharma');
		// The balance starts ticked and draws the lot that expires soonest: on a fresh database this run's card, after
		// an earlier run one of that run's cards.
		await expect(page.locator('#gc_use')).toBeChecked();
		await expect(page.locator('#gc_lots li')).toHaveCount(1);
		await expect(page.locator('#gc_lots li')).toContainText(
			/Card ending \w{4} ₹750\.00\s*·\s*expires \d+ \w+, in \d+ days/,
		);
		drawn = /Card ending (\w{4})/.exec(await page.locator('#gc_lots li').innerText())?.[1] ?? '';
		const place = page.locator('button.proceed-btn');
		await expect(place).toBeEnabled();
		await place.click();
		await expect(page.getByRole('heading', { name: 'Thank you! Your order is placed' })).toBeVisible({
			timeout: 30_000,
		});
		spentOrder = ((await page.locator('body').innerText()).match(/ST-\d{4}-\d{6}/) ?? [''])[0];
		expect(spentOrder).toMatch(/^ST-\d{4}-\d{6}$/);
		expect(await balanceOf(page)).toBe(balance - 750);

		// The order page names what the balance paid and from which card.
		await page.getByRole('link', { name: /order/i }).first().click();
		await expect(page.locator('body')).toContainText(`Gift card balance · cards ending ${drawn} ₹750`);
	});

	test('cancelling the order gives the money back to the card as a dated refund lot (refund)', async ({ page }) => {
		test.skip(!SIMULATOR, NEEDS_SIMULATOR);
		expect(spentOrder, 'the order paid with the card in the step before').toMatch(/^ST-/);
		const admin = new AdminApi(page.request);
		const orders = await admin.ok<{ items: (Json & { orderNumber: string })[] }>(
			'GET',
			`/admin/orders?q=${encodeURIComponent(spentOrder)}`,
		);
		const order = orders.items.find((row) => row.orderNumber === spentOrder);
		expect(order, `order ${spentOrder} in the admin list`).toBeTruthy();
		await page.goto(`${ADMIN}/order/details/${order?.id}`);
		await expect(page.locator('body')).toContainText(spentOrder);
		// Update status › Cancelled: a paid order not yet invoiced is cancelled and refunded in one step; its gift card
		// share can only go back to the cards it came from.
		await page.getByRole('button', { name: /Update status/i }).click();
		const popup = page.locator('.modal-content');
		// The steps are the theme dropdown, read afresh as the pop-up opens (owner, 23 Dec 2026); its list opens over
		// the page, outside the pop-up.
		await popup.locator('#order_status_to .select2-selection').click();
		const cancelled = page.locator('.select2-results__option', { hasText: /^\s*Cancelled/ });
		await expect(cancelled).not.toHaveAttribute('aria-disabled', 'true');
		await cancelled.click();
		await expect(popup.getByRole('heading', { name: `Cancel order ${spentOrder}` })).toBeVisible();
		await expect(popup).toContainText('Refund ₹750');
		// Brief "Gift cards" A3, as the owner chose on 12 Dec 2026 (option B): the refund is the split table, one row per way
		// the order was paid. The card's row goes back to the card with the new lot's date and why; nothing asks for a bank
		// or a UTR, and no way back is offered to choose.
		await expect(popup).toContainText('₹750 · Gift card balance');
		await expect(popup).not.toContainText('paid by hand');
		const rows = popup.locator('#rf_refund_split tbody tr');
		await expect(rows).toHaveCount(1);
		await expect(rows.first()).toContainText(`Gift card balance (•••• ${drawn})`);
		await expect(rows.first()).toContainText('750.00');
		await expect(rows.first()).toContainText(/Back to the card, usable until \d+ \w+ \d{4}/);
		await expect(rows.first()).toContainText(
			/The card’s own \d+ \w+ \(later than the refund grace\)|days from the refund/,
		);
		await expect(popup).toContainText('Each method gets back the share it paid: ₹750 of ₹750 is 100%.');
		for (const other of ['input[type="radio"][name^="rf_"]', '#rf_ledger', '#rf_reference'])
			await expect(popup.locator(other)).toHaveCount(0);
		const save = popup.locator('.modal-footer .right-part button.btn-danger');
		await expect(save).toHaveText('Cancel and refund ₹750');
		await expect(save).toBeEnabled();
		// The screen and the API agree: the write names the gift card balance as the way back.
		const [sent] = await Promise.all([
			page.waitForRequest((request) => request.url().endsWith(`/admin/orders/${order?.id}/cancel-and-refund`)),
			save.click(),
		]);
		expect(sent.postDataJSON()).toMatchObject({ refund: { how: 'gift_card' } });
		await expect(popup).toHaveCount(0);

		// The card it was drawn from: the money back as a refund lot from this order, usable until its own date.
		const drawnCard = await admin.ok<{ rows: (Json & { id: string; last4: string })[] }>(
			'GET',
			`/admin/gift-cards?search=${drawn}`,
		);
		const id = drawnCard.rows.find((row) => row.last4 === drawn)?.id;
		const detail = await admin.ok<{ lots: (Json & { source?: { orderNumber?: string } })[] }>(
			'GET',
			`/admin/gift-cards/${id}`,
		);
		const lot = detail.lots.find((row) => row['kind'] === 'refund' && row.source?.orderNumber === spentOrder);
		expect(lot, `a refund lot from ${spentOrder} on card ${drawn}`).toMatchObject({ amountINR: 750, leftINR: 750 });

		// The recipient sees it on her account with its green "usable until" chip.
		const shop = recipientPage();
		await shop.goto(`${SHOP}/en/account/gift-cards`);
		await shop.waitForLoadState('networkidle');
		const back = shop.locator('#gc_cards .gc-row', { hasText: spentOrder });
		await expect(back).toContainText('₹750');
		await expect(back.locator('.gc-chip')).toContainText(/usable until \d+ \w+ \d{4}/);
		expect(await balanceOf(shop)).toBe(balance);
		await expect(shop.locator('#gc_balcards')).toContainText(rupees2(balance));
	});
});
