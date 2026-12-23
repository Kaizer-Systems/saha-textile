import { expect, test, type BrowserContext, type Page } from '@playwright/test';

import { AdminApi, ensureShopMakesTaxInvoices, giveHsnAndCost, indianToday, type Json } from './business-setup';
import { ADMIN, ADMIN_STATE, API_URL } from './support';

/**
 * Settings › Features › Tax invoices switched off (owner, 23 Dec 2026: "Tax invoices are obviously required"). An order
 * reaches Packed one way only: stock-out note, tax invoice, Packed. With the switch off a paid order's note can be
 * checked but not invoiced, and the order page says so in two places: an amber line on the note and the greyed Packed
 * step of Update status, each with the way to Settings › Features for a person who may switch it on and plain words
 * for one who may not. The Worklist's Setup to finish has a row for it. The server refuses both ways to Packed.
 *
 * It switches Tax invoices off for the whole shop, so it runs in the `admin-tax-invoices` project (one file at a time,
 * after the specs that pack orders) and switches it on again at its end.
 */

const run = Date.now().toString(36);
const PRODUCT = 'prd_1001';

type Features = { rows: Array<{ key: string; on: boolean }>; updatedAt: string | null };

async function switchTaxInvoices(api: AdminApi, on: boolean): Promise<void> {
	const features = await api.ok<Features>('GET', '/admin/company/features');
	if (features.rows.find((row) => row.key === 'tax_invoices')?.on === on) return;
	const wanted = Object.fromEntries(features.rows.map((row) => [row.key, row.key === 'tax_invoices' ? on : row.on]));
	await api.ok('PUT', '/admin/company/features', { on: wanted, expectedUpdatedAt: features.updatedAt });
}

/** A paid order for one saree, placed by staff for a shopper of this run; its id. */
async function paidOrder(api: AdminApi): Promise<string> {
	const mobile = `9${String(Date.now()).slice(-9)}`;
	const name = 'Ananya Taxoff';
	const address = {
		fullName: name,
		line1: '3 Southern Avenue',
		city: 'Kolkata',
		state: 'West Bengal',
		subdivisionCode: 'WB',
		postalCode: '700029',
		countryCode: 'IN',
		mobile: { countryCallingCode: '91', number: mobile },
	};
	const customer = await api.ok('POST', '/admin/customers', {
		displayName: name,
		email: `ananya-taxoff-${run}@example.test`,
		phone: `+91 ${mobile}`,
		activationChannels: ['email'],
	});
	await api.ok('POST', `/admin/customers/${customer.id}/address-book`, {
		...address,
		label: 'Home',
		isDefault: true,
	});
	const saved = await api.ok<Array<{ id: string }>>(
		'GET',
		`/admin/orders/buyer-addresses?kind=person&id=${customer.id}`,
	);
	const body = (amountINR: number) => ({
		cart: {
			buyer: { kind: 'person', customerId: customer.id },
			currency: 'INR',
			lines: [{ productId: PRODUCT, variationId: null, quantity: 1, addons: [] }],
		},
		billing: null,
		indianInvoiceAddress: null,
		couponCodes: [],
		payment: {
			method: 'manual',
			payment: {
				method: 'upi',
				amountINR,
				reference: '402112345678',
				receivedOn: indianToday(),
				received: true,
				note: null,
				proofMediaId: null,
				collector: null,
				collectedBy: null,
			},
		},
		comment: null,
		idempotencyKey: `e2e-taxoff-${run}-${amountINR}`,
		delivery: { kind: 'saved', savedAddressId: saved[0]?.id },
	});
	const quote = await api.ok<{ totals: { totalINR: number } }>('POST', '/admin/orders/checkout/quote', body(1));
	const placed = await api.ok<Json & { order?: { id: string } }>(
		'POST',
		'/admin/orders',
		body(quote.totals.totalINR),
	);
	return placed.order?.id ?? (placed.id as string);
}

interface Note {
	id: string;
	revision: number;
	rows: Array<{ rowId: string }>;
}

/** The order page with its stock-out note drawn. */
async function openOrder(page: Page, orderId: string, noteId: string): Promise<void> {
	await page.goto(`${ADMIN}/order/details/${orderId}`);
	await expect(page.locator(`#sn_${noteId}`).first()).toBeVisible();
}

/** Update status, its list open: the Packed step as the list shows it. */
async function packedStep(page: Page) {
	await page.getByRole('button', { name: /Update status/i }).click();
	await page.locator('.modal-content #order_status_to .select2-selection').click();
	return page.locator('.select2-results__option', { hasText: /^\s*Packed/ });
}

test.describe('Tax invoices switched off: the order page, Update status and the Worklist', () => {
	test.describe.configure({ mode: 'serial' });

	let context: BrowserContext;
	let api: AdminApi;
	let orderId = '';
	let note: Note;

	test.beforeAll(async ({ browser }) => {
		context = await browser.newContext({ storageState: ADMIN_STATE });
		api = new AdminApi(context.request);
		await ensureShopMakesTaxInvoices(api);
		// What an invoice asks of the piece before it asks about the switch: an HSN code and a recorded cost.
		await giveHsnAndCost([PRODUCT], `taxoff_${run}`);
		orderId = await paidOrder(api);
		// Its stock-out note is made once the order is being worked on.
		const placed = await api.ok<{ order: { revision: number } }>('GET', `/admin/orders/${orderId}`);
		await api.ok('POST', `/admin/orders/${orderId}/status`, { to: 'processing', revision: placed.order.revision });
		[note] = await api.ok<Note[]>('GET', `/admin/orders/${orderId}/stock-out-notes`);
		expect(note?.id, 'the paid order’s stock-out note').toBeTruthy();
		await switchTaxInvoices(api, false);
	});

	test.afterAll(async () => {
		try {
			await switchTaxInvoices(api, true);
		} finally {
			await context.close();
		}
	});

	test('the server packs nothing: Packed is refused with its reason, and so is the note’s tax invoice', async () => {
		const detail = await api.ok<{
			taxInvoicesOff?: boolean;
			order: { revision: number };
			allowedNext: Array<{ to: string; allowed: boolean; reason: string | null }>;
		}>('GET', `/admin/orders/${orderId}`);
		expect(detail.taxInvoicesOff).toBe(true);
		expect(detail.allowedNext.find((step) => step.to === 'packed')).toMatchObject({
			allowed: false,
			reason: 'taxInvoicesOff',
		});
		const packed = await api.try('POST', `/admin/orders/${orderId}/status`, {
			to: 'packed',
			revision: detail.order.revision,
		});
		expect(packed.status).toBeGreaterThanOrEqual(400);
		expect(JSON.stringify(packed.body)).toContain('taxInvoicesOff');
		// The piece can still be checked; the invoice waits for the switch.
		const checked = await api.ok<Note>(
			'PUT',
			`/admin/orders/${orderId}/stock-out-notes/${note.id}/rows/${note.rows[0]?.rowId}`,
			{ check: 'good', revision: note.revision },
		);
		note = checked;
		const invoice = await api.try('POST', `/admin/orders/${orderId}/stock-out-notes/${note.id}/invoice`, {
			revision: note.revision,
			moneyLeft: 'hold',
		});
		expect(invoice.status).toBeGreaterThanOrEqual(400);
		expect(JSON.stringify(invoice.body)).toContain('tax_invoices_off');
	});

	test('a person who may switch it on gets the way to Settings › Features, on the note and in Update status', async ({
		page,
	}) => {
		await openOrder(page, orderId, note.id);
		const line = page.locator(`#sn_invoices_off_${note.id}`).first();
		await expect(line).toContainText(
			'Tax invoices are switched off, so this order can’t be invoiced or packed yet. Switch them on in Settings › Features, then make the tax invoice here.',
		);
		await expect(line.locator('a.btn')).toHaveAttribute('href', /\/setting\/features$/);
		// Every piece is checked, and the invoice still waits.
		await expect(
			page.locator(`#sn_${note.id}`).first().getByRole('button', { name: 'Make the tax invoice' }),
		).toBeDisabled();

		const packed = await packedStep(page);
		await expect(packed).toHaveAttribute('aria-disabled', 'true');
		await expect(packed).toContainText(
			'Switch on Tax invoices in Settings › Features, then make the tax invoice from the stock-out note',
		);
	});

	test('a person who may not gets plain words and no link', async ({ page }) => {
		// The same order, read by someone without Edit company: what they hold comes with the admin's own details.
		await page.route(`${API_URL}/auth/admin/me`, async (route) => {
			const response = await route.fetch();
			const me = (await response.json()) as { permissions: string[] };
			await route.fulfill({
				response,
				json: { ...me, permissions: me.permissions.filter((code) => code !== 'company.edit') },
			});
		});
		await openOrder(page, orderId, note.id);
		const line = page.locator(`#sn_invoices_off_${note.id}`).first();
		await expect(line).toContainText(
			'Tax invoices are switched off, so this order can’t be invoiced or packed yet. Ask an Administrator to switch them on in Settings › Features.',
		);
		await expect(line.locator('a')).toHaveCount(0);

		const packed = await packedStep(page);
		await expect(packed).toHaveAttribute('aria-disabled', 'true');
		await expect(packed).toContainText(
			'Tax invoices are switched off. Ask an Administrator to switch them on in Settings › Features',
		);
	});

	test('the Worklist’s Setup to finish has its row, which opens Settings › Features', async ({ page }) => {
		const rows = await api.ok<Array<{ id: string; params: { check?: string } }>>('GET', '/admin/worklist');
		const row = rows.find((item) => item.params.check === 'tax_invoices_off');
		expect(row?.id, 'the setup row').toBeTruthy();

		await page.goto(`${ADMIN}/worklist`);
		const open = page.locator(`[id="wl_open_${row?.id}"]`);
		await expect(page.locator('#wl_table tr', { has: open })).toContainText(
			'Tax invoices: switched off, so orders can’t be invoiced or packed and the counter can’t sell. Switch them on in Settings › Features',
		);
		await open.click();
		await expect(page).toHaveURL(/\/setting\/features/);
	});

	test('switched on again, the row is gone and Packed is no longer held by the switch', async () => {
		await switchTaxInvoices(api, true);
		const rows = await api.ok<Array<{ params: { check?: string } }>>('GET', '/admin/worklist');
		expect(rows.some((item) => item.params.check === 'tax_invoices_off')).toBe(false);
		const detail = await api.ok<{
			taxInvoicesOff?: boolean;
			allowedNext: Array<{ to: string; reason: string | null }>;
		}>('GET', `/admin/orders/${orderId}`);
		expect(detail.taxInvoicesOff ?? false).toBe(false);
		expect(detail.allowedNext.find((step) => step.to === 'packed')?.reason).not.toBe('taxInvoicesOff');
	});
});
