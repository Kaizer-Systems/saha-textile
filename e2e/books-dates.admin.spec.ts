import { expect, test, type Locator, type Page } from '@playwright/test';

import { AdminApi, billedAt, ensureShopMakesTaxInvoices, giveHsn, gstinFor, type Json } from './business-setup';
import { withDatabase } from './database';
import {
	calendar,
	dayInWords,
	indianDay,
	monthInWords,
	monthRow,
	openCalendar,
	pickDay,
	pickMonth,
	tamper,
} from './date-box';
import { ADMIN, ADMIN_STATE, API_URL } from './support';

/**
 * The days of the books (date rules, Part 9), each form from its page to the API: a voucher typed by hand and the day it
 * turns itself round, a payment and a credit note on a supplier's bill, the day an order's goods are expected, the two
 * days of a purchase entry, a GST month and a report's day. A day is picked in the calendar and never typed; the page's
 * HTML changed by hand changes nothing that is sent; and a script that skips the page is refused by the same rule.
 */

const run = Date.now().toString(36);
const today = indianDay();
const yesterday = indianDay(-1);
const tomorrow = indianDay(1);
/** The bills of these cases are of the day before yesterday, so there are days to choose from. */
const BILLED = indianDay(-2);
/** "2027" typed for "2026": a whole year on. */
const YEAR_ON = `${Number(today.slice(0, 4)) + 1}${today.slice(4, 8)}01`;
const BEYOND = indianDay(900);
const BANK = 'Gateway bank e2e';
const PRODUCT = 'prd_1027';
let made = 0;

/** One form with a day: opened and filled but for that day, and where it sends it. */
interface DatedForm {
	what: string;
	/** The address it is sent to, after the API's own. */
	path: RegExp;
	open: (page: Page, api: AdminApi) => Promise<{ save: Locator }>;
	/** The box that holds its day, and the part of what is sent that does. */
	day: string;
	sent: string;
	/** The day it opens with; empty where a person has to say it. */
	starts: string;
	/** A day that is grey in its calendar, and one that is picked. */
	shut: string;
	pick: string;
	/** The days a script is refused, each with why. */
	refused: [day: string, code: string][];
}

/** A supplier of this case's own. */
async function supplier(api: AdminApi): Promise<string> {
	made += 1;
	const letters = `B${'ABCDEFGHJK'[made]}DFS`;
	const { id } = await api.ok<{ id: string }>('POST', '/admin/suppliers', {
		legalName: `Dated Looms ${made} ${run}`,
		shortName: '',
		kind: 'regular',
		gstin: gstinFor('19', letters),
		pan: null,
		stateCode: '19',
		address: { line: '3 Southern Avenue', city: 'Kolkata', pin: '700029' },
		contactName: null,
		phone: null,
		email: null,
		paymentTermsDays: 15,
		notes: null,
	});
	return id;
}

/** A posted expense bill of ₹2,000 and its GST, dated `BILLED`. */
async function bill(api: AdminApi): Promise<string> {
	const supplierId = await supplier(api);
	const form = await api.ok<{ locations: { id: string; gstin: string | null }[]; ledgers: Json[] }>(
		'GET',
		'/admin/expense-bills/form',
	);
	const { id } = await api.ok<{ id: string }>('POST', '/admin/expense-bills', {
		supplierId,
		billNumber: `BD/${run}/${made}`,
		billDate: BILLED,
		locationId: billedAt(form),
		lines: [
			{ expenseLedgerId: form.ledgers[0]?.id, what: 'Loom repairs', sac: '', taxableINR: 2_000, gstRatePct: 18 },
		],
		note: '',
	});
	await api.ok('POST', `/admin/expense-bills/${id}/post`);
	return id;
}

const variantOf = (productId: string): Promise<string> =>
	withDatabase(async (db) => String((await db.collection('productVariants').findOne({ productId }))?._id));
const placeId = async (api: AdminApi): Promise<string> => {
	const answer = await api.ok<Json[] | { items: Json[] }>('GET', '/admin/locations');
	return (Array.isArray(answer) ? answer : answer.items).find((row) => row['warehouse'])?.id as string;
};

/** Money moved from the bank, by hand: a voucher that is whole but for its days. */
async function openContra(page: Page): Promise<{ save: Locator }> {
	await page.goto(`${ADMIN}/accounts/vouchers/new`);
	await page.locator('#voucher_kind_contra').click();
	const [from, to] = [page.locator('#contra_from'), page.locator('#contra_to')];
	await expect(from.locator('option', { hasText: BANK })).toHaveCount(1);
	await from.selectOption({ label: BANK });
	const other = await to
		.locator('option')
		.evaluateAll(
			(options, bank) =>
				options.map((option) => option as HTMLOptionElement).find((o) => o.value && o.label !== bank)?.value,
			BANK,
		);
	await to.selectOption(String(other));
	await page.locator('#contra_amount').fill('500');
	await page.locator('#contra_narration').fill('Taken out for the counter');
	return { save: page.locator('#voucher_post') };
}

const FORMS: DatedForm[] = [
	{
		what: 'A voucher typed by hand',
		path: /^\/admin\/accounts\/vouchers$/,
		open: openContra,
		day: '#voucher_date',
		sent: 'date',
		starts: today,
		shut: tomorrow,
		pick: yesterday,
		refused: [
			[tomorrow, 'date_after_today'],
			[YEAR_ON, 'date_after_today'],
		],
	},
	{
		what: 'The day a voucher turns itself round',
		path: /^\/admin\/accounts\/vouchers$/,
		open: openContra,
		day: '#voucher_reverse_on',
		sent: 'reverseOn',
		starts: '',
		shut: yesterday,
		pick: tomorrow,
		refused: [
			[yesterday, 'reverse_on_before_date'],
			[BEYOND, 'date_beyond_horizon'],
		],
	},
	{
		what: 'A payment on a supplier’s bill',
		path: /^\/admin\/expense-bills\/[^/]+\/pay$/,
		open: async (page, api) => {
			await page.goto(`${ADMIN}/expense-bills/${await bill(api)}`);
			await page.locator('#eb_pay_open').click();
			const popup = page.locator('.modal-content');
			await popup.locator('#eb_pay_reference').fill(`UTR${run}`);
			// It asks which bank pays only when there are several.
			const banks = popup.locator('#eb_pay_from');
			if (await banks.count()) await banks.selectOption({ label: BANK });
			return { save: popup.locator('#eb_pay_confirm') };
		},
		day: '#eb_pay_paid_on',
		sent: 'paidOn',
		starts: today,
		shut: tomorrow,
		pick: yesterday,
		refused: [
			[tomorrow, 'paid_in_future'],
			[YEAR_ON, 'paid_in_future'],
			[indianDay(-3), 'expense_bill_paid_before_bill'],
		],
	},
	{
		what: 'A supplier’s credit note on a bill',
		path: /^\/admin\/expense-bills\/[^/]+\/credit-notes$/,
		open: async (page, api) => {
			await page.goto(`${ADMIN}/expense-bills/${await bill(api)}`);
			await page.locator('#eb_credit_note_open').click();
			await page.locator('#eb_cn_number').fill(`CN/${run}`);
			await page.locator('#eb_cn_take_0').fill('100');
			return { save: page.locator('#eb_cn_save') };
		},
		day: '#eb_cn_date',
		sent: 'date',
		starts: today,
		shut: tomorrow,
		pick: yesterday,
		refused: [
			[tomorrow, 'paid_in_future'],
			[indianDay(-3), 'expense_bill_note_before_bill'],
		],
	},
	{
		what: 'The day an order’s goods are expected',
		path: /^\/admin\/purchase-orders\/[^/]+$/,
		open: async (page, api) => {
			const { id } = await api.ok<{ id: string }>('POST', '/admin/purchase-orders', {
				supplierId: await supplier(api),
				expectedBy: tomorrow,
				deliverToLocationId: await placeId(api),
				noteToSupplier: '',
				internalNote: '',
				lines: [{ variantId: await variantOf(PRODUCT), quantity: 2, agreedPriceINR: 1_500 }],
			});
			await page.goto(`${ADMIN}/purchase-orders/${id}/edit`);
			return { save: page.locator('#po_save') };
		},
		day: '#po_expected',
		sent: 'expectedBy',
		starts: tomorrow,
		shut: yesterday,
		pick: indianDay(5),
		refused: [
			[yesterday, 'expected_in_past'],
			[BEYOND, 'date_beyond_horizon'],
		],
	},
];

const pathOf = (url: string): string => url.slice(API_URL.length).replace(/\?.*$/, '');

/** A day that can't be, on the open calendar: grey, or on a page that can't be turned to. */
async function expectShut(page: Page, day: string): Promise<void> {
	const cell = calendar(page).locator(`.ngb-dp-day[aria-label^="${dayInWords(day)}"]`);
	if (await cell.count()) await expect(cell).toHaveClass(/disabled/);
	else await expect(calendar(page).locator('.ngb-dp-arrow button')[day < today ? 'first' : 'last']()).toBeDisabled();
}

/** Shuts the calendar when it is open; the pop-up behind it stays. */
async function shutCalendar(page: Page): Promise<void> {
	if (await calendar(page).count()) await page.keyboard.press('Escape');
	await expect(calendar(page)).toHaveCount(0);
}

test.describe('The days of the books', () => {
	test.setTimeout(90_000);
	let api: AdminApi;

	test.beforeAll(async ({ browser }) => {
		const context = await browser.newContext({ storageState: ADMIN_STATE });
		try {
			await ensureShopMakesTaxInvoices(new AdminApi(context.request));
			await giveHsn([PRODUCT]);
		} finally {
			await context.close();
		}
	});
	test.beforeEach(({ page }) => {
		api = new AdminApi(page.request);
	});

	for (const form of FORMS) {
		test(`${form.what}: picked in the calendar, unmoved by a changed page, and refused from a script`, async ({
			page,
		}) => {
			const { save } = await form.open(page, api);
			const box = page.locator(form.day);
			const starts = form.starts && dayInWords(form.starts);
			await expect(box).toHaveValue(starts);

			// The keyboard types nothing into it, and a day that can't be is grey.
			await box.focus();
			await page.keyboard.type('09112027');
			await expect(box).toHaveValue(starts);
			if (!(await calendar(page).count())) await openCalendar(page, box);
			await expectShut(page, form.shut);
			await shutCalendar(page);

			// Picked; then the box made typable and filled with the browser's own tools.
			await pickDay(page, box, form.pick);
			await tamper(page, form.day, form.refused[0]?.[0] as string);

			// What the page sends is kept from the API: the script sends it instead, each time with another day.
			let request: { method: 'POST' | 'PUT'; path: string; body: Json } | null = null;
			await page.route(
				(url) => form.path.test(pathOf(url.href)),
				async (route) => {
					const method = route.request().method();
					if (method !== 'POST' && method !== 'PUT') return route.fallback();
					request = { method, path: pathOf(route.request().url()), body: route.request().postDataJSON() };
					return route.abort();
				},
			);
			await save.click();
			await expect.poll(() => request).not.toBeNull();
			const { method, path, body } = request as unknown as { method: 'POST' | 'PUT'; path: string; body: Json };
			expect(body[form.sent], 'the day the page sends').toBe(form.pick);
			for (const [day, code] of form.refused) {
				const answer = await api.try(method, path, { ...body, [form.sent]: day });
				expect([day, answer.status]).toEqual([day, 400]);
				expect(JSON.stringify(answer.body)).toContain(code);
			}
			// The same request as the page made it is taken: the day alone was refused, and nothing was saved before.
			const taken = await api.try(method, path, body);
			expect(taken.status, JSON.stringify(taken.body)).toBeLessThan(300);
		});
	}

	test('A purchase entry: a draft holding a day that hasn’t come is marked on its form, and not posted on it', async ({
		page,
	}) => {
		const variantId = await variantOf(PRODUCT);
		const locationId = await placeId(api);
		const supplierId = await supplier(api);
		const draft = (billNumber: string) =>
			api.ok<Json & { id: string; lines: { lineId: string }[] }>('POST', '/admin/purchases/entries', {
				supplierId,
				billNumber: `${billNumber}/${run}`,
				billDate: BILLED,
				goodsReceivedOn: yesterday,
				locationId,
				lines: [{ variantId, quantity: 2, unitPriceINR: 1_000, gstRatePct: 5, hsnOnBill: null }],
				printedTotalINR: 2_100,
			});
		// A draft holds the day already, put there in this database. That saving a draft with such a day is refused today is
		// not asserted: "a draft keeps any day; posting judges it" is the rule, and that older check is to leave drafts.
		const holdsTomorrow = (id: string) =>
			withDatabase(async (db) => {
				const { matchedCount } = await db
					.collection('purchaseInvoices')
					.updateOne({ _id: id as never }, { $set: { goodsReceivedOn: tomorrow } });
				expect(matchedCount, 'the draft whose day is changed').toBe(1);
			});

		// A script takes the draft through its goods check, and is refused where the books would take it.
		const scripted = await draft('SC');
		await api.ok('POST', `/admin/purchases/entries/${scripted.id}/goods-check`, {
			lines: [
				{
					lineId: scripted.lines[0]?.lineId,
					accepted: 2,
					damaged: 0,
					missing: 0,
					damageReason: null,
					damageNote: '',
					damagePhotoAssetIds: [],
				},
			],
		});
		await holdsTomorrow(scripted.id);
		const post = await api.try('POST', `/admin/purchases/entries/${scripted.id}/post`, {
			acceptWarningCodes: [],
			requestKey: `books-dates-${run}`,
		});
		expect(post.status).toBe(400);
		expect(JSON.stringify(post.body)).toContain('received_in_future');

		// On its form the day is marked, and one that has come is picked instead.
		const { id } = await draft('FM');
		await holdsTomorrow(id);
		await page.goto(`${ADMIN}/purchase-entries/${id}/edit`);
		const box = page.locator('#pe_received');
		await expect(box).toHaveValue(dayInWords(tomorrow));
		await expect(box).toHaveClass(/is-invalid/);
		await openCalendar(page, box);
		await expectShut(page, indianDay(2));
		await shutCalendar(page);
		await pickDay(page, box, yesterday);
		await tamper(page, '#pe_received', tomorrow);
		await page.locator('#pe_save').click();
		await expect
			.poll(async () => (await api.ok<Json>('GET', `/admin/purchases/entries/${id}`))['goodsReceivedOn'])
			.toBe(yesterday);
	});

	test('A month of GSTR-2B: one that has ended is picked from the list, and a file of the running one is refused', async ({
		page,
	}) => {
		const running = today.slice(0, 7);
		const ended = indianDay(-Number(today.slice(8))).slice(0, 7);
		await page.goto(`${ADMIN}/accounts/gst/2b`);
		const box = page.locator('#gstr2b_month');
		await openCalendar(page, box);
		await expect(monthRow(page, running)).toBeDisabled();
		await shutCalendar(page);
		await pickMonth(page, box, ended);
		await tamper(page, '#gstr2b_month', monthInWords(running));
		await openCalendar(page, box);
		await expect(calendar(page).locator('button.dropdown-item.active')).toContainText(monthInWords(ended));

		const answer = await api.ok<Json[] | { items: Json[] }>('GET', '/admin/company/registrations');
		const [own] = Array.isArray(answer) ? answer : answer.items;
		const refused = await api.try('POST', '/admin/accounts/gst/2b', {
			gstRegistrationId: own?.id,
			file: {
				data: { gstin: own?.['gstin'], rtnprd: `${running.slice(5)}${running.slice(0, 4)}`, docdata: {} },
			},
		});
		expect(refused.status).toBe(400);
		expect(JSON.stringify(refused.body)).toContain('date_not_ended');
	});

	test('Accounts › Keyed late: an entry typed ten days after its day waits there until somebody presses Seen', async ({
		page,
	}) => {
		const [warehouse, happened] = [await placeId(api), indianDay(-10)];
		const journal = (what: string, date: string) =>
			api.ok<{ id: string; number: string }>('POST', '/admin/accounts/vouchers', {
				kind: 'receipt',
				date,
				narration: `${what} ${run}`,
				idempotencyKey: `e2e-late-${what}-${run}`,
				lines: [
					{ ledgerId: 'led_cash', locationId: warehouse, debitPaise: 100_00, creditPaise: 0, narration: '' },
					{
						ledgerId: 'led_capital',
						locationId: warehouse,
						debitPaise: 0,
						creditPaise: 100_00,
						narration: '',
					},
				],
			});
		const late = await journal('late', happened);
		const inTime = await journal('intime', yesterday);

		await page.goto(`${ADMIN}/accounts/keyed-late`);
		const search = page.locator('#role-search');
		const row = page.locator('tbody tr', { hasText: late.number });
		await expect(row).toContainText('10');
		await search.fill(inTime.number);
		await expect(page.locator('#kl_none')).toBeVisible();
		await search.fill(late.number);
		await expect(row).toHaveCount(1);
		// Seen, once: it leaves the list to look at, and says by whom under Seen.
		const answered = page.waitForResponse((r) => r.url().endsWith('/admin/accounts/keyed-late/seen'));
		await row.getByRole('link', { name: 'Seen' }).click();
		expect(await (await answered).json()).toEqual({ marked: 1 });
		await expect(row).toHaveCount(0);
		await page.locator('#kl_chip_seen').click();
		await expect(row).toContainText('Seen by');

		const list = `/admin/accounts/keyed-late?from=${happened}&to=${today}&chip=all&search=${encodeURIComponent(late.number)}`;
		const { items } = await api.ok<{ items: Json[] }>('GET', list);
		expect(items).toMatchObject([{ number: late.number, happenedOn: happened, daysLate: 10, status: 'seen' }]);
		const again = await api.ok('POST', '/admin/accounts/keyed-late/seen', { ids: [items[0]?.id] });
		expect(again).toEqual({ marked: 0 });
		// Reversed, it is nothing to look at any more.
		await api.ok('POST', `/admin/accounts/vouchers/${late.id}/reverse`, {
			date: today,
			reason: 'Entered twice by mistake',
			idempotencyKey: `e2e-late-back-${run}`,
		});
		expect((await api.ok<{ items: Json[] }>('GET', list)).items).toMatchObject([{ status: 'undone' }]);
		const backwards = await api.try('GET', `/admin/accounts/keyed-late?from=${today}&to=${yesterday}`);
		expect([backwards.status, JSON.stringify(backwards.body)]).toEqual([
			400,
			expect.stringContaining('period_backwards'),
		]);
	});

	test('A report’s day: no day to come is shown, on its page or to a script', async ({ page }) => {
		await page.goto(`${ADMIN}/accounts/reports/trial-balance`);
		const box = page.locator('#tb_as_at');
		await expect(box).toHaveValue(dayInWords(today));
		await openCalendar(page, box);
		await expectShut(page, tomorrow);
		await shutCalendar(page);
		const read = page.waitForRequest((request) => request.url().includes(`/trial-balance?on=${yesterday}`));
		await pickDay(page, box, yesterday);
		await read;
		const asked: string[] = [];
		page.on('request', (request) => {
			if (request.url().includes('/trial-balance?')) asked.push(request.url());
		});
		await tamper(page, '#tb_as_at', tomorrow);
		await expect(page.locator('h5').first()).toBeVisible();
		expect(asked).toEqual([]);

		const refused = await api.try('GET', `/admin/accounts/trial-balance?on=${tomorrow}`);
		expect(refused.status).toBe(400);
		expect(JSON.stringify(refused.body)).toContain('date_after_today');
	});
});
