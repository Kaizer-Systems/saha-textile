import { expect, test, type BrowserContext, type Locator, type Page } from '@playwright/test';

import {
	AdminApi,
	billedAt,
	ensureBooksFrom,
	ensureShopMakesTaxInvoices,
	giveHsnAndCost,
	gstinFor,
	indianToday,
	type Json,
} from './business-setup';
import { moveOrder, packFromNotes, placeOrder } from './order-steps';
import { ADMIN, ADMIN_STATE } from './support';
import { wordKeysOn } from './word-keys';

/**
 * A delivery partner's list brought in for its bill (split-charge brief DB1), from the file to the card: sent to the
 * storage in parts, its columns picked, its odd rows looked at and answered, then matched, all of it at one moment. Every
 * amount is worked by hand, and the bill's ₹1,000 before GST is what the rows add up to.
 *
 * It posts bills, so it runs with the money screens.
 */

const run = Date.now().toString(36);
const TRACKING = `D${run}`.toUpperCase();
const PRODUCT = 'prd_1005';
/** A seeded shopper with a saved address, whom no other spec signs in or buys for. */
const BUYER = { customerId: 'cus_seed_067', savedAddressId: 'addr_seed_067' };
/** Where the browser sends a part of a file. */
const PART = /[?&]partNumber=\d+/;

/**
 * 250.00 for our parcel, 120.50 for it again (its number written another way), "1,00" that could be anything, 75.255 with
 * no number, 49 behind a quote nobody closes, a row without an amount, and one with a cell less than the others. What can be
 * read adds up to 250 + 120.50 + 75.26 = 445.76.
 */
const LIST = [
	'AWB No,Parcel weight,Freight',
	`${TRACKING},0.5 kg,₹250.00`,
	`${TRACKING.toLowerCase().replace(/(.{4})/, '$1- ')},0.5 kg,120.5`,
	'SR900001,1 kg,"1,00"',
	',1 kg,75.255',
	'SR900003,1 kg,"49',
	'SR900002,1 kg,',
	'SR900004,1 kg',
	'',
].join('\r\n');
const csv = (name: string, text: string) => ({ name, mimeType: 'text/csv', buffer: Buffer.from(text) });

const popup = (page: Page): Locator => page.locator('app-bill-parcels-upload');
const card = (page: Page): Locator => page.locator('#bill_parcels');
const marked = (page: Page, row: number): Locator => popup(page).locator('tbody tr').nth(row);

test.describe('A delivery partner’s list', () => {
	test.describe.configure({ mode: 'serial' });

	let context: BrowserContext;
	let api: AdminApi;
	let partnerId = '';
	let made = 0;

	/** A posted bill of the partner: ₹1,000 and 18% GST. */
	async function bill(): Promise<string> {
		made += 1;
		const form = await api.ok<{
			locations: { id: string; gstin: string | null }[];
			ledgers: { id: string; name: string }[];
		}>('GET', '/admin/expense-bills/form');
		const ledger = form.ledgers.find(({ name }) => /courier/i.test(name)) ?? form.ledgers[0];
		const { id } = await api.ok<{ id: string }>('POST', '/admin/expense-bills', {
			supplierId: partnerId,
			billNumber: `PL/${run}/${made}`,
			billDate: indianToday(),
			locationId: billedAt(form),
			lines: [{ expenseLedgerId: ledger?.id, what: 'Parcels', sac: '', taxableINR: 1_000, gstRatePct: 18 }],
			note: '',
		});
		await api.ok('POST', `/admin/expense-bills/${id}/post`);
		return id;
	}

	/** The bill's page with the pop-up open at its first step, and a file chosen in it. */
	async function choose(page: Page, billId: string, name: string, text: string): Promise<void> {
		await page.goto(`${ADMIN}/expense-bills/${billId}`);
		await card(page).locator('#bp_upload').click();
		await popup(page).locator('#bp_file').setInputFiles(csv(name, text));
	}

	test.beforeAll(async ({ browser }) => {
		context = await browser.newContext({ storageState: ADMIN_STATE });
		api = new AdminApi(context.request);
		await ensureShopMakesTaxInvoices(api);
		await ensureBooksFrom(api, `${indianToday().slice(0, 7)}-01`);
		await giveHsnAndCost([PRODUCT], `list_${run}`);
		const orderId = await placeOrder(api, {
			buyer: { kind: 'person', customerId: BUYER.customerId },
			savedAddressId: BUYER.savedAddressId,
			productId: PRODUCT,
		});
		await moveOrder(api, orderId, 'processing');
		await packFromNotes(api, orderId);
		await moveOrder(api, orderId, 'shipped', {
			shipped: { courierName: 'Roadrunner', trackingNumber: TRACKING, shippedOn: indianToday() },
		});
		const partner = await api.ok<{ id: string }>('POST', '/admin/suppliers', {
			legalName: `Roadrunner Couriers ${run}`,
			shortName: 'Roadrunner',
			kind: 'regular',
			gstin: gstinFor('19', 'AAPLR'),
			pan: null,
			stateCode: '19',
			address: { line: '5 Strand Road', city: 'Kolkata', pin: '700001' },
			contactName: null,
			phone: null,
			email: null,
			paymentTermsDays: 15,
			deliversParcels: true,
			notes: null,
		} satisfies Json);
		partnerId = partner.id;
	});

	test.afterAll(() => context.close());

	test('comes in row by row, and its odd rows are answered before it counts', async ({ page }) => {
		const billId = await bill();
		await choose(page, billId, 'Courier list.csv', LIST);
		await popup(page).locator('#bp_read').click();

		// The two columns are found by their names.
		const picked = (field: string) => popup(page).locator(`#bp_col_${field} .select2-selection__rendered`);
		await expect(picked('tracking')).toContainText('AWB No', { timeout: 60_000 });
		await expect(picked('amount')).toContainText('Freight');
		expect(await wordKeysOn(page)).toEqual([]);
		await popup(page).locator('#bp_next').click();

		await expect(popup(page)).toContainText('7 rows read. 5 rows are marked.', { timeout: 60_000 });
		await expect(popup(page)).toContainText('One row still has to be answered before the import can go on.');
		// Neither sum would be whole while a row waits.
		await expect(popup(page)).not.toContainText('add up to');
		await expect(popup(page).locator('#bp_comes_in')).toHaveCount(0);
		await expect(popup(page).locator('#bp_match')).toBeDisabled();

		// Closing the pop-up stops nothing: the tray and the bell lead back to it.
		await popup(page).locator('.btn-close').click();
		await page.goto(`${ADMIN}/dashboard`);
		const told = page.locator('[id^="import_bell_"]', { hasText: '1 row waits for your answer' });
		await expect(told).toHaveCount(1);
		await page.locator('.onhover-dropdown', { has: told }).hover();
		await told.click();
		await expect(page).toHaveURL(new RegExp(`/expense-bills/${billId}$`));
		await popup(page).locator('#bp_see_rows').click();

		// The row that waits stands first; the others are only marked.
		await expect(marked(page, 0)).toContainText('A quote mark is never closed here');
		await expect(marked(page, 1)).toContainText("The amount can't be read");
		await expect(marked(page, 2)).toContainText('No tracking number in the file');
		await expect(marked(page, 2)).toContainText('₹75.26');
		await expect(marked(page, 3)).toContainText('No amount in the file');
		await expect(marked(page, 4)).toContainText(
			'Fewer cells than the other rows: one may be missing in the middle',
		);
		await marked(page, 0).locator('input').fill('49');
		await marked(page, 0).locator('input').press('Enter');
		await expect(popup(page)).toContainText('Every row that needed an answer has one');
		const comesIn = popup(page).locator('#bp_comes_in');
		await expect(popup(page)).toContainText('The amounts read from the file add up to ₹445.76.');
		await expect(comesIn).toContainText('₹494.76: ₹505.24 less than the bill’s ₹1,000 before GST');
		await marked(page, 3).getByTitle('Edit').click();
		await marked(page, 3).locator('input').fill('405.24');
		await marked(page, 3).locator('input').press('Tab');
		await marked(page, 3).locator('select').press('Tab');
		await expect(marked(page, 3).locator('input')).toHaveCount(0);

		// Somebody else types an amount for the same row meanwhile: theirs is shown, and a second press is for that one.
		const typed = marked(page, 1).locator('input');
		await marked(page, 1).getByTitle('Edit').click();
		await typed.fill('100');
		const { importing } = await api.ok<{ importing: { id: string } }>(
			'GET',
			`/admin/expense-bills/${billId}/parcels`,
		);
		await api.ok('POST', `/admin/file-imports/${importing.id}/rows/3/answer`, {
			says: { amountINR: 90 },
			expectedUpdatedAt: null,
		});
		await typed.press('Enter');
		await expect(marked(page, 1)).toContainText('Somebody changed this import first.');
		await expect(marked(page, 1)).toContainText('₹90');
		await expect(typed).toHaveValue('100');
		await typed.press('Enter');
		await expect(typed).toHaveCount(0);
		await expect(marked(page, 1)).toContainText('₹100');
		expect(await wordKeysOn(page)).toEqual([]);
		await expect(popup(page)).toContainText('The amounts read from the file add up to ₹445.76.');
		await expect(comesIn).toContainText('₹1,000 + GST ₹180 = ₹1,180, the bill’s total ✓');

		// Nothing of it counts before "Match".
		const before = await api.ok<{ totals: { rows: number } }>('GET', `/admin/expense-bills/${billId}/parcels`);
		expect(before.totals.rows).toBe(0);
		await popup(page).locator('#bp_match').click();
		await expect(popup(page)).toHaveCount(0, { timeout: 60_000 });

		// 250 + 120.50 + 100 + 75.26 + 49 + 405.24 = 1,000. The parcel is charged for twice until somebody says why.
		await expect(card(page)).toContainText('7 rows on the bill');
		await expect(card(page)).toContainText(
			'0 matched to parcels · 0 with a reason · 2 charged twice · 5 not matched yet',
		);
		await expect(card(page)).toContainText('₹1,000 + GST ₹180 = ₹1,180, the bill’s total ✓');
		const again = card(page).locator('tbody tr').nth(1);
		await expect(again).toContainText('Twice on this list');
		await again.locator('select').selectOption('weight_difference');
		await expect(card(page)).toContainText('1 matched to parcels · 1 with a reason · 5 not matched yet');
	});

	test('of 20,000 rows goes on after the line was cut, and counts to the paisa', async ({ page }) => {
		const billId = await bill();
		const rows = 20_000;
		const paise = (row: number) => (row * 37) % 1_000;
		const lines = Array.from({ length: rows }, (_, at) => `BIG${at + 1},${(paise(at + 1) / 100).toFixed(2)}`);
		const sum = lines.reduce((all, line) => all + Math.round(Number(line.split(',')[1]) * 100), 0);

		// The line is down for the first two tries of the part.
		let tries = 0;
		await page.route(PART, async (route) => {
			if (route.request().method() === 'PUT' && ++tries <= 2) return route.abort('internetdisconnected');
			return route.continue();
		});
		await choose(page, billId, 'Courier year.csv', ['AWB No,Freight', ...lines].join('\n'));
		await popup(page).locator('#bp_read').click();
		await expect(popup(page)).toContainText('The connection is lost. The rest is sent as soon as it is back.');
		await expect(popup(page).locator('#bp_next')).toBeVisible({ timeout: 90_000 });
		expect(tries).toBe(3);
		await popup(page).locator('#bp_next').click();
		await expect(popup(page)).toContainText('20,000 rows read.', { timeout: 120_000 });
		await popup(page).locator('#bp_match').click();
		await expect(popup(page)).toHaveCount(0, { timeout: 180_000 });

		await expect(card(page)).toContainText('20,000 rows on the bill');
		const { totals } = await api.ok<{ totals: { rows: number; open: number; rowsINR: number } }>(
			'GET',
			`/admin/expense-bills/${billId}/parcels`,
		);
		expect(totals).toMatchObject({ rows, open: rows, rowsINR: sum / 100 });
	});

	test('that is no list is refused in words, and another file takes its place', async ({ page }) => {
		const billId = await bill();
		await choose(page, billId, 'Courier list.pdf', '%PDF-1.7\n1 0 obj\n');
		await popup(page).locator('#bp_read').click();
		await expect(popup(page).locator('.fm-err')).toContainText('PDF', { timeout: 60_000 });
		await popup(page).locator('#bp_corrected').click();
		await popup(page).locator('#bp_file').setInputFiles(csv('Courier list.csv', LIST));
		await popup(page).locator('#bp_read').click();
		await expect(popup(page).locator('#bp_next')).toBeVisible({ timeout: 60_000 });

		// Given up, and the bill is as it was.
		await popup(page).locator('#bp_give_up').click();
		await page
			.locator('.modal-content', { hasText: 'Give up' })
			.last()
			.getByRole('button', { name: 'Yes' })
			.click();
		await expect(popup(page)).toHaveCount(0);
		await page.reload();
		await expect(card(page)).toContainText('No list yet');
	});
});
