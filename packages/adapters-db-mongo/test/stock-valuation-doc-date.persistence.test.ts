import { istDay } from '@saha-textile/core-domain';
import mongoose from 'mongoose';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { TEST_DATABASE_NAME } from '../src/config';
import { connectMongo, disconnectMongo } from '../src/connection';
import { InventoryCostLayerModel, InventoryLedgerModel, ProductVariantModel } from '../src/models/index';
import { MongoInventoryCostLayerRepository } from '../src/repositories/inventory.repository';
import { MongoStockMovement, MongoStockReadRepository } from '../src/repositories/purchasing.repository';
import { hasMongoEnv, insertRaw } from './mongo-test-env';

/**
 * Audit V-11, reviewer R's P5b: stock value on a past day reads each move, layer and draw by the day the books date it,
 * not by when it was recorded, so the report ties to the books' Stock in hand. A database of its own, dropped at the end
 * (the valuation reads every variant).
 *
 *   node scripts/secrets/test-login.mjs run saha_textile_test -- pnpm --filter @saha-textile/adapters-db-mongo exec vitest run test/stock-valuation-doc-date.persistence.test.ts
 */
const base = process.env.MONGODB_DB_NAME ?? '';
const ownDatabase = TEST_DATABASE_NAME.test(base);
if (ownDatabase) process.env.MONGODB_DB_NAME = `${base}_stock_value`;

/** The end of an Indian day, as the valuation report asks for it. */
const endOf = (day: string) => new Date(Date.parse(`${day}T23:59:59.999+05:30`)).toISOString();

describe.skipIf(!hasMongoEnv() || !ownDatabase)(
	'stock value on a past day by the books’ dates (integration, rs0)',
	() => {
		const movement = new MongoStockMovement();
		const layers = new MongoInventoryCostLayerRepository();
		const read = new MongoStockReadRepository();
		const COST = 1_250;
		const move = (quantityDelta: number, at: string, on?: string) =>
			movement.move({
				variantId: 'var_silk',
				productId: 'prod_silk',
				quantityDelta,
				heldDelta: 0,
				source: quantityDelta > 0 ? 'purchase_invoice' : 'order_placed',
				reasonCode: null,
				note: null,
				referenceType: null,
				referenceId: null,
				referenceNumber: null,
				actorUserId: null,
				approverUserId: null,
				at,
				...(on ? { on } : {}),
			});
		const valueOn = async (day: string) =>
			(await read.valuationAsOf(endOf(day))).find((row) => row.variantId === 'var_silk') ?? null;

		beforeAll(async () => {
			await connectMongo();
			await mongoose.connection.db?.dropDatabase();
			await insertRaw(ProductVariantModel, {
				_id: 'var_silk',
				productId: 'prod_silk',
				sku: 'SILK-1',
				optionSelectionHash: 'silk',
				stock: { quantity: 0, held: 0, reserved: 0, tracked: true },
			});
			// A bill whose goods came in on 28 March, posted on 5 April: the books take it in on 28 March.
			await layers.createLayer(
				{
					id: 'lay_march',
					variantId: 'var_silk',
					purchaseInvoiceId: 'pe_march',
					sourceType: 'purchase_invoice',
					unitCostINR: COST,
					quantityReceived: 10,
					quantityRemaining: 10,
					receivedAt: '2026-03-28T06:30:00.000Z',
					createdAt: '2026-04-05T06:30:00.000Z',
				} as never,
				undefined,
				'2026-03-28',
			);
			await move(10, '2026-04-05T06:30:00.000Z', '2026-03-28');
			// A parcel shipped on 31 March, typed on 2 April: its invoice (and cost of goods) is dated 31 March.
			await move(-3, '2026-04-02T06:30:00.000Z', '2026-03-31');
			await layers.consumeFifo({ variantId: 'var_silk', quantity: 3, on: '2026-03-31' });
			// Two more go on 3 April, recorded that day.
			await move(-2, '2026-04-03T06:30:00.000Z');
			await movement.consumeLayer('lay_march', 2, undefined, '2026-04-03');
			// One comes back from a cancelled parcel on 4 April.
			await move(1, '2026-04-04T06:30:00.000Z', '2026-04-04');
			await layers.releaseFifo({
				variantId: 'var_silk',
				allocations: [{ layerId: 'lay_march', quantity: 1 }],
				on: '2026-04-04',
			});
		}, 120_000);

		afterAll(async () => {
			await mongoose.connection.db?.dropDatabase();
			await disconnectMongo();
		}, 120_000);

		it('keeps the document day on every move, layer and draw, the day it was recorded where none is given', async () => {
			const rows = await InventoryLedgerModel.find({ variantId: 'var_silk' })
				.sort({ createdAt: 1 })
				.lean()
				.exec();
			// In the order recorded: shipped 31 Mar (typed 2 Apr), 3 Apr (no day given), 4 Apr, the bill of 28 Mar (posted 5 Apr).
			expect(rows.map((row) => row.docDate)).toEqual(['2026-03-31', '2026-04-03', '2026-04-04', '2026-03-28']);
			const layer = await InventoryCostLayerModel.findById('lay_march').lean().exec();
			expect(layer?.docDate).toBe('2026-03-28');
			expect(layer?.draws?.map((draw) => [draw.quantity, draw.on])).toEqual([
				[3, '2026-03-31'],
				[2, '2026-04-03'],
				[-1, '2026-04-04'],
			]);
			// A layer given no day and no recorded moment counts from the India day it is written.
			await layers.createLayer(
				{
					id: 'lay_today',
					variantId: 'var_other',
					purchaseInvoiceId: null,
					sourceType: 'stock_count',
					unitCostINR: 1,
					quantityReceived: 1,
					quantityRemaining: 1,
					receivedAt: new Date().toISOString(),
				} as never,
				undefined,
			);
			const today = await InventoryCostLayerModel.findById('lay_today').lean().exec();
			expect(today?.docDate).toBe(istDay(today?.createdAt as Date));
		});

		it('values each day as the books’ Stock in hand has it: in by the received day, out by the shipped day', async () => {
			// The books' Stock in hand by voucher date: +10 on 28 Mar, −3 on 31 Mar, −2 on 3 Apr, +1 on 4 Apr.
			const books: Array<[string, number]> = [
				['2026-03-27', 0],
				['2026-03-28', 10],
				['2026-03-30', 10],
				['2026-03-31', 7],
				['2026-04-02', 7],
				['2026-04-03', 5],
				['2026-04-04', 6],
			];
			for (const [day, units] of books) {
				const row = await valueOn(day);
				expect([day, row?.units ?? 0, row?.valueINR ?? 0]).toEqual([day, units, units * COST]);
			}
		});

		it('values a count’s layer drawn on by a bill entered later as the books do, on every day between', async () => {
			await insertRaw(ProductVariantModel, {
				_id: 'var_found',
				productId: 'prod_silk',
				sku: 'SILK-2',
				optionSelectionHash: 'found',
				stock: { quantity: 0, held: 0, reserved: 0, tracked: true },
			});
			const layer = (id: string, unitCostINR: number, day: string) =>
				layers.createLayer(
					{
						id,
						variantId: 'var_found',
						purchaseInvoiceId: null,
						sourceType: 'manual_adjustment',
						unitCostINR,
						quantityReceived: 5,
						quantityRemaining: 5,
						receivedAt: `${day}T06:30:00.000Z`,
						createdAt: `${day}T06:30:00.000Z`,
					} as never,
					undefined,
					day,
				);
			const found = (quantityDelta: number, on: string) =>
				movement.move({
					variantId: 'var_found',
					productId: 'prod_silk',
					quantityDelta,
					heldDelta: 0,
					source: 'stock_count',
					reasonCode: null,
					note: null,
					referenceType: null,
					referenceId: null,
					referenceNumber: null,
					actorUserId: null,
					approverUserId: null,
					at: `${on}T06:30:00.000Z`,
					on,
				});
			// The count of 10 April found 5 over at ₹1,000; 2 of them were sold on the 12th.
			await layer('lay_count', 1_000, '2026-04-10');
			await found(5, '2026-04-10');
			await movement.consumeLayer('lay_count', 2, undefined, '2026-04-12');
			await found(-2, '2026-04-12');
			// Their bill, goods of the 8th at ₹1,200, is entered on the 20th: the count gives up its 5 on its own day, and
			// the bill's layer stands in for the 2 sold from the 20th on.
			await layer('lay_bill', 1_200, '2026-04-08');
			await found(5, '2026-04-08');
			await layers.releaseFifo({
				variantId: 'var_found',
				allocations: [{ layerId: 'lay_count', quantity: 2 }],
				on: '2026-04-20',
			});
			await movement.consumeLayer('lay_count', 5, undefined, '2026-04-10');
			await movement.consumeLayer('lay_bill', 2, undefined, '2026-04-20');
			await found(-5, '2026-04-10');
			// The books: bill 6,000 on the 8th; gain 5,000 and its return on the 10th; 2,000 sold on the 12th at the count's
			// cost; 400 more on the 20th, when those 2 are known to have cost ₹1,200.
			const books: Array<[string, number, number]> = [
				['2026-04-07', 0, 0],
				['2026-04-08', 5, 6_000],
				['2026-04-10', 5, 6_000],
				['2026-04-12', 3, 4_000],
				['2026-04-19', 3, 4_000],
				['2026-04-20', 3, 3_600],
			];
			for (const [day, units, valueINR] of books) {
				const row = (await read.valuationAsOf(endOf(day))).find((of) => of.variantId === 'var_found');
				expect([day, row?.units ?? 0, row?.valueINR ?? 0, row?.uncostedUnits ?? 0]).toEqual([
					day,
					units,
					valueINR,
					0,
				]);
			}
		});
	},
);
