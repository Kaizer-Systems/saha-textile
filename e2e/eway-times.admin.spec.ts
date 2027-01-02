import { expect, test, type Page } from '@playwright/test';

import { AdminApi, ensureLocation, ensureShopMakesTaxInvoices, giveHsnAndCost, type Json } from './business-setup';
import { withDatabase } from './database';
import {
	calendar,
	dayCell,
	dayInWords,
	expectWhole,
	indianDay,
	openCalendar,
	pickDay,
	shownDay,
	tamper,
} from './date-box';
import { ADMIN, ADMIN_STATE } from './support';

/**
 * The times of an e-way bill, as the portal shows them to the minute (date rules, Part 9): made on and valid until while
 * a transfer is packed and for goods already on their way, and the new end after Update vehicle and after Extend. Each
 * is picked as a day, an hour and a minute; the page's HTML changed by hand changes nothing; a computer whose clock is
 * a day ahead goes by India's time; and a script that sends another time straight to the API is refused.
 */

/** A product of its own: its pieces are nobody else's to move. */
const PRODUCT = 'prd_1020';
const HOUR_MS = 3_600_000;
const nextYear = () => `${Number(indianDay().slice(0, 4)) + 1}-11-09T10:07`;
/** India's time so many hours from now, to the minute, as the API takes it. */
const hoursAway = (hours: number): string =>
	new Date(Math.floor((Date.now() + hours * HOUR_MS) / 60_000) * 60_000).toISOString();
/** The same as it is picked in India: its day and its time ("4:15 pm"). */
function picked(instant: string): [day: string, time: string] {
	const at = new Date(Date.parse(instant) + 330 * 60_000).toISOString();
	const hour = Number(at.slice(11, 13));
	return [at.slice(0, 10), `${hour % 12 || 12}:${at.slice(14, 16)} ${hour < 12 ? 'am' : 'pm'}`];
}
const inIndia = (day: string, time: string): string => new Date(`${day}T${time}:00+05:30`).toISOString();

interface Transfer {
	id: string;
	version: number;
	lines: { lineId: string; quantity: number }[];
}
let places: { from: string; to: string; variantId: string };

/** One piece the sender sends to the second shop, still being packed. */
const sent = (api: AdminApi): Promise<Transfer> =>
	api.ok<Transfer>('POST', '/admin/transfers/send', {
		fromLocationId: places.from,
		toLocationId: places.to,
		lines: [{ variantId: places.variantId, quantity: 1 }],
	});
/** The packing list with its piece in, and what else is given. */
const packing = (transfer: Transfer, over: Json = {}): Json => ({
	lines: transfer.lines.map((line) => ({ lineId: line.lineId, packed: line.quantity })),
	vehicle: 'WB 26 C 4411',
	boxes: 1,
	sealNumber: 'SEAL-7',
	version: transfer.version,
	...over,
});
/** One on its way, with the e-way bill's times given, or with no bill. */
async function onItsWay(api: AdminApi, bill: Json = {}): Promise<Transfer> {
	const transfer = await sent(api);
	return api.ok<Transfer>(
		'POST',
		`/admin/transfers/${transfer.id}/pack`,
		packing(transfer, { ...bill, dispatch: true }),
	);
}
const billNumber = () => `44${String(Date.now()).slice(-10)}`;

/** Presses Save; what the page sent, once the API has taken it. */
async function saved(page: Page, button: string, path: RegExp): Promise<Json> {
	const answered = page.waitForResponse((answer) => answer.request().method() === 'POST' && path.test(answer.url()));
	await page.locator(button).click();
	const answer = await answered;
	expect(answer.status(), await answer.text()).toBeLessThan(300);
	return answer.request().postDataJSON() as Json;
}
const typesNothing = async (page: Page, id: string) => {
	await page.locator(id).focus();
	await page.keyboard.type('09112027');
	await expect(page.locator(id)).toHaveValue('');
	if (await calendar(page).count()) await page.keyboard.press('Escape');
};

test.describe('The times of an e-way bill', () => {
	test.describe.configure({ timeout: 90_000 });

	test.beforeAll(async ({ browser }) => {
		const context = await browser.newContext({ storageState: ADMIN_STATE });
		try {
			const api = new AdminApi(context.request);
			await ensureShopMakesTaxInvoices(api);
			await giveHsnAndCost([PRODUCT], `eway_${Date.now().toString(36)}`);
			const variant = await withDatabase((db) =>
				db.collection('productVariants').findOne({ productId: PRODUCT }),
			);
			const rows = await api.ok<Json[] | { items: Json[] }>('GET', '/admin/locations');
			const from = (Array.isArray(rows) ? rows : rows.items).find(
				(row) => row['warehouse'] && row['shipsOnline'],
			);
			const to = await ensureLocation(api, {
				name: 'Behala e2e',
				shortCode: 'BHE2E',
				warehouse: true,
				store: true,
				shipsOnline: false,
				address: '1 Diamond Harbour Road',
				city: 'Kolkata',
				pin: '700034',
				stateCode: '19',
				gstRegistrationId: from?.['gstRegistrationId'],
			});
			places = { from: String(from?.id), to, variantId: String(variant?._id) };
		} finally {
			await context.close();
		}
	});

	test('at packing: picked to the minute, none later than now, and kept when the HTML is changed', async ({
		page,
	}) => {
		const api = new AdminApi(page.request);
		const transfer = await sent(api);
		await page.goto(`${ADMIN}/transfers/${transfer.id}`);
		await page.locator('#tr_eway').fill(billNumber());
		const made = page.locator('#tr_eway_made');
		await typesNothing(page, '#tr_eway_made');
		await openCalendar(page, made);
		const tomorrow = calendar(page).locator(`.ngb-dp-day[aria-label^="${dayInWords(indianDay(1))}"]`);
		// The last day of a month has tomorrow on the next page, which can't be opened.
		if (await tomorrow.count()) await expect(tomorrow).toHaveClass(/disabled/);
		else await expect(calendar(page).locator('.ngb-dp-arrow button').last()).toBeDisabled();
		await page.keyboard.press('Escape');

		await pickDay(page, made, indianDay(-1), '10:07 am');
		await pickDay(page, page.locator('#tr_eway_valid'), indianDay(2), '11:59 pm');
		// The day, its year and its time are readable whole beside the menu, on a tablet and on a phone.
		const size = page.viewportSize();
		for (const width of [1440, 820, 390]) {
			await page.setViewportSize({ width, height: 900 });
			for (const box of ['#tr_eway_made', '#tr_eway_valid']) await expectWhole(page.locator(box));
			await expect(made).toHaveValue(shownDay(indianDay(-1), '10:07 am'));
		}
		if (size) await page.setViewportSize(size);
		for (const box of ['#tr_eway_made', '#tr_eway_valid']) await tamper(page, box, nextYear());
		expect(await saved(page, '#tr_save', /\/transfers\/[^/]+\/pack$/)).toMatchObject({
			ewayBillMadeAt: inIndia(indianDay(-1), '10:07'),
			ewayBillValidUntil: inIndia(indianDay(2), '23:59'),
		});
	});

	test('at packing: an end that is not after the making can’t be saved, and the box says why', async ({ page }) => {
		const transfer = await sent(new AdminApi(page.request));
		await page.goto(`${ADMIN}/transfers/${transfer.id}`);
		await page.locator('#tr_eway').fill(billNumber());
		await pickDay(page, page.locator('#tr_eway_made'), indianDay(-2), '10:07 am');
		await pickDay(page, page.locator('#tr_eway_valid'), indianDay(-1), '10:07 am');
		await expect(page.locator('#tr_save')).toBeEnabled();
		await pickDay(page, page.locator('#tr_eway_made'), indianDay(-1), '10:08 am');
		await expect(page.locator('#tr_eway_valid_note')).toContainText('is not after the e-way bill was made');
		await expect(page.locator('#tr_save')).toBeDisabled();
	});

	test('at packing: a script’s time later than now, or an end before the making, is refused', async ({ request }) => {
		const api = new AdminApi(request);
		const transfer = await sent(api);
		const bill = (madeAt: string, validUntil: string) =>
			packing(transfer, {
				ewayBillNumber: '441234567890',
				ewayBillMadeAt: madeAt,
				ewayBillValidUntil: validUntil,
			});
		for (const [body, code] of [
			[bill(new Date(`${nextYear()}:00+05:30`).toISOString(), hoursAway(24 * 700)), 'date_after_today'],
			[bill(hoursAway(1), hoursAway(24)), 'date_after_today'],
			[bill(hoursAway(-1), hoursAway(-2)), 'date_before_start'],
		] as const) {
			const answer = await api.try('POST', `/admin/transfers/${transfer.id}/pack`, body);
			expect([answer.status, JSON.stringify(answer.body)]).toEqual([400, expect.stringContaining(code)]);
		}
		// The same request with a time gone by is taken, so the time alone was refused, and nothing was saved before.
		await api.ok('POST', `/admin/transfers/${transfer.id}/pack`, bill(hoursAway(-1), hoursAway(24)));
	});

	test('on a computer whose clock is a day ahead, Now is India’s time', async ({ page }) => {
		const transfer = await sent(new AdminApi(page.request));
		await page.clock.install({ time: Date.now() + 24 * HOUR_MS });
		await page.goto(`${ADMIN}/transfers/${transfer.id}`);
		await page.locator('#tr_eway').fill(billNumber());
		const made = page.locator('#tr_eway_made');
		await openCalendar(page, made);
		await calendar(page).getByRole('button', { name: /^Now/ }).click();
		await expect(made).toHaveValue(shownDay(indianDay(), '\\d+:\\d\\d [ap]m'));
		const { ewayBillMadeAt } = await saved(page, '#tr_save', /\/transfers\/[^/]+\/pack$/);
		expect(Math.abs(Date.parse(String(ewayBillMadeAt)) - Date.now())).toBeLessThan(5 * 60_000);
	});

	test('for goods on their way with no bill: both are picked in the pop-up, and stand on the bill', async ({
		page,
	}) => {
		const transfer = await onItsWay(new AdminApi(page.request));
		await page.goto(`${ADMIN}/transfers/${transfer.id}`);
		await page.locator('#tr_ewb_enter').click();
		await page.locator('#tr_ewb_entry_number').fill(billNumber());
		await typesNothing(page, '#tr_ewb_entry_valid');
		await pickDay(page, page.locator('#tr_ewb_entry_made'), indianDay(-1), '4:31 pm');
		await pickDay(page, page.locator('#tr_ewb_entry_valid'), indianDay(1), '11:59 pm');
		await tamper(page, '#tr_ewb_entry_made', nextYear());
		expect(await saved(page, '#tr_ewb_entry_save', /\/transfers\/[^/]+\/e-way-bill$/)).toMatchObject({
			ewayBillMadeAt: inIndia(indianDay(-1), '16:31'),
			ewayBillValidUntil: inIndia(indianDay(1), '23:59'),
		});
		await expect(page.locator('#ewb_facts')).toContainText('11:59 pm');
	});

	test('after Update vehicle and Extend: the new end is picked, and one the bill already has is no extension', async ({
		page,
	}) => {
		const api = new AdminApi(page.request);
		const [made, ends] = [hoursAway(-20), hoursAway(4)];
		const transfer = await onItsWay(api, {
			ewayBillNumber: billNumber(),
			ewayBillMadeAt: made,
			ewayBillValidUntil: ends,
		});
		await page.goto(`${ADMIN}/transfers/${transfer.id}`);
		await page.locator('#ewb_part_b').click();
		await page.locator('#ewb_vehicle').fill('WB 23 B 1234');
		await page.locator('#ewb_from_place').fill('Dankuni');
		await typesNothing(page, '#ewb_partb_valid');
		// Still about to end, so that it may be extended now.
		const later = hoursAway(6);
		await pickDay(page, page.locator('#ewb_partb_valid'), ...picked(later));
		await tamper(page, '#ewb_partb_valid', nextYear());
		const partB = await saved(page, '#ewb_partb_save', /\/e-way-bill\/part-b$/);
		expect(partB['validUntil']).toBe(later);

		await page.locator('#ewb_extend').click();
		await page.locator('#ewb_vehicle').fill('WB 23 B 1234');
		await page.locator('#ewb_place').fill('Dankuni');
		await page.locator('#ewb_pin').fill('712311');
		await page.locator('#ewb_remaining').fill('30');
		await openCalendar(page, page.locator('#ewb_extend_valid'));
		await expect(await dayCell(page, indianDay(-1))).toHaveClass(/disabled/);
		await page.keyboard.press('Escape');
		await pickDay(page, page.locator('#ewb_extend_valid'), indianDay(2), '11:59 pm');
		// What the page would send, kept from the API: a script sends it first with the end the bill has.
		const extending = page.waitForRequest((request) => /\/e-way-bill\/extend$/.test(request.url()));
		await page.route(/\/e-way-bill\/extend$/, (route) =>
			route.request().method() === 'POST' ? route.abort() : route.fallback(),
		);
		await page.locator('#ewb_extend_save').click();
		const request = await extending;
		const [path, body] = [new URL(request.url()).pathname, request.postDataJSON() as Json];
		expect(body['validUntil']).toBe(inIndia(indianDay(2), '23:59'));
		const refused = await api.try('POST', path, { ...body, validUntil: later });
		expect([refused.status, JSON.stringify(refused.body)]).toEqual([
			400,
			expect.stringContaining('date_before_event'),
		]);
		await page.unroute(/\/e-way-bill\/extend$/);
		await saved(page, '#ewb_extend_save', /\/e-way-bill\/extend$/);
		await expect(page.locator('#ewb_facts')).toContainText('11:59 pm');
	});
});
