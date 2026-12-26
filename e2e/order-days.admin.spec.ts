import { expect, test, type Page } from '@playwright/test';

import { AdminApi, ensureShopMakesTaxInvoices, ensureShopTakesUpi, giveHsnAndCost, type Json } from './business-setup';
import { withDatabase } from './database';
import { calendar, dayCell, dayInWords, indianDay, openCalendar, pickDay, tamper } from './date-box';
import { checkoutByUpi, moveOrder, packFromNotes, paidByUpi, placeOrder } from './order-steps';
import { ADMIN, ADMIN_STATE, API_URL, openDropdown } from './support';

/**
 * The two days an order itself has (date rules, Part 9): the day it was taken, when it is keyed later, and the day the
 * customer asked to have it shipped on or after. Each is picked in the calendar and never typed, the page's HTML changed
 * by hand changes nothing, and a script that sends another day straight to the API is refused.
 */

/** A seeded shopper with a saved address, whom no other spec signs in or buys for. */
const BUYER = { customerId: 'cus_seed_046', savedAddressId: 'addr_seed_046' };
/** A product of its own: its last pieces are nobody else's to sell. */
const SOLD = 'prd_1303';
const REFERENCE = '402112345678';
const nextYear = () => `${Number(indianDay().slice(0, 4)) + 1}-11-09`;

interface Detail {
	order: { revision: number; orderNumber: string; orderedOn?: string; createdAt: string; shipOnOrAfter?: string };
}
const detailOf = (api: AdminApi, id: string) => api.ok<Detail>('GET', `/admin/orders/${id}`);

/** What the page sends when it places the order, and the new order's id. */
async function placed(page: Page, click: () => Promise<void>): Promise<{ sent: Json; id: string }> {
	const answered = page.waitForResponse(
		(answer) => answer.request().method() === 'POST' && answer.url() === `${API_URL}/admin/orders`,
	);
	await click();
	const answer = await answered;
	expect(answer.status(), await answer.text()).toBeLessThan(300);
	const body = (await answer.json()) as { id?: string; order?: { id: string } };
	return { sent: answer.request().postDataJSON() as Json, id: body.order?.id ?? String(body.id) };
}

test.describe('The day an order was taken, keyed later', () => {
	test.beforeAll(async ({ browser }) => {
		const context = await browser.newContext({ storageState: ADMIN_STATE });
		try {
			await ensureShopTakesUpi(new AdminApi(context.request));
		} finally {
			await context.close();
		}
	});

	test('is picked in the calendar, and the order carries that day', async ({ page }) => {
		test.setTimeout(90_000);
		const place = await checkoutByUpi(page, BUYER.customerId, REFERENCE);
		const box = page.locator('#ordered_on');
		await expect(box).toHaveValue(dayInWords(indianDay()));
		await box.focus();
		await page.keyboard.type('09112027');
		await expect(box).toHaveValue(dayInWords(indianDay()));
		await page.keyboard.press('Escape');
		await pickDay(page, box, indianDay(-1));
		const { sent, id } = await placed(page, () => place.click());
		expect(sent['orderedOn']).toBe(indianDay(-1));
		const { order } = await detailOf(new AdminApi(page.request), id);
		expect(order.orderedOn).toBe(indianDay(-1));
		// Its number carries the month of its own day, as its papers and reports do.
		expect(order.orderNumber).toContain(`-${indianDay(-1).slice(2, 4)}${indianDay(-1).slice(5, 7)}-`);
	});

	test('stays as it was picked when the page’s HTML is changed by hand', async ({ page }) => {
		test.setTimeout(90_000);
		const place = await checkoutByUpi(page, BUYER.customerId, REFERENCE);
		await expect(page.locator('#ordered_on')).toHaveValue(dayInWords(indianDay()));
		await tamper(page, '#ordered_on', nextYear());
		const { sent } = await placed(page, () => place.click());
		expect(sent['orderedOn']).toBe(indianDay());
	});

	test('is refused by the API when a script sends one to come, or one before the books', async ({ page }) => {
		test.setTimeout(90_000);
		const api = new AdminApi(page.request);
		const place = await checkoutByUpi(page, BUYER.customerId, REFERENCE);
		await expect(page.locator('#ordered_on')).toHaveValue(dayInWords(indianDay()));
		let body: Json | null = null;
		await page.route(`${API_URL}/admin/orders`, async (route) => {
			if (route.request().method() !== 'POST') return route.fallback();
			body = route.request().postDataJSON() as Json;
			return route.abort();
		});
		await place.click();
		await expect.poll(() => body).not.toBeNull();
		// Books that have no first day yet (a fresh test database) shut no day gone by.
		const { booksStartOn } = await api.ok<{ booksStartOn: string | null }>('GET', '/admin/company');
		for (const [day, code] of [
			[nextYear(), 'date_after_today'],
			[indianDay(1), 'date_after_today'],
			...(booksStartOn ? [['2001-04-01', 'date_before_books'] as const] : []),
		] as const) {
			const answer = await api.try('POST', '/admin/orders', { ...(body as unknown as Json), orderedOn: day });
			expect([day, answer.status]).toEqual([day, 400]);
			expect(JSON.stringify(answer.body)).toContain(code);
		}
		// The same request with today in it is taken: the day alone was refused, and nothing was kept before.
		const taken = await api.try('POST', '/admin/orders', { ...(body as unknown as Json), orderedOn: indianDay() });
		expect(taken.status, JSON.stringify(taken.body)).toBeLessThan(300);
	});

	test('with money of a locked month: a no keeps the form as typed, a yes books it on the first open day', async ({
		page,
	}) => {
		test.setTimeout(120_000);
		const api = new AdminApi(page.request);
		const opens = `${indianDay().slice(0, 8)}01`;
		const taken = new Date(Date.parse(opens) - 86_400_000).toISOString().slice(0, 10);
		const { booksStartOn } = await api.ok<{ booksStartOn: string | null }>('GET', '/admin/company');
		test.skip(
			!!booksStartOn && taken < booksStartOn,
			'The books begin this month: there is none before it to lock',
		);
		const lastMonth = (state: 'locked' | 'open') =>
			api.ok('POST', '/admin/accounts/periods', {
				months: [taken.slice(0, 7)],
				// The order's own day posts nothing, so a month whose sales are locked takes it: only its money is asked about.
				parts: ['sales', 'receipts'],
				state,
				reason: 'The month is done',
			});
		const place = await checkoutByUpi(page, BUYER.customerId, REFERENCE);
		await pickDay(page, page.locator('#ordered_on'), taken);
		await pickDay(page, page.locator('#pay_on_ck'), taken);
		const kept = () =>
			withDatabase((db) => db.collection('orders').countDocuments({ 'buyer.customerId': BUYER.customerId }));
		const before = await kept();
		const popup = page.locator('.modal-content');
		const book = popup.getByRole('button', { name: `Book it on ${dayInWords(opens).slice(5)}` });
		await lastMonth('locked');
		try {
			await place.click();
			await expect(popup).toContainText('Its own month is locked');
			await expect(book).toBeVisible();
			await popup.getByRole('button', { name: 'Cancel' }).click();
			await expect(popup).toHaveCount(0);
			await expect(page.getByRole('alert').filter({ hasText: 'Not posted: its month is locked.' })).toBeVisible();
			await expect(page.locator('#pay_on_ck')).toHaveValue(dayInWords(taken));
			await expect(page.locator('#pay_ref_ck')).toHaveValue(REFERENCE);
			expect(await kept()).toBe(before);

			// Asked again: the first answer is in before the second, which places it, is waited for.
			await place.click();
			await expect(book).toBeVisible();
			const { id } = await placed(page, () => book.click());
			await expect(page).toHaveURL(new RegExp(`/order/details/${id}$`));
			expect(await kept()).toBe(before + 1);
			const { payments } = await api.ok<{ payments: Array<{ id: string; receivedOn: string }> }>(
				'GET',
				`/admin/orders/${id}`,
			);
			expect(payments.map(({ receivedOn }) => receivedOn)).toEqual([taken]);
			const entries = await withDatabase((db) =>
				db.collection('journalVouchers').find({ 'source.id': payments[0]?.id }).toArray(),
			);
			expect(entries.map((entry) => entry['date'])).toEqual([opens]);
		} finally {
			await lastMonth('open');
		}
	});
});

test.describe('Ship on or after', () => {
	const open = async (page: Page, payment: Parameters<typeof placeOrder>[2] = { method: 'keepOpen' }) => {
		const api = new AdminApi(page.request);
		const id = await placeOrder(
			api,
			{
				buyer: { kind: 'person', customerId: BUYER.customerId },
				savedAddressId: BUYER.savedAddressId,
				productId: SOLD,
			},
			payment,
		);
		await page.goto(`${ADMIN}/order/details/${id}`);
		const box = page.locator('#ship_after');
		await expect(box).toHaveValue('');
		return { api, id, box };
	};
	const saved = (page: Page, id: string) =>
		page.waitForResponse(
			(answer) =>
				answer.request().method() === 'PUT' && answer.url().endsWith(`/admin/orders/${id}/ship-on-or-after`),
		);

	test('is picked from today on and kept at once, says who set it, and is cleared', async ({ page }) => {
		test.setTimeout(90_000);
		const { api, id, box } = await open(page);
		await openCalendar(page, box);
		await expect(await dayCell(page, indianDay())).not.toHaveClass(/disabled/);
		const yesterday = calendar(page).locator(`.ngb-dp-day[aria-label^="${dayInWords(indianDay(-1))}"]`);
		// On the first of a month yesterday is on the page before, which can't be opened.
		if (await yesterday.count()) await expect(yesterday).toHaveClass(/disabled/);
		else await expect(calendar(page).locator('.ngb-dp-arrow button').first()).toBeDisabled();
		await page.keyboard.press('Escape');

		const kept = saved(page, id);
		await pickDay(page, box, indianDay(5));
		expect((await kept).status()).toBe(200);
		await expect(page.getByText('Customer asked to wait (set by')).toBeVisible();
		expect((await detailOf(api, id)).order.shipOnOrAfter).toBe(indianDay(5));

		const cleared = saved(page, id);
		await page.locator('app-date-box', { has: box }).getByTitle('Clear', { exact: true }).click();
		expect((await cleared).status()).toBe(200);
		await expect(box).toHaveValue('');
		await expect(page.getByText('Customer asked to wait (set by')).toHaveCount(0);
	});

	test('is said where the pieces are checked and where the parcel is sent, and stops neither', async ({ page }) => {
		test.setTimeout(180_000);
		const setUp = new AdminApi(page.request);
		await ensureShopMakesTaxInvoices(setUp);
		await giveHsnAndCost([SOLD], `later_${Date.now().toString(36)}`);
		const { api, id, box } = await open(page, paidByUpi);
		const kept = saved(page, id);
		await pickDay(page, box, indianDay(5));
		expect((await kept).status()).toBe(200);
		await moveOrder(api, id, 'processing');
		await page.reload();
		const warning = page.locator('app-order-ship-early .alert');
		await expect(warning).toContainText(
			`The customer asked to ship on or after ${dayInWords(indianDay(5))}. The tax invoice is made from this check`,
		);

		await packFromNotes(api, id);
		await page.reload();
		await page.getByRole('button', { name: /Update status/i }).click();
		const popup = page.locator('.modal-content');
		await openDropdown(popup.locator('#order_status_to'));
		await page.locator('.select2-results__option', { hasText: /^\s*Shipped/ }).click();
		await expect(popup.locator('app-order-ship-early .alert')).toContainText('Ship today only if they agreed.');
		await popup.locator('#ship_courier').fill('DTDC');
		await popup.locator('#ship_tracking').fill('D47512397');
		await popup.locator('.modal-footer .btn', { hasText: /Mark as Shipped/i }).click();
		await expect(popup).toHaveCount(0);
		// Everything has left: there is no day to wait for any more.
		await expect(page.locator('#ship_after')).toHaveCount(0);
	});

	test('sends nothing when the page’s HTML is changed by hand', async ({ page }) => {
		test.setTimeout(90_000);
		const { api, id } = await open(page);
		const writes: string[] = [];
		page.on('request', (request) => {
			if (request.method() === 'PUT') writes.push(request.url());
		});
		await tamper(page, '#ship_after', '2001-01-01');
		await page.locator('#ship_after').blur();
		await page.reload();
		await expect(page.locator('#ship_after')).toHaveValue('');
		expect(writes).toEqual([]);
		expect((await detailOf(api, id)).order.shipOnOrAfter ?? null).toBeNull();
	});

	test('is refused by the API when a script sends a day gone by, or one past the furthest plan', async ({ page }) => {
		const { api, id } = await open(page);
		const { order } = await detailOf(api, id);
		const send = (day: string) =>
			api.try('PUT', `/admin/orders/${id}/ship-on-or-after`, { day, revision: order.revision });
		for (const [day, code] of [
			[indianDay(-1), 'date_before_now'],
			[indianDay(4_000), 'date_beyond_horizon'],
		] as const) {
			const answer = await send(day);
			expect([day, answer.status]).toEqual([day, 400]);
			expect(JSON.stringify(answer.body)).toContain(code);
		}
		expect((await send(indianDay())).status).toBe(200);
	});
});
