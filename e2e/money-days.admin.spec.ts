import { expect, test, type Locator, type Page } from '@playwright/test';

import { AdminApi, ensureBooksTakeLastMonth, ensureMoneyLands, ensureShopTakesUpi, type Json } from './business-setup';
import { withDatabase } from './database';
import { calendar, dayCell, dayInWords, indianDay, openCalendar, pickDay, tamper } from './date-box';
import { checkoutByUpi, paidByUpi, placeOrder, takeByUpi } from './order-steps';
import { ADMIN, ADMIN_STATE, API_URL } from './support';

/**
 * The day money came in (date rules, Q7), on the forms that take it: Record payment, Mark received, Create order and a
 * receipt on a business's account. No way in takes a day after today in India: it is picked in the calendar and never typed; the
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
	/** The form's own box of the day this money can't be before. */
	follows?: string;
	/** The part of what is sent that holds the day. */
	holder: (body: Json) => { receivedOn: string };
	/** A day before the first that works, and why it doesn't. */
	tooEarly: [day: string, code: string];
}

/** One piece for the shopper, placed two days ago and paid as given; its id. */
async function orderOfTwoDaysAgo(api: AdminApi, payment: Parameters<typeof placeOrder>[2]): Promise<string> {
	const orderId = await placeOrder(
		api,
		{
			buyer: { kind: 'person', customerId: BUYER.customerId },
			savedAddressId: BUYER.savedAddressId,
			productId: 'prd_1003',
		},
		payment,
	);
	// So its money may have come in yesterday (test data in this database only).
	await withDatabase(async (db) => {
		const { modifiedCount } = await db
			.collection('orders')
			.updateOne({ _id: orderId as never }, { $set: { createdAt: new Date(Date.now() - 2 * DAY_MS) } });
		expect(modifiedCount).toBe(1);
	});
	return orderId;
}

/** A bank transfer the buyer has sent and the bank has not got yet. */
const stillToCome = (amountINR: number): Json => {
	const { payment } = paidByUpi(amountINR) as { payment: Json };
	return {
		method: 'manual',
		payment: { ...payment, method: 'bankTransfer', reference: '—', received: false, note: 'NEFT' },
	};
};

const FORMS: MoneyForm[] = [
	{
		what: 'Record payment',
		path: /^\/admin\/orders\/[^/]+\/payments$/,
		open: async (page, api) => {
			const orderId = await orderOfTwoDaysAgo(api, { method: 'keepOpen' });
			await page.goto(`${ADMIN}/order/details/${orderId}`);
			await page.getByRole('button', { name: 'Record payment' }).first().click();
			const popup = page.locator('.modal-content');
			await takeByUpi(popup, 'pay');
			await popup.locator('#pay_reference').fill(REFERENCE);
			return { save: popup.locator('.modal-footer .btn-theme') };
		},
		day: '#pay_on',
		holder: (body) => body as unknown as { receivedOn: string },
		tooEarly: [indianDay(-3), 'date_before_event'],
	},
	{
		what: 'Mark received',
		path: /^\/admin\/orders\/[^/]+\/payments\/[^/]+\/received$/,
		open: async (page, api) => {
			const orderId = await orderOfTwoDaysAgo(api, stillToCome);
			await page.goto(`${ADMIN}/order/details/${orderId}`);
			await page.getByRole('button', { name: 'Mark received' }).click();
			const popup = page.locator('.modal-content');
			await popup.locator('#reason_popup_text').fill('SBIN52026121800981');
			return { save: popup.locator('#reason_popup_confirm') };
		},
		day: '#reason_popup_day',
		holder: (body) => body as unknown as { receivedOn: string },
		tooEarly: [indianDay(-3), 'date_before_event'],
	},
	{
		what: 'Create order',
		path: /^\/admin\/orders$/,
		open: async (page) => {
			return { save: await checkoutByUpi(page, BUYER.customerId, REFERENCE) };
		},
		day: '#pay_on_ck',
		// An order isn't paid before the day it was taken, and it is of today until that day is picked.
		follows: '#ordered_on',
		holder: (body) => (body['payment'] as { payment: { receivedOn: string } }).payment,
		tooEarly: [indianDay(-1), 'date_before_event'],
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
			await takeByUpi(popup, 'receipt');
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

/** A day of the open calendar that can't be chosen: it is grey and says why, or it is on a page that can't be opened. */
async function cannotBeChosen(page: Page, day: string, why: string): Promise<void> {
	const cell = calendar(page).locator(`.ngb-dp-day[aria-label^="${dayInWords(day)}"]`);
	if (await cell.count()) {
		await expect(cell).toHaveClass(/disabled/);
		await expect(cell).toHaveAttribute('aria-label', new RegExp(why));
	} else {
		const arrows = calendar(page).locator('.ngb-dp-arrow button');
		await expect(day > indianDay() ? arrows.last() : arrows.first()).toBeDisabled();
	}
}

test.describe('The day money came in', () => {
	// Three of the forms take UPI, which needs its bank first. The money of each came in yesterday, or three days ago is
	// too early for it: days the books must take, also on the first of a month. Once the books are set up, a bank transfer
	// needs the account it lands in.
	test.beforeAll(async ({ browser }) => {
		const context = await browser.newContext({ storageState: ADMIN_STATE });
		try {
			const api = new AdminApi(context.request);
			await ensureShopTakesUpi(api);
			await ensureBooksTakeLastMonth(api);
			await ensureMoneyLands(api);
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
				await cannotBeChosen(page, indianDay(1), 'After today');
				if (form.follows) {
					await cannotBeChosen(page, indianDay(-1), 'Before the order day');
					await page.keyboard.press('Escape');
					await expect(calendar(page)).toHaveCount(0);
					await pickDay(page, page.locator(form.follows), indianDay(-1));
					await openCalendar(page, box);
				}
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
