import { expect, test, type Locator, type Page } from '@playwright/test';

import { AdminApi, ensureSahaTextileShipping, ensureShopMakesTaxInvoices, giveHsnAndCost } from './business-setup';
import { formKey } from './form-key';
import { buyerList, pickBuyer, takeByUpi } from './order-steps';
import { ADMIN, ADMIN_STATE, API_URL, openDropdown, pickedIn } from './support';

/**
 * The admin ordering system on the real screens (orders and checkout brief, approved 2026-11-20):
 * Create order for a shop customer, the admin checkout, the order page moving through its steps with
 * what the customer is told, the orders list's search, and a payment recorded by hand on a
 * cash-on-delivery order. Each customer is made through the admin API with this run's tag, so
 * nothing another spec reads is touched.
 */

const run = Date.now().toString(36);
/** Names take English letters only, so the run's tag is spelt in letters (3 → d). */
const word = (text: string) => text.replace(/\d/g, (digit) => 'abcdefghij'[Number(digit)] ?? 'x');

async function csrf(page: Page): Promise<string> {
	const response = await page.request.get(`${API_URL}/auth/admin/csrf`);
	return ((await response.json()) as { csrfToken: string }).csrfToken;
}

/** A shop customer with an email, an Indian mobile and one saved address in Kolkata. */
async function customer(page: Page, tag: string): Promise<{ id: string; name: string; email: string }> {
	const token = await csrf(page);
	const name = `Ananya ${word(tag)} ${word(run)}`;
	const email = `ananya-${tag}-${run}@example.test`;
	// A phone number belongs to one customer, so each gets its own Indian mobile (9 and nine digits).
	const mobile = `9${String(Date.now() + tag.length * 7_919).slice(-9)}`;
	const created = await page.request.post(`${API_URL}/admin/customers`, {
		headers: { 'x-csrf-token': token, ...formKey() },
		data: { displayName: name, email, phone: `+91 ${mobile}`, activationChannels: ['email'] },
	});
	expect(created.status(), await created.text()).toBeLessThan(300);
	const { id } = (await created.json()) as { id: string };
	const address = await page.request.post(`${API_URL}/admin/customers/${id}/address-book`, {
		headers: { 'x-csrf-token': token, ...formKey() },
		data: {
			label: 'Home',
			fullName: name,
			line1: '3 Southern Avenue',
			city: 'Kolkata',
			state: 'West Bengal',
			subdivisionCode: 'WB',
			postalCode: '700029',
			countryCode: 'IN',
			mobile: { countryCallingCode: '91', number: mobile },
			isDefault: true,
		},
	});
	expect(address.status(), await address.text()).toBeLessThan(300);
	return { id, name, email };
}

/** Create order: the customer from the picker, then the first product that can be added, then checkout. */
async function checkoutFor(page: Page, buyer: { email: string; name: string }): Promise<void> {
	await page.goto(`${ADMIN}/order/create`);
	await page.waitForLoadState('networkidle');
	await pickBuyer(page, buyer.email, buyer.name);
	await expect(pickedIn(buyerList(page))).toContainText(buyer.name);
	await page.locator('app-order-product-card button.add-button:not([disabled])').first().click();
	await expect(page.locator('.cart-listing li')).toHaveCount(1);
	await page.locator('a.payment-btn', { hasText: /checkout/i }).click();
	await expect(page).toHaveURL(/\/order\/checkout/);
	// ck01: the default saved address is chosen and the server prices the order.
	await expect(page.locator('.delivery-address-box').first()).toContainText('700029');
}

/**
 * Update status: the pop-up reads the order afresh, then lists its steps in the theme dropdown with nothing picked
 * (owner, 23 Dec 2026). Picks one step, which the dropdown then shows; the pop-up.
 */
async function pickStep(page: Page, status: string): Promise<Locator> {
	await page.getByRole('button', { name: /Update status/i }).click();
	const popup = page.locator('.modal-content');
	const steps = popup.locator('#order_status_to');
	await openDropdown(steps);
	// The list opens over the page, outside the pop-up. A step that can't be taken is greyed there and can't be picked.
	const step = page.locator('.select2-results__option', { hasText: new RegExp(`^\\s*${status}`) });
	await expect(step).not.toHaveAttribute('aria-disabled', 'true');
	await step.click();
	await expect(steps.locator('.select2-selection__rendered')).toContainText(status);
	return popup;
}

/** Update status (st01–st04): only the steps the order can take; the button names the step. */
async function moveTo(page: Page, status: string, fill?: () => Promise<void>): Promise<void> {
	const popup = await pickStep(page, status);
	await fill?.();
	await popup.locator('.modal-footer .btn', { hasText: new RegExp(`Mark as ${status}`, 'i') }).click();
	await expect(popup).toHaveCount(0);
	await expect(newestHistory(page)).toContainText(status);
}

/**
 * The newest History row (the page lists the newest first). History is a list: when and who, what happened, and a
 * chip for each message that went to the customer with it, or is still to go.
 */
const newestHistory = (page: Page) =>
	page
		.locator('.card-body', { has: page.locator('h5', { hasText: /^\s*History\s*$/ }) })
		.locator(':scope > ul > li')
		.first();

/** What each channel is called on a message's chip. */
const CHANNEL_NAMES: Record<string, string> = { email: 'Email', sms: 'SMS' };

/**
 * The channels the newest entry has a message for. This stack has no service that sends any, so each one never went:
 * its chip says so, in amber (the developer, 2 Jan 2027).
 */
async function newestMessages(page: Page): Promise<string[]> {
	const orderId = new URL(page.url()).pathname.split('/').at(-1) ?? '';
	const { order } = await new AdminApi(page.request).ok<{
		order: { history: { messages: { channel: string; went?: string; neverWent?: boolean }[] }[] };
	}>('GET', `/admin/orders/${orderId}`);
	const messages = order.history.at(-1)?.messages ?? [];
	expect(messages.every(({ went, neverWent }) => went === 'not_sent' && neverWent)).toBe(true);
	const chips = newestHistory(page).locator('.fm-chip');
	await expect(chips).toHaveText(messages.map(({ channel }) => `${CHANNEL_NAMES[channel]}: Not sent`));
	await expect(newestHistory(page).locator('.fm-chip.warn')).toHaveCount(messages.length);
	return messages.map(({ channel }) => channel);
}

test.describe('Orders: create, take payment and move along (oc01, ck01–ck05, od05–od08, st01–st04)', () => {
	// Each order keeps its pieces, so two at once could reach for the same last piece.
	test.describe.configure({ mode: 'serial' });

	// The checkout offers the shop's own payment methods where the payment is taken (UPI needs its bank), and an order
	// is Packed by its stock-out note's tax invoice. The invoice's total has the shop's own delivery charge in it.
	test.beforeAll(async ({ browser }) => {
		const context = await browser.newContext({ storageState: ADMIN_STATE });
		try {
			const api = new AdminApi(context.request);
			await ensureShopMakesTaxInvoices(api);
			await ensureSahaTextileShipping(api, run);
		} finally {
			await context.close();
		}
	});

	test('places an order paid by UPI, tells the customer, and moves it along', async ({ page }) => {
		const buyer = await customer(page, 'upi');
		await checkoutFor(page, buyer);

		// ck03: UPI by hand in rupees; Place stays off until the customer's reference is typed. The card is the UPI
		// method of Settings › Payment methods, offered where the payment is taken.
		await takeByUpi(page);
		await expect(page.locator('#pay_amount_ck')).not.toHaveValue('');
		const place = page.locator('button.payment-btn');
		await expect(place).toBeDisabled();
		await page.locator('#pay_ref_ck').fill('402112345678');
		await place.click();
		await expect(page).toHaveURL(/\/order\/details\//);

		// Placed and paid; the history names the staff member and keeps the email and the SMS of this moment.
		await expect(page.locator('body')).toContainText('Receipt RC/');
		// The receipt voucher prints on its document format (owner, 23 Nov 2026). The test proves the button asks for
		// this payment's receipt; the worker draws the PDF, whose content apps/api/test/record-prints.test.ts covers.
		const receipt = page.waitForRequest((request) => /\/payments\/pay_[^/]+\/receipt$/.test(request.url()));
		// The Payments table from 992px; its phone and tablet cards carry the same link, hidden at this width.
		await page.locator('table').getByTitle('Print receipt').first().click();
		await receipt;
		await expect(page.locator('body')).toContainText(/Created by:\s*e2e-admin/);
		expect(await newestMessages(page)).toEqual(['email', 'sms']);
		const orderNumber = ((await page.locator('body').innerText()).match(/ST-\d{4}-\d{6}/) ?? [''])[0];
		expect(orderNumber).toMatch(/^ST-\d{4}-\d{6}$/);

		// The demo catalogue has no HSN codes and its stock no cost; a tax invoice needs both, so this product gets them
		// as if set up and bought (test data in this database only).
		const orderId = new URL(page.url()).pathname.split('/').at(-1) ?? '';
		const detail = await new AdminApi(page.request).ok<{
			order: { totalINR: number; lines: { productId: string }[] };
		}>('GET', `/admin/orders/${orderId}`);
		await giveHsnAndCost(
			detail.order.lines.map((line) => line.productId),
			`orders_${run}`,
		);

		// A quiet step tells nothing (st01).
		await moveTo(page, 'Processing');
		expect(await newestMessages(page)).toEqual([]);
		// Every order is checked against its stock-out note (Order to Invoice, 22 Dec 2026). Print asks for the note.
		const note = page.locator('[id^="sn_"]');
		await expect(note.locator('h5')).toContainText(/Stock-out note SN\//i);
		const noteToPrint = page.waitForRequest((request) => /\/stock-out-notes\/[^/]+\/pdf$/.test(request.url()));
		await note.getByRole('button', { name: 'Print' }).click();
		await noteToPrint;
		// The tax invoice waits until every piece is marked; then it is made for the good pieces, and that makes the
		// order Packed: with Tax invoices on, Update status no longer packs.
		const makeInvoice = note.getByRole('button', { name: 'Make the tax invoice' });
		await expect(makeInvoice).toBeDisabled();
		await note.locator('table').getByRole('radio', { name: 'Good' }).check();
		await expect(note).toContainText('1 of 1 checked: 1 good, 0 can’t go.');
		await expect(note.locator('table')).toContainText('On the invoice');
		await makeInvoice.click();
		const invoice = page.locator('.modal-content');
		await expect(invoice).toContainText(`Make the tax invoice · ${orderNumber}`);
		// The order's own total: which product comes first on Create order depends on the cases beside this one.
		const total = `₹${detail.order.totalINR.toLocaleString('en-IN')}`;
		await expect(invoice).toContainText(new RegExp(`Invoice total\\s*${total}`));
		await expect(invoice).toContainText(/Money left\s*₹0/);
		await invoice.locator('#mi_go').click();
		await expect(invoice).toHaveCount(0);
		await expect(newestHistory(page)).toContainText('Packed');
		await expect(page.locator('body')).toContainText(/Tax invoice · TI\/\S+ made from SN\//);
		// The note folds to one line once its invoice is made.
		await expect(note).toContainText(/Checked by e2e-admin .*:\s+1 good/);
		// st03: Shipped takes the courier and tracking number, and tells the customer by email and SMS. The piece
		// was sold, at its recorded cost, when its tax invoice was made.
		const popup = await pickStep(page, 'Shipped');
		await expect(popup).toContainText(/email and SMS \(Order shipped\)/);
		await page.locator('#ship_courier').fill('DTDC');
		await page.locator('#ship_tracking').fill('D47512398');
		await popup.locator('.modal-footer .btn', { hasText: /Mark as Shipped/i }).click();
		await expect(popup).toHaveCount(0);
		const shippedRow = newestHistory(page);
		await expect(shippedRow).toContainText('DTDC');
		expect(await newestMessages(page)).toEqual(['email', 'sms']);

		// ol04: the list finds the order by the number as an SMS writes it, without hyphens.
		await page.goto(`${ADMIN}/order`);
		await page.waitForLoadState('networkidle');
		await page.locator('#role-search').fill(orderNumber.replaceAll('-', ''));
		await expect(page.locator('table tbody tr', { hasText: orderNumber })).toHaveCount(1);
	});

	test('takes cash on delivery, then records the cash with a receipt email only (ck05, od08)', async ({ page }) => {
		const buyer = await customer(page, 'cash');
		await checkoutFor(page, buyer);
		await page.locator('#pay_cashOnDelivery').check();
		await page.locator('button.payment-btn').click();
		await expect(page).toHaveURL(/\/order\/details\//);
		await expect(page.locator('body')).toContainText(/Due on delivery/i);

		await page
			.getByRole('button', { name: /Record payment/i })
			.first()
			.click();
		const popup = page.locator('.modal-content');
		await expect(popup.locator('#pay_amount')).not.toHaveValue('');
		await popup.locator('#pay_reference').fill('CASH-001');
		await popup.locator('.modal-footer .btn-theme').click();
		await expect(popup).toHaveCount(0);
		await expect(page.locator('body')).toContainText('CASH-001');
		// od08: the receipt goes by email only; there is no SMS for it.
		expect(await newestMessages(page)).toEqual(['email']);
	});

	test('keeps an order open from the sixth payment card, and tells the customer nothing yet', async ({ page }) => {
		const buyer = await customer(page, 'open');
		await checkoutFor(page, buyer);
		// Owner, 21 Nov (option A): "Keep the order open" sits with the other ways to settle an order.
		const card = page.locator('label[for="pay_keepOpen"]');
		await expect(card).toContainText('Keep the order open');
		await page.locator('#pay_keepOpen').check();
		await expect(page.locator('.payment-option.mt-3')).toContainText('The order stays open.');
		const place = page.locator('button.payment-btn');
		await expect(place).toHaveText('Keep the order open');
		await place.click();
		await expect(page).toHaveURL(/\/order\/details\//);
		await expect(page.locator('body')).toContainText(/Open order since/);
		expect(await newestMessages(page)).toEqual([]);
	});
});
