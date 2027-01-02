import { expect, test, type Locator, type Page } from '@playwright/test';

import { AdminApi, ensureBooksFrom, ensureShopDetails, gstinFor, type Json } from './business-setup';
import { withDatabase } from './database';
import { indianDay, pickDay, shownDay } from './date-box';
import { ADMIN, ADMIN_STATE } from './support';

/**
 * A name that papers carry, changed on the real admin ("When a detail changes", approved 2026-12-31, pictures 1 to 4, 7,
 * 11 and 13): the form's Save asks whether it changed on a day or was typed wrong, and the papers already issued keep the
 * old one. The company is called at the end what it was called before, for the specs that come after.
 */

const run = Date.now().toString(36).slice(-5);
/** Names take letters only: a run's digits are written as letters, so the page's capitals change nothing of them. */
const word = (text: string) =>
	text.replace(/\d/g, (digit) => 'abcdefghij'[Number(digit)] ?? 'x').replace(/^./, (first) => first.toUpperCase());

const popup = (page: Page): Locator => page.locator('app-detail-change-popup');
const changedOn = (page: Page): Locator => popup(page).locator('#chg_on');
const saveIt = (page: Page): Locator => popup(page).locator('#chg_save');
const toast = (page: Page): Locator => page.locator('.toast-success').first();

/** What an order keeps of its supplier; none while it takes the supplier of its day. */
const onPaper = (orderId: string) =>
	withDatabase(async (db) => {
		const order = await db.collection('purchaseOrders').findOne({ _id: orderId as never });
		const kept = order?.['supplierOnPaper'] as { legalName: string; copied: string } | null | undefined;
		return kept ? { legalName: kept.legalName, copied: kept.copied } : null;
	});

test.describe('A detail that papers carry changes', () => {
	test.describe.configure({ mode: 'serial' });

	const supplier = { id: '', was: `Nadia Looms ${word(run)}`, is: `Nadia Handlooms ${word(run)}` };
	const drafts: string[] = [];
	let sent = '';
	let company = '';

	test.beforeAll(async ({ browser }) => {
		const context = await browser.newContext({ storageState: ADMIN_STATE });
		const api = new AdminApi(context.request);
		await ensureShopDetails(api);
		await ensureBooksFrom(api, `${indianDay(-31).slice(0, 7)}-01`);
		// A fresh database has a company without a name. Papers of the specs before may have gone out without one: that is
		// put right, as the window would.
		const profile = await api.ok<Json & { legalName: string; updatedAt: string | null }>('GET', '/admin/company');
		company = profile.legalName || 'Saha Textile';
		if (!profile.legalName)
			await api.ok('PUT', '/admin/company', {
				profile: { ...profile, legalName: company },
				expectedUpdatedAt: profile.updatedAt,
				change: { kind: 'slip', reason: 'The name was not typed yet' },
			});

		const made = await api.ok('POST', '/admin/suppliers', {
			legalName: supplier.was,
			shortName: 'Nadia Looms',
			kind: 'regular',
			gstin: gstinFor('19', 'AAECN'),
			pan: null,
			stateCode: '19',
			address: { line: 'Station Road', city: 'Santipur', pin: '741404' },
			contactName: 'Mala',
			phone: '+91 9415000001',
			email: null,
			paymentTermsDays: 30,
			usesItemCodes: false,
			notes: '',
			active: true,
		});
		supplier.id = String(made.id);
		const [place] = await api.ok<Array<{ id: string }>>('GET', '/admin/purchases/places');
		const variant = await withDatabase((db) => db.collection('productVariants').findOne({ productId: 'prd_1001' }));
		const order = async () =>
			String(
				(
					await api.ok<Json>('POST', '/admin/purchase-orders', {
						supplierId: supplier.id,
						expectedBy: indianDay(7),
						deliverToLocationId: place?.id,
						noteToSupplier: '',
						internalNote: '',
						lines: [
							{
								variantId: String(variant?._id),
								quantity: 2,
								agreedPriceINR: 1500,
								gstRatePct: 5,
								supplierItemCode: '',
							},
						],
					})
				).id,
			);
		drafts.push(await order(), await order());
		sent = await order();
		// Sent, it is an issued paper of the supplier's and of the company's.
		await api.ok('POST', `/admin/purchase-orders/${sent}/send`, { via: 'pdf' });
		await context.close();
	});

	test('a form opened before somebody else saved is refused above the form, and no change is written', async ({
		page,
		browser,
	}) => {
		await page.goto(`${ADMIN}/suppliers/${supplier.id}/edit`);
		await expect(page.locator('#supplier_legal_name')).toHaveValue(supplier.was);

		const other = await browser.newPage({ storageState: await page.context().storageState() });
		await other.goto(`${ADMIN}/suppliers/${supplier.id}/edit`);
		await expect(other.locator('#supplier_legal_name')).toHaveValue(supplier.was);
		await other.locator('#supplier_phone').fill('+91 9415000002');
		await other.locator('#supplier_save').click();
		await expect(toast(other)).toBeVisible();
		await other.close();

		const typed = `Nadia Somebody ${word(run)}`;
		await page.locator('#supplier_legal_name').fill(typed);
		await page.locator('#supplier_save').click();
		await expect(page.locator('#supplier_saved_first')).toContainText('Reload to see');
		await expect(popup(page)).toHaveCount(0);
		await expect(page.locator('#supplier_legal_name')).toHaveValue(typed);

		const stored = await withDatabase((db) => db.collection('suppliers').findOne({ _id: supplier.id as never }));
		expect(stored).toMatchObject({ legalName: supplier.was, phone: '+91 9415000002' });
		expect((stored?.['details'] as unknown[] | undefined) ?? []).toHaveLength(0);
	});

	test('a supplier’s new name: the ticked draft takes it, the one left out and the sent order keep the old one', async ({
		page,
	}) => {
		await page.goto(`${ADMIN}/suppliers/${supplier.id}/edit`);
		await expect(page.locator('#supplier_legal_name')).toHaveValue(supplier.was);
		await page.locator('#supplier_legal_name').fill(supplier.is);
		await page.locator('#supplier_save').click();

		await expect(popup(page).locator('#chg_title')).toHaveText("You changed the supplier's legal name");
		await expect(popup(page)).toContainText(supplier.was);
		await expect(popup(page)).toContainText(supplier.is);
		await expect(popup(page).locator('#chg_work tbody tr')).toHaveCount(2);
		await expect(popup(page).locator('#chg_work tbody input:checked')).toHaveCount(0);
		// The day stands at today; the order that is sent already is asked about by itself, under the table.
		await expect(changedOn(page)).toHaveValue(shownDay(indianDay()));
		await expect(popup(page)).toContainText('The supplier has the older paper: send it again?');
		await popup(page).locator('#chg_work tbody input').last().check();
		await saveIt(page).click();
		await expect(toast(page)).toBeVisible();
		await expect(page).toHaveURL(new RegExp(`/suppliers/${supplier.id}$`));

		const kept = [await onPaper(String(drafts[0])), await onPaper(String(drafts[1]))];
		expect(kept).toContainEqual(null);
		expect(kept).toContainEqual({ legalName: supplier.was, copied: 'beforeChange' });
		expect(await onPaper(sent)).toEqual({ legalName: supplier.was, copied: 'atIssue' });
	});

	/** Types the company's name and presses Save; the window asks. */
	const rename = async (page: Page, name: string) => {
		await page.goto(`${ADMIN}/setting/company`);
		await expect(page.locator('#co_legal')).not.toHaveValue('');
		await page.locator('#co_legal').fill(name);
		await page.locator('#co_save').click();
		await expect(popup(page).locator('#chg_title')).toHaveText("You changed the company's legal name");
	};
	const next = `Saha Textile Retail ${word(run)}`;
	const named = (page: Page, name: string) => page.locator('#co_names tbody tr', { hasText: name });

	test('a company’s name from a day to come stands as the next name, and Undo takes it back', async ({ page }) => {
		await rename(page, next);
		await pickDay(page, changedOn(page), indianDay(10));
		await expect(popup(page)).toContainText('Until then nothing changes.');
		await saveIt(page).click();
		await expect(toast(page)).toBeVisible();

		await expect(page.locator('#co_legal')).toHaveValue(company);
		await expect(named(page, next)).toContainText('Next name');
		await named(page, next).getByTitle('Undo').click();
		await expect(named(page, next)).toHaveCount(0);
		await page.reload();
		await expect(page.locator('#co_legal')).toHaveValue(company);
		await expect(named(page, next)).toHaveCount(0);
	});

	test('a day before issued papers asks for a reason, and Cancel leaves the form as it was typed', async ({
		page,
	}) => {
		await rename(page, next);
		await pickDay(page, changedOn(page), indianDay(-1));
		await expect(popup(page).getByRole('note')).toContainText('already carr');
		await expect(popup(page).locator('#chg_reason')).toBeVisible();
		await expect(saveIt(page)).toBeDisabled();
		await popup(page).locator('#chg_cancel').click();
		await expect(popup(page)).toHaveCount(0);
		await expect(page.locator('#co_legal')).toHaveValue(next);
		await page.reload();
		await expect(page.locator('#co_legal')).toHaveValue(company);
	});

	test('from today the company has its new name, and the old one is listed with its last day', async ({ page }) => {
		await rename(page, next);
		await pickDay(page, changedOn(page), indianDay());
		await popup(page).locator('#chg_see').click();
		await expect(popup(page).locator('#chg_papers tbody tr').first()).toBeVisible();
		await saveIt(page).click();
		await expect(toast(page)).toBeVisible();

		await expect(page.locator('#co_legal')).toHaveValue(next);
		await expect(named(page, company)).toBeVisible();
		await page.goto(`${ADMIN}/setting/shop-details`);
		await expect(page.locator('#shop_legal_name')).toHaveText(next);
	});

	test('typed wrong: the right name needs a reason, and then holds from the same day', async ({ page }) => {
		await rename(page, company);
		await popup(page).locator('#chg_slip').check();
		await expect(popup(page).locator('#chg_on')).toHaveCount(0);
		await expect(saveIt(page)).toBeDisabled();
		await popup(page).locator('#chg_reason').fill('The company kept its name');
		await saveIt(page).click();
		await expect(toast(page)).toBeVisible();
		await expect(page.locator('#co_legal')).toHaveValue(company);
		await page.reload();
		await expect(page.locator('#co_legal')).toHaveValue(company);
	});
});
