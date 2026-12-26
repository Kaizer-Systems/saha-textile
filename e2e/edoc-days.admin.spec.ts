import { expect, test } from '@playwright/test';

import { AdminApi, type Json } from './business-setup';
import { dayInWords, indianDay, tamper } from './date-box';
import { ADMIN, ADMIN_STATE } from './support';

/**
 * Settings › E-invoice and e-way bill: the day e-invoices start (date rules, Part 9) is picked in the calendar and never
 * typed, the page's HTML changed by hand changes nothing, and a script that sends what is no day is refused.
 */

const PATH = '/admin/edocs/settings';
interface Saved {
	settings: (Json & { updatedAt: string | null; eInvoiceEnabledFrom: string | null }) | null;
}
const read = async (api: AdminApi) => (await api.ok<Saved>('GET', PATH)).settings;
/** A script's own save: the page's fields as they stand, with another day. */
const send = async (api: AdminApi, eInvoiceEnabledFrom: string | null) => {
	const kept = await read(api);
	return api.try('PUT', PATH, {
		settings: {
			eInvoicePath: kept?.['eInvoicePath'],
			eWayBillPath: kept?.['eWayBillPath'],
			eWayBillWithEInvoice: kept?.['eWayBillWithEInvoice'],
			eInvoiceEnabledFrom,
			eWayBillThresholdINR: kept?.['eWayBillThresholdINR'],
		},
		expectedUpdatedAt: kept?.updatedAt ?? null,
	});
};

test.describe('The day e-invoices start', () => {
	test.afterAll(async ({ browser }) => {
		const context = await browser.newContext({ storageState: ADMIN_STATE });
		try {
			expect((await send(new AdminApi(context.request), null)).status).toBeLessThan(300);
		} finally {
			await context.close();
		}
	});

	test('is picked, stays through a changed page, and a script’s wrong day is refused', async ({ page }) => {
		const api = new AdminApi(page.request);
		// A day ahead turns nothing on for the other specs.
		const [picked, never] = [indianDay(2), indianDay(400)];
		await page.goto(`${ADMIN}/setting/edocs`);
		const box = page.locator('#edoc_enabled_from');
		await box.focus();
		await page.keyboard.type('09112027');
		await expect(box).toHaveValue('');
		await page.keyboard.press('Escape');
		await box.click();
		const menu = page.locator('.dropdown-menu.show');
		const cell = menu.locator(`.ngb-dp-day[aria-label^="${dayInWords(picked)}"]`);
		if (!(await cell.count())) await menu.locator('.ngb-dp-arrow button').last().click();
		await cell.locator('.custom-day').click();
		await expect(box).toHaveValue(dayInWords(picked));
		const save = async () => {
			const answered = page.waitForResponse((r) => r.request().method() === 'PUT' && r.url().endsWith(PATH));
			await page.locator('#edoc_save').click();
			expect((await answered).status()).toBeLessThan(300);
		};
		await save();
		expect((await read(api))?.eInvoiceEnabledFrom).toBe(picked);

		await tamper(page, '#edoc_enabled_from', never);
		await save();
		expect((await read(api))?.eInvoiceEnabledFrom).toBe(picked);

		for (const wrong of ['09-11-2027', '2027-02-30']) expect((await send(api, wrong)).status).toBe(400);
		expect((await read(api))?.eInvoiceEnabledFrom).toBe(picked);
	});
});
