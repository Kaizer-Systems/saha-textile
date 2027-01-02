import { expect, test as base, type Locator, type Page } from '@playwright/test';

import {
	AdminApi,
	ensureMoneyLands,
	ensureShopMakesTaxInvoices,
	giveHsn,
	giveHsnAndCost,
	gstinFor,
	indianToday,
	type Json,
} from './business-setup';
import { withDatabase } from './database';
import { calendar, dayCell, dayInWords, indianDay, openCalendar, pickDay, pickMonth, tamper, turnTo } from './date-box';
import { moveOrder, packFromNotes, paidByCheque, placeOrder } from './order-steps';
import { pastTheScreen } from './phone-width';
import { copyProduct } from './product-copy';
import { ADMIN, openDropdown } from './support';
import { wordKeysOn } from './word-keys';

/**
 * Screens of the books, stock and payroll that take money or turn it round: each opens with its record, its main
 * button does what it says, its words are words, nothing fails behind it, and at 390 wide all of it can be reached.
 * What each figure must be is worked out in the API's own tests; here it is the screen that is walked.
 *
 * They date the books from last month and switch payroll and the locations on, so they run after the specs that sell.
 */

const run = Date.now().toString(36);
const today = indianToday();
const monthOf = (day: string, back: number) => {
	const at = new Date(`${day.slice(0, 7)}-01T00:00:00Z`);
	at.setUTCMonth(at.getUTCMonth() - back);
	return at.toISOString().slice(0, 7);
};
const lastMonth = monthOf(today, 1);
/** The books year a day falls in, by its label: "2026-27". */
const booksYear = (day: string) => {
	const from = Number(monthOf(day, 3).slice(0, 4));
	return `${from}-${String(from + 1).slice(2)}`;
};
const daysOf = (month: string) =>
	Array.from(
		{ length: new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5)), 0)).getUTCDate() },
		(_, index) => `${month}-${String(index + 1).padStart(2, '0')}`,
	);

/** What fails behind a page: an error it did not catch, one it printed, and each call the API refused. */
interface Behind {
	errors: string[];
	refused: string[];
}

const test = base.extend<{ behind: Behind }>({
	behind: async ({ page }, use) => {
		const behind: Behind = { errors: [], refused: [] };
		page.on('pageerror', (error) => behind.errors.push(error.message));
		page.on('console', (message) => {
			// The browser's own line about a refused call says no more than `refused` does.
			if (message.type() === 'error' && !message.text().startsWith('Failed to load resource'))
				behind.errors.push(message.text());
		});
		page.on('response', (response) => {
			if (response.status() < 400) return;
			behind.refused.push(
				`${response.status()} ${response.request().method()} ${new URL(response.url()).pathname}`,
			);
		});
		await use(behind);
	},
});

/** The page as it stands reads in words, and all of it is within reach on a phone. */
async function readsRight(page: Page): Promise<void> {
	await page.waitForLoadState('networkidle');
	await expect.poll(() => wordKeysOn(page), 'keys where the words should be').toEqual([]);
	const wide = page.viewportSize();
	await page.setViewportSize({ width: 390, height: 844 });
	await expect.poll(() => pastTheScreen(page), 'what is out of reach at 390 wide').toEqual([]);
	if (wide) await page.setViewportSize(wide);
}

/** Picks one choice of a theme dropdown. */
async function choose(page: Page, field: Locator, choice: string | RegExp): Promise<void> {
	await openDropdown(field);
	await page.locator('.select2-results__option', { hasText: choice }).click();
}

/** The reason pop-up every undo asks through. */
async function giveReason(page: Page, reason: string): Promise<void> {
	await page.locator('#reason_popup_text').fill(reason);
	await page.locator('#reason_popup_confirm').click();
	await expect(page.locator('.modal-content')).toHaveCount(0);
}

const listOf = (rows: Json[] | { items: Json[] }): Json[] => (Array.isArray(rows) ? rows : rows.items);

/** The warehouse online orders go from: where the pieces, the people and the cash of these cases are. */
async function warehouse(api: AdminApi): Promise<Json & { id: string }> {
	const rows = listOf(await api.ok<Json[] | { items: Json[] }>('GET', '/admin/locations'));
	return rows.find((row) => row['warehouse'] && row['shipsOnline']) as Json & { id: string };
}

/** The books from last month on, with payroll and the locations switched on and a bank set; whatever is so stays. */
async function booksWithPayroll(api: AdminApi): Promise<void> {
	await ensureShopMakesTaxInvoices(api);
	const from = `${lastMonth}-01`;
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
	// Refused when they are set up already, which is as good. A chart that is only read is no set-up yet.
	expect([200, 409]).toContain((await api.try('POST', '/admin/accounts/templates/set-up-books')).status);
	const needed = ['locations', 'stores', 'payroll', 'bonus'];
	const features = await api.ok<{ rows: { key: string; on: boolean }[]; updatedAt: string | null }>(
		'GET',
		'/admin/company/features',
	);
	if (features.rows.some((row) => needed.includes(row.key) && !row.on))
		await api.ok('PUT', '/admin/company/features', {
			on: Object.fromEntries(features.rows.map((row) => [row.key, row.on || needed.includes(row.key)])),
			expectedUpdatedAt: features.updatedAt,
		});
	await ensureMoneyLands(api);
}

/** The payroll rules of last month on count bonus from the first person: the Act's own number is 20 people. */
async function bonusForAll(api: AdminApi): Promise<void> {
	const versions = await api.ok<Json[]>('GET', '/admin/payroll/rules');
	const { id: _id, builtIn: _own, createdBy: _by, createdAt: _at, ...rules } = versions.at(-1) as Json;
	if (rules['bonusHeadcount'] === 1) return;
	await api.ok('POST', '/admin/payroll/rules', {
		...rules,
		from: `${lastMonth}-01`,
		note: 'Bonus from the first person',
		bonusHeadcount: 1,
		bonusWarnAt: 1,
	});
}

/** Someone on the payroll at the warehouse, or at `locationId`, on ₹18,000 a month. */
const employed = async (
	api: AdminApi,
	name: string,
	joinedOn: string,
	userId: string | null = null,
	locationId?: string,
): Promise<string> =>
	(
		await api.ok('POST', '/admin/payroll/employees', {
			name,
			locationId: locationId ?? (await warehouse(api)).id,
			joinedOn,
			userId,
			pfOn: false,
			esiOn: false,
			structure: { basic: 12_000, special: 6_000 },
		})
	).id as string;

/** A shop's till with a day sheet of its own; the id of its box. */
async function dayTill(api: AdminApi, locationId: string, name: string): Promise<string> {
	const before = await api.ok<{ settings: Json; boxes: Json[] }>('GET', '/admin/cash/settings');
	const { boxes } = await api.ok<{ boxes: (Json & { id: string })[] }>('PUT', '/admin/cash/settings', {
		denominations: before.settings['denominations'],
		rules: before.settings['rules'],
		expectedUpdatedAt: before.settings['updatedAt'],
		boxes: [
			...before.boxes,
			{
				name,
				locationId,
				kind: 'day_sheet',
				floatPaise: 0,
				countedBy: 'cashier',
				reviewedBy: 'location_manager',
			},
		],
	});
	return boxes.find((box) => box['name'] === name)?.id as string;
}

/**
 * A shop that sold from a paper book while the system was down: its till has no sheet today, it has no piece on its list,
 * one salesman works there, and its book `letter`XYZ/ holds leaves 0001 to 0100. No document's own number begins with
 * the letter, so the book's prefix is never too close to one.
 */
async function paperShop(api: AdminApi, letter: string) {
	const registration = listOf(
		await api.ok<Json[] | { items: Json[] }>('GET', '/admin/company/registrations'),
	)[0] as Json & { id: string };
	const code = `${letter}${run.slice(-3).toUpperCase()}`;
	const name = `Paper shop ${letter} ${run}`;
	const shop = await api.ok<Json & { id: string }>('POST', '/admin/locations', {
		name,
		shortCode: code,
		warehouse: true,
		store: true,
		shipsOnline: false,
		address: '4 Shobhabazar Street',
		city: 'Kolkata',
		pin: '700005',
		stateCode: String(registration['gstin']).slice(0, 2),
		gstRegistrationId: registration.id,
	});
	await dayTill(api, shop.id, `Paper till ${letter} ${run}`);
	const salesman = `Mitali ${letter} ${run}`;
	const person = await employed(api, salesman, `${lastMonth}-01`, null, shop.id);
	const prefix = `${code}/`;
	const book = await api.ok<Json & { id: string }>('POST', '/admin/paper-books', {
		locationId: shop.id,
		prefix,
		first: '0001',
		last: '0100',
	});
	/** Another spec counts the shop's locations, so this one closes: nobody may work there any more. */
	const closes = async () => {
		const {
			masked: _shown,
			payByRevision: _said,
			...record
		} = listOf(await api.ok<Json[]>('GET', '/admin/payroll/employees')).find((row) => row['id'] === person) as Json;
		await api.ok('PUT', `/admin/payroll/employees/${person}`, { ...record, leftOn: indianDay(-1) });
		await api.ok('POST', `/admin/locations/${shop.id}/active`, { active: false });
	};
	return { shop, name, book, prefix, salesman, closes };
}

/** What a drawer holds, in ₹500 notes. */
const counted = (count: number) => ({ rows: [{ valuePaise: 50_000, kind: 'note', count }] });

/** A supplier's bill of `good` pieces and one damaged, checked and posted: the variant, the bill and its supplier. */
async function bought(
	api: AdminApi,
	productId: string,
	good: number,
	letters: string,
	on = today,
): Promise<{ entryId: string; variantId: string; billNumber: string; gstin: string }> {
	await giveHsn([productId]);
	const variantId = await withDatabase(async (db) =>
		String((await db.collection('productVariants').findOne({ productId }))?._id),
	);
	const gstin = gstinFor('09', letters);
	const billNumber = `${letters}-${run}`;
	const supplier = await api.ok('POST', '/admin/suppliers', {
		legalName: `Santipur Looms ${letters} Pvt Ltd`,
		shortName: `Santipur ${letters}`,
		kind: 'regular',
		gstin,
		pan: null,
		stateCode: '09',
		address: { line: 'Madanpura', city: 'Varanasi', pin: '221001' },
		contactName: 'Ravi',
		phone: '+91 9415000000',
		email: null,
		paymentTermsDays: 30,
		usesItemCodes: false,
		notes: '',
		active: true,
	});
	const entry = await api.ok<Json & { lines: { lineId: string }[] }>('POST', '/admin/purchases/entries', {
		supplierId: supplier.id,
		billNumber,
		billDate: on,
		goodsReceivedOn: on,
		locationId: (await warehouse(api)).id,
		lines: [{ variantId, quantity: good + 1, unitPriceINR: 3000, gstRatePct: 5, hsnOnBill: null }],
		printedTotalINR: (good + 1) * 3150,
	});
	await api.ok('POST', `/admin/purchases/entries/${entry.id}/goods-check`, {
		lines: [
			{
				lineId: entry.lines[0]?.lineId,
				accepted: good,
				damaged: 1,
				missing: 0,
				damageReason: 'damaged_on_arrival',
				damageNote: 'A pulled thread along the border',
				damagePhotoAssetIds: [],
			},
		],
	});
	const preview = await api.ok<{ warnings?: { code: string; lineId?: string | null }[] }>(
		'GET',
		`/admin/purchases/entries/${entry.id}/post-preview`,
	);
	await api.ok('POST', `/admin/purchases/entries/${entry.id}/post`, {
		acceptWarningCodes: (preview.warnings ?? []).map((warning) => `${warning.code}:${warning.lineId ?? ''}`),
		requestKey: `e2e-screens-${letters}-${run}`,
	});
	return { entryId: entry.id as string, variantId, billNumber, gstin };
}

/** A supplier's bill of one item, entered and its goods checked, every piece good; it waits to be posted. */
async function billToPost(
	api: AdminApi,
	variantId: string,
	pieces: number,
	unitPriceINR: number,
	came: string,
	letters: string,
): Promise<string> {
	const supplier = await api.ok('POST', '/admin/suppliers', {
		legalName: `Phulia Weavers ${letters} Pvt Ltd`,
		shortName: `Phulia ${letters}`,
		kind: 'regular',
		gstin: gstinFor('19', letters),
		pan: null,
		stateCode: '19',
		address: { line: 'Station Road', city: 'Phulia', pin: '741402' },
		contactName: null,
		phone: null,
		email: null,
		paymentTermsDays: 30,
		usesItemCodes: false,
		notes: '',
		active: true,
	});
	const entry = await api.ok<Json & { lines: { lineId: string }[] }>('POST', '/admin/purchases/entries', {
		supplierId: supplier.id,
		billNumber: `${letters}-${run}`,
		billDate: came,
		goodsReceivedOn: came,
		locationId: (await warehouse(api)).id,
		lines: [{ variantId, quantity: pieces, unitPriceINR, gstRatePct: 5, hsnOnBill: null }],
		printedTotalINR: pieces * unitPriceINR * 1.05,
	});
	await api.ok('POST', `/admin/purchases/entries/${entry.id}/goods-check`, {
		lines: [
			{
				lineId: entry.lines[0]?.lineId,
				accepted: pieces,
				damaged: 0,
				missing: 0,
				damageReason: null,
				damageNote: null,
				damagePhotoAssetIds: [],
			},
		],
	});
	return entry.id as string;
}

/** A count at the warehouse, from its start to its posting: what is on the shelf of each item. */
async function countedShelf(api: AdminApi, shelf: Record<string, number>): Promise<{ id: string; number: string }> {
	const count = await api.ok<{ id: string; number: string }>('POST', '/admin/stock-counts', {
		scope: { kind: 'skus', variantIds: Object.keys(shelf) },
		locationId: (await warehouse(api)).id,
		label: `Shelf ${run}`,
	});
	await api.ok('POST', `/admin/stock-counts/${count.id}/entries`, {
		lines: Object.entries(shelf).map(([variantId, on]) => ({ variantId, counted: on })),
	});
	await api.ok('POST', `/admin/stock-counts/${count.id}/finish`, {});
	await api.ok('POST', `/admin/stock-counts/${count.id}/post`, {});
	return count;
}

/** The pieces an item has in stock, everywhere. */
const inStock = (variantId: string): Promise<number> =>
	withDatabase(async (db) =>
		Number((await db.collection('productVariants').findOne({ _id: variantId as never }))?.['stock']?.quantity),
	);

/** What stands on each named ledger today, in rupees: owed to the company above nothing. The whole books come to nought. */
async function standsOn(api: AdminApi, ...ledgers: string[]): Promise<number[]> {
	const chart = await api.ok<{ ledgers: { id: string; name: string; systemKey: string | null }[] }>(
		'GET',
		'/admin/accounts/chart',
	);
	const books = await api.ok<Record<string, number>>('GET', `/admin/accounts/balances?on=${today}`);
	expect(Object.values(books).reduce((sum, paise) => sum + paise, 0)).toBe(0);
	return ledgers.map((name) => {
		const ledger = chart.ledgers.find((one) => one.systemKey === name || one.name === name);
		expect(ledger, `the ledger ${name}`).toBeDefined();
		return (books[ledger?.id ?? ''] ?? 0) / 100;
	});
}

test.describe('Money screens', () => {
	test.setTimeout(120_000);

	let api: AdminApi;
	test.beforeEach(async ({ page }) => {
		api = new AdminApi(page.request);
		await booksWithPayroll(api);
	});

	test('payroll: a month is prepared, approved and posted, and the year’s bonus is paid and taken back', async ({
		page,
		behind,
	}) => {
		await bonusForAll(api);
		const person = await employed(api, 'Mala Dey', `${lastMonth}-01`);
		for (const day of daysOf(lastMonth))
			await api.ok('PUT', `/admin/attendance/days/${person}/${day}`, {
				status: 'present',
				reason: 'From the attendance register',
				version: null,
			});
		await api.ok('POST', `/admin/attendance/lock/${lastMonth}`, {});
		// ₹18,000 when she joined, ₹19,500 from the next day: the month is paid on the rise.
		await api.ok('POST', `/admin/payroll/employees/${person}/revision`, {
			way: { kind: 'heads', structure: { basic: 13_000, special: 6_500 } },
			from: `${lastMonth}-02`,
			reason: 'Agreed when she joined',
		});

		await page.goto(`${ADMIN}/payroll/runs?month=${lastMonth}`);
		await page.locator('#run_prepare').click();
		await expect(page.locator('tbody tr', { hasText: 'Mala Dey' })).toBeVisible();
		await page.locator('#run_approve').click();
		await page.locator('#run_post').click();
		await expect(page.locator('#run_pay')).toBeVisible();

		const bonus = page.locator('#run_bonus');
		await expect(bonus.locator('h6')).toHaveText(/^Bonus · \d{4}-\d{2} · 8\.33%$/);
		await readsRight(page);
		await bonus.locator('#run_bonus_bank').selectOption({ label: 'Gateway bank e2e' });
		// A payment is dated today unless a day before it is picked: tomorrow is grey, and a changed page changes nothing.
		const bonusDay = bonus.locator('#run_bonus_day');
		await expect(bonusDay).toHaveValue(dayInWords(today));
		await openCalendar(page, bonusDay);
		await expect(await dayCell(page, indianDay(1))).toHaveClass(/disabled/);
		await page.keyboard.press('Escape');
		await tamper(page, '#run_bonus_day', indianDay(400));
		await bonus.locator('#run_bonus_pay').click();
		const paid = bonus.getByRole('link', { name: /^₹[\d,.]+ paid to 1 on / });
		await expect(paid).toBeVisible();
		await expect(bonus.locator('#run_bonus_pay')).toHaveCount(0);
		await readsRight(page);

		await bonus.getByTitle('Undo').click();
		await giveReason(page, 'Paid from the wrong bank account');
		await expect(paid).toHaveCount(0);
		await expect(bonus.locator('#run_bonus_pay')).toBeVisible();
		expect(behind).toEqual({ errors: [], refused: [] });

		const kept = async () =>
			listOf(await api.ok<Json[]>('GET', '/admin/payroll/employees')).find((row) => row['id'] === person) as Json;
		/** The record as the form sends it back. */
		const record = ({ masked: _shown, payByRevision: _said, ...rest }: Json): Json => rest;

		await test.step('a minimum-wage notice of the month already paid raises who is below it from its day', async () => {
			const hired = await kept();
			const { stateCode } = listOf(await api.ok<Json[]>('GET', '/admin/locations')).find(
				({ id }) => id === hired['locationId'],
			) as Json;
			await api.ok('PUT', `/admin/payroll/employees/${person}`, { ...record(hired), skillLevel: 'skilled' });
			const posted = await api.ok('GET', `/admin/payroll/runs/${lastMonth}`);
			const from = `${lastMonth}-03`;
			const number = `MW-${run}`;
			try {
				await page.goto(`${ADMIN}/setting/payroll-rules`);
				await page.locator('#rules_wage_notice').click();
				await page.locator('#wn_state').selectOption(String(stateCode));
				await pickDay(page, page.locator('#wn_dated'), today);
				await pickDay(page, page.locator('#wn_from'), from);
				await page.locator('#wn_number').fill(number);
				await page.locator('#wn_skilled').fill('13500');
				// Tomorrow written into the page is no day picked: the notice stays dated today.
				await tamper(page, '#wn_dated', indianDay(1));
				const row = page.locator('#wn_below tbody tr', { hasText: 'Mala Dey' });
				await expect(row).toContainText('₹13,000');
				await expect(row.locator('td').last()).toHaveText('₹500');
				await readsRight(page);
				const answered = page.waitForResponse((r) => r.url().endsWith('/admin/payroll/wage-notices'));
				await page.locator('#wn_save').click();
				expect(await (await answered).json()).toMatchObject({ dated: today, from, number, owedINR: 500 });

				await expect(page.locator('#inc_notice')).toContainText('is already paid, so ₹500 goes with');
				await expect(page.locator('#inc_from')).toHaveValue(dayInWords(from));
				await expect(page.locator('tbody tr')).toHaveCount(1);
				await expect(page.locator('tbody tr')).toContainText('Mala Dey');
				await readsRight(page);
				expect((await kept())['structure']).toEqual(hired['structure']);
				await page.locator('#inc_accept').click();
				await expect(page.locator('#inc_notice')).toContainText('People below it: 0.');
				const raised = await kept();
				expect(raised['structure']).toMatchObject({ basic: 13_500, special: 6_500 });
				expect((raised['salaryHistory'] as Json[]).at(-1)).toMatchObject({ from });
				// The month already paid keeps its run as it was posted.
				expect(await api.ok('GET', `/admin/payroll/runs/${lastMonth}`)).toEqual(posted);

				const sent = await api.try('POST', '/admin/payroll/wage-notices', {
					stateCode,
					dated: indianDay(1),
					number,
					from,
					levels: { skilled: 1_350_000 },
				});
				expect([sent.status, sent.body]).toMatchObject([
					400,
					{ error: { issues: [{ code: 'date_after_today', path: ['dated'] }] } },
				]);
				expect(behind).toEqual({ errors: [], refused: [] });
			} finally {
				await withDatabase((db) => db.collection('wageNotices').deleteOne({ number }));
			}
		});

		await test.step('a pay the month was worked on changes only by Revise pay', async () => {
			const before = await kept();
			await page.goto(`${ADMIN}/payroll/employees`);
			await page.locator('tbody tr', { hasText: 'Mala Dey' }).getByTitle('Edit', { exact: true }).click();
			const basic = page.locator('#emp_s_basic');
			await expect(basic).toHaveValue('13500');
			await expect(page.locator('[id^="emp_s_"]:enabled')).toHaveCount(0);
			await expect(page.locator('#emp_template')).toHaveCount(0);
			await readsRight(page);

			// The box opened by hand in the page, or the same change sent by a script: refused, and nothing is saved.
			await basic.evaluate((box: HTMLInputElement) => box.removeAttribute('disabled'));
			await basic.fill('15000');
			await page.locator('#emp_save').click();
			await expect(page.locator('body')).toContainText('payroll is already approved on this pay');
			const sent = await api.try('PUT', `/admin/payroll/employees/${person}`, {
				...record(before),
				structure: { ...(before['structure'] as Json), basic: 15_000 },
			});
			expect([sent.status, JSON.stringify(sent.body)]).toEqual([
				400,
				expect.stringContaining('employee_pay_by_revision'),
			]);
			expect(await kept()).toEqual(before);

			// The way that asks for the day and the reason opens from there, for the same person.
			await page.locator('#emp_pay_revise').click();
			await expect(page.locator('#rev_title')).toContainText('Mala Dey');
			await expect(page.locator('#rev_why')).toBeVisible();
			expect(behind).toEqual({
				errors: [],
				refused: [`400 PUT /admin/payroll/employees/${person}`],
			});
		});

		await test.step('a rise inside a month says the whole month is paid on it; a cut starts on the 1st', async () => {
			const nextMonth = (day: number) =>
				new Date(Date.UTC(Number(today.slice(0, 4)), Number(today.slice(5, 7)), day))
					.toISOString()
					.slice(0, 10);
			const [first, middle] = [nextMonth(1), nextMonth(16)];
			const from = page.locator('#rev_from');
			const accept = page.locator('#rev_accept');
			await page.locator('#rev_why').fill('Fewer hours, agreed in writing');
			await page.locator('#rev_kind_amount').check();
			await page.locator('#rev_amount').fill('1000');
			await pickDay(page, from, middle);
			await expect(page.locator('#rev_check_rise_inside_month')).toContainText(
				/is paid whole on the new pay: ₹[\d,.]+\. By days it would be ₹[\d,.]+/,
			);
			await expect(accept).toBeEnabled();

			await page.locator('#rev_amount').fill('-1000');
			await page.locator('#rev_agreed').check();
			const refused = page.locator('#rev_check_cut_inside_month');
			await expect(refused).toContainText('A cut starts on the first day of a month: pick');
			await expect(refused).toContainText('the 15 days before it');
			await expect(accept).toBeDisabled();
			await readsRight(page);
			// The 1st written into the page is no day picked, and a script is refused by the same rule.
			await tamper(page, '#rev_from', first);
			await expect(accept).toBeDisabled();
			const sent = await api.try('POST', `/admin/payroll/employees/${person}/revision`, {
				way: { kind: 'amount', monthINR: -1_000 },
				from: middle,
				reason: 'Fewer hours, agreed in writing',
				agreed: true,
			});
			expect([sent.status, JSON.stringify(sent.body)]).toEqual([
				400,
				expect.stringContaining('revision_cut_inside_month'),
			]);

			await pickDay(page, from, first);
			await expect(refused).toHaveCount(0);
			await accept.click();
			await expect(page.locator('#rev_title')).toHaveCount(0);
			expect(((await kept())['salaryHistory'] as Json[]).at(-1)).toMatchObject({ from: first, decrease: true });
		});
	});

	test('a person’s days: a birth long ago in a few clicks, no leaving before joining, no day from outside the calendar', async ({
		page,
		behind,
	}) => {
		const joinedOn = `${lastMonth}-10`;
		const person = await employed(api, 'Rina Ghosh', joinedOn);
		const kept = async () =>
			listOf(await api.ok<Json[]>('GET', '/admin/payroll/employees')).find((row) => row['id'] === person) as Json;
		await page.goto(`${ADMIN}/payroll/employees`);
		await page.locator('tbody tr', { hasText: 'Rina Ghosh' }).getByTitle('Edit', { exact: true }).click();

		// The year, the month, the day. This year is no year of birth for somebody who works here.
		const born = page.locator('#emp_dob');
		await openCalendar(page, born);
		await expect(
			calendar(page).locator('select[title="Select year"] option', { hasText: today.slice(0, 4) }),
		).toHaveCount(0);
		await turnTo(page, '1968-07-14');
		await (await dayCell(page, '1968-07-14')).locator('.custom-day').click();
		await expect(born).toHaveValue(dayInWords('1968-07-14'));

		// The day before joining is grey and says why; a leaving agreed for next week is picked.
		const left = page.locator('#emp_left');
		const eve = `${lastMonth}-09`;
		await openCalendar(page, left);
		await turnTo(page, eve);
		const shut = await dayCell(page, eve);
		await expect(shut).toHaveClass(/disabled/);
		await expect(shut).toHaveAttribute('aria-label', /before/i);
		await shut.click({ force: true });
		await expect(left).toHaveValue('');
		await page.keyboard.press('Escape');
		await pickDay(page, left, indianDay(7));
		await readsRight(page);

		// Neither the keyboard nor a changed page puts another day in what is saved.
		await left.pressSequentially('01012020');
		await tamper(page, '#emp_left', eve);
		await tamper(page, '#emp_dob', today);
		await page.locator('#emp_save').click();
		await expect(page.locator('#emp_save')).toHaveCount(0);
		const saved = await kept();
		expect(saved).toMatchObject({ joinedOn, leftOn: indianDay(7), dateOfBirth: '1968-07-14' });

		// A script that skips the page is refused by the same rules, and changes nothing.
		const { masked: _shown, payByRevision: _said, ...record } = saved;
		for (const [day, value] of [
			['leftOn', eve],
			['dateOfBirth', today],
		] as const) {
			const sent = await api.try('PUT', `/admin/payroll/employees/${person}`, { ...record, [day]: value });
			expect([sent.status, sent.body]).toMatchObject([
				400,
				{ error: { issues: [{ path: [day], params: { sent: value } }] } },
			]);
		}
		expect(await kept()).toEqual(saved);
		expect(behind).toEqual({ errors: [], refused: [] });
	});

	test('an advance in cash above the day’s limit is answered, and the CA’s report lists it', async ({
		page,
		behind,
	}) => {
		await employed(api, 'Ratan Pal', `${today.slice(0, 7)}-01`);
		const { id: locationId } = await warehouse(api);
		await api.ok('POST', '/admin/accounts/vouchers', {
			kind: 'receipt',
			date: today,
			narration: 'Capital brought in as cash',
			idempotencyKey: `e2e-screens-cash-${run}`,
			lines: [
				{ ledgerId: 'led_cash', locationId, debitPaise: 4_000_000, creditPaise: 0, narration: '' },
				{ ledgerId: 'led_capital', locationId, debitPaise: 0, creditPaise: 4_000_000, narration: '' },
			],
		});

		await page.goto(`${ADMIN}/payroll/advances`);
		await expect(page.getByText('No advances given yet.')).toBeVisible();
		await readsRight(page);
		const give = page.getByRole('button', { name: 'Give an advance' });
		await give.click();
		await choose(page, page.locator('#adv_emp'), /Ratan Pal/);
		await page.locator('#adv_amount').fill('15000');
		await choose(page, page.locator('#adv_from'), /^\s*Cash\s*$/);
		await page.locator('#adv_month').fill('5000');
		await readsRight(page);
		await page.locator('.modal-content').getByRole('button', { name: 'Give an advance' }).click();
		// ₹15,000 in one day to one person: the law counts it only as an exception, so staff say what it is.
		await expect(page.locator('#cash_over_limit_title')).toBeVisible();
		await readsRight(page);
		await choose(page, page.locator('#cash_over_limit_pick'), 'Paid anyway, not deductible');
		await page.locator('#cash_over_limit_confirm').click();
		await expect(page.locator('tbody tr', { hasText: 'Ratan Pal' })).toContainText('₹15,000');

		await page.goto(`${ADMIN}/accounts/reports/cash-paid-over-limit`);
		// It opens on the last year ended, the one the CA audits.
		await choose(page, page.locator('#cash_paid_year'), booksYear(today));
		const row = page.locator('tbody tr', { hasText: 'Ratan Pal' });
		await expect(row).toContainText('₹15,000');
		await expect(row).toContainText('Paid anyway, not deductible');
		await expect(page.locator('#cash_paid_totals')).toContainText('₹15,000');
		await readsRight(page);
		// The advance was refused once, to ask what it is: the question is all that is said.
		expect(behind).toEqual({
			errors: [],
			refused: [expect.stringMatching(/^4\d\d POST \/admin\/payroll\/advances\//)],
		});
	});

	test('a transfer that arrives a piece short: the carrier pays part of the claim, and that is undone', async ({
		page,
		behind,
	}) => {
		const { variantId } = await bought(api, 'prd_1021', 3, 'AABCS');
		const from = await warehouse(api);
		const to = await api.ok('POST', '/admin/locations', {
			name: 'Gariahat e2e',
			shortCode: 'GHE2E',
			warehouse: true,
			store: true,
			shipsOnline: false,
			address: '1 Gariahat Road',
			city: 'Kolkata',
			pin: '700019',
			stateCode: '19',
			gstRegistrationId: from['gstRegistrationId'],
		});
		type Transfer = Json & { version: number; lines: { lineId: string; quantity: number }[] };
		const asked = await api.ok<Transfer>('POST', '/admin/transfers/send', {
			fromLocationId: from.id,
			toLocationId: to.id,
			lines: [{ variantId, quantity: 2 }],
		});
		const gone = await api.ok<Transfer>('POST', `/admin/transfers/${asked.id}/pack`, {
			lines: asked.lines.map((line) => ({ lineId: line.lineId, packed: line.quantity })),
			vehicle: 'WB 26 C 4411',
			boxes: 1,
			sealNumber: 'SEAL-1',
			version: asked.version,
			dispatch: true,
		});
		await api.ok('POST', `/admin/transfers/${asked.id}/receive`, {
			lines: gone.lines.map((line) => ({ lineId: line.lineId, arrived: 1, damaged: 0 })),
			short: 'carrier_claim',
			version: gone.version,
		});

		await page.goto(`${ADMIN}/transfers/${asked.id}`);
		const claim = page.locator('#tr_claim');
		await expect(claim).toContainText('Claim on the carrier');
		await expect(claim).toContainText(/Still open\s*₹3,000/);
		await readsRight(page);
		await claim.locator('#tr_claim_paid').click();
		await page.locator('#tr_claim_amount').fill('1000');
		await page.locator('#tr_claim_into').selectOption({ label: 'Gateway bank e2e' });
		await page.locator('#tr_claim_reference').fill('NEFT-CARRIER-1');
		await readsRight(page);
		await page.locator('#tr_claim_confirm').click();
		await expect(claim).toContainText(/Still open\s*₹2,000/);
		await readsRight(page);

		await claim.getByRole('button', { name: 'Undo' }).click();
		await giveReason(page, 'The money was for another transfer');
		await expect(claim).toContainText(/Still open\s*₹3,000/);
		await expect(claim).toContainText('Undone on');
		expect(behind).toEqual({ errors: [], refused: [] });
	});

	test('a damaged piece the supplier will not take back is written off, and that is undone', async ({
		page,
		behind,
	}) => {
		const { entryId } = await bought(api, 'prd_1022', 2, 'AACCS');
		const [back] = await api.ok<Json[]>('GET', `/admin/purchase-returns/for-entry/${entryId}`);

		await page.goto(`${ADMIN}/purchase-returns/${back?.id}`);
		const open = page.locator('#pr_off_open');
		await expect(open).toHaveText(/The supplier will not take them back/);
		await readsRight(page);
		await open.click();
		await page.locator('#pr_off_reason').fill('Outside the time they take returns in');
		await readsRight(page);
		await page.locator('#pr_off_confirm').click();
		await expect(page.locator('#pr_written_off_line')).toContainText(
			'₹3,000: outside the time they take returns in',
		);
		await expect(open).toHaveText(/Undo the write-off/);
		await readsRight(page);

		await open.click();
		await page.locator('#pr_off_reason').fill('They will take it after all');
		await page.locator('#pr_off_confirm').click();
		await expect(open).toHaveText(/The supplier will not take them back/);
		expect(behind).toEqual({ errors: [], refused: [] });
	});

	/** An order whose one parcel the courier brought back, so its credit note stands as a draft; its order's id. */
	const broughtBack = async (productId: string): Promise<string> => {
		await giveHsnAndCost([productId], `screens_${run}`);
		const orderId = await placeOrder(api, {
			buyer: { kind: 'person', customerId: 'cus_seed_058' },
			savedAddressId: 'addr_seed_058',
			productId,
		});
		await moveOrder(api, orderId, 'processing');
		await packFromNotes(api, orderId);
		await moveOrder(api, orderId, 'shipped', {
			shipped: { courierName: 'DTDC', trackingNumber: 'D47512400', shippedOn: today },
		});
		const { shipments } = await api.ok<{ shipments: { id: string }[] }>('GET', `/admin/orders/${orderId}`);
		await api.ok('POST', `/admin/orders/${orderId}/parcels/${shipments[0]?.id}/undelivered`, {});
		return orderId;
	};
	const openNote = (page: Page) =>
		page.locator('.card', { hasText: 'Returns and credit notes' }).locator('a[href*="credit-notes"]').click();
	const numbered = (page: Page, number: RegExp) => page.locator('h5').filter({ hasText: number }).first();

	test('a credit note’s own page: the draft of a parcel that came back is issued', async ({ page, behind }) => {
		const orderId = await broughtBack('prd_1023');
		await page.goto(`${ADMIN}/order/details/${orderId}`);
		await openNote(page);

		await expect(page.locator('#cn_issue')).toBeVisible();
		// Its invoice is this year's, so it lowers GST and is not a commercial one.
		await expect(page.locator('#cn_commercial')).toHaveCount(0);
		await readsRight(page);
		await page.locator('#cn_issue').click();
		await expect(page.locator('#cn_issue')).toHaveCount(0);
		await expect(page.locator('#cn_print')).toBeVisible();
		await expect(numbered(page, /CN\/\d{2}-\d{2}\/\d+/)).toBeVisible();
		await readsRight(page);
		expect(behind).toEqual({ errors: [], refused: [] });
	});

	test('after the last day to lower GST the note is a commercial one, and says so before and after (date rules, QG)', async ({
		page,
		behind,
	}) => {
		const orderId = await broughtBack('prd_1027');
		// The same order as if its invoice were of an earlier year: the last day for that year's credit notes is over.
		const earlier = `${Number(today.slice(0, 4)) - 2}-06-10`;
		await withDatabase((db) =>
			db.collection('taxInvoices').updateOne({ orderId, status: 'issued' }, { $set: { date: earlier } }),
		);
		await page.goto(`${ADMIN}/order/details/${orderId}`);
		await expect(page.getByText('one made now is a commercial credit note')).toBeVisible();
		await openNote(page);

		await expect(page.locator('#cn_commercial')).toContainText('GST is not reduced');
		await expect(page.locator('#cn_issue')).toHaveText('Issue commercial credit note');
		await readsRight(page);
		await page.locator('#cn_issue').click();
		await expect(page.locator('#cn_issue')).toHaveCount(0);
		await expect(page.locator('#cn_commercial')).toContainText('it is in no GST return');
		await expect(numbered(page, /CC\/\d{2}-\d{2}\/\d+/)).toBeVisible();
		await readsRight(page);

		await page.goto(`${ADMIN}/order/details/${orderId}`);
		await expect(page.locator('app-order-documents').getByText('Commercial credit note').first()).toBeVisible();
		await page.goto(`${ADMIN}/accounts/vouchers/creditNotes`);
		await expect(page.getByText('Commercial: GST not reduced').first()).toBeVisible();
		await readsRight(page);
		expect(behind).toEqual({ errors: [], refused: [] });
	});

	test('a GST return is prepared, approved and marked filed, and its filing is taken back', async ({
		page,
		behind,
	}) => {
		await page.goto(`${ADMIN}/accounts/gst/returns`);
		const row = page.locator('tbody tr', { hasText: 'GSTR-1' }).filter({
			has: page.getByTitle('Prepare from the books'),
		});
		await expect(row.first()).toBeVisible();
		await readsRight(page);
		await row.first().getByTitle('Prepare from the books').click();
		await expect(page).toHaveURL(/\/accounts\/gst\/returns\/.+/);
		await readsRight(page);
		await page.locator('#gst_checked').click();
		await page.locator('#gst_approve').click();
		await page.locator('#gst_open_file').click();
		await page.locator('#gst_arn').fill('AA191126123456Z');
		await readsRight(page);
		await page.locator('#gst_file_confirm').click();
		await expect(page.getByText(/^\s*Filed with ARN AA191126123456Z on /)).toBeVisible();
		await readsRight(page);

		await page.locator('#gst_filing_take_back').click();
		await giveReason(page, 'The number was of another month');
		await expect(page.locator('#gst_filing_take_back')).toHaveCount(0);
		await expect(page.locator('#gst_open_file')).toBeVisible();
		expect(behind).toEqual({ errors: [], refused: [] });
	});

	test('a supplier’s credit note tied to no bill of ours: the GSTR-2B page asks which bill it is on', async ({
		page,
		behind,
	}) => {
		const { billNumber, gstin } = await bought(api, 'prd_1025', 1, 'AADCS', `${lastMonth}-20`);
		const own = listOf(await api.ok<Json[] | { items: Json[] }>('GET', '/admin/company/registrations'))[0];
		const [year, month] = lastMonth.split('-');
		const file = {
			data: {
				gstin: own?.['gstin'],
				rtnprd: `${month}${year}`,
				gendt: today.split('-').reverse().join('-'),
				docdata: {
					cdnr: [
						{
							ctin: gstin,
							trdnm: 'Santipur Looms',
							nt: [{ ntnum: 'CN-9', typ: 'C', dt: `25-${month}-${year}`, txval: 1000, igst: 50 }],
						},
					],
				},
			},
		};

		await page.goto(`${ADMIN}/accounts/gst/2b`);
		await pickMonth(page, page.locator('#gstr2b_month'), lastMonth);
		await page.locator('#gstr2b_file').setInputFiles({
			name: 'gstr2b.json',
			mimeType: 'application/json',
			buffer: Buffer.from(JSON.stringify(file)),
		});
		const note = page.locator('tbody tr', { hasText: 'CN-9' });
		await expect(note).toContainText('Say which bill this note is on.');
		await readsRight(page);
		const which = note.getByLabel('Which bill is this note on?');
		await which.selectOption({ label: await which.locator('option', { hasText: billNumber }).innerText() });
		await expect(note).not.toContainText('Say which bill this note is on.');
		await expect(which.locator('option:checked')).toContainText(billNumber);
		await readsRight(page);
		expect(behind).toEqual({ errors: [], refused: [] });
	});

	test('a cash shortage a staff member owes: its entry says why it is not reversed or edited by itself', async ({
		page,
		behind,
	}) => {
		const { id: locationId } = await warehouse(api);
		const boxId = await dayTill(api, locationId, `Till ${run}`);
		const bank = await api.ok<Json & { ledgerId: string }>('POST', '/admin/accounts/banks', {
			kind: 'current',
			ifsc: 'HDFC0001234',
			bankName: 'HDFC Bank',
			holder: 'K.R. Marketing',
			number: `5020${Date.now()}`.slice(0, 14),
			shortName: `Till bank ${run}`,
			locationIds: [locationId],
		});
		const { userId } = await api.ok<{ userId: string }>('GET', '/admin/cash/choices');
		await employed(api, `Cashier ${run}`, `${lastMonth}-01`, userId);

		// ₹2,000 comes from the bank and three ₹500 notes are counted at the close: ₹500 is short.
		const sheet = async (path: string, data: unknown) =>
			(await api.ok<{ sheet: Json & { id: string } }>('POST', `/admin/cash/sheets${path}`, data)).sheet;
		const { id } = await sheet('', { boxId, count: counted(0) });
		await sheet(`/${id}/moves`, { kind: 'bank_withdrawal', amountPaise: 200_000, toId: bank.ledgerId });
		await api.ok('POST', `/admin/cash/sheets/${id}/count`, counted(3));
		await api.ok('POST', `/admin/cash/sheets/${id}/count`, counted(3));
		const closed = await sheet(`/${id}/submit-difference`, { confirm: true });
		const settled = await sheet(`/${id}/settle`, {
			how: 'recover_from_staff',
			staffUserId: userId,
			repayBy: 'cash',
			note: 'Counted twice',
			version: closed['version'],
		});
		const { voucherId } = settled['settlement'] as { voucherId: string };
		const why = `Cashier ${run} owes this ₹500 as a staff advance, so the entry can't be reversed or edited by itself.`;

		await page.goto(`${ADMIN}/accounts/vouchers/${voucherId}`);
		await readsRight(page);
		await page.locator('#voucher_reverse_open').click();
		await page.locator('#voucher_reverse_reason').fill('Entered by mistake');
		await page.locator('#voucher_reverse_confirm').click();
		await expect(page.locator('body')).toContainText(why);
		await readsRight(page);

		await page.goto(`${ADMIN}/accounts/vouchers/${voucherId}`);
		await page.locator('#voucher_edit').click();
		await page.locator('#voucher_edit_reason').fill('A clearer note');
		await page.locator('#voucher_narration').fill('Till short, owed by the cashier');
		await page.locator('#voucher_save_version').click();
		await expect(page.locator('body')).toContainText(why);
		await readsRight(page);
		expect(behind).toEqual({
			errors: [],
			refused: [
				`400 POST /admin/accounts/vouchers/${voucherId}/reverse`,
				`400 PUT /admin/accounts/vouchers/${voucherId}`,
			],
		});
	});

	test('cash of a day whose sheet is closed: what doesn’t fit asks for a reason, and the sheet says what explained it', async ({
		page,
		behind,
	}) => {
		const { id: locationId } = await warehouse(api);
		const [till, bankName] = [`Late till ${run}`, `Late bank ${run}`];
		const boxId = await dayTill(api, locationId, till);
		const { ledgerId: bankId } = await api.ok<Json & { ledgerId: string }>('POST', '/admin/accounts/banks', {
			kind: 'current',
			ifsc: 'HDFC0001234',
			bankName: 'HDFC Bank',
			holder: 'K.R. Marketing',
			number: `5021${Date.now()}`.slice(0, 14),
			shortName: bankName,
			locationIds: [locationId],
		});
		const { boxes } = await api.ok<{ boxes: Json[] }>('GET', '/admin/cash/settings');
		const tillId = boxes.find((box) => box['id'] === boxId)?.['ledgerId'];

		// Yesterday ₹2,000 lay in the till, and three ₹500 notes were counted at its close: ₹500 is short.
		const yesterday = indianDay(-1);
		await api.ok('POST', '/admin/accounts/vouchers', {
			kind: 'contra',
			date: yesterday,
			narration: 'Taken out for the till',
			idempotencyKey: `e2e-late-till-${run}`,
			lines: [
				{ ledgerId: tillId, locationId, debitPaise: 200_000, creditPaise: 0, narration: '' },
				{ ledgerId: bankId, locationId, debitPaise: 0, creditPaise: 200_000, narration: '' },
			],
		});
		const { sheet } = await api.ok<{ sheet: { id: string } }>('POST', '/admin/cash/sheets', {
			boxId,
			count: counted(4),
		});
		await api.ok('POST', `/admin/cash/sheets/${sheet.id}/count`, counted(3));
		await api.ok('POST', `/admin/cash/sheets/${sheet.id}/count`, counted(3));
		await api.ok('POST', `/admin/cash/sheets/${sheet.id}/submit-difference`, { confirm: true });
		// The API opens a sheet for today only: this one is moved to the day it stands for.
		await withDatabase((db) =>
			db.collection('cashSheets').updateOne(
				{ _id: sheet.id as never },
				{
					$set: {
						date: yesterday,
						openedAt: `${yesterday}T05:00:00.000Z`,
						closedAt: `${yesterday}T15:00:00.000Z`,
					},
				},
			),
		);

		const pick = async (field: Locator, name: string) => {
			const option = field.locator('option', { hasText: name });
			await expect(option).toHaveCount(1);
			await field.selectOption(String(await option.getAttribute('value')));
		};
		const moved = async (from: string, to: string, amount: string, why: string) => {
			await page.goto(`${ADMIN}/accounts/vouchers/new`);
			await page.locator('#voucher_kind_contra').click();
			await pick(page.locator('#contra_from'), from);
			await pick(page.locator('#contra_to'), to);
			await pickDay(page, page.locator('#voucher_date'), yesterday);
			await page.locator('#contra_amount').fill(amount);
			await page.locator('#contra_narration').fill(why);
			await page.locator('#voucher_post').click();
		};
		const day = dayInWords(yesterday).replace(/^\w+, /, '');
		const sent = page.waitForRequest(
			(request) => request.method() === 'POST' && request.url().endsWith('/admin/accounts/vouchers'),
		);

		// ₹1,200 paid into the bank that day was forgotten: more than was short, so it is asked about.
		await moved(till, bankName, '1200', 'Paid into the bank by the owner');
		const asked = page.locator('.modal-content');
		await expect(asked).toContainText(
			`The cash sheet of ${day} closed ₹500 short. With this payment of ₹1,200 it would be ₹700 over.`,
		);
		await readsRight(page);
		// Without a reason nothing is entered, by the page or by a script that sends the same.
		await asked.getByRole('button', { name: 'Cancel' }).click();
		await expect(page.locator('body')).toContainText(
			`Not entered. The cash sheet of ${day} is closed, and this payment doesn't fit it.`,
		);
		const scripted = await api.try('POST', '/admin/accounts/vouchers', (await sent).postDataJSON());
		expect([scripted.status, JSON.stringify(scripted.body)]).toEqual([
			409,
			expect.stringContaining('cash_sheet_shut'),
		]);
		await page.locator('#voucher_post').click();
		await giveReason(page, 'The bank’s slip was in the drawer');
		await expect(page).toHaveURL(/\/accounts\/vouchers\/(?!new)[^/]+$/);

		await page.goto(`${ADMIN}/cash/sheets/${sheet.id}`);
		await expect(page.locator('#cash_left')).toContainText('Over ₹700');
		await expect(page.locator('#cash_difference_value')).toContainText('Short ₹500');
		await expect(page.locator('#cash_explained')).toContainText('Paid into the bank by the owner');
		await expect(page.locator('#cash_explained')).toContainText('The bank’s slip was in the drawer');
		await expect(page.locator('#cash_sheet_rows')).toContainText('after the sheet was closed');
		await readsRight(page);

		// The ₹700 that had come from the bank is found too: it fits, so nothing is asked, and nothing is left.
		await moved(bankName, till, '700', 'Change brought from the bank');
		await expect(page).toHaveURL(/\/accounts\/vouchers\/(?!new)[^/]+$/);
		await page.goto(`${ADMIN}/cash/sheets/${sheet.id}`);
		await expect(page.locator('#cash_left')).toContainText('Nothing');
		await expect(page.locator('#cash_explained')).toContainText('Change brought from the bank');
		await readsRight(page);
		expect(behind).toEqual({
			errors: [],
			refused: ['409 POST /admin/accounts/vouchers', '409 POST /admin/accounts/vouchers'],
		});
	});

	test('a counter bill keeps its buyer’s phone: refused when it can’t be read, found by it, returned from its page', async ({
		page,
		behind,
	}) => {
		const productId = 'prd_1018';
		await giveHsnAndCost([productId], `counter-${run}`);
		const { id: locationId } = await warehouse(api);
		const boxId = await dayTill(api, locationId, `Counter ${run}`);
		await api.ok('POST', '/admin/cash/sheets', { boxId, count: counted(0) });
		await employed(api, `Sohini ${run}`, `${lastMonth}-01`);
		const sku = await withDatabase(async (db) =>
			String((await db.collection('productVariants').findOne({ productId }))?.['sku']),
		);
		// A number of this run's own, as a person says it: 98312 34567.
		const digits = `98${String(Date.now()).slice(-8)}`;
		const phone = `${digits.slice(0, 5)} ${digits.slice(5)}`;

		await page.goto(`${ADMIN}/order/create`);
		await page.locator('label', { has: page.locator('#counter_on') }).click();
		await page.locator('#order_add_customer').click();
		const popup = page.locator('.modal-content');
		// The pop-up's words come with its bindings: typed any earlier, a name would be emptied by them.
		await expect(popup.locator('#counter_customer_title')).toHaveText('Add Customer');
		await popup.locator('#counter_customer_name').fill('Shreya Ghosh');
		await popup.locator('#counter_customer_phone').fill(phone.slice(0, -1));
		await popup.getByRole('button', { name: 'Submit' }).click();
		await expect(popup).toContainText(
			`“${phone.slice(0, -1)}” can’t be read as a phone number. Type ten digits for an Indian mobile`,
		);
		await popup.locator('#counter_customer_phone').fill(phone);
		await popup.getByRole('button', { name: 'Submit' }).click();
		await expect(popup).toHaveCount(0);
		await choose(page, page.locator('#counter_sold_by'), `Sohini ${run}`);
		await page.locator('#order_search').fill(sku);
		await page.locator('#order_search').press('Enter');
		await page.locator('#counter_take_payment').click();
		await popup.getByRole('button', { name: /^Take ₹/ }).click();
		await expect(popup).toHaveCount(0);

		await page.goto(`${ADMIN}/order`);
		await page.locator('#role-search').fill(phone);
		const row = page.locator('tbody tr');
		// One row, and this buyer's: a list still loading has one row too, and the whole list may answer before the search.
		await expect(row).toHaveText([/Counter.*Shreya Ghosh|Shreya Ghosh.*Counter/s]);
		await readsRight(page);
		await row.getByTitle('View').click();
		await expect(page.locator('body')).toContainText(`+91 ${phone}`);
		await readsRight(page);
		await page.locator('#ret_start_open').click();
		await expect(popup).toBeVisible();
		await readsRight(page);
		expect(behind).toEqual({ errors: [], refused: [] });
	});

	test('a sale written in a paper book is entered from its missing leaf, at the leaf’s own day and price', async ({
		page,
		behind,
	}) => {
		const productId = 'prd_1018';
		await giveHsnAndCost([productId], `paper-${run}`);
		const sku = await withDatabase(async (db) =>
			String((await db.collection('productVariants').findOne({ productId }))?.['sku']),
		);
		const { shop, book, prefix, salesman, closes } = await paperShop(api, 'H');
		expect(
			(await api.try('POST', `/admin/paper-books/${book.id}/leaves/2/cancel`, { reason: 'Torn out' })).status,
		).toBe(204);
		const day = indianDay(-1);
		const shortDay = dayInWords(day).split(', ')[1] as string;

		await page.goto(`${ADMIN}/setting/document-numbering/paper-book/${book.id}`);
		await page.locator('#pbl_tab_missing').click();
		await page.getByRole('link', { name: 'Enter this leaf' }).click();
		await expect(page.locator('#cp_leaf')).toHaveValue('1');
		await expect(page.locator('#cp_card')).toContainText(`Invoice ${prefix}0001`);
		await pickDay(page, page.locator('#cp_day'), day);
		await choose(page, page.locator('#counter_sold_by'), salesman);
		await page.locator('#order_search').fill(sku);
		await page.locator('#order_search').press('Enter');
		const take = page.locator('#counter_take_payment');
		const price = page.locator('[id^="cp_price_"]');
		await expect(price).toHaveValue('');
		await expect(take).toBeDisabled();
		await price.fill('5250');
		await expect(take).toHaveText(/Enter how it was paid · ₹5,250/);
		await expect(take).toBeEnabled();
		await readsRight(page);
		await take.click();
		const popup = page.locator('.modal-content');
		await expect(popup).toContainText(`How leaf ${prefix}0001 was paid`);
		await expect(popup).toContainText(`Counts on ${shortDay}, not today`);
		await expect(popup).toContainText('No new number is given and nothing is printed.');
		await readsRight(page);
		await popup.getByRole('button', { name: `Enter leaf ${prefix}0001` }).click();
		await expect(popup).toHaveCount(0);
		await expect(page.locator('#cp_leaf')).toHaveValue('');

		await page.goto(`${ADMIN}/setting/document-numbering/paper-book/${book.id}`);
		const used = page.locator('table tbody tr', { hasText: `${prefix}0001` });
		await expect(used).toContainText(shortDay);
		await expect(used).toContainText('₹5,250');
		// The leaf is used: a script that enters it again is refused, before anything is sold.
		const again = await api.try('POST', '/admin/counter/quote', {
			locationId: shop.id,
			lines: [],
			paper: { bookId: book.id, leaf: '1', day },
		});
		expect(again.status).toBe(409);
		expect(JSON.stringify(again.body)).toContain('leaf_used');
		await closes();
		expect(behind).toEqual({ errors: [], refused: [] });
	});

	test('an item discontinued since its leaf was written is entered by its SKU, and a count takes it', async ({
		page,
		behind,
	}) => {
		const item = await copyProduct('gone', 0);
		await giveHsnAndCost([item.id], `gone-${run}`);
		await api.ok('POST', `/admin/catalog/products/${item.id}/discontinue`, {});
		const { name, book, prefix, salesman, closes } = await paperShop(api, 'W');

		await page.goto(`${ADMIN}/order/create?paperBook=${book.id}&leaf=1`);
		await expect(page.locator('#cp_leaf')).toHaveValue('1');
		await choose(page, page.locator('#counter_sold_by'), salesman);
		// The cards show what is on sale only: the SKU is typed or scanned. Nothing is said of it before the leaf's day.
		await page.locator('#order_search').fill(item.sku);
		await page.locator('#order_search').press('Enter');
		const price = page.locator('[id^="cp_price_"]');
		await price.fill('5250');
		await page.waitForLoadState('networkidle');
		await expect(page.locator('body')).not.toContainText('No longer on sale');
		const take = page.locator('#counter_take_payment');
		await expect(take).toBeDisabled();
		await pickDay(page, page.locator('#cp_day'), indianDay(-1));
		await expect(take).toHaveText(/Enter how it was paid · ₹5,250/);
		await expect(take).toBeEnabled();
		await expect(page.locator('body')).not.toContainText('No longer on sale');
		await readsRight(page);
		await take.click();
		const popup = page.locator('.modal-content');
		await popup.getByRole('button', { name: `Enter leaf ${prefix}0001` }).click();
		await expect(popup).toHaveCount(0);
		await expect(page.locator('#cp_leaf')).toHaveValue('');

		// Its pieces may still be on the shelf, so a count takes it, named as what it is.
		await page.goto(`${ADMIN}/stock-counts`);
		await page.getByRole('button', { name: 'Start a stock count' }).click();
		// The pop-up's own bindings come just after it opens: a choice made any earlier is undone by them.
		const items = popup.locator('app-line-search input');
		await expect(async () => {
			await popup.locator('#count_kind').selectOption('skus');
			await expect(items).toBeVisible({ timeout: 500 });
		}).toPass();
		await items.fill(item.sku);
		const found = popup.locator('app-line-search [role="option"]');
		await expect(found).toHaveCount(1);
		await expect(found).toContainText(/Discontinued\s*$/);
		await found.click();
		await expect(popup.locator('li.border-bottom')).toHaveText([new RegExp(`${item.sku} · `)]);
		await popup.locator('#count_where').selectOption({ label: name });
		await readsRight(page);
		await popup.locator('#count_start').click();
		await page.waitForURL(/\/stock-counts\/[^/]+$/);
		await expect(page.locator('body')).toContainText(item.sku);
		await readsRight(page);
		const count = page.url().split('/').pop() as string;
		await api.ok('POST', `/admin/stock-counts/${count}/entries`, {
			lines: [{ variantId: item.variantId, counted: 0 }],
		});
		await api.ok('POST', `/admin/stock-counts/${count}/finish`, {});
		await api.ok('POST', `/admin/stock-counts/${count}/post`, {});
		await closes();
		expect(behind).toEqual({ errors: [], refused: [] });
	});

	test('a payout file is imported, and the payout is undone', async ({ page, behind }) => {
		const orderId = await placeOrder(api, {
			buyer: { kind: 'person', customerId: 'cus_seed_052' },
			savedAddressId: 'addr_seed_052',
			productId: 'prd_1024',
		});
		const { order } = await api.ok<{ order: { orderNumber: string } }>('GET', `/admin/orders/${orderId}`);
		const utr = `UTR${run.toUpperCase()}`;

		await page.goto(`${ADMIN}/accounts/settlements`);
		await readsRight(page);
		await page.getByRole('button', { name: 'Import payout file' }).click();
		const popup = page.locator('.modal-content');
		await popup.locator('#stl_which').selectOption({ label: 'Another provider: type its name' });
		await popup.locator('#stl_provider').fill('Payout test');
		await popup.locator('#stl_bank').selectOption({ label: 'Gateway bank e2e' });
		await popup.locator('#stl_file').setInputFiles({
			name: 'payout.csv',
			mimeType: 'text/csv',
			buffer: Buffer.from(
				`Settlement ID,Settlement date,Order no,Amount,Fee,GST\n${utr},${today},${order.orderNumber},1000,20,3.60\n`,
			),
		});
		await expect(popup).toContainText('Rows read: 1');
		await readsRight(page);
		await popup.locator('#stl_check').click();
		await expect(popup).toContainText(`UTR ${utr}`);
		await expect(popup).toContainText('₹976.40');
		await readsRight(page);
		await popup.locator('#stl_save').click();
		await expect(popup).toHaveCount(0);

		const row = page.locator('tbody tr', { hasText: utr });
		await expect(row).toContainText('976.40');
		await row.getByTitle('View').click();
		await expect(popup.locator('#stl_view_title')).toContainText(utr);
		await readsRight(page);
		await popup.locator('#stl_view_undo').click();
		await page.locator('#reason_popup_text').fill('Imported from the wrong file');
		await page.locator('#reason_popup_confirm').click();
		await expect(popup).toHaveCount(0);
		await expect(row).toContainText('Undone');
		await row.getByTitle('View').click();
		await expect(popup.locator('#stl_view_undone')).toContainText('Imported from the wrong file');
		await expect(popup.locator('#stl_view_undo')).toHaveCount(0);
		await readsRight(page);
		expect(behind).toEqual({ errors: [], refused: [] });
	});

	test('a cheque that bounces after the invoice is owed again on it, and Post them puts an older one right', async ({
		page,
		behind,
	}) => {
		await giveHsnAndCost(['prd_1023'], `bounce_${run}`);
		const orderId = await placeOrder(
			api,
			{
				buyer: { kind: 'person', customerId: 'cus_seed_058' },
				savedAddressId: 'addr_seed_058',
				productId: 'prd_1023',
			},
			paidByCheque,
		);
		await moveOrder(api, orderId, 'processing');
		await packFromNotes(api, orderId);
		const { payments } = await api.ok<{ payments: { id: string; amountINR: number }[] }>(
			'GET',
			`/admin/orders/${orderId}`,
		);
		const cheque = payments[0] as { id: string; amountINR: number };
		// "Post them" posts whatever waits, so what the specs before this one left goes in first.
		await api.ok('POST', '/admin/accounts/catch-up');
		const [advances = 0, customers = 0] = await standsOn(api, 'customer_advances', 'debtors_control');

		await page.goto(`${ADMIN}/order/details/${orderId}`);
		// The page draws the payment twice, for a phone and for a desktop: the one showing is pressed.
		await page.getByRole('button', { name: 'Cheque bounced' }).click();
		await page.locator('#bounced_reason').fill('Not enough money in the account');
		await page.locator('#bounced_confirm').click();
		await expect(page.locator('.modal-content')).toHaveCount(0);
		await expect(page.locator('body')).toContainText('Cheque bounced on');
		await readsRight(page);
		// The invoice took the money, so its whole amount is owed on Customers again, and Customer advances is as it was.
		expect(await standsOn(api, 'customer_advances', 'debtors_control')).toEqual([
			advances,
			customers + cheque.amountINR,
		]);

		// A cheque that bounced before this was put right has only its receipt turned round, and its debt on advances.
		await withDatabase(async (db) => {
			const owed = await db.collection('journalVouchers').findOneAndDelete({
				idempotencyKey: `receipt:${cheque.id}:owed:1`,
			});
			await db.collection('journalLines').deleteMany({ voucherId: String(owed?._id) });
		});
		expect(await standsOn(api, 'customer_advances', 'debtors_control')).toEqual([
			advances + cheque.amountINR,
			customers,
		]);
		await page.goto(`${ADMIN}/accounts/periods`);
		await expect(page.locator('app-catch-up-card')).toContainText(
			'Payments taken back, still on Customer advances 1',
		);
		await readsRight(page);
		await page.locator('#cu_post').click();
		await expect(page.locator('app-catch-up-card')).toContainText('Nothing is waiting');
		await readsRight(page);
		expect(await standsOn(api, 'customer_advances', 'debtors_control')).toEqual([
			advances,
			customers + cheque.amountINR,
		]);
		expect(behind).toEqual({ errors: [], refused: [] });
	});

	test('an advance given by mistake is undone on its own page, and payroll takes nothing back', async ({
		page,
		behind,
	}) => {
		const name = `Bela Kundu ${run}`;
		const employeeId = await employed(api, name, `${today.slice(0, 7)}-01`);
		await page.goto(`${ADMIN}/payroll/advances`);
		await page.getByRole('button', { name: 'Give an advance' }).click();
		await choose(page, page.locator('#adv_emp'), name);
		await page.locator('#adv_amount').fill('6000');
		await choose(page, page.locator('#adv_from'), /Gateway bank e2e/);
		await page.locator('#adv_month').fill('2000');
		const [bank = 0, owed = 0] = await standsOn(api, 'Gateway bank e2e', 'staff_advance');
		await page.locator('.modal-content').getByRole('button', { name: 'Give an advance' }).click();
		await expect(page.locator('tbody tr', { hasText: name })).toContainText('₹6,000');
		expect(await standsOn(api, 'Gateway bank e2e', 'staff_advance')).toEqual([bank - 6_000, owed + 6_000]);

		// Its entry has no Reverse of its own: it says where the advance is undone, and opens the page.
		await page.getByRole('link', { name }).click();
		await page.getByRole('link', { name: /^\s*₹6,000(\.00)? given / }).click();
		await expect(page.locator('body')).toContainText("Open the person there and use 'Undo' beside the advance.");
		await expect(page.locator('#voucher_reverse_open')).toHaveCount(0);
		await readsRight(page);

		await page.goto(`${ADMIN}/payroll/advances/${employeeId}`);
		await page.locator('[id^="adv_undo_"]').click();
		await expect(page.locator('.modal-content')).toContainText('Undo the advance of ₹6,000');
		await giveReason(page, 'Given to the wrong person');
		await expect(page.locator('[id^="adv_undone_"]')).toContainText('Given to the wrong person');
		await expect(page.locator('[id^="adv_undo_"]')).toHaveCount(0);
		await readsRight(page);
		expect(await standsOn(api, 'Gateway bank e2e', 'staff_advance')).toEqual([bank, owed]);
		const advance = await api.ok<{ leftPaise: number }>('GET', `/admin/payroll/advances/${employeeId}`);
		expect(advance.leftPaise).toBe(0);
		expect(behind).toEqual({ errors: [], refused: [] });
	});

	test('a bill entered after a stock count: its pieces are counted once, and what the count missed is counted again', async ({
		page,
		behind,
	}) => {
		const LOST = 'Stock lost, damaged and written off';
		const [part, same] = [await copyProduct('late-bill', 0), await copyProduct('same-day', 0)];
		// Two of each bought before, at ₹3,000; the shelf then holds three and four more, their bills not entered yet.
		await bought(api, part.id, 2, 'LBPAA', indianDay(-2));
		await bought(api, same.id, 2, 'LBSAA', indianDay(-2));
		const [stock = 0, lost = 0] = await standsOn(api, 'Stock in hand', LOST);
		const count = await countedShelf(api, { [part.variantId]: 5, [same.variantId]: 6 });
		expect(await standsOn(api, 'Stock in hand', LOST)).toEqual([stock + 21_000, lost - 21_000]);

		// Five came yesterday, before the count: it found three of them over and didn't see two.
		const late = await billToPost(api, part.variantId, 5, 2_800, indianDay(-1), 'LBPAB');
		await page.goto(`${ADMIN}/purchase-entries/${late}/check`);
		await page.locator('#pe_post').click();
		const popup = page.locator('.modal-content');
		await expect(popup).toContainText('2 pieces across 1 SKU');
		await expect(page.locator('#pc_already')).toHaveText('Not again: 3 pieces are in stock since the count');
		await expect(popup.locator('.pc-count')).toContainText(
			`${count.number} of ${dayInWords(today).slice(5)} found 3 over`,
		);
		await expect(page.locator('#pc_gain_back')).toContainText('₹9,000');
		await expect(popup).toContainText(`${part.sku} goes on the list to count again.`);
		await readsRight(page);
		await page.locator('#post_confirm_yes').click();
		await expect(page.locator('.pe-against-count')).toContainText(
			`The stock count of ${dayInWords(today).slice(5)} had found these 3 pieces over.`,
		);
		await readsRight(page);
		expect(await inStock(part.variantId)).toBe(7);
		// The bill's ₹14,000 in, the count's ₹9,000 on three of them out.
		expect(await standsOn(api, 'Stock in hand', LOST)).toEqual([stock + 26_000, lost - 12_000]);

		// Four came on the count's own day: the day can't say which was first, so the person does.
		const own = await billToPost(api, same.variantId, 4, 3_000, today, 'LBSAB');
		await page.goto(`${ADMIN}/purchase-entries/${own}/check`);
		await page.locator('#pe_post').click();
		await expect(popup).toContainText('Were these 4 pieces counted?');
		await page.getByRole('button', { name: 'Yes, counted' }).click();
		await expect(page.locator('#pc_already')).toHaveText('Not again: 4 pieces are in stock since the count');
		await page.locator('#post_confirm_yes').click();
		await expect(page.locator('.pe-against-count')).toBeVisible();
		expect(await inStock(same.variantId)).toBe(6);
		expect(await standsOn(api, 'Stock in hand', LOST)).toEqual([stock + 26_000, lost]);

		// The count names the bills; only the item it missed two of is to be counted again, and then it is.
		await page.goto(`${ADMIN}/stock-counts/${count.id}`);
		await expect(page.locator('.count-came-with')).toHaveCount(2);
		await readsRight(page);
		await page.goto(`${ADMIN}/stock-counts`);
		const again = page.locator('#count_again_list');
		await expect(again).toContainText(part.sku);
		await expect(again).not.toContainText(same.sku);
		await readsRight(page);
		await page.locator('#count_again_start').click();
		await page.locator('#count_start').click();
		await page.waitForURL(/\/stock-counts\/[^/]+$/);
		const next = page.url().split('/').pop() as string;
		const lines = (await api.ok<{ lines: { variantId: string }[] }>('GET', `/admin/stock-counts/${next}`)).lines;
		expect(lines.map((line) => line.variantId)).toContain(part.variantId);
		const shelf = await Promise.all(
			lines.map(async ({ variantId }) => ({ variantId, counted: await inStock(variantId) })),
		);
		await api.ok('POST', `/admin/stock-counts/${next}/entries`, { lines: shelf });
		await api.ok('POST', `/admin/stock-counts/${next}/finish`, {});
		await api.ok('POST', `/admin/stock-counts/${next}/post`, {});
		await page.goto(`${ADMIN}/stock-counts`);
		await page.waitForLoadState('networkidle');
		await expect(again).toHaveCount(0);
		expect(behind).toEqual({ errors: [], refused: [] });
	});
});
