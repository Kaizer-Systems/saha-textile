import { expect, test, type Locator, type Page } from '@playwright/test';

import {
	AdminApi,
	billedAt,
	ensureMoneyLands,
	ensureShopMakesTaxInvoices,
	giveHsn,
	gstinFor,
	indianToday,
	type Json,
} from './business-setup';
import { withDatabase } from './database';
import { dayInWords, indianDay, pickDay, tamper } from './date-box';
import { pastTheScreen } from './phone-width';
import { ADMIN, pickedIn, pickFrom } from './support';
import { atRest } from './table-columns';
import { wordKeysOn } from './word-keys';

/**
 * TDS on what the company pays its suppliers, as a person records it: the box waits for its section, the bill, the bank
 * and TDS payable get the right share each, a bill paid in parts is taxed once, and a payment recorded wrongly is taken
 * back. Every amount is worked by hand in the case. The rates and limits come from the installed rule data; these cases
 * use a contractor company (2% above ₹30,000 in one payment) and shop rent (10% above ₹50,000 in a month).
 *
 * They date the books and set the company's TAN, so they run with the money screens, after the specs that sell.
 */

const run = Date.now().toString(36);
const today = indianToday();
const month = today.slice(0, 7);
const CONTRACTOR = 'contractor_other_payment';
/** The words of each section's row in the list. */
const SECTION_ROWS = { [CONTRACTOR]: 'Contractor, others', rent_building: 'Rent of land' } as const;
let made = 0;
/** The ledger of the spec's own bank account, which pays every supplier here. */
let payingBank = '';

const listOf = (rows: Json[] | { items: Json[] }): Json[] => (Array.isArray(rows) ? rows : rows.items);

/** The books open, the shop's bank the one that pays, and the company with a TAN; whatever is so already stays. */
async function booksReady(api: AdminApi): Promise<void> {
	await ensureShopMakesTaxInvoices(api);
	const company = await api.ok<
		Json & { pan: string; tan: string | null; booksStartOn: string | null; updatedAt: string | null }
	>('GET', '/admin/company');
	if (!company.booksStartOn || !company.tan)
		await api.ok('PUT', '/admin/company', {
			profile: {
				...company,
				...(company.booksStartOn
					? {}
					: {
							kind: 'proprietorship',
							proprietor: { name: 'Dilip Sarkar', pan: company.pan },
							booksStartOn: `${month}-01`,
						}),
				tan: company.tan || 'CALK01234E',
			},
			expectedUpdatedAt: company.updatedAt,
		});
	expect([200, 409]).toContain((await api.try('POST', '/admin/accounts/templates/set-up-books')).status);
	await ensureMoneyLands(api);
}

/**
 * A bank account of the spec's own. The shop then has several, whatever ran before, so each payment asks which one pays
 * and waits until it is picked, as it does for a person.
 */
async function bankReady(api: AdminApi): Promise<void> {
	if (payingBank) return;
	const { ledgerId } = await api.ok<{ ledgerId: string }>('POST', '/admin/accounts/banks', {
		kind: 'current',
		ifsc: 'HDFC0001234',
		bankName: 'HDFC Bank',
		holder: 'K.R. Marketing',
		number: `5020${Date.now()}`.slice(0, 14),
		shortName: `Supplier bank ${run}`,
	});
	payingBank = ledgerId;
}

/** A supplier of its own for the case, so that nothing else was paid to them this year. `holder`: C company, P person. */
async function supplier(api: AdminApi, name: string, holder: 'C' | 'P', over: Json = {}): Promise<string> {
	made += 1;
	const letters = `${'ABCDEFGHJKLMNPQRSTUVWXYZ'[made]}QT${holder}`;
	const gstin = gstinFor('19', `${letters}K`);
	const { id } = await api.ok<{ id: string }>('POST', '/admin/suppliers', {
		legalName: `${name} ${run}`,
		shortName: '',
		kind: holder === 'C' ? 'regular' : 'unregistered',
		gstin: holder === 'C' ? gstin : null,
		pan: gstin.slice(2, 12),
		stateCode: '19',
		address: { line: '3 Southern Avenue', city: 'Kolkata', pin: '700029' },
		contactName: null,
		phone: null,
		email: null,
		paymentTermsDays: 15,
		notes: null,
		...over,
	});
	return id;
}

interface Bill extends Json {
	id: string;
	version: number;
	paidINR: number;
	totalINR: number;
	paymentVouchers: { id: string; number: string }[];
}

/** A posted expense bill of today, 18% GST on the amount given. */
async function bill(api: AdminApi, supplierId: string, taxableINR: number): Promise<Bill> {
	made += 1;
	const form = await api.ok<{ locations: { id: string; gstin: string | null }[]; ledgers: { id: string }[] }>(
		'GET',
		'/admin/expense-bills/form',
	);
	const draft = await api.ok<{ id: string }>('POST', '/admin/expense-bills', {
		supplierId,
		billNumber: `T/${run}/${made}`,
		billDate: today,
		locationId: billedAt(form),
		lines: [{ expenseLedgerId: form.ledgers[0]?.id, what: 'Loom repairs', sac: '', taxableINR, gstRatePct: 18 }],
		note: '',
	});
	return api.ok<Bill>('POST', `/admin/expense-bills/${draft.id}/post`);
}
const billNow = (api: AdminApi, id: string) => api.ok<Bill>('GET', `/admin/expense-bills/${id}`);

/** The case's supplier on the 26Q working: what TDS was worked on, the tax and the challan that paid it. */
async function on26q(api: AdminApi, supplierId: string): Promise<unknown[]> {
	const quarters = await api.ok<{ quarter: string; current: boolean }[]>('GET', '/admin/accounts/tds/quarters');
	const name = String(quarters.find((quarter) => quarter.current)?.quarter);
	const rows = await api.ok<(Json & { challan: { cin: string } | null })[]>(
		'GET',
		`/admin/accounts/tds/26q?quarter=${name}`,
	);
	return rows
		.filter((row) => row['supplierId'] === supplierId)
		.map((row) => [row['baseINR'], row['amountINR'], row.challan?.cin ?? null]);
}

/** Every ledger's balance today, in paise: the whole must come to nothing. */
async function trialBalance(api: AdminApi): Promise<Record<string, number>> {
	const balances = await api.ok<Record<string, number>>('GET', `/admin/accounts/balances?on=${today}`);
	expect(Object.values(balances).reduce((sum, paise) => sum + paise, 0)).toBe(0);
	return balances;
}

/** Picks the bank that pays, in the pop-ups that ask: an expense bill's and a self-invoice's. */
async function pickBank(popup: Locator): Promise<void> {
	const selfInvoice = popup.locator('#si_pay_from');
	const bill = popup.locator('#eb_pay_from, #payment_paid_from');
	await expect(selfInvoice.or(bill)).toBeVisible();
	if (await selfInvoice.isVisible()) await pickFrom(selfInvoice, `Supplier bank ${run}`);
	else await bill.selectOption(payingBank);
}

/** Record payment, opened on a page. */
async function openPopup(page: Page, path: string, button: string): Promise<Locator> {
	await page.goto(`${ADMIN}${path}`);
	await page.locator(button).first().click();
	const popup = page.locator('.modal-content');
	await expect(popup).toBeVisible();
	return popup;
}

/** Record payment of a bill or a self-invoice, opened on its page, with the bank that pays it picked. */
async function openPayment(page: Page, path: string, button: string): Promise<Locator> {
	const popup = await openPopup(page, path, button);
	await pickBank(popup);
	return popup;
}

/** Ticks Deduct TDS, picks the section and waits for what the server works out. */
async function deduct(page: Page, section: keyof typeof SECTION_ROWS, says: RegExp): Promise<void> {
	await page.locator('#tds_on').check();
	await pickFrom(page.locator('#tds_section'), SECTION_ROWS[section]);
	await expect(page.locator('#tds_quote')).toHaveText(says);
}

async function save(page: Page, button: string): Promise<void> {
	await page.locator(button).click();
	await expect(page.locator('.modal-content')).toHaveCount(0);
}

/**
 * A deduction kept with a payment of a quarter that is over, as the payment itself keeps it. The books of this stack
 * start this month, so no payment of that quarter can be recorded on the page.
 */
const deductedThen = (name: string, date: string, amountINR: number, createdAt: string) =>
	withDatabase((db) =>
		db.collection<{ _id: string }>('tdsDeductions').insertOne({
			_id: `tds_e2e_${run}_${name}`,
			date,
			supplierId: `sup_e2e_${run}`,
			partyName: `Quarter ${name} ${run}`,
			partyPan: 'ABCPK1234F',
			key: CONTRACTOR,
			code: '393',
			name: 'Contractor, others',
			baseINR: amountINR * 50,
			ratePercent: 2,
			amountINR,
			noPan: false,
			source: { type: 'expenseBillPayment', id: `pv_e2e_${run}_${name}`, number: `PV/${run}/${name}` },
			challanId: null,
			reversed: false,
			createdAt,
			createdBy: null,
		} as never),
	);

/** What runs past its own cell in the page's tables: the cells' first words. */
const pastTheirCells = (page: Page) =>
	page.locator('#tds_payable td, #tds_payable th, #tds_26q td, #tds_26q th').evaluateAll((cells) =>
		cells
			.filter((cell) => {
				const held = document.createRange();
				held.selectNodeContents(cell);
				const text = held.getBoundingClientRect();
				const box = cell.getBoundingClientRect();
				return text.width > 0 && (text.right > box.right + 1 || text.left < box.left - 1);
			})
			.map((cell) => (cell.textContent ?? '').trim().slice(0, 30)),
	);

test.describe('TDS on what suppliers are paid', () => {
	let api: AdminApi;
	test.beforeEach(async ({ page }) => {
		api = new AdminApi(page.request);
		await booksReady(api);
		await bankReady(api);
	});

	test('a bill: the box waits for its section, and the bill, the bank and TDS payable each get their share', async ({
		page,
	}) => {
		const payee = await supplier(api, 'Loom repairers', 'C');
		const { id } = await bill(api, payee, 40_000);
		const before = await trialBalance(api);
		const popup = await openPayment(page, `/expense-bills/${id}`, '#eb_pay_open');
		await expect(popup.locator('#eb_pay_amount')).toHaveValue('47200');

		// Ticked with no section: the payment waits, and the pop-up says for what.
		await popup.locator('#tds_on').check();
		await expect(popup.locator('#tds_wait')).toBeVisible();
		await expect(popup.locator('#eb_pay_confirm')).toBeDisabled();
		await expect.poll(() => wordKeysOn(page), 'keys where the words should be').toEqual([]);
		await page.setViewportSize({ width: 390, height: 844 });
		await expect.poll(() => pastTheScreen(page), 'what is out of reach at 390 wide').toEqual([]);
		await page.setViewportSize({ width: 1280, height: 720 });

		// 2% of 40,000 = 800; the bank pays 47,200 - 800 = 46,400.
		await deduct(page, CONTRACTOR, /2% on ₹40,000\.00: ₹800\.00/);
		await expect(popup.locator('#eb_pay_amount')).toHaveValue('46400');
		await save(page, '#eb_pay_confirm');

		const after = await billNow(api, id);
		expect([after.paidINR, after.totalINR]).toEqual([47_200, 47_200]);
		expect(await on26q(api, payee)).toEqual([[40_000, 800, null]]);
		const books = await trialBalance(api);
		const moved = Object.keys(books)
			.map((ledger) => (books[ledger] ?? 0) - (before[ledger] ?? 0))
			.filter((paise) => paise !== 0)
			.sort((one, other) => one - other);
		// The supplier settled in full; the bank and TDS payable credited.
		expect(moved).toEqual([-4_640_000, -80_000, 4_720_000]);

		await page.goto(`${ADMIN}/accounts/tds`);
		const row = page.locator('#tds_26q tbody tr', { hasText: `Loom repairers ${run}` });
		await expect(row).toContainText('₹40,000.00');
		await expect(row).toContainText('₹800.00');
	});

	test('a bill in two parts: the part typed stays, and TDS is taken once on the whole bill', async ({ page }) => {
		const payee = await supplier(api, 'Two parts', 'C');
		const { id } = await bill(api, payee, 100_000);
		const popup = await openPayment(page, `/expense-bills/${id}`, '#eb_pay_open');
		await popup.locator('#eb_pay_amount').fill('40000');
		await deduct(page, CONTRACTOR, /2% on ₹1,00,000\.00: ₹2,000\.00/);
		await expect(popup.locator('#eb_pay_amount')).toHaveValue('40000');
		await save(page, '#eb_pay_confirm');
		expect((await billNow(api, id)).paidINR).toBe(42_000);

		// Nothing of the bill is left without its TDS, so the box says so, and the rest is paid with it unticked.
		const rest = await openPayment(page, `/expense-bills/${id}`, '#eb_pay_open');
		await rest.locator('#tds_on').check();
		await pickFrom(rest.locator('#tds_section'), SECTION_ROWS[CONTRACTOR]);
		await expect(rest.locator('#tds_base')).toHaveValue('0');
		await expect(rest.locator('#tds_wait')).toHaveText(
			'TDS on this whole bill was deducted earlier. Untick Deduct TDS to pay the rest.',
		);
		await expect(rest.locator('#eb_pay_confirm')).toBeDisabled();
		await rest.locator('#tds_on').uncheck();
		await expect(rest.locator('#eb_pay_amount')).toHaveValue('76000');
		await save(page, '#eb_pay_confirm');
		expect((await billNow(api, id)).paidINR).toBe(118_000);
		expect(await on26q(api, payee)).toEqual([[100_000, 2_000, null]]);
	});

	test('from the supplier’s page: a purchase bill before its GST, and an expense bill less its credit note', async ({
		page,
	}) => {
		const payee = await supplier(api, 'Yarn and repairs', 'C');
		const posted = await bill(api, payee, 40_000);
		await api.ok('POST', `/admin/expense-bills/${posted.id}/credit-notes`, {
			number: `CN/${run}`,
			date: today,
			lines: [{ line: 0, taxableINR: 5_000 }],
			reason: 'Less work done',
			version: posted.version,
		});
		await giveHsn(['prd_1005']);
		const variantId = await withDatabase(async (db) =>
			String((await db.collection('productVariants').findOne({}))?._id),
		);
		const at = listOf(await api.ok<Json[] | { items: Json[] }>('GET', '/admin/locations')).find(
			(place) => place['warehouse'] && place['shipsOnline'],
		);
		const goods = await api.ok<{ id: string; lines: { lineId: string }[] }>('POST', '/admin/purchases/entries', {
			supplierId: payee,
			billNumber: `PB/${run}`,
			billDate: today,
			goodsReceivedOn: today,
			locationId: at?.id,
			lines: [{ variantId, quantity: 100, unitPriceINR: 400, gstRatePct: 5, hsnOnBill: null }],
			printedTotalINR: 42_000,
		});
		await api.ok('POST', `/admin/purchases/entries/${goods.id}/goods-check`, {
			lines: [{ lineId: goods.lines[0]?.lineId, accepted: 100, damaged: 0, missing: 0 }],
		});
		const { warnings = [] } = await api.ok<{ warnings?: { code: string; lineId?: string | null }[] }>(
			'GET',
			`/admin/purchases/entries/${goods.id}/post-preview`,
		);
		await api.ok('POST', `/admin/purchases/entries/${goods.id}/post`, {
			acceptWarningCodes: warnings.map((warning) => `${warning.code}:${warning.lineId ?? ''}`),
			requestKey: `e2e-tds-${run}`,
		});

		const popup = await openPopup(page, `/suppliers/${payee}`, 'button:has-text("Record payment")');
		// 40,000 of goods and 5% GST: TDS on the 40,000, never on the 42,000.
		await popup.locator('#payment_bill').selectOption(goods.id);
		await deduct(page, CONTRACTOR, /2% on ₹40,000\.00: ₹800\.00/);
		await expect(popup.locator('#payment_amount')).toHaveValue('41200');
		// 40,000 less their note of 5,000: 35,000 and its GST is 41,300; 2% of 35,000 = 700.
		await popup.locator('#payment_bill').selectOption(posted.id);
		await pickBank(popup);
		await expect(popup.locator('#tds_quote')).toHaveText(/2% on ₹35,000\.00: ₹700\.00/);
		await expect(popup.locator('#payment_amount')).toHaveValue('40600');
		await popup.locator('#payment_reference').fill('UTR-TDS');
		await save(page, '#payment_save');
		const after = await billNow(api, posted.id);
		expect([after.paidINR, after['creditedINR']]).toEqual([41_300, 5_900]);
		expect(await on26q(api, payee)).toEqual([[35_000, 700, null]]);
	});

	test('a payment without the TDS it needed is cancelled and recorded again, and the month’s challan pays it', async ({
		page,
	}) => {
		const payee = await supplier(api, 'Forgotten box', 'C');
		const { id } = await bill(api, payee, 40_000);
		await openPayment(page, `/expense-bills/${id}`, '#eb_pay_open');
		await save(page, '#eb_pay_confirm');
		const wrong = (await billNow(api, id)).paymentVouchers[0];

		await page.goto(`${ADMIN}/accounts/payment-vouchers/${wrong?.id}`);
		await page.locator('#pv_cancel_open').click();
		await page.locator('#reason_popup_text').fill('Paid without its TDS');
		await page.locator('#reason_popup_confirm').click();
		await expect(page.locator('.modal-content')).toHaveCount(0);
		await expect.poll(async () => (await billNow(api, id)).paidINR).toBe(0);
		expect(await on26q(api, payee)).toEqual([]);

		await openPayment(page, `/expense-bills/${id}`, '#eb_pay_open');
		await deduct(page, CONTRACTOR, /₹800\.00/);
		await save(page, '#eb_pay_confirm');
		expect(await on26q(api, payee)).toEqual([[40_000, 800, null]]);

		// The challan offers what the month still owes, and pays every deduction of it.
		await page.goto(`${ADMIN}/accounts/tds`);
		await page.locator(`[id^="tds_challan_${month}_"]`).first().click();
		await expect(page.locator('#tds_challan_amount')).not.toHaveValue('');
		await page.locator('#tds_challan_cin').fill(`0510308 ${run} 00021`);
		await page.locator('#tds_challan_save').click();
		await expect(page.locator('.modal-content')).toHaveCount(0);
		expect(await on26q(api, payee)).toEqual([[40_000, 800, `0510308 ${run} 00021`]]);
		// On a desktop screen the whole table shows, its challan with it.
		await page.setViewportSize({ width: 1440, height: 1000 });
		await expect(page.locator('#tds_26q')).toContainText(`0510308 ${run} 00021`);
		const hidden = await page
			.locator('#tds_26q')
			.evaluate((table) => table.getBoundingClientRect().width - (table.parentElement?.clientWidth ?? 0));
		expect(hidden, 'of the 26Q table past the edge at 1440').toBeLessThanOrEqual(1);
		// Each column is as wide as what it holds: no PAN, number or button runs into the next one, at any width.
		for (const width of [1440, 820, 390]) {
			await page.setViewportSize({ width, height: 1000 });
			await atRest(page);
			await expect(page.locator('#tds_26q')).toContainText(`0510308 ${run} 00021`);
			expect(await pastTheirCells(page), `past their cells at ${width}`).toEqual([]);
		}
		await trialBalance(api);
	});

	test('shop rent on its self-invoice, and a supplier abroad refused in words', async ({ page }) => {
		const landlord = await supplier(api, 'Shop landlord', 'P');
		// We pay the GST of this rent ourselves, so the shop's place is one under a registration.
		const place = listOf(await api.ok<Json[] | { items: Json[] }>('GET', '/admin/locations')).find(
			(row) => row['gstRegistrationId'],
		);
		const draft = await api.ok<Json & { id: string }>('POST', '/admin/accounts/self-invoices', {
			supplierId: landlord,
			ruleKey: 'shop_rent',
			forMonth: month,
			receivedOn: today,
			taxableINR: 60_000,
			locationId: place?.id,
			version: null,
		});
		await api.ok('POST', `/admin/accounts/self-invoices/${draft.id}/issue`, { version: draft['version'] });
		const popup = await openPayment(page, `/accounts/self-invoices/${draft.id}`, '#si_pay_open');
		// 10% of 60,000 = 6,000; the landlord gets 54,000 and the GST is the company's own to pay.
		await deduct(page, 'rent_building', /10% on ₹60,000\.00: ₹6,000\.00/);
		await expect(popup.locator('#si_pay_amount')).toHaveValue('54000');
		await save(page, '#si_pay_confirm');
		expect(await on26q(api, landlord)).toEqual([[60_000, 6_000, null]]);

		const abroad = await supplier(api, 'Austin Design', 'P', {
			pan: null,
			stateCode: '96',
			abroad: { countryCode: 'US', currency: 'USD' },
			address: { line: '1 Main Street', city: 'Austin', pin: '78701' },
		});
		const refused = await api.try(
			'GET',
			`/admin/accounts/tds/quote?key=${CONTRACTOR}&baseINR=40000&supplierId=${abroad}&day=${today}`,
		);
		expect([refused.status, JSON.stringify(refused.body)]).toEqual([
			400,
			expect.stringContaining('tds_supplier_abroad'),
		]);
	});

	test('rent and repairs of one month, both section 393: each challan pays its own, and the 26Q names it', async ({
		page,
	}) => {
		const landlord = await supplier(api, 'Godown landlord', 'C');
		const repairer = await supplier(api, 'Loom works', 'C');
		// 10% of the rent of 60,000 = 6,000, and 2% of the repairs of 40,000 = 800.
		for (const [payee, amount, section, says] of [
			[landlord, 60_000, 'rent_building', /10% on ₹60,000\.00: ₹6,000\.00/],
			[repairer, 40_000, CONTRACTOR, /2% on ₹40,000\.00: ₹800\.00/],
		] as const) {
			const { id } = await bill(api, payee, amount);
			await openPayment(page, `/expense-bills/${id}`, '#eb_pay_open');
			await deduct(page, section, says);
			await save(page, '#eb_pay_confirm');
		}

		// The section's own code tells the rows apart: 1009 is rent of a building, 1024 a contractor's work.
		await page.goto(`${ADMIN}/accounts/tds`);
		const rowOf = (line: string) =>
			page.locator('#tds_payable tbody tr', { hasText: `393 · ${line}` }).filter({ hasText: 'Company payees' });
		await expect(rowOf('1009')).toContainText('₹6,000.00');
		const pay = async (line: string, cin: string) => {
			await rowOf(line).getByRole('button', { name: 'Record the challan' }).click();
			await expect(page.locator('#tds_challan_amount')).not.toHaveValue('');
			const amount = await page.locator('#tds_challan_amount').inputValue();
			await page.locator('#tds_challan_cin').fill(cin);
			await save(page, '#tds_challan_save');
			await expect(rowOf(line)).toContainText(cin);
			return amount;
		};
		const [forRent, forRepairs] = [`0510308 ${run} 00031`, `0510308 ${run} 00032`];
		expect(await pay('1009', forRent)).toBe('6000');
		// The rent's challan leaves the repairs unpaid; the repairs' own challan pays them.
		expect([await on26q(api, landlord), await on26q(api, repairer)]).toEqual([
			[[60_000, 6_000, forRent]],
			[[40_000, 800, null]],
		]);
		await pay('1024', forRepairs);
		expect([await on26q(api, landlord), await on26q(api, repairer)]).toEqual([
			[[60_000, 6_000, forRent]],
			[[40_000, 800, forRepairs]],
		]);
		await expect(page.locator('#tds_26q tbody tr', { hasText: `Godown landlord ${run}` })).toContainText(forRent);
		await expect(page.locator('#tds_26q tbody tr', { hasText: `Loom works ${run}` })).toContainText(forRepairs);
		await expect.poll(() => wordKeysOn(page), 'keys where the words should be').toEqual([]);

		// The rent's challan undone frees the rent alone.
		await rowOf('1009').getByRole('button', { name: 'Undo' }).click();
		await page.locator('#reason_popup_text').fill('The bank gave another number');
		await page.locator('#reason_popup_confirm').click();
		await expect(page.locator('.modal-content')).toHaveCount(0);
		await expect(rowOf('1009').getByRole('button', { name: 'Record the challan' })).toBeVisible();
		expect([await on26q(api, landlord), await on26q(api, repairer)]).toEqual([
			[[60_000, 6_000, null]],
			[[40_000, 800, forRepairs]],
		]);
		await trialBalance(api);
	});

	test('a quarter that is over: its return is marked filed, a payment that comes later is listed, and its correction clears it', async ({
		page,
	}) => {
		type Quarter = { quarter: string; from: string; to: string; current: boolean };
		const offered = await api.ok<Quarter[]>('GET', '/admin/accounts/tds/quarters');
		const now = offered.findIndex((quarter) => quarter.current);
		const [running, over] = [offered[now], offered[now + 1]] as [Quarter, Quarter];
		// A run before this one on the same database left its own.
		await withDatabase(async (db) => {
			await db
				.collection<{ _id: string }>('tdsFilings')
				.deleteMany({ _id: { $in: offered.map((q) => q.quarter) } });
			await db.collection('tdsDeductions').deleteMany({ _id: { $regex: /^tds_e2e_/ } as never });
		});
		const then = `${over.to}T06:00:00.000Z`;
		await deductedThen('one', over.from, 3_000, then);
		await deductedThen('two', over.from, 4_000, then);
		await deductedThen('three', over.to, 1_000, then);

		// Filed yesterday; on a quarter's first day, when yesterday was still the old one, today.
		const filedOn = indianDay(-1) > over.to ? indianDay(-1) : today;
		const dayBefore = filedOn === today ? indianDay(-1) : indianDay(-2);
		await page.goto(`${ADMIN}/accounts/tds`);
		await expect(pickedIn(page.locator('#tds_quarter'))).toHaveText(running.quarter);
		await expect(page.locator('#tds_mark_filed')).toHaveCount(0);
		await pickFrom(page.locator('#tds_quarter'), over.quarter);
		await page.locator('#tds_mark_filed').click();
		const popup = page.locator('.modal-content');
		await expect(popup.locator('#tds_filed_figures')).toContainText('3 deductions, ₹8,000.00.');
		await expect.poll(() => wordKeysOn(page), 'keys where the words should be').toEqual([]);
		await page.setViewportSize({ width: 390, height: 844 });
		await expect.poll(() => pastTheScreen(page), 'what is out of reach at 390 wide').toEqual([]);
		await page.setViewportSize({ width: 1280, height: 720 });
		const day = popup.locator('#tds_filed_on');
		await expect(day).toHaveValue(dayInWords(today));
		await expect(popup.locator('#tds_filed_save')).toBeDisabled();
		await popup.locator('#tds_receipt_number').fill('123456789012345');
		await pickDay(page, day, filedOn);
		// The page's HTML changed by hand sends nothing: the day picked goes.
		await tamper(page, '#tds_filed_on', indianDay(40));
		await popup.locator('#tds_filed_save').click();
		await expect(popup).toHaveCount(0);
		await expect(page.locator('#tds_filed')).toContainText('receipt 123456789012345 · 3 deductions, ₹8,000.00');
		await expect(page.locator('#tds_mark_filed')).toHaveCount(0);
		await expect(page.locator('#tds_correction')).toHaveCount(0);
		const state = () =>
			api.ok<{ count: number; amountINR: number; filing: { filedOn: string; count: number; amountINR: number } }>(
				'GET',
				`/admin/accounts/tds/filings?quarter=${over.quarter}`,
			);
		expect((await state()).filing).toMatchObject({ filedOn, count: 3, amountINR: 8_000 });

		// A payment of the quarter entered now: taken, listed, and the return as it was.
		await deductedThen('late', over.to, 1_000, new Date().toISOString());
		await page.reload();
		await pickFrom(page.locator('#tds_quarter'), over.quarter);
		await expect(page.locator('#tds_correction')).toContainText('1 deduction, ₹1,000.00, came after');
		await expect(page.locator('#tds_after tbody tr')).toHaveCount(1);
		await expect(page.locator('#tds_after')).toContainText(`payment PV/${run}/late`);
		await expect(page.locator('#tds_26q tbody tr', { hasText: `Quarter late ${run}` })).toContainText(
			'After the filing',
		);
		await expect(page.locator('#tds_filed')).toContainText('3 deductions, ₹8,000.00');
		await expect.poll(() => wordKeysOn(page), 'keys where the words should be').toEqual([]);
		for (const width of [1440, 820, 390]) {
			await page.setViewportSize({ width, height: 1000 });
			await atRest(page);
			await expect.poll(() => pastTheScreen(page), `what is out of reach at ${width} wide`).toEqual([]);
		}
		await page.setViewportSize({ width: 1280, height: 720 });

		// A script that skips the page is refused by the same rule: not before the last filing, nor after today.
		const script = (sent: string) =>
			api.try('POST', '/admin/accounts/tds/filings', {
				quarter: over.quarter,
				filed: 1,
				receipt: '543210987654321',
				filedOn: sent,
				acknowledgement: null,
				count: 4,
				amountINR: 9_000,
			});
		for (const [wrong, code] of [
			[indianDay(1), 'date_after_today'],
			[dayBefore, 'date_before_event'],
		] as const) {
			const refused = await script(wrong);
			expect([refused.status, JSON.stringify(refused.body)]).toEqual([400, expect.stringContaining(code)]);
		}

		await page.locator('#tds_mark_corrected').click();
		await expect(popup.locator('#tds_filed_figures')).toContainText('4 deductions, ₹9,000.00.');
		await popup.locator('#tds_receipt_number').fill('543210987654321');
		await popup.locator('#tds_filed_save').click();
		await expect(popup).toHaveCount(0);
		await expect(page.locator('#tds_correction')).toHaveCount(0);
		await expect(page.locator('#tds_filed')).toContainText('receipt 543210987654321 · 4 deductions, ₹9,000.00');
		expect((await state()).filing).toMatchObject({ filedOn: today, count: 4, amountINR: 9_000 });
		// Sent once more, it answers with what stands and adds nothing.
		expect((await script(today)).status).toBeLessThan(300);
		const kept = await withDatabase((db) =>
			db.collection<{ _id: string; returns: Json[] }>('tdsFilings').findOne({ _id: over.quarter }),
		);
		expect(kept?.returns.map((one) => one['receipt'])).toEqual(['123456789012345', '543210987654321']);
	});
});
