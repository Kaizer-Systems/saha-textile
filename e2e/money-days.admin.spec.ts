import { expect, test, type Locator, type Page } from '@playwright/test';

import { AdminApi, ensureShopTakesUpi, type Json, UPI_METHOD } from './business-setup';
import { withDatabase } from './database';
import { calendar, dayCell, dayInWords, indianDay, openCalendar, pickDay, tamper } from './date-box';
import { placeOrder } from './order-steps';
import { ADMIN, ADMIN_STATE, API_URL, typeInPicker } from './support';

/**
 * The day money came in (date rules, Q7), on the three forms that take it: Record payment, Create order and a receipt
 * on a business's account. No way in takes a day after today in India: it is picked in the calendar and never typed; the
 * page's HTML changed by hand changes nothing; a computer whose clock is a day ahead still starts on India's day; and a
 * script that sends another day straight to the API is refused. Every other form with the box has the same cases in the
 * admin's own `money-days.spec.ts`.
 */

/** A seeded shopper with a saved address, whom no other spec signs in or buys for. */
const BUYER = { customerId: 'cus_seed_068', savedAddressId: 'addr_seed_068' };
const DAY_MS = 86_400_000;
const REFERENCE = '402112345678';

/** One form: opened and filled but for its day, and where it sends that day. */
interface MoneyForm {
	what: string;
	/** The address it is sent to, after the API's own. */
	path: RegExp;
	open: (page: Page, api: AdminApi) => Promise<{ save: Locator }>;
	/** The box that holds its day. */
	day: string;
	/** The part of what is sent that holds the day. */
	holder: (body: Json) => { receivedOn: string };
	/** A day before the first that works, and why it doesn't. */
	tooEarly: [day: string, code: string];
}

const FORMS: MoneyForm[] = [
	{
		what: 'Record payment',
		path: /^\/admin\/orders\/[^/]+\/payments$/,
		open: async (page, api) => {
			const orderId = await placeOrder(
				api,
				{
					buyer: { kind: 'person', customerId: BUYER.customerId },
					savedAddressId: BUYER.savedAddressId,
					productId: 'prd_1003',
				},
				{ method: 'keepOpen' },
			);
			// Made two days ago, so its money may have come in yesterday (test data in this database only).
			await withDatabase(async (db) => {
				const { modifiedCount } = await db
					.collection('orders')
					.updateOne({ _id: orderId as never }, { $set: { createdAt: new Date(Date.now() - 2 * DAY_MS) } });
				expect(modifiedCount).toBe(1);
			});
			await page.goto(`${ADMIN}/order/details/${orderId}`);
			await page.getByRole('button', { name: 'Record payment' }).first().click();
			const popup = page.locator('.modal-content');
			await popup.locator(`#pay_method_${UPI_METHOD}`).check();
			await popup.locator('#pay_reference').fill(REFERENCE);
			return { save: popup.locator('.modal-footer .btn-theme') };
		},
		day: '#pay_on',
		holder: (body) => body as unknown as { receivedOn: string },
		tooEarly: [indianDay(-3), 'date_before_event'],
	},
	{
		what: 'Create order',
		path: /^\/admin\/orders$/,
		open: async (page) => {
			await page.goto(`${ADMIN}/order/create`);
			await page.waitForLoadState('networkidle');
			const buyer = await withDatabase((db) =>
				db.collection('customers').findOne({ _id: BUYER.customerId as never }),
			);
			await page.locator('app-order-buyer-card .select2-selection').click();
			await typeInPicker(page, String(buyer?.['email']));
			await page.locator('.select2-results__option', { hasText: String(buyer?.['email']) }).click();
			await page.locator('app-order-product-card button.add-button:not([disabled])').first().click();
			await expect(page.locator('.cart-listing li')).toHaveCount(1);
			await page.locator('a.payment-btn', { hasText: /checkout/i }).click();
			await page.locator(`#pay_${UPI_METHOD}`).check();
			await expect(page.locator('#pay_amount_ck')).not.toHaveValue('');
			await page.locator('#pay_ref_ck').fill(REFERENCE);
			return { save: page.locator('button.payment-btn') };
		},
		day: '#pay_on_ck',
		holder: (body) => (body['payment'] as { payment: { receivedOn: string } }).payment,
		tooEarly: ['2001-04-01', 'date_before_books'],
	},
	{
		what: 'A receipt on a business’s account',
		path: /^\/admin\/businesses\/[^/]+\/receipts$/,
		open: async (page, api) => {
			const tag = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
			const { id } = await api.ok<{ id: string }>('POST', '/admin/businesses', {
				legalName: `Pays on account ${tag}`,
				tradeName: '',
				businessType: 'llp',
				kind: 'unregistered',
				gstin: null,
				pan: null,
				stateCode: '19',
				registeredAddress: { line: '12 Gariahat Road', city: 'Kolkata', pin: '700029' },
				contacts: [],
				sellsToUs: false,
				customer: { zoneId: 'zone_retail', creditLimitINR: 200_000, creditDays: 30 },
				supplier: null,
				notes: null,
				active: true,
			});
			await page.goto(`${ADMIN}/businesses/${id}`);
			await page.getByRole('button', { name: 'Record a receipt' }).first().click();
			const popup = page.locator('.modal-content');
			await popup.locator(`#receipt_method_${UPI_METHOD}`).check();
			await popup.locator('#receipt_amount').fill('500');
			await popup.locator('#receipt_reference').fill(REFERENCE);
			return { save: popup.locator('.modal-footer .btn-theme') };
		},
		day: '#receipt_on',
		holder: (body) => body as unknown as { receivedOn: string },
		tooEarly: ['2001-04-01', 'date_before_books'],
	},
];

const pathOf = (url: string): string => url.slice(API_URL.length).replace(/\?.*$/, '');

/** Saves the form; the day it sent, once the API has taken it. */
async function saved(page: Page, form: MoneyForm, save: Locator): Promise<string> {
	const answered = page.waitForResponse(
		(answer) => answer.request().method() === 'POST' && form.path.test(pathOf(answer.url())),
	);
	await save.click();
	const answer = await answered;
	expect(answer.status(), await answer.text()).toBeLessThan(300);
	return form.holder(answer.request().postDataJSON() as Json).receivedOn;
}

test.describe('The day money came in', () => {
	// Three forms take UPI, which needs its bank first.
	test.beforeAll(async ({ browser }) => {
		const context = await browser.newContext({ storageState: ADMIN_STATE });
		try {
			await ensureShopTakesUpi(new AdminApi(context.request));
		} finally {
			await context.close();
		}
	});

	for (const form of FORMS) {
		test.describe(form.what, () => {
			test('is picked in the calendar: the keyboard types nothing, and no day to come can be chosen', async ({
				page,
			}) => {
				test.setTimeout(90_000);
				const { save } = await form.open(page, new AdminApi(page.request));
				const box = page.locator(form.day);
				await expect(box).toHaveValue(dayInWords(indianDay()));
				await box.focus();
				await page.keyboard.type('09112027');
				await expect(box).toHaveValue(dayInWords(indianDay()));

				if (!(await calendar(page).count())) await openCalendar(page, box);
				const tomorrow = calendar(page).locator(`.ngb-dp-day[aria-label^="${dayInWords(indianDay(1))}"]`);
				// The last day of a month has tomorrow on the next page, which can't be opened.
				if (await tomorrow.count()) await expect(tomorrow).toHaveClass(/disabled/);
				else await expect(calendar(page).locator('.ngb-dp-arrow button').last()).toBeDisabled();
				await expect(await dayCell(page, indianDay(-1))).not.toHaveClass(/disabled/);
				await page.keyboard.press('Escape');
				await expect(calendar(page)).toHaveCount(0);

				await pickDay(page, box, indianDay(-1));
				expect(await saved(page, form, save)).toBe(indianDay(-1));
			});

			test('stays as it was picked when the page’s HTML is changed by hand', async ({ page }) => {
				test.setTimeout(90_000);
				const { save } = await form.open(page, new AdminApi(page.request));
				const box = page.locator(form.day);
				await expect(box).toHaveValue(dayInWords(indianDay()));
				await tamper(page, form.day, `${Number(indianDay().slice(0, 4)) + 1}-11-09`);
				expect(await saved(page, form, save)).toBe(indianDay());
			});

			test('starts on India’s day when the computer’s clock is a day ahead', async ({ page }) => {
				test.setTimeout(90_000);
				await page.clock.install({ time: Date.now() + DAY_MS });
				const { save } = await form.open(page, new AdminApi(page.request));
				const box = page.locator(form.day);
				await expect(box).toHaveValue(dayInWords(indianDay()));
				expect(await saved(page, form, save)).toBe(indianDay());
			});

			test('is refused by the API when a script sends one to come, or one too early', async ({ page }) => {
				test.setTimeout(90_000);
				const api = new AdminApi(page.request);
				const { save } = await form.open(page, api);
				const box = page.locator(form.day);
				await expect(box).toHaveValue(dayInWords(indianDay()));
				// What the page would send, kept from the API: the script sends it instead, each time with another day.
				let request: { path: string; body: Json } | null = null;
				await page.route(
					(url) => form.path.test(pathOf(url.href)),
					async (route) => {
						if (route.request().method() !== 'POST') return route.fallback();
						request = { path: pathOf(route.request().url()), body: route.request().postDataJSON() as Json };
						return route.abort();
					},
				);
				await save.click();
				await expect.poll(() => request).not.toBeNull();
				const { path, body } = request as unknown as { path: string; body: Json };
				const send = (receivedOn: string) => {
					const other = structuredClone(body);
					form.holder(other).receivedOn = receivedOn;
					return api.try('POST', path, other);
				};
				const nextYear = `${Number(indianDay().slice(0, 4)) + 1}${indianDay().slice(4, 8)}01`;
				// Books that have no first day yet (a fresh test database) shut no day gone by.
				const { booksStartOn } = await api.ok<{ booksStartOn: string | null }>('GET', '/admin/company');
				const early = booksStartOn || form.tooEarly[1] !== 'date_before_books' ? [form.tooEarly] : [];
				for (const [day, code] of [
					[nextYear, 'date_after_today'],
					[indianDay(1), 'date_after_today'],
					...early,
				] as const) {
					const answer = await send(day);
					expect([day, answer.status]).toEqual([day, 400]);
					expect(JSON.stringify(answer.body)).toContain(code);
				}
				// The same request with today in it is taken, so the day alone was refused, and nothing was saved before.
				const taken = await send(indianDay());
				expect(taken.status, JSON.stringify(taken.body)).toBeLessThan(300);
			});
		});
	}
});
