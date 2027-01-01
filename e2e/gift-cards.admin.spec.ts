import { createHmac, hkdfSync } from 'node:crypto';

import type { BrowserContext, Page, Request } from '@playwright/test';

import { addDays, todayInIndia } from '../packages/core-domain/src/days/days';

import { AdminApi, type Json } from './business-setup';
import { withDatabase } from './database';
import { tamper } from './date-box';
import { nextQuarter, pickShopDay, pickShopTime, shopCalendar, shopDay, turnMonth, turnToDay } from './shop-date-box';
import { ADMIN, API_URL, SHOP, expect, openDropdown, test } from './support';
import {
	addressIfNeeded,
	emptyBag,
	gatewayTakesPayments,
	NEEDS_SIMULATOR,
	payAtTestGateway,
	shopperBrowser,
	signIn,
	SIMULATOR,
} from './test-gateway';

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
const run = Date.now().toString(36);
/** Names take English letters only, so the run's tag is spelt in letters (3 → d). */
const word = (text: string) => text.replace(/\d/g, (digit) => 'abcdefghij'[Number(digit)] ?? 'x');
const OCCASION = `Anniversary ${word(run)}`;
/** The big card beside the form (the design tiles below it are small cards too). */
const CARD = '#gc_preview .gc-preview-box app-gift-card-preview';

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

/** What a payment needs when the simulator runs (`gatewayTakesPayments`); an occasion with a live design always. */
async function setUp(admin: AdminApi): Promise<void> {
	if (SIMULATOR) await gatewayTakesPayments(admin);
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

/** The gift card page filled in for the recipient: ₹2,500, on this run's own occasion. */
async function fillCard(shop: Page): Promise<void> {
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
}

/** Pays for a bag of gift cards alone at the test gateway; the number of the order it placed. */
async function payForCards(shop: Page): Promise<string> {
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
	const placed = ((await shop.locator('body').innerText()).match(/ST-\d{4}-\d{6}/) ?? [''])[0];
	expect(placed).toMatch(/^ST-\d{4}-\d{6}$/);
	return placed;
}

/** What the order is now, as the shop keeps it. */
const statusOf = (number: string): Promise<string> =>
	withDatabase(async (db) => String((await db.collection('orders').findOne({ orderNumber: number }))?.['status']));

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

	test('a card goes on a day and at a time picked from the shop’s own boxes; typed, changed in the page or sent by a script, nothing else is taken', async ({
		browser,
	}) => {
		const { context, page } = await shopperBrowser(browser);
		// The shop names its language behind the address: ".../cart/current/lines?locale=en".
		const adds = (request: Request) =>
			request.method() === 'POST' && new URL(request.url()).pathname === '/cart/current/lines';
		const sent: Json[] = [];
		page.on('request', (request) => {
			if (adds(request)) sent.push(request.postDataJSON() as Json);
		});
		await fillCard(page);
		// Its own heading: "Send it to someone" says "now or on a date" too.
		await page.locator('label', { has: page.getByText('On a date', { exact: true }) }).click();
		const day = page.locator('#gc_day');
		const time = page.locator('#gc_time');
		const add = page.locator('#gc_add_to_cart');
		const answer = await page.request.get(`${API_URL}/storefront/gift-cards/page?locale=en`);
		const last = todayInIndia(new Date(((await answer.json()) as { sendUntil: string }).sendUntil));
		// Ninety days ahead, by the server's rule (its company plans twelve months ahead).
		expect(last).toBe(addDays(todayInIndia(), 90));
		const tomorrow = addDays(todayInIndia(), 1);
		await expect(day).toHaveValue(shopDay(tomorrow));
		await expect(time).toContainText('8:00 am');

		// Its limits stand under the calendar: from the first day still to come to the ninetieth, which ends its months.
		await day.click();
		const calendar = shopCalendar(page);
		await expect(calendar).toContainText(`to ${shopDay(last)}, up to 90 days ahead.`);
		const gone = await turnToDay(calendar, addDays(todayInIndia(), -1));
		if (await gone.count()) await expect(gone).toHaveClass(/disabled/);
		else await expect(calendar.locator('.ngb-dp-arrow button').first()).toBeDisabled();
		await turnToDay(calendar, last);
		await expect(calendar.locator('.ngb-dp-arrow button').last()).toBeDisabled();
		await page.keyboard.press('Escape');
		await expect(calendar).toHaveCount(0);

		// Today's times begin at the next quarter hour. The day's last quarter hour has none left, so tomorrow comes first.
		const soonest = nextQuarter(Date.now());
		await pickShopDay(page, day, soonest.day);
		await time.locator('.select2-selection').click();
		const first = page.locator('.select2-results__option').first();
		await expect(first).toHaveText(new RegExp(`^\\s*${soonest.time}\\s*$`));
		await page.keyboard.press('Escape');

		// Its lock taken off in the page and another day written in: the form keeps the day that was picked.
		await pickShopDay(page, day, last);
		await pickShopTime(page, time, '8:00 am');
		await tamper(page, '#gc_day', '2062-12-26');
		const [taken] = await Promise.all([page.waitForResponse((response) => adds(response.request())), add.click()]);
		expect(taken.status()).toBe(201);
		const choice = (sent[0] as { giftCard: Json }).giftCard;
		expect(choice['sendAt']).toBe(`${last}T02:30:00.000Z`);

		// The same request from a script, with a day that can't be: the server refuses it by name.
		for (const [moment, code] of [
			[`${addDays(last, 1)}T02:30:00.000Z`, 'date_beyond_own_limit'],
			['2062-12-26T02:30:00.000Z', 'date_beyond_own_limit'],
			[`${addDays(todayInIndia(), -1)}T02:30:00.000Z`, 'gift_card_send_time_past'],
		] as const) {
			const refused = await page.request.post(`${API_URL}/cart/current/lines`, {
				data: { ...sent[0], giftCard: { ...choice, sendAt: moment } },
			});
			expect([moment, refused.status()]).toEqual([moment, 400]);
			expect(((await refused.json()) as { error: { issues: { code: string }[] } }).error.issues[0]?.code).toBe(
				code,
			);
		}
		await context.close();
	});

	test('the shop’s calendar and times fit a phone, in Bengali and in the dark', async ({ browser }) => {
		const { context, page } = await shopperBrowser(browser);
		await page.setViewportSize({ width: 390, height: 844 });
		await page.emulateMedia({ colorScheme: 'dark' });
		await page.goto(`${SHOP}/bn/gift-cards`);
		await page.waitForLoadState('networkidle');
		await page.locator('label:has(input[name="gc_when"])').last().click();
		const day = page.locator('#gc_day');
		await day.click();
		const calendar = shopCalendar(page);
		await expect(calendar).toContainText('পর্যন্ত যে কোনও দিন বেছে নিতে পারেন');
		const box = await calendar.boundingBox();
		expect(box && box.x >= 0 && box.x + box.width <= 390, JSON.stringify(box)).toBe(true);
		// The whole page stands still beneath it: nothing makes it wider than the phone.
		expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
		await turnMonth(calendar);
		await calendar.locator('.ngb-dp-day:not(.disabled):not(.hidden)').first().click();
		await expect(calendar).toHaveCount(0);
		await expect(day).toHaveValue(/^\S+, 1 \S+, \d{4}$/);
		await pickShopTime(page, page.locator('#gc_time'), '10:30 am');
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
		await fillCard(shop);
		await expect
			.poll(() => words(shop, `${CARD} .gc-face-names`))
			.toBe(`For ${RECIPIENT.name} · from ${BUYER.name}`);
		await expect(shop.locator(`${CARD} .gc-face-amount`)).toHaveText('₹2,500');

		// Add to Cart opens the bag, whose line says who it is for and that it goes once paid.
		await shop.locator('#gc_add_to_cart').click();
		await expect(shop.locator('body')).toContainText(`Gift card · ₹2,500 for ${RECIPIENT.name}, sent once paid`);

		// The checkout: a bag of gift cards alone pays its amount at the gateway (no balance on a card, owner 7 Dec).
		orderNumber = await payForCards(shop);
		await shopper.context.close();

		// Issued at once and listed in Customers › Gift cards, its code masked, not yet added by anyone.
		const admin = new AdminApi(page.request);
		await expect.poll(async () => (await cardOf(admin, orderNumber)).id).toMatch(/^gc_/);
		card = await cardOf(admin, orderNumber);
		expect(card).toMatchObject({ kind: 'sold', status: 'not_added', amountINR: 2500, leftINR: 2500 });
		// Nothing to pack: the order is delivered once its card has gone (NA-21).
		await expect.poll(() => statusOf(orderNumber)).toBe('delivered');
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
		await openDropdown(popup.locator('#order_status_to'));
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

	test('a card for a later day: its order stays Placed until the card goes, with nothing to pack (NA-21)', async ({
		browser,
		page,
	}) => {
		test.skip(!SIMULATOR, NEEDS_SIMULATOR);
		const shopper = await shopperBrowser(browser);
		const shop = shopper.page;
		await signIn(shop, BUYER.email);
		await emptyBag(shop);
		await fillCard(shop);
		await shop.locator('label:has(input[name="gc_when"])', { hasText: 'On a date' }).click();
		const day = addDays(todayInIndia(), 30);
		await pickShopDay(shop, shop.locator('#gc_day'), day);
		await pickShopTime(shop, shop.locator('#gc_time'), '10:30 am');
		await shop.locator('#gc_add_to_cart').click();
		await expect(shop.locator('body')).toContainText(`Gift card · ₹2,500 for ${RECIPIENT.name}, sends`);
		const later = await payForCards(shop);
		await shopper.context.close();

		// The card is made and waits for its day; so does its order.
		const admin = new AdminApi(page.request);
		await expect.poll(async () => (await cardOf(admin, later)).id).toMatch(/^gc_/);
		expect(await statusOf(later)).toBe('placed');
		const id = await withDatabase(async (db) =>
			String((await db.collection('orders').findOne({ orderNumber: later }))?._id),
		);
		await page.goto(`${ADMIN}/order/details/${id}`);
		await page.getByRole('button', { name: /Update status/i }).click();
		await openDropdown(page.locator('.modal-content #order_status_to'));
		const steps = page.locator('.select2-results__option');
		for (const name of ['Processing', 'Packed']) {
			const step = steps.filter({ hasText: new RegExp(`^\\s*${name}`) });
			await expect(step).toHaveAttribute('aria-disabled', 'true');
			await expect(step).toContainText(
				'Only gift cards: nothing to pack. It’s delivered when the last card has gone',
			);
		}
		// Nothing else is offered but to cancel it.
		await expect(steps).toHaveCount(3);
		const open = page.locator('.select2-results__option:not([aria-disabled="true"])');
		await expect(open).toHaveText([/^\s*Cancelled/]);
	});
});
