import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test';

import {
	AdminApi,
	ensureSahaTextileShipping,
	ensureShopMakesTaxInvoices,
	giveHsnAndCost,
	type Json,
} from './business-setup';
import { withDatabase } from './database';
import { STAINED, markPiece, packFromNotes, placeOrder, stockAt, takeByUpi, type StockOutNote } from './order-steps';
import { copyProduct } from './product-copy';
import {
	ACCEPTED_COOKIES,
	ADMIN,
	ADMIN_STATE,
	SHOP,
	buyBoxReady,
	openDropdown,
	pickFrom,
	signedIn,
	typeInPicker,
} from './support';

/**
 * From a paid order to its tax invoice when not everything goes as ordered (Order to invoice brief, approved 22 and 23
 * December 2026): a piece that can't go is left out and its money waits for the buyer, on the order, on their page, on the
 * Worklist and in Customer money we hold, until it is given back or used for another item; a spare goes in place of a
 * bad piece; an order that no one place can send waits for a manager, then goes from two with an invoice from each; a
 * split order's extra charge is billed on a supplementary invoice; and a coupon's paise show as Round off on every
 * paper and page. `orders.admin.spec.ts` walks the plain case.
 *
 * Each case sells its own copies of a product, kept at the places it names. `O2I_SHOTS` (a folder) also saves each
 * screen at the brief's three sizes, for setting it beside the approved pictures.
 */

const run = Date.now().toString(36);
const SHOTS = process.env['O2I_SHOTS'];
/** Two seeded shoppers with a saved address in India, who can sign in to the shop and for whom no other spec orders. */
const BUYER = { customerId: 'cus_seed_056', savedAddressId: 'addr_seed_056', email: 'neha.gupta.056@example.com' };
const COUPON_BUYER = {
	customerId: 'cus_seed_062',
	savedAddressId: 'addr_seed_062',
	email: 'ritika.gupta.062@example.com',
};

interface Product {
	id: string;
	slug: string;
	sku: string;
	variantId: string;
}
interface Detail {
	order: {
		orderNumber: string;
		status: string;
		totalINR: number;
		moneyLeft?: { amountINR: number; settledAt?: string | null } | null;
	};
	shipments: Array<{ pieces?: Array<{ lineId: string; quantity: number }> }>;
}

const rupees = (amount: number) =>
	`₹${amount.toLocaleString('en-IN', { minimumFractionDigits: Number.isInteger(amount) ? 0 : 2 })}`;
const popup = (page: Page) => page.locator('.modal-content');

/** Update status to Shipped, from the order's page: the courier, the tracking number, and what else is typed there. */
async function markShipped(
	page: Page,
	courier: string,
	tracking: string,
	also: () => Promise<void> = async () => undefined,
): Promise<void> {
	await page.getByRole('button', { name: /Update status/i }).click();
	await openDropdown(popup(page).locator('#order_status_to'));
	await page.locator('.select2-results__option', { hasText: /^\s*Shipped/ }).click();
	await popup(page).locator('#ship_courier').fill(courier);
	await popup(page).locator('#ship_tracking').fill(tracking);
	await also();
	await popup(page)
		.locator('.modal-footer .btn', { hasText: /Mark as Shipped/i })
		.click();
}

/** The whole page at a desktop, a tablet and a phone, as the brief's pictures were taken. */
async function shots(page: Page, name: string): Promise<void> {
	if (!SHOTS) return;
	for (const [size, width, height] of [
		['desktop', 1440, 1000],
		['tablet', 820, 1180],
		['phone', 390, 844],
	] as const) {
		await page.setViewportSize({ width, height });
		// The window is as tall as the page, so nothing fixed to its edges is painted across the middle.
		for (let round = 0; round < 2; round += 1) {
			await page.waitForTimeout(400);
			const tall = await page.evaluate(() => {
				window.scrollTo(0, 0);
				return document.documentElement.scrollHeight;
			});
			await page.setViewportSize({ width, height: Math.max(height, tall) });
		}
		// A pop-up slides in and a toast goes by itself; the picture waits for both.
		await page.waitForTimeout(600);
		await page.screenshot({ path: `${SHOTS}/${name}-${size}.png` });
	}
	await page.setViewportSize({ width: 1440, height: 1000 });
}

test.describe('From a paid order to its tax invoice, when a piece can’t go or no one place has them all', () => {
	test.describe.configure({ mode: 'serial' });
	test.use({ viewport: { width: 1440, height: 1000 } });

	let context: BrowserContext;
	let api: AdminApi;
	let warehouse = '';

	const places = async () => {
		const rows = await api.ok<Json[] | { items: Json[] }>('GET', '/admin/locations');
		return Array.isArray(rows) ? rows : rows.items;
	};
	const detailOf = (orderId: string) => api.ok<Detail>('GET', `/admin/orders/${orderId}`);
	const notesOf = (orderId: string) => api.ok<StockOutNote[]>('GET', `/admin/orders/${orderId}/stock-out-notes`);
	/** A product of this spec's own, with `pieces` at the first warehouse, an HSN code and a cost. */
	const product = async (name: string, pieces: number): Promise<Product> => {
		const made = await copyProduct(name, 0);
		if (pieces) await stockAt(api, made.variantId, warehouse, pieces);
		await giveHsnAndCost([made.id], `o2i_${name}_${run}`);
		return made;
	};
	/** The shop, signed in as a seeded shopper, in a browser of its own. */
	const shopAs = async (browser: Browser, email: string): Promise<Page> => {
		const shop = await browser.newContext({ ignoreHTTPSErrors: true, viewport: { width: 1440, height: 1000 } });
		await shop.addCookies([ACCEPTED_COOKIES]);
		const shopper = await shop.newPage();
		await shopper.addInitScript(() => sessionStorage.setItem('st_newsletter_shown', '1'));
		await signedIn(shopper, email);
		return shopper;
	};
	const order = (first: Product, ...others: Product[]) =>
		placeOrder(api, {
			buyer: { kind: 'person', customerId: BUYER.customerId },
			savedAddressId: BUYER.savedAddressId,
			productId: first.id,
			also: others.map((other) => ({ productId: other.id })),
		});
	const open = async (page: Page, orderId: string) => {
		await page.goto(`${ADMIN}/order/details/${orderId}`);
		await page.waitForLoadState('networkidle');
	};
	/** The open note's row of a product, on the desktop's table. */
	const pieceOf = (page: Page, of: Product) => page.locator('[id^="sn_"] table tbody tr', { hasText: of.sku });
	/** An order of two pieces, one of them stained and left out, its invoice made and the rest held; the amount held. */
	const withMoneyHeld = async (good: Product, torn: Product): Promise<{ orderId: string; held: number }> => {
		const orderId = await order(good, torn);
		let [note] = await notesOf(orderId);
		for (const row of note?.rows ?? [])
			note = await markPiece(
				api,
				orderId,
				note as StockOutNote,
				row.rowId,
				row.variantId === torn.variantId ? STAINED : { check: 'good' },
			);
		await api.ok('POST', `/admin/orders/${orderId}/stock-out-notes/${note?.id}/invoice`, {
			revision: note?.revision,
			moneyLeft: 'hold',
		});
		const held = (await detailOf(orderId)).order.moneyLeft?.amountINR ?? 0;
		expect(held, 'money held for the piece left out').toBeGreaterThan(0);
		return { orderId, held };
	};

	test.beforeAll(async ({ browser }) => {
		test.setTimeout(120_000);
		context = await browser.newContext({ storageState: ADMIN_STATE });
		api = new AdminApi(context.request);
		await ensureShopMakesTaxInvoices(api);
		await ensureSahaTextileShipping(api, run);
		warehouse = String((await places()).find((place) => place['isDefault'])?.id);
	});
	test.afterAll(() => context.close());

	test('a stained piece is left out, and its money is held on the order until it goes to the wallet', async ({
		page,
	}) => {
		test.setTimeout(150_000);
		const good = await product('o2igood', 3);
		const torn = await product('o2itorn', 1);
		const orderId = await order(good, torn);
		await open(page, orderId);
		const note = page.locator('[id^="sn_"]');
		const makeInvoice = note.getByRole('button', { name: 'Make the tax invoice' });
		await pieceOf(page, good).getByRole('radio', { name: 'Good' }).check();
		await expect(note).toContainText('1 of 2 checked: 1 good, 0 can’t go.');
		await expect(makeInvoice).toBeDisabled();

		// Picture 1: what is wrong, in words; the shelf has no spare of it, so leaving it out is the only choice.
		const bad = pieceOf(page, torn);
		await bad.getByRole('radio', { name: 'Can’t go' }).check();
		await bad.getByLabel('What is wrong').selectOption('stained');
		await bad.getByLabel('Say what you see').fill('Tea stain on the pallu');
		await bad.getByLabel('Say what you see').blur();
		await expect(note).toContainText('2 of 2 checked: 1 good, 1 can’t go.');
		await expect(bad.getByLabel('What happens')).toBeDisabled();
		await expect(bad).toContainText(/No other piece here\. ₹[\d,.]+ will be left\./);
		await shots(page, 'note-check');

		// Printing marks the note printed, so the invoice is asked for only once the printed note is read again.
		await Promise.all([
			page.waitForResponse((answer) => /\/stock-out-notes\/[^/]+\/pdf$/.test(answer.url())),
			note.getByRole('button', { name: 'Print' }).click(),
		]);

		// Picture 5: the History says so, once, by whom.
		const printed = page.locator('li', { hasText: /Stock-out note SN\/\S+ printed/ });
		await expect(printed).toHaveCount(1);

		// Picture 2: the invoice covers the good piece; the rest is held unless another choice is made.
		await makeInvoice.click();
		await expect(popup(page)).toContainText('Left out');
		await expect(popup(page)).toContainText('stained');
		await expect(popup(page).getByRole('radio', { name: /^Hold it for/ })).toBeChecked();
		await shots(page, 'make-invoice');
		await popup(page).locator('#mi_go').click();
		await expect(popup(page)).toHaveCount(0);

		// Picture 3: the note folds, the piece stays on the order as left out, and the Held card says what waits.
		const after = (await detailOf(orderId)).order;
		const held = after.moneyLeft?.amountINR ?? 0;
		expect(after.status).toBe('packed');
		expect(held).toBeGreaterThan(0);
		await expect(note).toContainText(/Checked by .*1 good, 1 can’t go/);
		await expect(page.locator('#money_held h5')).toHaveText(`Held: ${rupees(held)}`);
		await expect(page.locator('table tbody tr', { hasText: torn.sku }).first()).toContainText('Left out');
		// "Issued" is a round pill beside the invoice's number, as every status is.
		await expect(page.locator('app-order-invoices .status-success span').first()).toHaveCSS(
			'border-top-left-radius',
			'25px',
		);
		await shots(page, 'after-invoice');

		// Pictures 29, 32 and 20: the same money on the buyer's page, on the Worklist and in the report.
		await page.goto(`${ADMIN}/customer/edit/${BUYER.customerId}`);
		const owner = page.locator('#money_held_owner');
		await expect(owner.locator('tr', { hasText: after.orderNumber })).toContainText('Tea stain on the pallu');
		await shots(page, 'customer-held');
		await page.goto(`${ADMIN}/worklist`);
		await page.locator('#wl_area_orders').click();
		await expect(page.locator('#wl_table')).toContainText(
			new RegExp(`${rupees(held)} held for .* · order ${after.orderNumber}`),
		);
		await shots(page, 'worklist-held');
		await page.goto(`${ADMIN}/accounts/reports/customer-money`);
		await expect(page.locator('body')).toContainText(after.orderNumber);
		await shots(page, 'held-report');

		// Given to the wallet as the buyer asked: the card goes, and nothing waits on the Worklist.
		await open(page, orderId);
		await page.locator('#money_held').getByRole('button', { name: 'Add to their wallet' }).click();
		await expect(popup(page)).toContainText(`Give back ${rupees(held)}`);
		await expect(popup(page).locator('#gb_go')).toBeDisabled();
		// The table for a desktop and the cards for a phone are both in the page; the one on show is filled in.
		await pickFrom(popup(page).locator('select2[id$="_asked_how"]:visible'), 'WhatsApp message');
		await popup(page).locator('input[id$="_asked_words"]:visible').fill('Please keep it in my wallet');
		await popup(page).locator('#gb_go').click();
		await expect(popup(page)).toHaveCount(0);
		await expect(page.locator('#money_held')).toHaveCount(0);
		expect((await detailOf(orderId)).order.moneyLeft?.settledAt).toBeTruthy();
		await page.goto(`${ADMIN}/worklist`);
		await page.locator('#wl_area_orders').click();
		await expect(page.locator('app-worklist-page')).not.toContainText(after.orderNumber);

		// The good piece leaves, and the order is shipped: the one left out goes in no parcel and keeps nothing waiting.
		await open(page, orderId);
		await markShipped(page, 'DTDC', 'D47512397');
		await expect(popup(page)).toHaveCount(0);
		const sent = await detailOf(orderId);
		expect(sent.order.status).toBe('shipped');
		expect(sent.shipments.map((parcel) => parcel.pieces?.map((piece) => piece.quantity))).toEqual([[1]]);
	});

	test('another one of the same goes in place of a bad piece, and no money is left', async ({ page }) => {
		const swapped = await product('o2iswap', 3);
		const orderId = await order(swapped);
		await open(page, orderId);
		const row = pieceOf(page, swapped);
		await row.getByRole('radio', { name: 'Can’t go' }).check();
		await expect(row).toContainText('2 more here.');
		await row.getByLabel('What happens').selectOption('swap');
		await expect(row).toContainText('Another one of the same goes instead.');
		await page.locator('[id^="sn_"]').getByRole('button', { name: 'Make the tax invoice' }).click();
		await expect(popup(page)).toContainText(/Money left\s*₹0/);
		await popup(page).locator('#mi_go').click();
		await expect(popup(page)).toHaveCount(0);
		const after = (await detailOf(orderId)).order;
		expect(after.status).toBe('packed');
		expect(after.moneyLeft?.amountINR ?? 0).toBe(0);
		await expect(page.locator('body')).toContainText('Piece swapped: the first was damaged or torn');
		await expect(page.locator('#money_held')).toHaveCount(0);
	});

	test('held money is used for another item: it is taken off the new order first, and both orders say so', async ({
		page,
	}) => {
		test.setTimeout(120_000);
		const good = await product('o2ikeep', 2);
		const torn = await product('o2iout', 1);
		const instead = { o2inewa: await product('o2inewa', 2), o2inewb: await product('o2inewb', 2) };
		const { orderId, held } = await withMoneyHeld(good, torn);
		const { orderNumber } = (await detailOf(orderId)).order;
		await open(page, orderId);
		await page.locator('#money_held').getByRole('button', { name: 'Use it for another item' }).click();
		await expect(page).toHaveURL(new RegExp(`/order/create\\?heldFrom=${orderId}`));
		// Two items instead of the one, so there is something left to pay after the held money.
		for (const [at, [name, item]] of Object.entries(instead).entries()) {
			await page.locator('#order_search').fill(item.sku);
			// The card of the search before this one may still stand there for a moment.
			const card = page.locator('app-order-product-card');
			await expect(card).toHaveCount(1);
			await expect(card).toContainText(`E2E ${name}`);
			await card.locator('button.add-button:not([disabled])').click();
			await expect(page.locator('.cart-listing li')).toHaveCount(at + 1);
		}
		await page.locator('a.payment-btn', { hasText: /checkout/i }).click();
		await expect(page.locator('#ord_held_alert')).toContainText(`${rupees(held)} is already paid.`);
		await expect(page.locator('#ord_held_alert')).toContainText(orderNumber);
		await expect(page.locator('#ord_held_left')).toBeVisible();
		// Money the buyer has in the wallet (the first case puts some there) stays there: the rest is paid by UPI.
		const wallet = page.locator('#ck_use_wallet');
		if (await wallet.isVisible()) await wallet.uncheck();
		await takeByUpi(page);
		await expect(page.locator('#pay_amount_ck')).not.toHaveValue('');
		await page.locator('#pay_ref_ck').fill('402112345690');
		await shots(page, 'money-left-order');
		await page.locator('button.payment-btn').click();
		await expect(page).toHaveURL(/\/order\/details\//);

		// The new order is paid by the held money first, then by UPI for the rest.
		const newId = new URL(page.url()).pathname.split('/').at(-1) ?? '';
		const made = await api.ok<{
			order: { orderNumber: string; totalINR: number };
			payments: Array<{ method: string; amountINR: number }>;
		}>('GET', `/admin/orders/${newId}`);
		const paid = (method: string) => made.payments.find((payment) => payment.method === method)?.amountINR;
		expect(paid('heldMoney')).toBe(held);
		expect(paid('upi')).toBe(made.order.totalINR - held);
		await expect(page.locator('body')).toContainText('Money held on an earlier order');

		// The first order says what the money became, and holds nothing any more.
		await open(page, orderId);
		await expect(page.locator('#money_used')).toContainText(
			`Used: ${rupees(held)} went to order ${made.order.orderNumber}`,
		);
		await expect(page.locator('table tbody tr', { hasText: torn.sku }).first()).toContainText(
			new RegExp(`Replaced by\\s*${made.order.orderNumber}`),
		);
		await expect(page.locator('#money_held')).toHaveCount(0);
		expect((await detailOf(orderId)).order.moneyLeft?.settledAt).toBeTruthy();
		await shots(page, 'line-trail');
	});

	test('an order no one place can send waits for a manager, then goes from two places with an invoice from each', async ({
		page,
		browser,
	}) => {
		test.setTimeout(180_000);
		const here = await product('o2ihere', 2);
		const there = await product('o2ithere', 0);
		const second = await api.ok<Json>('POST', '/admin/locations', {
			name: `Second place ${run}`,
			shortCode: `T${run.slice(-5).toUpperCase()}`,
			warehouse: true,
			shipsOnline: true,
			address: '12 Park Street',
			city: 'Kolkata',
			pin: '700016',
			stateCode: '19',
		});
		const mode = async (choice: string) => {
			await page.goto(`${ADMIN}/setting/order-routing`);
			await page.locator(`#routing_mode_${choice} input`).check();
			await page.locator('#routing_save').click();
			await expect(page.locator('body')).toContainText('Saved');
		};
		try {
			await stockAt(api, there.variantId, String(second.id), 2);
			await mode('auto_no_split');
			await shots(page, 'routing-setting');
			const orderId = await order(here, there);
			const { orderNumber, totalINR } = (await detailOf(orderId)).order;

			// Pictures 16 and 32: it waits, says which place should send what, and stands on the Worklist.
			await page.goto(`${ADMIN}/worklist`);
			await page.locator('#wl_area_orders').click();
			await expect(page.locator('#wl_table')).toContainText(
				`Order ${orderNumber} waits for a manager: no one shop has every piece`,
			);
			await open(page, orderId);
			await expect(page.locator('body')).toContainText(
				'Not assigned. No one place has both pieces. Suggested: two parcels, one from each place below.',
			);
			await expect(page.locator('[id^="sn_"]')).toHaveCount(0);
			await shots(page, 'waiting-order');
			await page.locator('#ships_from_confirm_plan').click();

			// Picture 7: a note for each place; picture 9: an invoice from each, which add up to what was paid.
			await expect(page.locator('[id^="sn_"]')).toHaveCount(2);
			await shots(page, 'two-places');
			for (const status of ['processing', 'packed']) {
				const open = page.locator('[id^="sn_"]', {
					has: page.getByRole('button', { name: 'Make the tax invoice' }),
				});
				await open.first().locator('table').getByRole('radio', { name: 'Good' }).check();
				await open.first().getByRole('button', { name: 'Make the tax invoice' }).click();
				await popup(page).locator('#mi_go').click();
				await expect(popup(page)).toHaveCount(0);
				expect((await detailOf(orderId)).order.status).toBe(status);
			}
			const invoices = await api.ok<Array<{ id: string; number: string; totalINR: number; locationId: string }>>(
				'GET',
				`/admin/orders/${orderId}/invoices`,
			);
			expect(new Set(invoices.map((invoice) => invoice.locationId)).size).toBe(2);
			expect(invoices.reduce((sum, invoice) => sum + invoice.totalINR, 0)).toBe(totalINR);
			for (const invoice of invoices) await expect(page.locator('body')).toContainText(invoice.number);
			await shots(page, 'two-invoices');

			// Picture 10: the buyer downloads each on their order page, which says why there are two.
			const shopper = await shopAs(browser, BUYER.email);
			await shopper.goto(`${SHOP}/en/account/order/details/${orderNumber}`);
			const papers = shopper.locator('#my_order_papers:visible');
			await expect(papers).toContainText('Your order comes from two of our shops, so it has two invoices.');
			await expect(papers).toContainText('Together they come to what you paid.');
			for (const invoice of invoices) {
				const row = papers.locator('li', { hasText: invoice.number });
				const [file] = await Promise.all([
					shopper.waitForResponse((answer) => answer.url().includes(`/invoices/${invoice.id}/pdf`)),
					row.getByText('Download').click(),
				]);
				expect(file.status()).toBe(200);
				expect(file.headers()['content-type']).toContain('application/pdf');
			}
			await shots(shopper, 'buyer-order');
			await shopper.context().close();

			// Picture 9, its fourth mark: one parcel from each place, and the Shipments card names the place.
			await open(page, orderId);
			await markShipped(page, 'Delhivery', 'DLV4471911', async () => {
				await popup(page).locator('input[id^="parcel_count_"]').nth(1).fill('0');
			});
			await expect(popup(page)).toHaveCount(0);
			const from = page.getByRole('columnheader', { name: 'From', exact: true });
			await expect(from, 'one parcel has left, from one place').toHaveCount(0);
			await page.getByRole('button', { name: /Send another parcel/i }).click();
			await popup(page).locator('#ship_courier').fill('Delhivery');
			await popup(page).locator('#ship_tracking').fill('DLV4471912');
			await popup(page)
				.locator('.modal-footer .btn', { hasText: /Send parcel P2/i })
				.click();
			await expect(popup(page)).toHaveCount(0);
			const parcels = page.locator('table', { has: from }).locator('tbody tr');
			await expect(parcels).toHaveCount(2);
			const main = String((await places()).find((place) => place['id'] === warehouse)?.['name']);
			await expect(parcels.nth(0)).toContainText(main);
			await expect(parcels.nth(1)).toContainText(`Second place ${run}`);
		} finally {
			await mode('auto');
			const row = (await places()).find((place) => place.id === second.id) ?? {};
			const { id, isDefault: _d, people: _p, needsBank: _n, stockValuePaise: _s, ...fields } = row;
			await api.ok('PUT', `/admin/locations/${String(id)}`, {
				...fields,
				shipsOnline: false,
				expectedUpdatedAt: row['updatedAt'],
			});
		}
	});

	test('the panel that says where a piece is stands whole beside its card, in every place a card can have', async ({
		page,
	}) => {
		test.setTimeout(180_000);
		// Five cards: at each size a row that is full and a last row that starts again.
		const copies: Product[] = [];
		for (const nth of [1, 2, 3, 4, 5]) copies.push(await product(`o2ipanel${nth}`, 0));
		const shop = await api.ok<Json>('POST', '/admin/locations', {
			name: `Counter only shop ${run}`,
			shortCode: `C${run.slice(-5).toUpperCase()}`,
			store: true,
			shipsOnline: false,
			address: '14 Park Street',
			city: 'Kolkata',
			pin: '700016',
			stateCode: '19',
		});
		for (const copy of copies) await stockAt(api, copy.variantId, String(shop.id), 1);
		const words = { en: ['Where it is', 'Request it for'], bn: ['কোথায় আছে', 'জন্য চান'] } as const;
		for (const language of ['en', 'bn'] as const) {
			await page.addInitScript((code) => localStorage.setItem('language', JSON.stringify({ code })), language);
			for (const { width, height } of [
				{ width: 1440, height: 1000 },
				{ width: 1440, height: 720 },
				{ width: 820, height: 1180 },
			]) {
				await page.setViewportSize({ width, height });
				await page.goto(`${ADMIN}/order/create`, { waitUntil: 'networkidle' });
				await page.locator('#order_search').fill('o2ipanel');
				const cards = page.locator('app-order-product-card');
				await expect(cards).toHaveCount(copies.length);
				for (let nth = 0; nth < copies.length; nth += 1) {
					const at = `card ${nth + 1}, ${width} × ${height}, ${language}`;
					const panel = cards.nth(nth).locator('.ord-stock-tip');
					await cards.nth(nth).locator('.name').hover();
					await expect(panel, at).toContainText(words[language][0]);
					await expect(panel.locator('a', { hasText: words[language][1] }), at).toBeVisible();
					// Whole: each corner and the end of its link are the panel's own, not cut off and not under anything.
					expect(
						await panel.evaluate((element) => {
							const box = element.getBoundingClientRect();
							const link = element.querySelector('a.txt-primary')?.getBoundingClientRect();
							return [
								[box.left + 12, box.top + 12],
								[box.right - 12, box.top + 12],
								[box.left + 12, box.bottom - 12],
								[box.right - 12, box.bottom - 12],
								[(link?.right ?? -1) - 3, (link?.bottom ?? -1) - 6],
							].map(([x, y]) => element.contains(document.elementFromPoint(Number(x), Number(y))));
						}),
						at,
					).toEqual([true, true, true, true, true]);
					await page.keyboard.press('Escape');
					await expect(panel, at).toHaveCount(0);
				}
			}
		}
	});

	test('one invoice in two parcels: a delivery challan with each, and the extra charge on a supplementary invoice', async ({
		page,
	}) => {
		test.setTimeout(120_000);
		const first = await product('o2ip1', 2);
		const later = await product('o2ip2', 2);
		const orderId = await order(first, later);
		let [note] = await notesOf(orderId);
		for (const row of note?.rows ?? [])
			note = await markPiece(api, orderId, note as StockOutNote, row.rowId, { check: 'good' });
		await api.ok('POST', `/admin/orders/${orderId}/stock-out-notes/${note?.id}/invoice`, {
			revision: note?.revision,
			moneyLeft: 'hold',
		});
		await open(page, orderId);

		// The first parcel leaves with one of the two pieces, and the buyer is asked ₹80 more for the second.
		await markShipped(page, 'DTDC', 'D47512398', async () => {
			await popup(page).locator('input[id^="parcel_count_"]').nth(1).fill('0');
			await popup(page).locator('#parcel_extra').fill('80');
		});
		await expect(popup(page)).toHaveCount(0);
		await page.getByRole('button', { name: /Send another parcel/i }).click();
		await popup(page).locator('#ship_courier').fill('Delhivery');
		await popup(page).locator('#ship_tracking').fill('14329987650012');
		// The ₹80 isn't paid: the parcel goes once somebody says it may, and the money stays due on the order.
		const send = popup(page).locator('.modal-footer .btn', { hasText: /Send parcel P2/i });
		await expect(send).toBeDisabled();
		await popup(page).locator('#parcel_send_anyway').check();
		await send.click();
		await expect(popup(page)).toHaveCount(0);

		// Picture 17: a delivery challan with each parcel, and the charge on a paper of its own.
		await expect(page.locator('body')).toContainText(
			/Billed on supplementary invoice DN\/\S+, for tax invoice TI\/\S+/,
		);
		const challans = page.locator('app-order-parcel-challans:visible');
		await expect(challans).toHaveCount(2);
		for (const at of [0, 1]) {
			await expect(challans.nth(at)).toContainText(/DC\/\S+/);
			// Pictures 23: the print is a PDF.
			const [print] = await Promise.all([
				page.waitForResponse((answer) => answer.url().includes('/delivery-challans/')),
				challans.nth(at).getByTitle('Print').click(),
			]);
			expect(print.status()).toBe(200);
			expect(print.headers()['content-type']).toContain('application/pdf');
		}
		const extra = await withDatabase((db) => db.collection('debitNotes').findOne({ orderId }));
		expect(extra?.['totalINR'], 'the supplementary invoice').toBe(80);
		await shots(page, 'parcels-challan');
	});

	test('a coupon that leaves paise: the whole rupee asked and the Round off row, from both checkouts to the invoice', async ({
		page,
		browser,
	}) => {
		test.setTimeout(180_000);
		const priced = await product('o2ipaise', 4);
		// 7% off ₹1,999 is ₹139.93, so ₹1,859.07 is left: seven paise go down.
		await withDatabase(async (db) => {
			await db.collection('products').updateOne({ _id: priced.id as never }, { $set: { basePriceINR: 1999 } });
			await db
				.collection('productVariants')
				.updateOne({ _id: priced.variantId as never }, { $set: { priceINR: 1999 } });
		});
		const code = `PAISE${run.toUpperCase()}`;
		await api.ok('POST', '/admin/coupons', {
			code,
			title: 'Seven percent',
			kind: 'percentOff',
			value: 7,
			usesPerCustomer: null,
			includeSaleItems: true,
		});

		// Picture 28: staff's checkout.
		await page.goto(`${ADMIN}/order/create`);
		await page.waitForLoadState('networkidle');
		await page.locator('app-order-buyer-card .select2-selection').click();
		await typeInPicker(page, COUPON_BUYER.email);
		await page.locator('.select2-results__option', { hasText: COUPON_BUYER.email }).click();
		await page.locator('#order_search').fill(priced.sku);
		await expect(page.locator('app-order-product-card')).toHaveCount(1);
		await page.locator('app-order-product-card button.add-button:not([disabled])').click();
		await expect(page.locator('.cart-listing li')).toHaveCount(1);
		await page.locator('a.payment-btn', { hasText: /checkout/i }).click();
		await page.getByText('Apply a coupon').click();
		await popup(page).getByLabel('Coupon code').fill(code);
		await popup(page).getByLabel('Coupon code').press('Enter');
		await expect(page.locator('#ord_round_off')).toContainText('− ₹0.07');
		await shots(page, 'admin-checkout');

		// Pictures 25 and 26: the shopper's own checkout says the same, before anything is placed.
		const shopper = await shopAs(browser, COUPON_BUYER.email);
		await shopper.goto(`${SHOP}/en/product/${priced.slug}`);
		const add = (await buyBoxReady(shopper)).locator('button', { hasText: /add to cart/i }).first();
		await Promise.all([
			shopper.waitForResponse((answer) => answer.url().includes('/cart/current/lines')),
			add.click(),
		]);
		await shopper.goto(`${SHOP}/en/checkout`);
		await shopper.waitForLoadState('networkidle');
		await shopper.locator('.coupon-box input').fill(code);
		await shopper.locator('.coupon-box .btn-apply').click();
		await expect(shopper.locator('#chk_round_off_row')).toContainText('₹0.07');
		await shots(shopper, 'shop-checkout');

		// The order, its tax invoice and the buyer's page each ask the whole rupee and show the seven paise.
		const orderId = await placeOrder(api, {
			buyer: { kind: 'person', customerId: COUPON_BUYER.customerId },
			savedAddressId: COUPON_BUYER.savedAddressId,
			productId: priced.id,
			couponCodes: [code],
		});
		const { orderNumber, totalINR } = (await detailOf(orderId)).order;
		expect(Number.isInteger(totalINR), `the order asks ${totalINR}`).toBe(true);
		await packFromNotes(api, orderId);
		const invoice = await withDatabase((db) => db.collection('taxInvoices').findOne({ orderId }));
		expect(invoice?.['totalINR']).toBe(totalINR);
		expect(invoice?.['roundOffINR']).toBe(-0.07);
		await open(page, orderId);
		await expect(page.locator('#ord_round_off')).toContainText('− ₹0.07');
		await shots(page, 'admin-order');
		await shopper.goto(`${SHOP}/en/account/order/details/${orderNumber}`);
		await expect(shopper.locator('body')).toContainText('Round off');
		await shots(shopper, 'shop-order');
		await shopper.context().close();
	});
});
