import { expect, test, type BrowserContext, type Page } from '@playwright/test';

import { monthPlus } from '../packages/core-domain/src/days/days';

import {
	AdminApi,
	billedAt,
	ensureShopMakesTaxInvoices,
	giveHsnAndCost,
	gstinFor,
	indianToday,
	type Json,
} from './business-setup';
import { withDatabase } from './database';
import { dayCell, dayInWords, indianDay, openCalendar, pickDay, tamper } from './date-box';
import { moveOrder, packFromNotes, placeOrder } from './order-steps';
import { ADMIN, ADMIN_STATE } from './support';

/**
 * Set-off between the two accounts of a business that buys from us and sells to us (owner, 25 Dec 2026), on the real
 * screens: off until the company's switch is on; recorded once however often it is pressed; read on its page, the bill
 * and the order; undone; and left off again, when what stands stays and nothing new can be recorded.
 *
 * It dates the books from last month, so it runs beside the money screens, after every spec that sells.
 */

const run = Date.now().toString(36);
const PRODUCT = 'prd_1004';
const today = indianToday();
const NAME = `Setoff Weaves ${run}`;
type Features = { rows: { key: string; on: boolean }[]; updatedAt: string | null };

/** The company's set-off switch, as Settings › Features saves it. */
async function switchSetOff(api: AdminApi, on: boolean): Promise<void> {
	const features = await api.ok<Features>('GET', '/admin/company/features');
	await api.ok('PUT', '/admin/company/features', {
		on: Object.fromEntries(
			features.rows.map((row) => [
				row.key,
				row.key === 'business_set_off' ? on : row.on || row.key === 'business_accounts',
			]),
		),
		expectedUpdatedAt: features.updatedAt,
	});
}

/** The books set up, from the first of last month unless they start earlier already. */
async function books(api: AdminApi): Promise<void> {
	const from = `${monthPlus(today, -1)}-01`;
	const company = await api.ok<Json & { pan: string; booksStartOn: string | null; updatedAt: string | null }>(
		'GET',
		'/admin/company',
	);
	if (!company.booksStartOn || company.booksStartOn > from)
		await api.ok('PUT', '/admin/company', {
			profile: {
				...company,
				kind: 'proprietorship',
				proprietor: { name: 'Dilip Sarkar', pan: company.pan },
				booksStartOn: from,
			},
			expectedUpdatedAt: company.updatedAt,
		});
	// Refused when they are set up already, which is as good.
	expect([200, 409]).toContain((await api.try('POST', '/admin/accounts/templates/set-up-books')).status);
}

test.describe('Set-off with a business that also sells to us', () => {
	test.describe.configure({ mode: 'serial' });

	let context: BrowserContext;
	let api: AdminApi;
	let business = '';
	let bill = { id: '', number: '', totalINR: 0 };
	const order = { id: '', dueINR: 0 };
	let number = '';

	const open = async (page: Page) => {
		await page.goto(`${ADMIN}/businesses/${business}`);
		await expect(page.locator('body')).toContainText(NAME);
		await page.waitForLoadState('networkidle');
	};
	const recordButton = (page: Page) => page.getByRole('button', { name: 'Record a set-off' });
	const orderNow = () =>
		api.ok<{ order: { balance: { dueINR: number } }; payments?: unknown }>('GET', `/admin/orders/${order.id}`);
	const billNow = () => api.ok<{ paidINR: number }>('GET', `/admin/expense-bills/${bill.id}`);

	test.beforeAll(async ({ browser }) => {
		context = await browser.newContext({ storageState: ADMIN_STATE });
		api = new AdminApi(context.request);
		await ensureShopMakesTaxInvoices(api);
		await books(api);
		await giveHsnAndCost([PRODUCT], `setoff_${run}`);
		await switchSetOff(api, false);
		const made = await api.ok<{ id: string }>('POST', '/admin/businesses', {
			legalName: NAME,
			tradeName: 'Setoff Weaves',
			businessType: 'llp',
			kind: 'regular',
			gstin: gstinFor('19', 'AAEFS'),
			pan: null,
			stateCode: '19',
			registeredAddress: { line: '12 Gariahat Road', city: 'Kolkata', pin: '700029' },
			contacts: [],
			sellsToUs: true,
			customer: { zoneId: 'zone_retail', creditLimitINR: 200_000, creditDays: 30 },
			supplier: { paymentTermsDays: 15, usesItemCodes: false },
			notes: null,
			active: true,
		});
		business = made.id;
		const form = await api.ok<{ locations: { id: string; gstin: string | null }[]; ledgers: { id: string }[] }>(
			'GET',
			'/admin/expense-bills/form',
		);
		const draft = await api.ok<{ id: string }>('POST', '/admin/expense-bills', {
			supplierId: business,
			billNumber: `SW/${run}`,
			billDate: today,
			locationId: billedAt(form),
			lines: [
				{
					expenseLedgerId: form.ledgers[0]?.id,
					what: 'Loom repairs',
					sac: '',
					taxableINR: 2_000,
					gstRatePct: 18,
				},
			],
			note: '',
		});
		bill = await api.ok('POST', `/admin/expense-bills/${draft.id}/post`);
		await api.ok('POST', `/admin/businesses/${business}/addresses`, {
			fullName: 'Setoff Weaves',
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
		const [address] = await api.ok<{ id: string }[]>(
			'GET',
			`/admin/orders/buyer-addresses?kind=business&id=${business}`,
		);
		order.id = await placeOrder(
			api,
			{
				buyer: { kind: 'business', businessId: business },
				savedAddressId: address?.id as string,
				productId: PRODUCT,
			},
			{ method: 'onAccount', creditOverrideReason: null },
		);
		await moveOrder(api, order.id, 'processing');
		await packFromNotes(api, order.id);
		order.dueINR = (await orderNow()).order.balance.dueINR;
		expect(order.dueINR).toBeGreaterThan(bill.totalINR);
	});

	test.afterAll(async () => {
		try {
			await switchSetOff(api, false);
		} finally {
			await context.close();
		}
	});

	test('is off to start with: no button, no agreement to save, and the server refuses it', async ({ page }) => {
		await open(page);
		await expect(recordButton(page)).toHaveCount(0);
		await expect(page.locator('body')).toContainText('Set-off is off for this company (Settings › Features).');
		const refused = await api.try('POST', `/admin/businesses/${business}/set-offs`, {
			requestKey: `e2e-setoff-off-${run}`,
			amountINR: 100,
			on: today,
			basis: { kind: 'standingAgreement' },
			note: 'Off',
		});
		expect(refused.status).toBe(409);
		expect(JSON.stringify(refused.body)).toContain('setoff_switched_off');
		await page.goto(`${ADMIN}/businesses/${business}/edit`);
		await expect(page.locator('body')).toContainText('Set-off between its accounts');
		await expect(page.locator('body')).toContainText('Set-off is off for this company');
	});

	test('an agreement that lacks a part is not saved, by the form or by a script, and each part is named', async ({
		page,
	}) => {
		await switchSetOff(api, true);
		const saved = async () =>
			(
				await api.ok<{ setOff: Record<string, unknown>; revision: number }>(
					'GET',
					`/admin/businesses/${business}`,
				)
			).setOff;
		await page.goto(`${ADMIN}/businesses/${business}/edit`);
		await page.locator('#setoff_agreement').check();
		const save = page.locator('form button[type=submit]');
		const lacks = page.locator('.invalid-feedback:visible');
		const [reference, day, copy] = [
			'Type the agreement’s reference.',
			'Pick the day the agreement was signed.',
			'Choose the signed copy of the agreement.',
		];
		await expect(lacks).toHaveCount(0);
		await save.click();
		await expect(lacks).toHaveText([reference, day, copy]);
		await page.locator('#setoff_reference').fill('Letter of 1 Dec');
		await expect(lacks).toHaveText([day, copy]);

		// The day comes from the calendar only: tomorrow is grey there, and a changed page gives no day.
		const signedOn = page.locator('#setoff_signed_on');
		await openCalendar(page, signedOn);
		await expect(await dayCell(page, indianDay(1))).toHaveClass(/disabled/);
		await page.keyboard.press('Escape');
		await tamper(page, '#setoff_signed_on', dayInWords(today));
		await save.click();
		await expect(lacks).toHaveText([day, copy]);
		await pickDay(page, signedOn, today);
		await save.click();
		await expect(lacks).toHaveText([copy]);
		// Nothing was saved meanwhile, and nothing said so.
		expect(await saved()).toEqual({ mode: 'never' });
		await expect(page).toHaveURL(/\/edit$/);

		// A script is refused for each part by its name, and for a day still to come.
		const whole = {
			mode: 'agreement',
			revision: 0,
			reference: 'Letter of 1 Dec',
			signedOn: today,
			validUntil: null,
			mediaId: 'med_e2e_letter',
		};
		for (const [part, code] of [
			[{ reference: ' ' }, 'setoff_reference_required'],
			[{ signedOn: undefined }, 'setoff_signed_on_required'],
			[{ mediaId: undefined }, 'setoff_copy_required'],
			[{ signedOn: indianDay(1) }, 'date_after_today'],
		] as const) {
			const refused = await api.try('POST', `/admin/businesses/${business}/set-off-setting`, {
				...whole,
				...part,
			});
			expect([refused.status, JSON.stringify(refused.body)]).toEqual([400, expect.stringContaining(code)]);
		}
		expect(await saved()).toEqual({ mode: 'never' });

		await page.getByText('Choose the signed copy', { exact: true }).click();
		await page.locator('.fm-tile:not(.is-disabled):not(.is-pending)').first().click();
		await page.locator('#fm_pick_choose').click();
		await expect(lacks).toHaveCount(0);
		await save.click();
		await expect
			.poll(saved)
			.toMatchObject({ mode: 'agreement', reference: 'Letter of 1 Dec', signedOn: today, validUntil: null });
	});

	test('switched on, it settles the bill and part of the order, once for two presses', async ({ page }) => {
		await switchSetOff(api, true);
		const { revision } = await api.ok<{ revision: number }>('GET', `/admin/businesses/${business}`);
		await api.ok('POST', `/admin/businesses/${business}/set-off-setting`, {
			mode: 'agreement',
			revision,
			reference: 'Letter of 1 Dec',
			signedOn: today,
			validUntil: null,
			mediaId: 'med_e2e_letter',
		});
		await open(page);
		await recordButton(page).click();
		const popup = page.locator('.modal-content');
		await expect(popup.locator('#setoff_amount')).toHaveValue(/^2,?360(\.00)?$/);
		await expect(popup).toContainText(bill.number);
		await popup.locator('#setoff_note').fill('Agreed on the phone');
		// A ticked "Deduct TDS" stays ticked through another day and is waited for; unticking it frees the set-off.
		const save = popup.getByRole('button', { name: 'Record set-off' });
		const tds = popup.locator('app-tds-deduct input[type=checkbox]').first();
		await expect(save).toBeEnabled();
		await tds.check();
		await expect(popup.locator('#tds_wait')).toBeVisible();
		await pickDay(page, popup.locator('#setoff_on'), indianDay(-1));
		await expect(popup.locator('#setoff_amount')).toHaveValue('0');
		await pickDay(page, popup.locator('#setoff_on'), today);
		await expect(popup.locator('#setoff_amount')).toHaveValue(/^2,?360(\.00)?$/);
		await expect(tds).toBeChecked();
		await expect(save).toBeDisabled();
		await tds.uncheck();
		await expect(save).toBeEnabled();
		await save.dblclick();
		await expect(popup).toHaveCount(0);
		const rows = await withDatabase((db) =>
			db.collection('ledgerEntries').find({ businessId: business, kind: 'setOff' }).toArray(),
		);
		expect(rows).toHaveLength(1);
		number = String(rows[0]?.['documentNumber']);
		expect((await billNow()).paidINR).toBe(bill.totalINR);
		expect((await orderNow()).order.balance.dueINR).toBe(order.dueINR - bill.totalINR);
		await expect(page.locator('body')).toContainText(`Set-off ${number} against what we owe them`);
	});

	test('the bill and the order show it among their payments', async ({ page }) => {
		await page.goto(`${ADMIN}/expense-bills/${bill.id}`);
		await expect(page.locator('body')).toContainText(number);
		await page.goto(`${ADMIN}/order/details/${order.id}`);
		await expect(page.locator('body')).toContainText(number);
	});

	test('switched off again, it stands, nothing new can be recorded, and it can be undone', async ({ page }) => {
		await switchSetOff(api, false);
		await open(page);
		await expect(recordButton(page)).toHaveCount(0);
		await page.getByRole('button', { name: `Reverse set-off ${number}` }).click();
		await page.locator('#reason_popup_text').fill('Wrong amount');
		await page.locator('#reason_popup_confirm').click();
		await expect(page.locator('.modal-content')).toHaveCount(0);
		expect((await billNow()).paidINR).toBe(0);
		expect((await orderNow()).order.balance.dueINR).toBe(order.dueINR);
		await page.waitForLoadState('networkidle');
		await expect(page.getByRole('button', { name: `Reverse set-off ${number}` })).toHaveCount(0);
	});
});
