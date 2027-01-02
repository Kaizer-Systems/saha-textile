import { expect, test, type Locator, type Page } from '@playwright/test';

import { addDays, monthPlus } from '../packages/core-domain/src/days/days';

import { AdminApi, billedAt, ensureShopMakesTaxInvoices, gstinFor, indianToday, type Json } from './business-setup';
import { pickDay } from './date-box';
import { pastTheScreen } from './phone-width';
import { ADMIN, openDropdown } from './support';
import { wordKeysOn } from './word-keys';

/**
 * What a supplier is owed and what a customer owes, as a person keeps it: bills from before the books started, money
 * paid ahead and used on a bill, a set-off with the TDS the customer deducted, and the last day the law gives to pay a
 * small supplier, said on their bill, in the payment pop-up, on their page, the worklist and the year-end list. Every
 * amount is worked by hand in the case, and the books must come to nothing after each.
 *
 * They date the books, so they run with the money screens, after the specs that sell.
 */

const run = Date.now().toString(36);
const today = indianToday();
const daysBefore = (day: string, days: number) => addDays(day, -days);
/** How the admin writes a day in English: "26 Dec 2026". */
const said = (day: string) => {
	const [year, month, date] = day.split('-');
	const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
	return `${Number(date)} ${months[Number(month) - 1]} ${year}`;
};
/** The day the books start: the first of last month, unless another spec started them earlier. */
let start = '';
let payingBank = '';
let made = 0;

async function booksReady(api: AdminApi): Promise<void> {
	await ensureShopMakesTaxInvoices(api);
	const from = `${monthPlus(today, -1)}-01`;
	const company = await api.ok<Json & { pan: string; booksStartOn: string | null; updatedAt: string | null }>(
		'GET',
		'/admin/company',
	);
	start = company.booksStartOn && company.booksStartOn <= from ? company.booksStartOn : from;
	if (company.booksStartOn !== start)
		await api.ok('PUT', '/admin/company', {
			profile: {
				...company,
				kind: 'proprietorship',
				proprietor: { name: 'Dilip Sarkar', pan: company.pan },
				booksStartOn: start,
			},
			expectedUpdatedAt: company.updatedAt,
		});
	expect([200, 409]).toContain((await api.try('POST', '/admin/accounts/templates/set-up-books')).status);
	if (!payingBank)
		payingBank = (
			await api.ok<{ ledgerId: string }>('POST', '/admin/accounts/banks', {
				kind: 'current',
				ifsc: 'HDFC0001234',
				bankName: 'HDFC Bank',
				holder: 'K.R. Marketing',
				number: `5030${Date.now()}`.slice(0, 14),
				shortName: `Party bank ${run}`,
			})
		).ledgerId;
}

/** A business that buys from us and sells to us, new for its case. */
async function business(api: AdminApi, name: string, registered = true): Promise<{ id: string; name: string }> {
	made += 1;
	const legalName = `${name} ${run}`;
	const { id } = await api.ok<{ id: string }>('POST', '/admin/businesses', {
		legalName,
		tradeName: '',
		businessType: 'llp',
		kind: registered ? 'regular' : 'unregistered',
		gstin: registered ? gstinFor('19', `A${'ABCDEFGHJK'[made]}PFM`) : null,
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
	return { id, name: legalName };
}

/** A posted expense bill, 18% GST on the amount given. */
async function bill(api: AdminApi, supplierId: string, taxableINR: number, billDate = today) {
	made += 1;
	const form = await api.ok<{ locations: { id: string; gstin: string | null }[]; ledgers: { id: string }[] }>(
		'GET',
		'/admin/expense-bills/form',
	);
	const billNumber = `PM/${run}/${made}`;
	const draft = await api.ok<{ id: string }>('POST', '/admin/expense-bills', {
		supplierId,
		billNumber,
		billDate,
		locationId: billedAt(form),
		lines: [{ expenseLedgerId: form.ledgers[0]?.id, what: 'Loom repairs', sac: '', taxableINR, gstRatePct: 18 }],
		note: '',
	});
	await api.ok('POST', `/admin/expense-bills/${draft.id}/post`);
	return { id: draft.id, billNumber };
}

/** What each side owes, in rupees, as the business's page reads it. */
const balances = async (api: AdminApi, id: string) => {
	const { theyOweUsINR, weOweThemINR } = await api.ok<{ theyOweUsINR: number; weOweThemINR: number }>(
		'GET',
		`/admin/businesses/${id}/balances`,
	);
	return { theyOwe: theyOweUsINR, weOwe: weOweThemINR };
};

/** Every ledger's balance today: the whole must come to nothing. */
async function booksLevel(api: AdminApi): Promise<void> {
	const all = await api.ok<Record<string, number>>('GET', `/admin/accounts/balances?on=${today}`);
	expect(Object.values(all).reduce((sum, paise) => sum + paise, 0)).toBe(0);
}

const popup = (page: Page): Locator => page.locator('.modal-content');
const closed = (page: Page) => expect(popup(page)).toHaveCount(0);

/** Opens the business on one of its accounts. */
async function account(page: Page, id: string, side: 'supplier' | 'customer'): Promise<void> {
	await page.goto(`${ADMIN}/businesses/${id}`);
	await page.getByRole('tab', { name: `As ${side}` }).click();
	await expect(page.locator(`#opening_add_${side === 'supplier' ? 'payable' : 'receivable'}`)).toBeVisible();
}

/** Enters one opening balance in the pop-up, as a person does. */
async function addOpening(
	page: Page,
	side: 'payable' | 'receivable',
	what: { kind: 'bill' | 'advance'; number: string; date: string; amount: string },
): Promise<void> {
	await page.locator(`#opening_add_${side}`).click();
	const pop = popup(page);
	await pop.locator('#opening_kind').selectOption(what.kind);
	await expect(pop.locator('#opening_confirm')).toBeDisabled();
	await pop.locator('#opening_number').fill(what.number);
	await pickDay(page, pop.locator('#opening_date'), what.date);
	await pop.locator('#opening_amount').fill(what.amount);
	// A bill also needs the day it is due; money paid ahead has none.
	if (what.kind === 'bill') {
		await expect(pop.locator('#opening_confirm')).toBeDisabled();
		await pickDay(page, pop.locator('#opening_due'), start);
	}
	await pop.locator('#opening_confirm').dblclick();
	await closed(page);
}

test.describe('What a supplier is owed and a customer owes', () => {
	test.setTimeout(120_000);
	let api: AdminApi;
	test.beforeEach(async ({ page }) => {
		api = new AdminApi(page.request);
		await booksReady(api);
	});

	test('a bill and money paid ahead from before the books are entered once, taken back, paid and used', async ({
		page,
	}) => {
		const party = await business(api, 'Old bills');
		const before = daysBefore(start, 20);
		await account(page, party.id, 'supplier');
		// Two presses of the button enter it once.
		await addOpening(page, 'payable', { kind: 'bill', number: `OLD/${run}/1`, date: before, amount: '7000' });
		await addOpening(page, 'payable', { kind: 'bill', number: `OLD/${run}/2`, date: before, amount: '900' });
		await addOpening(page, 'payable', { kind: 'advance', number: `UTR/${run}`, date: before, amount: '2000' });
		await expect(page.locator('app-party-openings-card')).toContainText(`OLD/${run}/1`);
		await expect.poll(() => wordKeysOn(page), 'keys where the words should be').toEqual([]);
		expect(await balances(api, party.id)).toEqual({ theyOwe: 0, weOwe: 7_900 });
		await booksLevel(api);

		// The second one was wrong: undone with its reason.
		await page
			.locator('li', { hasText: `OLD/${run}/2` })
			.getByRole('button', { name: 'Undo' })
			.click();
		await page.locator('#reason_popup_text').fill('Entered twice on paper');
		await page.locator('#reason_popup_confirm').click();
		await closed(page);
		await expect(page.locator('app-party-openings-card')).not.toContainText(`OLD/${run}/2`);
		expect((await balances(api, party.id)).weOwe).toBe(7_000);

		// 7,000: 5,000 is paid from the bank and 2,000 is the advance.
		await page.goto(`${ADMIN}/suppliers/${party.id}`);
		await page.getByRole('button', { name: 'Record payment' }).first().click();
		await expect(popup(page).locator('#payment_amount')).toHaveValue('7000');
		await popup(page).locator('#payment_amount').fill('5000');
		await popup(page).locator('#payment_paid_from').selectOption(payingBank);
		await popup(page).locator('#payment_reference').fill('UTR-OLD-1');
		await popup(page).locator('#payment_save').click();
		await closed(page);
		await page.locator('#supplier_use_advance').click();
		await expect(popup(page).locator('#ahead_amount')).toHaveValue('2000');
		await popup(page).locator('#ahead_confirm').dblclick();
		await closed(page);
		expect(await balances(api, party.id)).toEqual({ theyOwe: 0, weOwe: 0 });
		await expect(page.locator('#supplier_use_advance')).toHaveCount(0);
		await booksLevel(api);
	});

	test('a set-off of both sides’ bills takes the TDS the customer deducted', async ({ page }) => {
		const features = await api.ok<{ rows: { key: string; on: boolean }[]; updatedAt: string | null }>(
			'GET',
			'/admin/company/features',
		);
		await api.ok('PUT', '/admin/company/features', {
			on: Object.fromEntries(
				features.rows.map((row) => [
					row.key,
					row.on || ['business_set_off', 'business_accounts'].includes(row.key),
				]),
			),
			expectedUpdatedAt: features.updatedAt,
		});
		const party = await business(api, 'Both ways');
		const before = daysBefore(start, 20);
		await account(page, party.id, 'supplier');
		await addOpening(page, 'payable', { kind: 'bill', number: `BW/${run}`, date: before, amount: '9800' });
		await account(page, party.id, 'customer');
		await addOpening(page, 'receivable', { kind: 'bill', number: `ST/${run}`, date: before, amount: '10000' });
		const { revision } = await api.ok<{ revision: number }>('GET', `/admin/businesses/${party.id}`);
		await api.ok('POST', `/admin/businesses/${party.id}/set-off-setting`, {
			mode: 'agreement',
			revision,
			reference: 'Letter of 1 Dec',
			signedOn: today,
			validUntil: null,
			mediaId: 'med_e2e_letter',
		});
		await account(page, party.id, 'customer');
		await page.getByRole('button', { name: 'Record a set-off' }).click();
		await expect(popup(page).locator('#setoff_amount')).toHaveValue(/^9,?800(\.00)?$/);
		// 2% of 10,000 kept back as TDS: 9,800 against our bill and 200 of TDS clear their 10,000.
		await popup(page).locator('#setoff_their_tds').fill('200');
		await expect(popup(page).locator('#setoff_amount')).toHaveValue(/^9,?800(\.00)?$/);
		await expect(popup(page)).toContainText('Their orders are settled by ₹10,000:');
		await expect(popup(page)).toContainText('They owe us ₹0 · we owe them ₹0');
		await popup(page).locator('#setoff_note').fill('Agreed on the phone');
		await popup(page).getByRole('button', { name: 'Record set-off' }).dblclick();
		await closed(page);
		expect(await balances(api, party.id)).toEqual({ theyOwe: 0, weOwe: 0 });
		await expect(page.locator('body')).toContainText('TDS they deducted ₹200 (section 194');
		await booksLevel(api);
	});

	test('a small supplier’s last legal day is said on the bill, before it is paid, and on every list', async ({
		page,
	}) => {
		const party = await business(api, 'Small weavers');
		// Service of 20 days ago: 15 days, so it was to be paid 5 days ago. Of 10 days ago: 5 days are left.
		const late = await bill(api, party.id, 1_000, daysBefore(today, 20));
		const near = await bill(api, party.id, 2_000, daysBefore(today, 10));
		await page.goto(`${ADMIN}/suppliers/${party.id}`);
		await expect(page.locator('#pay_by_law_ask')).toBeVisible();
		await expect(page.locator('#pay_by_law')).toHaveCount(0);

		// Asked: they are a micro enterprise that makes what it sells, and nothing is agreed in writing.
		await page.goto(`${ADMIN}/suppliers/${party.id}/edit`);
		await expect(page.locator('#supplier_legal_name')).toHaveValue(party.name);
		await page.locator('#supplier_msme').selectOption('udyam');
		await page.locator('#supplier_udyam').fill('udyam-wb-10');
		await page.locator('#supplier_udyam').blur();
		await expect(page.locator('#supplier_save')).toBeDisabled();
		await page.locator('#supplier_udyam').fill('udyam-wb-10-0012345');
		await page.locator('#supplier_msme_size').selectOption('micro');
		await page.locator('#supplier_msme_activity').selectOption('manufacturer');
		await page.locator('#supplier_save').click();
		await expect(page).toHaveURL(new RegExp(`/suppliers/${party.id}$`));

		const notice = page.locator('#pay_by_law');
		await expect(notice).toContainText('1 bill, ₹1,180, is past the last day the law gives');
		await expect(page.locator('#supplier_msme_details')).toContainText('UDYAM-WB-10-0012345');

		await page.goto(`${ADMIN}/expense-bills/${late.id}`);
		await expect(notice).toContainText(`this bill was to be paid by ${said(daysBefore(today, 5))}`);
		await expect(notice).toHaveClass(/alert-danger/);
		await page.goto(`${ADMIN}/expense-bills/${near.id}`);
		await expect(notice).toContainText(`Pay this bill by ${said(daysBefore(today, -5))}`);
		await expect(notice).toHaveClass(/alert-warning/);
		await page.setViewportSize({ width: 390, height: 844 });
		await expect.poll(() => pastTheScreen(page), 'what is out of reach at 390 wide').toEqual([]);
		await page.setViewportSize({ width: 1280, height: 720 });

		await page.goto(`${ADMIN}/worklist`);
		const row = page.locator('body');
		await expect(row).toContainText(`${party.name}, bill ${late.billNumber}: ₹1,180 was to be paid by`);
		await expect(row).toContainText(`${party.name}, bill ${near.billNumber}: ₹2,360 is to be paid by`);

		await page.goto(`${ADMIN}/accounts/reports/small-supplier-dues`);
		// The page opens on the last year ended, when neither bill was there; the running year has both.
		await expect(page.locator('#ssd_year')).toBeVisible();
		const [year, month] = today.split('-').map(Number) as [number, number];
		const from = month < 4 ? year - 1 : year;
		await openDropdown(page.locator('#ssd_year'));
		await page.locator('.select2-results__option', { hasText: `${from}-${String(from + 1).slice(2)}` }).click();
		await expect(page.locator('#ssd_totals')).toBeVisible();
		await expect(page.locator('app-table')).toContainText(late.billNumber);
		await expect(page.locator('app-table')).toContainText(near.billNumber);
		await expect.poll(() => wordKeysOn(page), 'keys where the words should be').toEqual([]);

		// Paid in the pop-up that says the same day; the bill then says nothing more.
		await page.goto(`${ADMIN}/suppliers/${party.id}`);
		await page.getByRole('button', { name: 'Record payment' }).first().click();
		await popup(page).locator('#payment_bill').selectOption(late.id);
		await expect(popup(page).locator('#pay_by_law')).toContainText('was to be paid by');
		await popup(page).locator('#payment_paid_from').selectOption(payingBank);
		await popup(page).locator('#payment_reference').fill('UTR-SMALL');
		await popup(page).locator('#payment_save').click();
		await closed(page);
		await expect(notice).toContainText(`bill ${near.billNumber}`);
		await page.goto(`${ADMIN}/expense-bills/${late.id}`);
		await expect(page.locator('body')).toContainText('₹1,180.00 paid of ₹1,180.00');
		await expect(notice).toHaveCount(0);
		await booksLevel(api);
	});

	test('a self-invoice is part of what the suppliers list says is owed', async ({ page }) => {
		// A landlord without a GSTIN: the tax on the rent is ours to pay, so they are owed the rent alone.
		const party = await business(api, 'Shop landlord', false);
		const places = await api.ok<Json[] | { items: Json[] }>('GET', '/admin/locations');
		const place = (Array.isArray(places) ? places : places.items).find((row) => row['gstRegistrationId']);
		const draft = await api.ok<Json & { id: string }>('POST', '/admin/accounts/self-invoices', {
			supplierId: party.id,
			ruleKey: 'shop_rent',
			forMonth: today.slice(0, 7),
			receivedOn: today,
			taxableINR: 60_000,
			locationId: place?.id,
			version: null,
		});
		const issued = await api.try('POST', `/admin/accounts/self-invoices/${draft.id}/issue`, {
			version: draft['version'],
		});
		expect(issued.status, JSON.stringify(issued.body)).toBeLessThan(300);
		await page.goto(`${ADMIN}/suppliers?q=${encodeURIComponent(party.name)}`);
		await expect(page.locator('app-table tr', { hasText: party.name })).toContainText('₹60,000');
		expect((await balances(api, party.id)).weOwe).toBe(60_000);
		await booksLevel(api);
	});
});
