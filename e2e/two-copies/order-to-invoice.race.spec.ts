import { expect, test } from '@playwright/test';

import { AdminApi, ensureShopMakesTaxInvoices, giveHsnAndCost, type Json } from '../business-setup';
import { withDatabase } from '../database';
import { STAINED, markPiece, placeOrder, stockAt, type StockOutNote } from '../order-steps';
import { copyProduct } from '../product-copy';
import { adminOnEveryCopy, needTwoCopies, raceAtOnce, type CopyApi } from './copies';
import { count, orderOf, run } from './selling';

/**
 * The steps from a paid order to its tax invoice, each sent to both API copies at the same moment, as two people at the
 * shelf or a double press can: a mark on a piece, "Make the tax invoice" and giving back the money left. Each leaves one
 * mark, one invoice with one number, one sale of the pieces and one refund. The case after them sends two different
 * notes of one order together, which are both right: each place gets its invoice and the two add up to the order.
 */

/** A seeded customer with a saved address, whom no other spec buys for. */
const BUYER = { customerId: 'cus_seed_044', savedAddressId: 'addr_seed_044' };

/** The statuses of a race's answers, smallest first. */
const statusesOf = (results: Array<{ ok: boolean; value?: { status: number }; error?: unknown }>) =>
	results
		.map((result) => (result.ok ? (result.value as { status: number }).status : String(result.error)))
		.sort((a, b) => Number(a) - Number(b));

/** The refusal of a step somebody else took: over an older revision (409), or already done as it was read (400). */
const TOO_LATE = [400, 409];

/** One copy did it; the other was told that the note or the order had moved on. */
function oneDidIt(statuses: Array<number | string>): void {
	expect(statuses, `answers: ${statuses.join(', ')}`).toHaveLength(2);
	expect(Number(statuses[0]), `answers: ${statuses.join(', ')}`).toBeLessThan(300);
	expect(TOO_LATE, `answers: ${statuses.join(', ')}`).toContain(statuses[1]);
}

interface Held {
	moneyLeft?: { amountINR: number; settledAt?: string | null } | null;
	totalINR: number;
	status: string;
}

test.describe('from a paid order to its tax invoice across two API copies', () => {
	test.describe.configure({ mode: 'serial' });
	test.beforeEach(needTwoCopies);

	let copies: CopyApi[] = [];
	let dispose = async () => {};
	let api: AdminApi;
	let warehouse = '';
	let good: { id: string; variantId: string };
	let torn: { id: string; variantId: string };
	let orderId = '';

	const notes = () => api.ok<StockOutNote[]>('GET', `/admin/orders/${orderId}/stock-out-notes`);
	const held = async () => (await orderOf(copies[0] as CopyApi, orderId)).order as unknown as Held;
	/** The same request to both copies at once. */
	const both = async (method: 'POST' | 'PUT', path: string, bodies: [Json, Json]) =>
		statusesOf(
			await raceAtOnce(2, (index) => (copies[index] as CopyApi).call(method, path, { data: bodies[index] })),
		);

	test.beforeAll(async () => {
		test.setTimeout(180_000);
		const signedIn = await adminOnEveryCopy();
		({ copies, dispose } = signedIn);
		api = new AdminApi(signedIn.context);
		await ensureShopMakesTaxInvoices(api);
		const places = await api.ok<Json[] | { items: Json[] }>('GET', '/admin/locations');
		const from = (Array.isArray(places) ? places : places.items).find((row) => row['isDefault']);
		warehouse = String(from?.id);
		good = await copyProduct('racegood', 0);
		torn = await copyProduct('racetorn', 0);
		for (const product of [good, torn]) await stockAt(api, product.variantId, warehouse, 4);
		await giveHsnAndCost([good.id, torn.id], `race_o2i_${run}`);
		orderId = await placeOrder(api, {
			buyer: { kind: 'person', customerId: BUYER.customerId },
			savedAddressId: BUYER.savedAddressId,
			productId: good.id,
			also: [{ productId: torn.id }],
		});
	});
	test.afterAll(() => dispose());

	test('the note is opened on both copies at once: one note, with one number', async () => {
		const path = `/admin/orders/${orderId}/stock-out-notes`;
		const answers = await raceAtOnce(2, (index) => (copies[index] as CopyApi).call('GET', path));
		const read = answers.map((answer) => (answer as { value: { body: StockOutNote[] } }).value.body);
		expect(read.map((list) => list.length)).toEqual([1, 1]);
		expect(read[0]?.[0]?.id).toBe(read[1]?.[0]?.id);
		expect(await count('stockOutNotes', { orderId })).toBe(1);
	});

	test('one piece marked Good on one copy and Can’t go on the other: one mark stands, the other is told', async () => {
		const [note] = await notes();
		const row = note?.rows.find((piece) => piece.variantId === torn.variantId);
		const path = `/admin/orders/${orderId}/stock-out-notes/${note?.id}/rows/${row?.rowId}`;
		oneDidIt(
			await both('PUT', path, [
				{ check: 'good', revision: note?.revision },
				{ ...STAINED, revision: note?.revision },
			]),
		);
		const [after] = await notes();
		expect(after?.revision).toBe((note?.revision ?? 0) + 1);
	});

	test('"Make the tax invoice" on both copies at once: one invoice, one sale of each piece, the money held once', async () => {
		let [note] = await notes();
		for (const row of note?.rows ?? [])
			note = await markPiece(
				api,
				orderId,
				note as StockOutNote,
				row.rowId,
				row.variantId === torn.variantId ? STAINED : { check: 'good' },
			);
		const body = { revision: note?.revision, moneyLeft: 'hold' };
		const path = `/admin/orders/${orderId}/stock-out-notes/${note?.id}/invoice`;
		oneDidIt(await both('POST', path, [body, body]));
		// Both again, later: the note is a tax invoice already.
		for (const status of await both('POST', path, [body, body])) expect(TOO_LATE).toContain(status);

		expect(await count('taxInvoices', { orderId }), 'tax invoices').toBe(1);
		expect(
			await count('inventoryLedger', { referenceId: orderId, variantId: good.variantId, source: 'order_placed' }),
			'sales of the good piece',
		).toBe(1);
		const order = await held();
		expect(order.status).toBe('packed');
		const invoice = await withDatabase((db) => db.collection('taxInvoices').findOne({ orderId }));
		expect(order.moneyLeft?.amountINR, 'held for the buyer').toBe(order.totalINR - Number(invoice?.['totalINR']));
	});

	test('the money left given to the wallet on both copies at once goes there once', async () => {
		const { order } = await orderOf(copies[0] as CopyApi, orderId);
		const body = {
			revision: order.revision,
			refund: {
				how: 'wallet',
				buyerAsked: { how: 'whatsapp', words: 'Please keep it in my wallet' },
			},
		};
		oneDidIt(await both('POST', `/admin/orders/${orderId}/money-left/refund`, [body, body]));
		expect(await count('walletEntries', { orderId, kind: 'refund' }), 'wallet refund entries').toBe(1);
		const left = (await held()).moneyLeft;
		expect(left?.settledAt, 'the money left is given back').toBeTruthy();
	});

	test('the notes of two places made into invoices at the same moment: one each, and together what was paid', async () => {
		test.setTimeout(90_000);
		const second = await api.ok<Json>('POST', '/admin/locations', {
			name: `Second place ${run}`,
			shortCode: `O${run.slice(-5).toUpperCase()}`,
			warehouse: true,
			shipsOnline: true,
			address: '12 Park Street',
			city: 'Kolkata',
			pin: '700016',
			stateCode: '19',
		});
		try {
			orderId = await placeOrder(api, {
				buyer: { kind: 'person', customerId: BUYER.customerId },
				savedAddressId: BUYER.savedAddressId,
				productId: good.id,
				also: [{ productId: torn.id }],
			});
			const { order } = await orderOf(copies[0] as CopyApi, orderId);
			const lines = order['lines'] as Array<{ lineId: string; productId: string }>;
			await stockAt(api, torn.variantId, String(second.id), 2);
			await api.ok('POST', `/admin/orders/${orderId}/ships-from`, {
				locationId: null,
				lines: Object.fromEntries(
					lines.map((line) => [line.lineId, line.productId === torn.id ? String(second.id) : warehouse]),
				),
				revision: order.revision,
			});
			const ready: StockOutNote[] = [];
			for (const open of await notes()) {
				let note = open;
				for (const row of open.rows) note = await markPiece(api, orderId, note, row.rowId, { check: 'good' });
				ready.push(note);
			}
			expect(ready.map((note) => note.locationId).sort()).toEqual([warehouse, String(second.id)].sort());
			const answers = statusesOf(
				await raceAtOnce(2, (index) =>
					(copies[index] as CopyApi).call(
						'POST',
						`/admin/orders/${orderId}/stock-out-notes/${ready[index]?.id}/invoice`,
						{ data: { revision: ready[index]?.revision, moneyLeft: 'hold' } },
					),
				),
			);
			// Each is right by itself; one saved after the other's order, so it is made again over it.
			for (const status of answers) expect(Number(status), `answers: ${answers.join(', ')}`).toBeLessThan(300);
			const made = await withDatabase((db) => db.collection('taxInvoices').find({ orderId }).toArray());
			expect(new Set(made.map((invoice) => String(invoice['number']))).size).toBe(2);
			const after = await held();
			expect(after.status).toBe('packed');
			expect(made.reduce((sum, invoice) => sum + Number(invoice['totalINR']), 0)).toBe(after.totalINR);
		} finally {
			// Online orders of the other races keep going from the first warehouse.
			const rows = await api.ok<Json[] | { items: Json[] }>('GET', '/admin/locations');
			const place = (Array.isArray(rows) ? rows : rows.items).find((row) => row.id === second.id) ?? {};
			const { id, isDefault: _d, people: _p, needsBank: _n, stockValuePaise: _s, ...fields } = place;
			await api.ok('PUT', `/admin/locations/${String(id)}`, {
				...fields,
				shipsOnline: false,
				expectedUpdatedAt: place['updatedAt'],
			});
		}
	});
});
