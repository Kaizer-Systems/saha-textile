import { randomUUID } from 'node:crypto';

import {
	MongoAdminOrderRepository,
	MongoStockOutNoteRepository,
	MongoTaxInvoiceRepository,
	MongoTransactionManager,
	OrderModel,
	StockOutNoteModel,
	TaxInvoiceModel,
	buildMongoConfig,
	connectMongo,
	disconnectMongo,
} from '@saha-textile/adapters-db-mongo';
import { Order, type StockOutNote } from '@saha-textile/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { raceAtOnce } from '../../../scripts/test-support/race.mjs';
import { InvoicesService } from '../src/invoicing/invoices.service';
import { NoteInvoiceService } from '../src/stock-out-notes/note-invoice.service';
import { hsnRateTemplates } from './hsn-rates-memory';

/**
 * The tax invoices of one whole-rupee order, made at the same moment by several API copies, on the real replica set.
 * Each invoice's total is the order's running total rounded, less the invoices before it, so two of them must never
 * read the same invoices before them. What keeps them in turn is the order itself: "Make the tax invoice" reads the
 * order and its invoices inside the transaction that saves the order over its revision, so the slower one is made
 * again after the faster, or refused ("order_changed") and pressed again.
 *
 * The orders, stock-out notes, tax invoices and transactions are the real repositories; the numbers here never share a
 * counter, so nothing but the order keeps the invoices in turn. Every record has an id of its own run, and is left in
 * this test database.
 *
 *   node scripts/secrets/test-login.mjs run saha_textile_it_s11 -- pnpm --filter @saha-textile/api exec vitest run test/invoices-running-total-replica-set.test.ts
 */
process.env.MONGODB_DB_NAME = 'saha_textile_it_s11_running_total';

function hasMongoEnv(): boolean {
	if (process.env.RUN_DB_IT !== '1') return false;
	try {
		buildMongoConfig();
		return true;
	} catch {
		return false;
	}
}

const NOW = new Date('2026-12-24T07:00:00.000Z');
const OWNER = { userId: 'adm_1', permissions: ['order.check', 'order.invoice'] } as never;
const address = {
	fullName: 'Priya Sharma',
	line1: '10 Sample Street',
	city: 'Kolkata',
	state: 'West Bengal',
	postalCode: '700016',
	country: 'IN',
};

describe.skipIf(!hasMongoEnv())('tax invoices of one order made at once, on the replica set', () => {
	const orders = new MongoAdminOrderRepository();
	const notes = new MongoStockOutNoteRepository();
	const invoices = new MongoTaxInvoiceRepository();

	/** One API copy: its own services on the shared database. */
	function copy(places: readonly string[]) {
		const tx = new MongoTransactionManager();
		const service = new InvoicesService(
			invoices,
			{
				getFeatures: async () => ({ on: { tax_invoices: true } }),
				getRegistration: async () => ({ id: 'reg_wb', gstin: '19DBYPS6736R1ZZ', stateCode: '19', terms: [] }),
				findRegistrationByGstin: async () => null,
			} as never,
			{
				list: async () =>
					places.map((id) => ({
						id,
						active: true,
						warehouse: true,
						shipsOnline: true,
						gstRegistrationId: 'reg_wb',
						address: 'K.B. Bose Road',
						city: 'Barasat',
						pin: '700124',
						createdAt: '2026-11-23T00:00:00.000Z',
					})),
			} as never,
			{
				get: async () => ({ tradeName: 'Saha Textile', legalName: 'Saha Textile', gstin: '19DBYPS6736R1ZZ' }),
			} as never,
			{ findById: async () => ({ hsnCode: '5407', soldBy: 'piece' }) } as never,
			{ issue: async () => `TI/${randomUUID()}` } as never,
			{ post: async () => ({ id: `jv_${randomUUID()}` }) } as never,
			tx,
			{ advanceHeldINR: async () => 0 } as never,
			hsnRateTemplates,
		);
		return new NoteInvoiceService(
			notes,
			orders,
			{ locationStock: async () => [] } as never,
			tx,
			{ sell: async () => new Map<string, number>() } as never,
			{ settle: async () => undefined } as never,
			service,
			{ scope: async () => ({ all: true, ids: [] }) } as never,
			{
				moneyOf: async () => ({ money: { heldINR: 0, dueINR: 0, payments: [] }, payments: [] }),
				summary: async () => ({}),
			} as never,
			{ letGo: async () => undefined } as never,
		);
	}

	/** An order placed under the whole-rupee rule: one saree from each place, each place's note checked and good. */
	async function placed(prices: readonly number[]) {
		const id = `ord_${randomUUID()}`;
		const places = prices.map((_, index) => `loc_${index + 1}`);
		const goods = Math.round(prices.reduce((sum, price) => sum + price * 100, 0)) / 100;
		const total = Math.round(goods);
		await orders.create(
			Order.parse({
				id,
				orderNumber: `ST-${id}`,
				currency: 'INR',
				lines: prices.map((price, index) => ({
					lineId: `line_${index + 1}`,
					productId: `p_${index + 1}`,
					variationId: `v_${index + 1}`,
					title: { en: 'Cream Kalamkari Print Saree' },
					sku: `ST-${index + 1}`,
					quantity: 1,
					unitPriceINR: price,
					unitPricePaid: price,
					lineTotalINR: price,
					lineTotalPaid: price,
					held: true,
					fromLocationId: places[index],
				})),
				subtotalINR: goods,
				subtotalPaid: goods,
				totalINR: total,
				totalPaid: total,
				wholeRupees: true,
				status: 'processing',
				paymentStatus: 'paid',
				channel: 'admin',
				buyer: { kind: 'person', customerId: 'cus_1', name: 'Priya Sharma' },
				addresses: { billing: address, delivery: address },
				createdAt: '2026-12-24T05:00:00.000Z',
			}),
			null,
		);
		for (const [index, locationId] of places.entries())
			await notes.insert({
				id: `sn_${id}_${index}`,
				number: `SN/${id}/${index}`,
				orderId: id,
				orderNumber: `ST-${id}`,
				locationId,
				status: 'open',
				rows: [
					{
						rowId: `line_${index + 1}~1`,
						lineId: `line_${index + 1}`,
						variantId: `v_${index + 1}`,
						quantity: 1,
						check: 'good',
						reason: null,
						comment: '',
						photoAssetIds: [],
						outcome: null,
						checkedBy: 'adm_1',
						checkedAt: '2026-12-24T06:30:00.000Z',
					},
				],
				printedAt: null,
				printedBy: null,
				invoiceId: null,
				createdAt: '2026-12-24T06:00:00.000Z',
				createdBy: 'adm_1',
				updatedAt: '2026-12-24T06:30:00.000Z',
				revision: 0,
			} as StockOutNote);
		return { id, places, total };
	}

	beforeAll(async () => {
		await connectMongo();
		await Promise.all([OrderModel, StockOutNoteModel, TaxInvoiceModel].map((model) => model.createIndexes()));
	}, 180_000);
	afterAll(async () => {
		await disconnectMongo();
	});

	it('four places invoiced at the same moment: the invoices add up to the order, each round off under a rupee', async () => {
		for (const prices of [
			[1_000.25, 1_000.48, 1_000.48, 1_000.48],
			[1_000.49, 1_000.49, 1_000.49, 1_000.49],
			[1_000.5, 1_000.5, 1_000.5, 1_000.5],
		]) {
			const order = await placed(prices);
			const make = (index: number) =>
				copy(order.places).invoice(
					order.id,
					`sn_${order.id}_${index}`,
					{ revision: 0, moneyLeft: 'hold' } as never,
					OWNER,
					NOW,
				);
			const results = await raceAtOnce(prices.length, make);
			// A place told "the order changed" presses again; nothing it wrote was kept.
			for (const [index, result] of results.entries()) if (!result.ok) await make(index);
			const issued = await invoices.listForOrder(order.id);
			expect(issued).toHaveLength(prices.length);
			expect(issued.reduce((sum, invoice) => sum + invoice.totalINR, 0)).toBe(order.total);
			for (const invoice of issued) {
				expect(Number.isInteger(invoice.totalINR)).toBe(true);
				expect(Math.abs(invoice.roundOffINR)).toBeLessThan(1);
			}
			expect((await orders.findById(order.id))?.status).toBe('packed');
			// A second press on a place already invoiced makes nothing.
			await expect(make(0)).rejects.toThrow();
			expect(await invoices.listForOrder(order.id)).toHaveLength(prices.length);
		}
	}, 120_000);
});
