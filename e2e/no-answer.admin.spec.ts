import { expect, test, type Page } from '@playwright/test';

import { AdminApi, ensureShopDetails } from './business-setup';
import { withDatabase } from './database';
import { cutAfterSending, cutBeforeSending, said } from './lost-answer';
import { ADMIN, API_URL } from './support';

/**
 * A page whose call gets no answer says what to do next, in the person's language and never in the browser's words. What
 * was typed stays and the button comes back. A form that adds something is in `save-once.admin.spec.ts`.
 */

test.skip(!process.env['E2E_ADMIN_EMAIL'], 'needs `pnpm e2e:stack`');

/** Letters only, as a name takes them. */
const run = [...String(Date.now())].map((digit) => 'abcdefghij'[Number(digit)]).join('');

/** A supplier to change, and what the database holds of it. */
async function aSupplier(api: AdminApi, legalName: string) {
	const { id } = await api.ok<{ id: string }>('POST', '/admin/suppliers', {
		legalName,
		shortName: '',
		kind: 'unregistered',
		gstin: null,
		pan: null,
		stateCode: '19',
		address: { line: '14 Tantipara Lane', city: 'Shantipur', pin: '741404' },
		contactName: null,
		phone: null,
		email: null,
		paymentTermsDays: 15,
		notes: null,
	});
	const stored = () =>
		withDatabase((db) => db.collection<{ _id: string; notes?: string | null }>('suppliers').findOne({ _id: id }));
	return { id, stored };
}

async function openWithNotes(page: Page, id: string, notes: string): Promise<void> {
	await page.goto(`${ADMIN}/suppliers/${id}/edit`, { waitUntil: 'networkidle' });
	await page.locator('#supplier_notes').fill(notes);
}

for (const { at, width, height, language } of [
	{ at: 'a laptop', width: 1440, height: 900, language: 'en' },
	{ at: 'a phone', width: 390, height: 844, language: 'bn' },
] as const) {
	test.describe(`No answer, on ${at}`, () => {
		test.use({ viewport: { width, height }, contextOptions: { reducedMotion: 'reduce' } });
		const words = (key: string) => said('admin', language, key);

		test.beforeEach(async ({ page }) => {
			await page.addInitScript(
				(code) => localStorage.setItem('language', JSON.stringify({ code })),
				language as string,
			);
			await ensureShopDetails(new AdminApi(page.request));
		});

		test('a change that never arrived keeps what was typed, and Save pressed again saves it', async ({ page }) => {
			const { id, stored } = await aSupplier(
				new AdminApi(page.request),
				`Never Arrived Looms ${run} ${language}`,
			);
			await openWithNotes(page, id, 'Closed on Thursdays');
			const cut = await cutBeforeSending(page, `/admin/suppliers/${id}`, 'PUT');
			await page.locator('#supplier_save').click();
			await expect(page.locator('.toast-error .toast-message').first()).toHaveText(words('no_answer_save'));
			expect([cut.sent(), (await stored())?.notes ?? null]).toEqual([1, null]);
			await expect(page.locator('#supplier_notes')).toHaveValue('Closed on Thursdays');
			await expect(page.locator('#supplier_save')).toBeEnabled();

			await page.locator('#supplier_save').click();
			await expect(page).toHaveURL(`${ADMIN}/suppliers/${id}`);
			expect((await stored())?.notes).toBe('Closed on Thursdays');
		});

		test('a change that was saved without its answer says it may be the person’s own', async ({ page }) => {
			const { id, stored } = await aSupplier(new AdminApi(page.request), `Own Change Looms ${run} ${language}`);
			await openWithNotes(page, id, 'Closed on Thursdays');
			await cutAfterSending(page, `/admin/suppliers/${id}`, 'PUT');
			await page.locator('#supplier_save').click();
			await expect(page.locator('.toast-error .toast-message').first()).toHaveText(words('no_answer_save'));
			const first = await stored();
			expect(first?.notes).toBe('Closed on Thursdays');

			await page.locator('#supplier_save').click();
			await expect(page.locator('#supplier_saved_first')).toHaveText(words('changed_after_no_answer'));
			expect(await stored()).toEqual(first);
		});

		test('a list that could not be read says to try again', async ({ page }) => {
			await page.route(`${API_URL}/admin/suppliers?**`, (route) => route.abort('connectionreset'));
			await page.goto(`${ADMIN}/suppliers`);
			await expect(page.locator('.toast-error .toast-message').first()).toHaveText(words('no_answer_again'));
			expect(await page.locator('body').innerText()).not.toContain('Failed to fetch');
		});
	});
}
