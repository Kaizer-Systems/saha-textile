import { expect, test, type BrowserContext, type Page } from '@playwright/test';

import {
	AdminApi,
	ensureShopMakesTaxInvoices,
	giveHsnAndCost,
	gstinFor,
	indianToday,
	tenPercentZone,
} from './business-setup';
import { withDatabase } from './database';
import { moveOrder, packFromNotes, placeOrder } from './order-steps';
import { ADMIN, ADMIN_STATE } from './support';

/**
 * "Send tax invoice" on the order page, and the payment reminders that follow it (owner, 24 Dec 2026). Reminders for an
 * invoice on credit count from the day it was first sent, so until then the Credit card says they wait, "Send a
 * reminder now" is off, and the Worklist names the invoice. Both emails start switched on in Settings › Communications
 * (owner, 25 Dec 2026); switched off there, the button says so and nothing is recorded as sent.
 *
 * This stack sends no email, so the case after a send has the invoice carry what the sender writes on it. The specs
 * that make a tax invoice run one file at a time (`admin-tax-invoices`).
 */

const run = Date.now().toString(36);
const PRODUCT = 'prd_1004';
const TO = `accounts-invoice-${run}@example.test`;

/** The messages recorded on an invoice, as the database holds them. */
const mailsOf = (invoiceId: string) =>
	withDatabase(async (db) => {
		const row = await db.collection('taxInvoices').findOne({ _id: invoiceId as never });
		return (row?.['reminders'] ?? []) as Array<{ stage: string }>;
	});

/** The email switch of one of the two rows in Settings › Communications (both start on). */
const switchEmail = (api: AdminApi, use: 'tax_invoice' | 'payment_reminder', on: boolean) =>
	api.ok('PUT', '/admin/communications', { use, channel: 'email', on });

test.describe('Send tax invoice, and the reminders that follow it', () => {
	test.describe.configure({ mode: 'serial' });

	let context: BrowserContext;
	let api: AdminApi;
	let orderId = '';
	let invoice: { id: string; number: string };

	const open = async (page: Page) => {
		await page.goto(`${ADMIN}/order/details/${orderId}`);
		await expect(page.locator(`#inv_send_${invoice.id}`)).toBeVisible();
	};

	test.beforeAll(async ({ browser }) => {
		context = await browser.newContext({ storageState: ADMIN_STATE });
		api = new AdminApi(context.request);
		await ensureShopMakesTaxInvoices(api);
		await giveHsnAndCost([PRODUCT], `mail_${run}`);
		const zone = await tenPercentZone(api, `MAIL-${run.toUpperCase()}`, `Invoice mail ${run}`);
		const business = await api.ok<{ id: string }>('POST', '/admin/businesses', {
			legalName: 'Dutta Drapes LLP',
			tradeName: 'Dutta Drapes',
			businessType: 'llp',
			kind: 'regular',
			gstin: gstinFor('19', 'AADCD'),
			pan: null,
			stateCode: '19',
			registeredAddress: { line: '12 Gariahat Road', city: 'Kolkata', pin: '700029' },
			contacts: [{ name: 'Accounts', role: 'Accounts', email: TO, mobile: null, isAccounts: true }],
			sellsToUs: false,
			customer: { zoneId: zone.id, creditLimitINR: 50_000, creditDays: 30 },
			supplier: null,
			notes: null,
			active: true,
		});
		await api.ok('POST', `/admin/businesses/${business.id}/addresses`, {
			fullName: 'Dutta Drapes',
			line1: '3 Southern Avenue',
			city: 'Kolkata',
			state: 'West Bengal',
			subdivisionCode: 'WB',
			postalCode: '700029',
			countryCode: 'IN',
			mobile: { countryCallingCode: '91', number: `9${String(Date.now()).slice(-9)}` },
			label: 'Shop',
			isDefault: true,
		});
		const [address] = await api.ok<Array<{ id: string }>>(
			'GET',
			`/admin/orders/buyer-addresses?kind=business&id=${business.id}`,
		);
		orderId = await placeOrder(
			api,
			{
				buyer: { kind: 'business', businessId: business.id },
				savedAddressId: address?.id as string,
				productId: PRODUCT,
			},
			{ method: 'onAccount', creditOverrideReason: null },
		);
		await moveOrder(api, orderId, 'processing');
		await packFromNotes(api, orderId);
		invoice = await withDatabase(async (db) => {
			const row = await db.collection('taxInvoices').findOne({ orderId, status: 'issued' });
			if (!row) throw new Error('the order has no tax invoice');
			return { id: String(row['_id']), number: String(row['number']) };
		});
	});

	test.afterAll(async () => {
		try {
			await switchEmail(api, 'tax_invoice', true);
			await switchEmail(api, 'payment_reminder', true);
		} finally {
			await context.close();
		}
	});

	test('switched off in Settings › Communications, it says so and nothing is recorded as sent', async ({ page }) => {
		await switchEmail(api, 'tax_invoice', false);
		await switchEmail(api, 'payment_reminder', false);
		await open(page);
		await expect(page.locator('#ord_credit_reminders')).toContainText('Reminders by email are switched off.');
		await expect(page.locator('#ord_credit_remind_now')).toBeDisabled();
		await page.locator(`#inv_send_${invoice.id}`).click();
		await expect(page.locator('body')).toContainText(
			'The tax invoice email is switched off. Switch on “Tax invoice” in Settings › Communications to send it.',
		);
		expect(await mailsOf(invoice.id)).toEqual([]);
		await expect(page.locator('body')).not.toContainText(/Sent on /);
	});

	test('with reminders on, they wait for the first send: on the Credit card and on the Worklist', async ({
		page,
	}) => {
		await switchEmail(api, 'payment_reminder', true);
		await open(page);
		await expect(page.locator('#ord_credit_reminders')).toHaveText(
			/Reminders start when the tax invoice is sent to the buyer\./,
		);
		await expect(page.locator('#ord_credit_remind_now')).toBeDisabled();

		await page.goto(`${ADMIN}/worklist`);
		const row = page.locator('tr, li, .card', { hasText: `Tax invoice ${invoice.number}` }).first();
		await expect(row).toContainText('not sent to the buyer yet, so no reminders go');
	});

	test('once it was sent, the page says when and to whom, and names the next reminders', async ({ page }) => {
		const today = indianToday();
		await withDatabase((db) =>
			db.collection('taxInvoices').updateOne(
				{ _id: invoice.id as never },
				{
					$push: {
						reminders: {
							key: 'first',
							stage: 'first',
							on: today,
							at: new Date().toISOString(),
							by: null,
							sentOn: today,
							to: TO,
						},
					} as never,
				},
			),
		);
		await open(page);
		await expect(page.locator('body')).toContainText(new RegExp(`Sent on .+ to ${TO.replaceAll('.', '\\.')}`));
		await expect(page.locator('#ord_credit_reminders')).toContainText(
			/Reminders by email:\s*\d{1,2} \w+.*After the due day, every 2 days until it is paid\./,
		);
		await expect(page.locator('#ord_credit_remind_now')).toBeEnabled();

		await page.goto(`${ADMIN}/worklist`);
		await page.waitForLoadState('networkidle');
		await expect(page.locator('body')).not.toContainText(`Tax invoice ${invoice.number}`);
	});
});
