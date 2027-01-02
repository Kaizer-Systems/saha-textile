import { expect, test, type Page } from '@playwright/test';

import { AdminApi, ensureShopMakesTaxInvoices, type Json } from './business-setup';
import { pastTheScreen } from './phone-width';
import { ADMIN, ADMIN_STATE, openDropdown } from './support';
import { wordKeysOn } from './word-keys';

/**
 * The paper invoice books (date rules, version 2, approved 26 Dec 2026) on the real screens: one is set up under the
 * number series, a leaf that was passed over is a row on the Worklist until it is marked cancelled on the book's own page,
 * and the server takes a leaf once.
 */

const run = Date.now().toString(36).slice(-3).toUpperCase();
/** Q begins no number of the system, and each run has a prefix of its own. */
const PREFIX = `Q${run}/`;
const SHOP = `Shobhabazar ${run}`;

interface Refusal {
	error: { issues: { code: string; params: Record<string, unknown> }[] };
}

test.describe('Paper invoice books', () => {
	test.describe.configure({ mode: 'serial' });
	let shopId = '';
	let gstin = '';

	test.beforeAll(async ({ browser }) => {
		const context = await browser.newContext({ storageState: ADMIN_STATE });
		try {
			const api = new AdminApi(context.request);
			await ensureShopMakesTaxInvoices(api);
			const read = await api.ok<Json[] | { items: Json[] }>('GET', '/admin/company/registrations');
			const registration = (Array.isArray(read) ? read : read.items)[0];
			gstin = String(registration?.['gstin']);
			const shop = await api.ok('POST', '/admin/locations', {
				name: SHOP,
				shortCode: `Q${run}`,
				warehouse: true,
				store: true,
				shipsOnline: false,
				address: '4 Shobhabazar Street',
				city: 'Kolkata',
				pin: '700005',
				stateCode: gstin.slice(0, 2),
				gstRegistrationId: registration?.id,
			});
			shopId = String(shop.id);
		} finally {
			await context.close();
		}
	});

	// Other specs count the shop's locations: this one's closes behind it.
	test.afterAll(async ({ browser }) => {
		const context = await browser.newContext({ storageState: ADMIN_STATE });
		try {
			await new AdminApi(context.request).ok('POST', `/admin/locations/${shopId}/active`, { active: false });
		} finally {
			await context.close();
		}
	});

	test('one is set up as it is printed, never with a prefix another document uses', async ({ page }) => {
		await page.goto(`${ADMIN}/setting/document-numbering`);
		await page.locator('#pbk_add').click();
		const popup = page.locator('.modal-content');
		const save = popup.locator('#pbk_save');
		await openDropdown(popup.locator('#pbk_shop'));
		await page.locator('.select2-results__option', { hasText: SHOP }).click();
		await expect(popup.getByText(`GSTIN ${gstin}`)).toBeVisible();
		await expect(save).toBeDisabled();
		await popup.locator('#pbk_prefix').fill('ti/');
		await popup.locator('#pbk_first').fill('0001');
		await popup.locator('#pbk_last').fill('0100');
		await save.click();
		await expect(page.getByText(/The prefix TI is already used by another document/)).toBeVisible();
		await popup.locator('#pbk_prefix').fill(PREFIX);
		await expect(popup.getByText(`${PREFIX}0001 to ${PREFIX}0100`)).toBeVisible();
		await save.click();
		await expect(popup).toHaveCount(0);
		const row = page.locator('#pbk_card tbody tr', { hasText: PREFIX });
		await expect(row).toContainText(SHOP);
		await expect(row.locator('td').nth(2)).toHaveText('0');
		await expect(row.locator('td').nth(5)).toHaveText('100');
	});

	/** This run's book, and a script that marks one of its leaves cancelled. */
	const bookOf = async (page: Page) => {
		const api = new AdminApi(page.request);
		const { books } = await api.ok<{ books: { id: string; prefix: string }[] }>('GET', '/admin/paper-books');
		const id = books.find((book) => book.prefix === PREFIX)?.id;
		return {
			id,
			cancel: (leaf: number) =>
				api.try('POST', `/admin/paper-books/${id}/leaves/${leaf}/cancel`, { reason: 'Torn out' }),
		};
	};
	/** The book's row under Accounts on the Worklist. */
	const waitingRow = async (page: Page) => {
		await page.goto(`${ADMIN}/worklist`);
		await page.locator('#wl_area_accounts').click();
		await expect(page.locator('#wl_area_accounts')).toHaveClass(/btn-theme/);
		await expect(page.locator('#wl_table tbody tr').first()).toBeVisible();
		return page.locator('#wl_table tbody tr', { hasText: PREFIX });
	};

	test('leaves passed over are one row of the Worklist, whose eye opens them', async ({ page }) => {
		const { id, cancel } = await bookOf(page);
		// The third leaf is spoilt first, so the two before it are missing.
		expect((await cancel(3)).status).toBe(204);
		for (const width of [390, 1440]) {
			await page.setViewportSize({ width, height: 900 });
			const row = await waitingRow(page);
			await expect(row).toHaveCount(1);
			await expect(row).toContainText(
				`${PREFIX}0001 to ${PREFIX}0100, ${SHOP}: 2 leaves missing, the first ${PREFIX}0001. Enter them or mark them cancelled`,
			);
			expect(await pastTheScreen(page), `what is out of reach at ${width} wide`).toEqual([]);
			expect(await wordKeysOn(page)).toEqual([]);
			await row.locator('.ri-eye-line').click();
			await expect(page).toHaveURL(new RegExp(`/setting/document-numbering/paper-book/${id}\\?tab=missing$`));
			await expect(page.locator('#pbl_tab_missing')).toContainText('(2)');
			await expect(page.locator('table tbody tr')).toHaveCount(2);
		}
	});

	test('a leaf passed over is marked cancelled on the book’s page, once', async ({ page }) => {
		const { id, cancel } = await bookOf(page);
		await page.goto(`${ADMIN}/setting/document-numbering`);
		const row = page.locator('#pbk_card tbody tr', { hasText: PREFIX });
		await expect(row.locator('.status-pending')).toHaveText('2');
		// Its numbers are on the paper now: only the shop can still be changed.
		await row.locator('.ri-pencil-line').click();
		for (const box of ['#pbk_prefix', '#pbk_first', '#pbk_last']) await expect(page.locator(box)).toBeDisabled();
		await page.locator('.modal-content .btn-close').click();
		await row.locator('.ri-eye-line').click();
		await expect(page).toHaveURL(new RegExp(`/setting/document-numbering/paper-book/${id}$`));

		await page.locator('#pbl_tab_missing').click();
		const leaves = page.locator('table tbody tr');
		await expect(leaves).toHaveCount(2);
		await expect(leaves.first()).toContainText(`${PREFIX}0003 is already marked cancelled.`);
		await leaves.first().getByText('Mark cancelled').click();
		const popup = page.locator('.modal-content');
		await expect(popup).toContainText(`Mark ${PREFIX}0002 cancelled`);
		await popup.locator('#reason_popup_text').fill('Wrong amount written.');
		await popup.locator('#reason_popup_confirm').click();
		await expect(popup).toHaveCount(0);
		await expect(leaves).toHaveCount(1);
		await expect(page.locator('#pbl_tab_missing')).toContainText('(1)');
		await page.locator('#pbl_tab_cancelled').click();
		await expect(leaves.filter({ hasText: `${PREFIX}0002` })).toContainText('Wrong amount written. Marked');
		await expect(page.getByText(`97 leaves not used yet: ${PREFIX}0004 to ${PREFIX}0100.`)).toBeVisible();

		// A script gets the same answer: a leaf is taken once, also by two at the same moment, and none outside the book.
		const again = await cancel(2);
		expect([again.status, (again.body as Refusal).error.issues[0]?.code]).toEqual([409, 'leaf_cancelled']);
		const both = await Promise.all([cancel(1), cancel(1)]);
		expect(both.map(({ status }) => status).sort()).toEqual([204, 409]);
		const outside = await cancel(101);
		expect([outside.status, (outside.body as Refusal).error.issues[0]]).toEqual([
			400,
			expect.objectContaining({
				code: 'leaf_outside_book',
				params: { first: `${PREFIX}0001`, last: `${PREFIX}0100` },
			}),
		]);
		// Every leaf before the last one is written down now, so nothing waits on the Worklist.
		await expect(await waitingRow(page)).toHaveCount(0);
	});
});
