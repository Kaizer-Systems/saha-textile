import type { Browser, Locator, Page } from '@playwright/test';

import { AdminApi, piecesLeft, type Piece } from './business-setup';
import { withDatabase } from './database';
import { placeOrder } from './order-steps';
import { pastTheScreen } from './phone-width';
import { ADMIN, SHOP, buyBoxReady, expect, openDropdown, test } from './support';
import {
	disputeAtPaypal,
	emptyBag,
	gatewayTakesPayments,
	payAtTestGateway,
	payRequest,
	shopperBrowser,
	signIn,
} from './test-gateway';
import { wordKeysOn } from './word-keys';

/**
 * Pay on the shop's checkout, when the bag and the shop no longer agree.
 *
 * The last piece of a one-of-a-kind saree is kept for the shopper who pressed Pay, so Back from the payment page never
 * reads it as sold to them: Pay goes back to the same order, or, when they changed the checkout meanwhile, to a new order
 * that takes the first one's place. To everyone else it is sold.
 *
 * A Pay the server refuses, because something changed while the page was open, says what changed where it belongs, and
 * Pay stays off until it is dealt with, without a reload.
 *
 * Last, orders staff take: a payment link ends when its order is cancelled, one that is paid is recorded when staff
 * check it, and a PayPal dispute holds the order it is about until staff let it go on, or discard the draft PayPal's
 * notice made.
 *
 * Pay needs a gateway, so this runs in the gateway round of `pnpm e2e:stack` alone (`playwright.config.ts`).
 */

const SOLD = 'This item is out of stock.';
/** Shoppers no other spec signs in, each with one address saved in India. */
const shopper = (name: string) => `${name}@example.com`;
const SAME = { product: 'prd_1006', keeper: shopper('rohan.gupta.044'), other: shopper('manish.sharma.025') };
const CHANGED = { product: 'prd_1007', keeper: shopper('meera.gupta.043'), other: shopper('manish.sharma.025') };
const COUPON = { product: 'prd_1014', keeper: shopper('rohan.gupta.044') };
const HASTY = { product: 'prd_1015', keeper: shopper('meera.gupta.043'), other: shopper('manish.sharma.025') };
const GONE = { product: 'prd_1008', keeper: shopper('tanya.gupta.055'), other: shopper('nikhil.gupta.067') };
const FEWER = { product: 'prd_1009', keeper: shopper('neha.gupta.056'), other: shopper('nikhil.gupta.067') };
const PRICED = { product: 'prd_1010', keeper: shopper('ritika.gupta.062') };
const MOVED = { product: 'prd_1011', keeper: shopper('pallavi.gupta.068') };
const OFFLINE = { product: 'prd_1011', keeper: shopper('ritika.gupta.062') };
/** An order staff take for a shopper, paid by a link. */
const LINK = { product: 'prd_1016', customer: 'cus_seed_055', address: 'addr_seed_055' };
/** Another one, whose link is paid at CCAvenue. */
const PAID_LINK = { product: 'prd_1019', customer: 'cus_seed_049', address: 'addr_seed_049' };
/** An order staff take for a shopper, paid in dollars through PayPal and then disputed. */
const DISPUTED = { product: 'prd_1017', customer: 'cus_seed_053', address: 'addr_seed_053' };
/** Another one, whose dispute PayPal reports and staff discard. */
const REPORTED = { product: 'prd_1028', customer: 'cus_seed_037', address: 'addr_seed_037' };
/** The second thing in a bag that has to go on without the first. */
const ALSO = 'prd_1012';

const keptOf = (variantId: string) =>
	withDatabase(async (db) => {
		const row = await db.collection('productVariants').findOne({ _id: variantId as never });
		return Number((row?.['stock'] as { reserved?: number }).reserved ?? 0);
	});

/** A shopper's orders with the piece, oldest first. */
const ordersFor = (email: string, piece: Piece) =>
	withDatabase((db) =>
		db
			.collection('orders')
			.find({ 'buyer.email': email, 'lines.productId': piece.productId })
			.sort({ createdAt: 1 })
			.toArray(),
	);

/** A second saved address, so that the shopper has another to pick. */
const secondAddress = (email: string) =>
	withDatabase(async (db) => {
		const shopper = await db.collection('customers').findOne({ email });
		const [first] = shopper?.['addresses'] as Array<Record<string, unknown>>;
		const other = {
			...first,
			id: `adr_e2e_${Date.now()}`,
			label: 'Studio',
			line1: '7 Lake Road',
			isDefault: false,
		};
		await db.collection('customers').updateOne({ email }, { $set: { addresses: [first, other] } } as never);
	});

async function addToBag(page: Page, piece: Piece): Promise<void> {
	await page.goto(`${SHOP}/en/product/${piece.slug}`);
	const buyBox = await buyBoxReady(page);
	const [saved] = await Promise.all([
		page.waitForResponse((answer) => answer.url().includes('/cart/current/lines')),
		buyBox
			.getByRole('button', { name: /add to cart/i })
			.first()
			.click(),
	]);
	expect(saved.status()).toBeLessThan(300);
}

/** Signs the shopper in with these pieces, one of each named, and nothing else in the bag. */
async function withThePiece(browser: Browser, email: string, ...pieces: Piece[]) {
	const own = await shopperBrowser(browser);
	await signIn(own.page, email);
	await emptyBag(own.page);
	for (const piece of pieces) await addToBag(own.page, piece);
	return own;
}

const payButton = (page: Page) => page.locator('button.proceed-btn');

/** The amount on Pay, once Pay is on. */
async function amountToPay(page: Page): Promise<string> {
	await expect(payButton(page)).toHaveText(/Pay ₹[\d,.]+/);
	await expect(payButton(page)).toBeEnabled();
	return (await payButton(page).innerText()).match(/₹\s?[\d,.]+/)?.[0] ?? '';
}

/** Another saved address picked, and the checkout priced for it. */
async function pickAddress(page: Page, label: string): Promise<void> {
	const priced = page.waitForResponse((answer) => answer.url().endsWith('/storefront/checkout/quote') && answer.ok());
	await page.locator('.delivery-address-box', { hasText: label }).locator('input[type=radio]').check();
	await priced;
}

/** Presses Pay on the open checkout; the shop sends the browser to the payment page. */
async function pay(page: Page): Promise<void> {
	await amountToPay(page);
	await payButton(page).click();
	await expect(page).toHaveURL(/^https:\/\/[a-z]+\.ccavenue\.com\//);
}

/** Back from the payment page: the checkout and the bag still sell the shopper their own piece. */
async function backWithThePiece(page: Page, piece: Piece): Promise<void> {
	await page.goBack();
	await expect(page).toHaveURL(/\/en\/checkout/);
	await amountToPay(page);
	await expect(page.locator('body')).not.toContainText(SOLD);
	await page.goto(`${SHOP}/en/cart`);
	await expect(page.locator('.summery-contain .price').first()).toContainText(/[1-9]/);
	await expect(page.locator(`.cart-table a[href*="${piece.slug}"]`).first()).toBeVisible();
	await expect(page.locator('body')).not.toContainText(SOLD);
	await page.goto(`${SHOP}/en/checkout`);
}

/** Someone else with the same piece in the bag reads it as sold, and cannot pay. */
async function soldToEveryoneElse(page: Page): Promise<void> {
	await page.goto(`${SHOP}/en/cart`);
	await expect(page.locator('body')).toContainText(SOLD);
	await page.goto(`${SHOP}/en/checkout`);
	await expect(payButton(page)).toBeDisabled();
}

async function paid(page: Page, orderNumber: string): Promise<void> {
	await payAtTestGateway(page);
	await expect(page.getByRole('heading', { name: 'Thank you! Your order is placed' })).toBeVisible();
	await expect(page.locator('body')).toContainText(orderNumber);
}

/** The line of a piece in the header's cart, opened over the checkout. */
async function inHeaderCart(page: Page, piece: Piece): Promise<Locator> {
	const cart = page.locator('app-header-cart .onhover-div').first();
	if (!(await cart.evaluate((box) => box.classList.contains('show'))))
		await page.locator('app-header-cart a.header-icon, app-header-cart button.header-wishlist').first().click();
	const line = cart.locator('li.product-box-contain', { hasText: piece.title });
	await expect(line).toBeVisible();
	return line;
}

/** A mark a reload would wipe: what follows happened on the page as it stood. */
const markPage = (page: Page) => page.evaluate(() => void document.body.setAttribute('data-e2e-same-page', ''));
const samePage = (page: Page) => expect(page.locator('body[data-e2e-same-page]')).toHaveCount(1);

test.beforeAll(async ({ browser }) => {
	const context = await browser.newContext({ storageState: 'node_modules/.cache/playwright/admin-state.json' });
	try {
		await gatewayTakesPayments(new AdminApi(context.request));
	} finally {
		await context.close();
	}
});

test.describe('Pay, when the bag and the shop no longer agree', () => {
	test.setTimeout(120_000);

	test('Back, then Pay with nothing changed: the same order, and one piece kept', async ({ browser }) => {
		const piece = await piecesLeft(SAME.product, 1);
		const keeper = await withThePiece(browser, SAME.keeper, piece);
		const other = await withThePiece(browser, SAME.other, piece);
		await keeper.page.goto(`${SHOP}/en/checkout`);
		await pay(keeper.page);
		expect(await keptOf(piece.variantId)).toBe(piece.kept + 1);
		await soldToEveryoneElse(other.page);

		await backWithThePiece(keeper.page, piece);
		await pay(keeper.page);
		const orders = await ordersFor(SAME.keeper, piece);
		expect(orders).toHaveLength(1);
		expect(await keptOf(piece.variantId)).toBe(piece.kept + 1);

		await paid(keeper.page, String(orders[0]?.['orderNumber']));
		expect(await ordersFor(SAME.keeper, piece)).toHaveLength(1);
		expect(await ordersFor(SAME.other, piece)).toHaveLength(0);
		await soldToEveryoneElse(other.page);
		await keeper.context.close();
		await other.context.close();
	});

	test('Back, then Pay with another address: the new order takes the first one’s place, and both say so', async ({
		browser,
		page: staff,
	}) => {
		const piece = await piecesLeft(CHANGED.product, 1);
		await secondAddress(CHANGED.keeper);
		const keeper = await withThePiece(browser, CHANGED.keeper, piece);
		const other = await withThePiece(browser, CHANGED.other, piece);
		await keeper.page.goto(`${SHOP}/en/checkout`);
		await pay(keeper.page);

		await backWithThePiece(keeper.page, piece);
		await pickAddress(keeper.page, 'Studio');
		await soldToEveryoneElse(other.page);
		await pay(keeper.page);
		await soldToEveryoneElse(other.page);

		const [first, second, ...more] = await ordersFor(CHANGED.keeper, piece);
		expect(more).toHaveLength(0);
		const [old, taken] = [String(first?.['orderNumber']), String(second?.['orderNumber'])];
		expect(first).toMatchObject({ status: 'cancelled', paymentStatus: 'unpaid' });
		expect(second).toMatchObject({ addresses: { delivery: { line1: '7 Lake Road' } } });
		// One piece, kept once: the first order gave up what the second holds.
		expect(await keptOf(piece.variantId)).toBe(piece.kept + 1);
		await paid(keeper.page, taken);
		expect(await ordersFor(CHANGED.other, piece)).toHaveLength(0);

		// My Orders: the table on a laptop, the cards on a phone, and the first order's own page.
		await keeper.page.goto(`${SHOP}/en/account/order`);
		const row = keeper.page.locator('tr', { hasText: `#${old}` });
		await expect(row.locator('.mo-status')).toContainText('Cancelled');
		await expect(row.locator('.mo-status')).toContainText(`Replaced by #${taken}`);
		await keeper.page.setViewportSize({ width: 390, height: 844 });
		const card = keeper.page.locator('.st-order-cards li', { hasText: `#${old}` });
		await expect(card).toContainText('Cancelled');
		await expect(card).toContainText(`Replaced by #${taken}`);
		await keeper.page.goto(`${SHOP}/en/account/order/details/${old}`);
		await expect(keeper.page.locator('.st-order-note').first()).toHaveText(
			`You changed your checkout and ordered again as #${taken}. That order took this one’s place.`,
		);
		await expect(keeper.page.locator('body')).not.toContainText(/not paid|payment failed/i);

		// The history of each order, for staff, names the other.
		for (const [order, words] of [
			[first, `not paid: the shopper checked out again as ${taken}`],
			[second, `in place of ${old}, which was not paid`],
		] as const) {
			await staff.goto(`${ADMIN}/order/details/${String(order?._id)}`);
			await expect(staff.locator('li', { hasText: words })).toBeVisible();
		}
		await keeper.context.close();
		await other.context.close();
	});

	test('Back, another address, and Pay at once: the order goes to the address picked', async ({ browser }) => {
		const piece = await piecesLeft(HASTY.product, 5);
		await secondAddress(HASTY.keeper);
		const { context, page } = await withThePiece(browser, HASTY.keeper, piece);
		await page.goto(`${SHOP}/en/checkout`);
		await pay(page);
		await page.goBack();
		await amountToPay(page);
		// A slow connection: Pay waits for the price of the other address.
		await page.route('**/storefront/checkout/quote', async (route) => {
			await new Promise((held) => setTimeout(held, 1500));
			await route.continue();
		});
		await page.locator('.delivery-address-box', { hasText: 'Studio' }).locator('input[type=radio]').check();
		await expect(payButton(page)).toBeDisabled();
		await pay(page);
		const orders = await ordersFor(HASTY.keeper, piece);
		expect(orders.at(-1)).toMatchObject({
			status: 'awaiting_payment',
			addresses: { delivery: { line1: '7 Lake Road' } },
		});
		await context.close();
	});

	test('another address sent with the price of the first one: refused, and the first order stays as it was', async ({
		browser,
	}) => {
		const piece = await piecesLeft(HASTY.product, 5);
		await secondAddress(HASTY.other);
		const { context, page } = await withThePiece(browser, HASTY.other, piece);
		await page.goto(`${SHOP}/en/checkout`);
		const first = page.waitForRequest('**/storefront/checkout/place');
		await pay(page);
		const { seen } = (await first).postDataJSON() as { seen: string };
		await page.goBack();
		await amountToPay(page);
		await pickAddress(page, 'Studio');
		// What a page left open in another tab sends: the new choice, with the price it had shown before.
		await page.route('**/storefront/checkout/place', (route) =>
			route.continue({ postData: JSON.stringify({ ...route.request().postDataJSON(), seen }) }),
		);
		await payButton(page).click();
		await expect(page.locator('ngb-modal-window', { hasText: 'Your order changed' })).toBeVisible();
		await expect(page).toHaveURL(/\/en\/checkout/);
		const orders = await ordersFor(HASTY.other, piece);
		expect(orders).toHaveLength(1);
		expect(orders[0]).toMatchObject({ status: 'awaiting_payment', paymentStatus: 'unpaid' });
		expect(orders[0]).not.toMatchObject({ addresses: { delivery: { line1: '7 Lake Road' } } });
		await context.close();
	});

	test('a coupon with one use each: Back, then Pay with another address, and the new order has the coupon', async ({
		browser,
		page: staff,
	}) => {
		const code = `ONCE${Date.now().toString(36).toUpperCase()}`;
		await new AdminApi(staff.request).ok('POST', '/admin/coupons', {
			code,
			title: 'Ten percent, once',
			kind: 'percentOff',
			value: 10,
			includeSaleItems: true,
			usesPerCustomer: 1,
			combines: false,
		});
		const piece = await piecesLeft(COUPON.product, 5);
		await secondAddress(COUPON.keeper);
		const { context, page } = await withThePiece(browser, COUPON.keeper, piece);
		const checkoutWithCoupon = async () => {
			await page.goto(`${SHOP}/en/checkout`);
			const full = await amountToPay(page);
			await page.locator('.coupon-box input').fill(code);
			await page.locator('.coupon-box .btn-apply').click();
			await expect(page.locator('.coupon-cart')).toContainText(code);
			await expect.poll(() => amountToPay(page)).not.toBe(full);
		};
		await checkoutWithCoupon();
		await pay(page);

		// Its one use is on the first order, which nobody paid: the shopper may still use it.
		await page.goBack();
		await checkoutWithCoupon();
		await pickAddress(page, 'Studio');
		await pay(page);
		const [first, second, ...more] = await ordersFor(COUPON.keeper, piece);
		expect(more).toHaveLength(0);
		expect(first).toMatchObject({ status: 'cancelled', paymentStatus: 'unpaid' });
		expect((second?.['coupons'] as Array<{ code: string }>).map((row) => row.code)).toEqual([code]);
		await paid(page, String(second?.['orderNumber']));
		const uses = await withDatabase((db) => db.collection('coupons').findOne({ code }));
		expect(uses, 'the coupon was used once').toMatchObject({ usedCount: 1 });

		await staff.goto(`${ADMIN}/order/details/${String(first?._id)}`);
		await expect(
			staff.locator('li', {
				hasText: `not paid: the shopper checked out again as ${String(second?.['orderNumber'])}, which has the coupon now`,
			}),
		).toBeVisible();
		await context.close();
	});

	test('a piece sold while the page was open: said on its line, and Pay is off until it is out of the bag', async ({
		browser,
	}) => {
		const piece = await piecesLeft(GONE.product, 1);
		const also = await piecesLeft(ALSO, 5);
		const { context, page } = await withThePiece(browser, GONE.keeper, piece, also);
		const other = await withThePiece(browser, GONE.other, piece);
		await page.goto(`${SHOP}/en/checkout`);
		const both = await amountToPay(page);
		await markPage(page);
		await other.page.goto(`${SHOP}/en/checkout`);
		await pay(other.page);

		await payButton(page).click();
		const said = page.getByText(
			'Something in your bag sold out while you were paying. Nothing was charged; please check your bag.',
		);
		await expect(said).toBeVisible();
		await expect(page.getByText(SOLD)).toBeVisible();
		await expect(payButton(page)).toHaveText('Check the pieces marked above');
		await expect(payButton(page)).toBeDisabled();
		expect(await ordersFor(GONE.keeper, piece)).toHaveLength(0);

		await (await inHeaderCart(page, piece)).locator('.close_button').click();
		await expect(page.getByText(SOLD)).toHaveCount(0);
		await expect(said).toHaveCount(0);
		expect(await amountToPay(page)).not.toBe(both);
		await samePage(page);
		await context.close();
		await other.context.close();
	});

	test('two asked and one left: the line says so, and Pay is on again once the bag asks for one', async ({
		browser,
	}) => {
		const piece = await piecesLeft(FEWER.product, 2);
		const { context, page } = await withThePiece(browser, FEWER.keeper, piece, piece);
		const other = await withThePiece(browser, FEWER.other, piece);
		await page.goto(`${SHOP}/en/checkout`);
		const forTwo = await amountToPay(page);
		await markPage(page);
		await other.page.goto(`${SHOP}/en/checkout`);
		await pay(other.page);

		await payButton(page).click();
		const said = page.getByText('Only 1 left. Please lower the quantity.');
		await expect(said).toBeVisible();
		await expect(payButton(page)).toBeDisabled();

		await (await inHeaderCart(page, piece)).locator('.qty-left-minus').first().click();
		await expect(said).toHaveCount(0);
		expect(await amountToPay(page)).not.toBe(forTwo);
		await samePage(page);
		await context.close();
		await other.context.close();
	});

	test('a price changed while the page was open: the new amount is shown first, and Pay stays on', async ({
		browser,
	}) => {
		const piece = await piecesLeft(PRICED.product, 5);
		const { context, page } = await withThePiece(browser, PRICED.keeper, piece);
		await page.goto(`${SHOP}/en/checkout`);
		const before = await amountToPay(page);
		// As a price saved in the admin is stored, ₹500 more.
		await withDatabase((db) =>
			db
				.collection('productVariants')
				.updateOne({ _id: piece.variantId as never }, { $inc: { priceINR: 500, salePriceINR: 500 } }),
		);

		await payButton(page).click();
		const popup = page.locator('ngb-modal-window', { hasText: 'Your order changed' });
		await expect(popup).toBeVisible();
		const after = await amountToPay(page);
		expect(after).not.toBe(before);
		await expect(popup).toContainText(after);
		await popup.locator('.button-box button').click();
		await expect(popup).toHaveCount(0);
		expect(await ordersFor(PRICED.keeper, piece)).toHaveLength(0);
		await pay(page);
		await context.close();
	});

	test('the chosen address removed in another tab: Pay is off until another one is picked', async ({ browser }) => {
		const piece = await piecesLeft(MOVED.product, 5);
		await secondAddress(MOVED.keeper);
		const { context, page } = await withThePiece(browser, MOVED.keeper, piece);
		await page.goto(`${SHOP}/en/checkout`);
		const addresses = page.locator('.delivery-address-box');
		await pickAddress(page, 'Studio');
		await amountToPay(page);

		const book = await context.newPage();
		await book.goto(`${SHOP}/en/account/addresses`);
		await book.locator('.address-box', { hasText: 'Studio' }).locator('.delete-button').click();
		await book.locator('ngb-modal-window #delete_yes_btn').click();
		await expect(book.locator('.address-box', { hasText: 'Studio' })).toHaveCount(0);
		await expect(book.locator('.address-box')).toHaveCount(1);

		await payButton(page).click();
		const said = page.getByText('This saved address was removed. Choose another address, or enter a new one here.');
		await expect(said).toBeVisible();
		await expect(payButton(page)).toBeDisabled();
		expect(await ordersFor(MOVED.keeper, piece)).toHaveLength(0);
		await addresses.first().locator('input[type=radio]').check();
		await expect(said).toHaveCount(0);
		await pay(page);
		await context.close();
	});

	test('no answer to Pay: said as it is, with Pay on, and pressing it again makes the one order', async ({
		browser,
	}) => {
		const piece = await piecesLeft(OFFLINE.product, 5);
		const { context, page } = await withThePiece(browser, OFFLINE.keeper, piece);
		await page.goto(`${SHOP}/en/checkout`);
		await amountToPay(page);
		const place = '**/storefront/checkout/place';
		await page.route(place, (route) => route.abort('connectionrefused'));
		await payButton(page).click();
		await expect(
			page.getByText('We didn’t get an answer, so we can’t tell whether your order went through.'),
		).toBeVisible();
		await page.unroute(place);
		await pay(page);
		expect(await ordersFor(OFFLINE.keeper, piece)).toHaveLength(1);
		await context.close();
	});
});

/** Staff take an order for a shopper and send them a payment link from its page: the request as the page shows it. */
async function linkSent(page: Page, taken: { product: string; customer: string; address: string }): Promise<Locator> {
	const orderId = await placeOrder(
		new AdminApi(page.request),
		{
			buyer: { kind: 'person', customerId: taken.customer },
			savedAddressId: taken.address,
			productId: taken.product,
		},
		{ method: 'paymentLink' },
	);
	await page.goto(`${ADMIN}/order/details/${orderId}`);
	await page.getByRole('button', { name: 'Request online payment' }).first().click();
	const popup = page.locator('.modal-content');
	await popup.getByRole('button', { name: 'Send the request' }).click();
	await expect(popup).toHaveCount(0);
	const request = page.locator('div.rounded.border', { hasText: 'Payment request' });
	await expect(request).toContainText('Waiting for payment');
	return request;
}

/** The gateway's own request behind the newest payment request of the order whose page is open. */
async function gatewayRequestOf(page: Page): Promise<string> {
	const orderId = new URL(page.url()).pathname.split('/').pop();
	return withDatabase(async (db) =>
		String((await db.collection('paymentRequests').findOne({ orderId }))?.['gatewayRequestId']),
	);
}

test('a payment link ends with its order: staff send it and cancel the order, and the buyer reads that it has expired', async ({
	browser,
	page,
}) => {
	test.setTimeout(120_000);
	const request = await linkSent(page, LINK);
	const popup = page.locator('.modal-content');
	const link = await request.getByLabel(/^Our link/).inputValue();
	expect(link).toMatch(new RegExp(`^${SHOP}/.*pay/`));

	// The buyer opens it: their order, ready to pay.
	const { context, page: shop } = await shopperBrowser(browser);
	await shop.goto(link);
	await expect(shop.getByRole('heading', { name: 'Pay for your order' })).toBeVisible();
	await expect(shop.getByRole('button', { name: /^Pay ₹/ })).toBeEnabled();

	await page.getByRole('button', { name: /Update status/i }).click();
	await openDropdown(popup.locator('#order_status_to'));
	await page.locator('.select2-results__option', { hasText: /^\s*Cancelled/ }).click();
	await popup.locator('.modal-footer .btn-danger').click();
	await expect(popup).toHaveCount(0);
	// The order page: its request ended with it, and there is nothing left to send or to cancel.
	await expect(request).toContainText('Cancelled');
	await expect(request).not.toContainText('Waiting for payment');
	await expect(request.getByRole('button', { name: 'Cancel request' })).toHaveCount(0);

	await shop.goto(link);
	await expect(shop.getByRole('heading', { name: 'This payment link has expired' })).toBeVisible();
	await expect(shop.locator('body')).toContainText('Nothing was taken from your card or bank.');
	await expect(shop.getByRole('button', { name: /^Pay/ })).toHaveCount(0);
	await context.close();
});

test('a paid payment link is recorded on its order when staff check it', async ({ page, problems }) => {
	test.setTimeout(120_000);
	const request = await linkSent(page, PAID_LINK);
	await payRequest('ccavenue', await gatewayRequestOf(page));
	await request.getByRole('button', { name: 'Check payment status' }).click();
	await expect(request).toContainText('The request is paid; both links now show “Paid”.');
	await expect(request).toContainText('captured and verified by the INR gateway');
	await expect(request).not.toContainText('Waiting for payment');
	await expect(page.getByRole('button', { name: 'Request online payment' })).toHaveCount(0);
	expect(problems).toEqual({ errors: [], failed: [] });
});

/** An order staff take for a shopper in dollars, its page open, and its payment link paid at PayPal. */
async function paidThroughPaypal(
	page: Page,
	api: AdminApi,
	of: { product: string; customer: string; address: string },
): Promise<string> {
	const orderId = await placeOrder(
		api,
		{
			buyer: { kind: 'person', customerId: of.customer },
			savedAddressId: of.address,
			productId: of.product,
			currency: 'USD',
		},
		{ method: 'paymentLink' },
	);
	const { order } = await api.ok<{ order: { revision: number; balance: { dueINR: number } } }>(
		'GET',
		`/admin/orders/${orderId}`,
	);
	const { gatewayRequestId } = await api.ok<{ gatewayRequestId: string }>(
		'POST',
		`/admin/orders/${orderId}/requests`,
		{ amountINR: order.balance.dueINR, validDays: 7, revision: order.revision },
	);
	await page.goto(`${ADMIN}/order/details/${orderId}`);
	const request = page.locator('div.rounded.border', { hasText: 'Payment request' });
	await payRequest('paypal', gatewayRequestId);
	await request.getByRole('button', { name: 'Check payment status' }).click();
	await expect(request).toContainText('captured and verified by PayPal');
	return orderId;
}

test('a PayPal dispute holds the order it is about, until staff let the order go on', async ({ page, problems }) => {
	test.setTimeout(120_000);
	await paidThroughPaypal(page, new AdminApi(page.request), DISPUTED);

	await page.getByRole('button', { name: 'Record a PayPal dispute' }).click();
	const popup = page.locator('.modal-content');
	await popup.locator('#dpp_case').fill('PP-D-20261224');
	await popup.locator('#dpp_reason').fill('Item not received');
	await popup.locator('#dpp_amount').fill('10');
	await popup.locator('#dpp_held').fill('900');
	await popup.getByRole('button', { name: 'Record the dispute' }).click();
	await expect(popup).toHaveCount(0);

	const held = page.getByText('The order waits until then: nothing is checked, invoiced, packed or sent.');
	await expect(held).toBeVisible();
	const goOn = page.getByRole('button', { name: 'Let the order go on' });
	await expect(goOn).toBeVisible();
	expect(await wordKeysOn(page), 'keys where the words should be').toEqual([]);
	const wide = page.viewportSize();
	await page.setViewportSize({ width: 390, height: 844 });
	await expect.poll(() => pastTheScreen(page), 'what is out of reach at 390 wide').toEqual([]);
	if (wide) await page.setViewportSize(wide);

	await goOn.click();
	await popup.locator('#reason_popup_text').fill('The buyer has written that the case is a mistake');
	await popup.locator('#reason_popup_confirm').click();
	await expect(popup).toHaveCount(0);
	await expect(held).toHaveCount(0);
	await expect(goOn).toHaveCount(0);
	await expect(page.getByText('PayPal dispute open:')).toBeVisible();
	expect(problems).toEqual({ errors: [], failed: [] });
});

test('a dispute PayPal reported that is none is discarded, and its order goes on', async ({ page, problems }) => {
	test.setTimeout(120_000);
	const api = new AdminApi(page.request);
	const orderId = await paidThroughPaypal(page, api, REPORTED);
	const { payments } = await api.ok<{ payments: Array<{ gateway: { reference: string } | null }> }>(
		'GET',
		`/admin/orders/${orderId}`,
	);
	const caseId = await disputeAtPaypal(payments.find(({ gateway }) => gateway)?.gateway?.reference ?? '');
	await page.reload();
	const held = page.getByText('The order waits until then: nothing is checked, invoiced, packed or sent.');
	await expect(page.getByText('PayPal reported a dispute on this order.')).toBeVisible();
	await expect(held).toBeVisible();
	const card = page.locator('app-order-disputes div.rounded.border', { hasText: caseId });
	await expect(card).toContainText('To confirm');
	const discard = card.getByRole('button', { name: 'Discard the draft' });
	const wide = page.viewportSize();
	await page.setViewportSize({ width: 390, height: 844 });
	await expect(discard).toBeVisible();
	await expect.poll(() => pastTheScreen(page), 'what is out of reach at 390 wide').toEqual([]);
	if (wide) await page.setViewportSize(wide);

	await discard.click();
	const popup = page.locator('.modal-content');
	await expect(popup).toContainText(caseId);
	expect(await wordKeysOn(page), 'keys where the words should be').toEqual([]);
	const confirm = popup.locator('#reason_popup_confirm');
	await expect(confirm).toBeDisabled();
	await popup.locator('#reason_popup_text').fill('PayPal closed the case before it took money');
	await confirm.click();
	await expect(popup).toHaveCount(0);

	await expect(held).toHaveCount(0);
	await expect(discard).toHaveCount(0);
	await expect(card).toContainText('PayPal closed the case before it took money');
	await expect(page.getByText('Draft dispute discarded').first()).toBeVisible();
	expect(problems).toEqual({ errors: [], failed: [] });
});
