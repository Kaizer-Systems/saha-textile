import { expect, type Locator, type Page } from '@playwright/test';

import { type AdminApi, indianToday, type Json, UPI_METHOD } from './business-setup';
import { withDatabase } from './database';
import { ADMIN, openDropdown, pickFrom, typeInPicker } from './support';

/**
 * An order worked through the admin API, for the specs that look at what comes after: placed for one piece, packed from
 * its stock-out notes, and moved along. The screens that do the same are walked by `orders.admin.spec.ts` and
 * `split-shipments.admin.spec.ts`.
 */

/** A stock-out note as the order page reads it: its pieces and the revision a write is made over. */
export interface StockOutNote {
	id: string;
	status: string;
	revision: number;
	locationId: string;
	rows: Array<{ rowId: string; variantId: string; check: string }>;
}

/** Who buys, and where it goes: a person's or a business's saved address. */
export interface OrderFor {
	buyer: { kind: 'person'; customerId: string } | { kind: 'business'; businessId: string };
	savedAddressId: string;
	productId: string;
	/** Other products on the same order, one piece of each unless said. */
	also?: Array<{ productId: string; quantity?: number }>;
	couponCodes?: string[];
	/** Rupees unless said. */
	currency?: string;
}

/** A UPI payment staff took for the whole amount, with its reference. */
export const paidByUpi = (amountINR: number): Json => ({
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
});

/** A cheque for the whole amount, already in the bank, with its number. */
export const paidByCheque = (amountINR: number): Json => ({
	method: 'manual',
	payment: {
		method: 'bankTransfer',
		amountINR,
		reference: 'Cheque 004512',
		receivedOn: indianToday(),
		received: true,
		note: null,
		proofMediaId: null,
		collector: null,
		collectedBy: null,
	},
});

/**
 * An order for one piece, with the other products asked for, placed by staff; its id. It is paid in full by UPI, at the total the checkout's quote gives,
 * unless another payment is given: one worked from that total, or one of its own.
 */
export async function placeOrder(
	api: AdminApi,
	order: OrderFor,
	payment: Json | ((totalINR: number) => Json) = paidByUpi,
): Promise<string> {
	const paid = (totalINR: number) => (typeof payment === 'function' ? payment(totalINR) : payment);
	const body = (pay: Json) => ({
		cart: {
			buyer: order.buyer,
			currency: order.currency ?? 'INR',
			lines: [{ productId: order.productId }, ...(order.also ?? [])].map((line) => ({
				productId: line.productId,
				variationId: null,
				quantity: 'quantity' in line ? (line.quantity ?? 1) : 1,
				addons: [],
			})),
		},
		billing: null,
		indianInvoiceAddress: null,
		couponCodes: order.couponCodes ?? [],
		payment: pay,
		comment: null,
		idempotencyKey: `e2e-order-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`,
		delivery: { kind: 'saved', savedAddressId: order.savedAddressId },
	});
	const quote = await api.ok<{ totals: { totalINR: number } }>('POST', '/admin/orders/checkout/quote', body(paid(1)));
	const placed = await api.ok<Json & { order?: { id: string } }>(
		'POST',
		'/admin/orders',
		body(paid(quote.totals.totalINR)),
	);
	return placed.order?.id ?? (placed.id as string);
}

/**
 * Picks the shop's own UPI on a payment screen. In a shop with one location the screen knows where the money is taken; with
 * more of them, which another spec may add at any moment, someone on "All locations" says it first. "Not at a store"
 * stands in that list whatever the shop's locations are (a warehouse is not among them), and it is what this payment is:
 * sent to the UPI ID on the shop's invoices.
 */
export async function takeByUpi(on: Page | Locator, form: 'pay_ck' | 'pay' | 'receipt' = 'pay_ck'): Promise<void> {
	const where = on.locator(`#${form}_place`);
	// Create order draws its own cards; the pop-ups share theirs.
	const upi = on.locator(form === 'pay_ck' ? `#pay_${UPI_METHOD}` : `#${form}_method_${UPI_METHOD}`);
	await expect(where.or(upi).first()).toBeVisible();
	if (await where.isVisible()) await pickFrom(where, 'Not at a store');
	await upi.check();
}

/**
 * The buyer's list on Create order. It has no name of its own, so it is found by the field it stands in, whose label
 * offers "Add customer" or "Add business"; the currency stands beside it as the same kind of list.
 */
export const buyerList = (page: Page): Locator =>
	page
		.locator('app-order-buyer-card .col-xl-4', { has: page.locator('#order_add_customer, #order_add_business') })
		.locator('select2');

/** Picks the buyer on Create order by email, from the row that shows `shown`. A closed list keeps its search box too. */
export async function pickBuyer(page: Page, email: string, shown = email): Promise<void> {
	const buyers = buyerList(page);
	await openDropdown(buyers);
	await typeInPicker(page, email, buyers.locator('.select2-search__field'));
	await buyers.locator('.select2-results__option', { hasText: shown }).click();
}

/**
 * Create order on its screens, up to its last button: one piece for a seeded shopper, paid in full by UPI. Hands back
 * the button that places it.
 */
export async function checkoutByUpi(page: Page, customerId: string, reference: string): Promise<Locator> {
	await page.goto(`${ADMIN}/order/create`);
	await page.waitForLoadState('networkidle');
	const buyer = await withDatabase((db) => db.collection('customers').findOne({ _id: customerId as never }));
	await pickBuyer(page, String(buyer?.['email']));
	await page.locator('app-order-product-card button.add-button:not([disabled])').first().click();
	await expect(page.locator('.cart-listing li')).toHaveCount(1);
	await page.locator('a.payment-btn', { hasText: /checkout/i }).click();
	await takeByUpi(page);
	await expect(page.locator('#pay_amount_ck')).not.toHaveValue('');
	await page.locator('#pay_ref_ck').fill(reference);
	return page.locator('button.payment-btn');
}

/** Pieces of a product put at a place, as a recount found them: a correction, never a purchase. */
export async function stockAt(api: AdminApi, variantId: string, locationId: string, quantity: number): Promise<void> {
	await api.ok('POST', '/admin/stock/adjustments', {
		variantId,
		action: 'add',
		quantity,
		reasonCode: 'manual_recount_correction',
		note: 'Pieces for this test',
		requestKey: `e2e-stock-${variantId}-${locationId}`,
		locationId,
	});
}

/** One mark on a stock-out note's piece, over the note as it was read; the note after it. */
export const markPiece = (
	api: AdminApi,
	orderId: string,
	note: StockOutNote,
	rowId: string,
	mark: Json,
): Promise<StockOutNote> =>
	api.ok('PUT', `/admin/orders/${orderId}/stock-out-notes/${note.id}/rows/${rowId}`, {
		...mark,
		revision: note.revision,
	});

/** A piece with a stain, left out of its order. */
export const STAINED = { check: 'cant_go', reason: 'stained', comment: 'Tea stain on the pallu', outcome: 'leave_out' };

/** One step of an order's status, over its newest revision. */
export async function moveOrder(api: AdminApi, orderId: string, to: string, extra: Json = {}): Promise<void> {
	const { order } = await api.ok<{ order: { revision: number } }>('GET', `/admin/orders/${orderId}`);
	await api.ok('POST', `/admin/orders/${orderId}/status`, { to, revision: order.revision, ...extra });
}

/**
 * Packed comes from the order's stock-out notes (Order to Invoice): each piece is marked Good on the note of the place
 * it goes from, and the note's tax invoice, made for the good pieces with any money left held, makes the order Packed
 * once every note is invoiced. Nothing else packs an order.
 */
export async function packFromNotes(api: AdminApi, orderId: string): Promise<void> {
	const notes = `/admin/orders/${orderId}/stock-out-notes`;
	for (const listed of await api.ok<StockOutNote[]>('GET', notes)) {
		if (listed.status !== 'open') continue;
		let note = listed;
		for (const row of listed.rows) {
			if (row.check !== 'unchecked') continue;
			note = await api.ok<StockOutNote>('PUT', `${notes}/${note.id}/rows/${row.rowId}`, {
				check: 'good',
				revision: note.revision,
			});
		}
		await api.ok('POST', `${notes}/${note.id}/invoice`, { revision: note.revision, moneyLeft: 'hold' });
	}
}
