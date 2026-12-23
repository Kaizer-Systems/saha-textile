import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { connectMongo, disconnectMongo } from '../src/connection';
import { InventoryCostLayerModel, InventoryLedgerModel, ProductVariantModel } from '../src/models/index';
import { MongoInventoryCostLayerRepository } from '../src/repositories/inventory.repository';
import { MongoStockMovement, MongoStockReadRepository } from '../src/repositories/purchasing.repository';

import { hasMongoEnv, insertRaw, runPrefix } from './mongo-test-env';

/**
 * Audit V-11: stock value on a past day is what the cost layers held that day (pieces left now plus draws after the
 * day), so it equals the books; layers drawn before draws were kept fall back to re-pricing without transfer layers.
 *   node scripts/secrets/test-login.mjs run saha_textile_test -- pnpm --filter @saha-textile/adapters-db-mongo exec vitest run test/stock-valuation-draws.persistence.test.ts
 */
describe.skipIf(!hasMongoEnv())('stock value on a past day from the layers’ draws (integration, rs0)', () => {
	const P = runPrefix('valuation_draws');
	const id = (name: string) => `${P}${name}`;
	const read = new MongoStockReadRepository();
	const layers = new MongoInventoryCostLayerRepository();
	const movement = new MongoStockMovement();
	const day = (iso: string) => new Date(iso);
	const variant = (name: string, quantity: number) =>
		insertRaw(ProductVariantModel, {
			_id: id(name),
			productId: id('product'),
			sku: id(name),
			optionSelectionHash: id(name),
			stock: { quantity, tracked: true },
		});
	const layer = (name: string, variantId: string, over: Record<string, unknown>) =>
		insertRaw(InventoryCostLayerModel, {
			_id: id(name),
			variantId: id(variantId),
			purchaseInvoiceId: null,
			sourceType: 'purchase_invoice',
			...over,
		});
	const move = (name: string, variantId: string, quantityDelta: number, at: string) =>
		insertRaw(InventoryLedgerModel, {
			_id: id(name),
			variantId: id(variantId),
			productId: id('product'),
			quantityDelta,
			balanceAfter: 0,
			source: 'manual_adjustment',
			createdAt: day(at),
		});
	const valueOf = async (at: string, variantId: string) =>
		(await read.valuationAsOf(at)).find((row) => row.variantId === id(variantId));

	beforeAll(async () => {
		await connectMongo();
		// Sea Green (the audit's case): 3 opening pieces at ₹1,972 and 3 bought at ₹1,900; the 3 bought go back to the
		// supplier on 5 Jun; one opening piece sells on 1 Jul. Every draw was kept.
		await variant('v_green', 2);
		await layer('green_open', 'v_green', {
			sourceType: 'opening_stock',
			unitCostINR: 1972,
			quantityReceived: 3,
			quantityRemaining: 2,
			receivedAt: day('2025-03-15T06:30:00.000Z'),
			createdAt: day('2025-04-01T06:30:00.000Z'),
			draws: [{ quantity: 1, at: day('2025-07-01T06:30:00.000Z') }],
		});
		await layer('green_bought', 'v_green', {
			unitCostINR: 1900,
			quantityReceived: 3,
			quantityRemaining: 0,
			receivedAt: day('2025-06-03T06:30:00.000Z'),
			createdAt: day('2025-06-03T06:30:00.000Z'),
			draws: [{ quantity: 3, at: day('2025-06-05T06:30:00.000Z') }],
		});
		await move('green_in', 'v_green', 3, '2025-06-03T06:30:00.000Z');
		await move('green_back', 'v_green', -3, '2025-06-05T06:30:00.000Z');
		await move('green_sold', 'v_green', -1, '2025-07-01T06:30:00.000Z');

		// Teal: 2 bought at ₹300 before draws were kept, one sold then (not kept); 1 sent to a store, which made a ₹320
		// transfer layer on 10 Sep. Units on 30 Sep: 1 (the store's). The layers say 0 left at the sender plus 1 at the
		// store, so they agree and are used as they are.
		await variant('v_teal', 1);
		await layer('teal_bought', 'v_teal', {
			unitCostINR: 300,
			quantityReceived: 2,
			quantityRemaining: 0,
			receivedAt: day('2025-05-01T06:30:00.000Z'),
			createdAt: day('2025-05-01T06:30:00.000Z'),
		});
		await layer('teal_moved', 'v_teal', {
			sourceType: 'transfer',
			unitCostINR: 320,
			quantityReceived: 1,
			quantityRemaining: 1,
			receivedAt: day('2025-05-01T06:30:00.000Z'),
			createdAt: day('2025-09-10T06:30:00.000Z'),
		});

		// Rust: 4 bought at ₹500 before draws were kept, 2 sold since at times not kept: on 31 May the layers say 2 left
		// but the ledger says 4 on hand, so the value is re-priced from what was received, the transfer layer left out.
		await variant('v_rust', 2);
		await layer('rust_bought', 'v_rust', {
			unitCostINR: 500,
			quantityReceived: 4,
			quantityRemaining: 2,
			receivedAt: day('2025-05-01T06:30:00.000Z'),
			createdAt: day('2025-05-01T06:30:00.000Z'),
		});
		await layer('rust_moved', 'v_rust', {
			sourceType: 'transfer',
			unitCostINR: 900,
			quantityReceived: 1,
			quantityRemaining: 0,
			receivedAt: day('2025-05-01T06:30:00.000Z'),
			createdAt: day('2025-05-10T06:30:00.000Z'),
		});
		await move('rust_sold', 'v_rust', -2, '2025-06-20T06:30:00.000Z');
	});

	afterAll(async () => {
		await Promise.all([
			InventoryCostLayerModel.deleteMany({ _id: { $regex: `^${P}` } }).exec(),
			InventoryLedgerModel.deleteMany({ _id: { $regex: `^${P}` } }).exec(),
			ProductVariantModel.deleteMany({ _id: { $regex: `^${P}` } }).exec(),
		]);
		await disconnectMongo();
	});

	it('values a day at the pieces each layer still held then, so a return to the supplier leaves its own layer', async () => {
		// 30 Jun: the 3 opening pieces are left (the bought ones went back), not 3 of the bought ones at ₹1,900.
		expect(await valueOf('2025-06-30T18:29:59.999Z', 'v_green')).toEqual({
			variantId: id('v_green'),
			units: 3,
			valueINR: 5916,
			uncostedUnits: 0,
		});
		// 4 Jun: all 6 were in. Today: the 2 opening pieces left.
		expect((await valueOf('2025-06-04T18:29:59.999Z', 'v_green'))?.valueINR).toBe(3 * 1972 + 3 * 1900);
		expect((await valueOf('2026-12-31T18:29:59.999Z', 'v_green'))?.valueINR).toBe(2 * 1972);
	});

	it('uses the layers as they are when they agree with the ledger, the transfer layer included', async () => {
		expect(await valueOf('2025-09-30T18:29:59.999Z', 'v_teal')).toEqual({
			variantId: id('v_teal'),
			units: 1,
			valueINR: 320,
			uncostedUnits: 0,
		});
	});

	it('re-prices from what was received, newest first and transfer layers left out, when draws were not kept', async () => {
		expect(await valueOf('2025-05-31T18:29:59.999Z', 'v_rust')).toEqual({
			variantId: id('v_rust'),
			units: 4,
			valueINR: 2000,
			uncostedUnits: 0,
		});
	});

	it('keeps every draw and put-back on the layer, with its moment', async () => {
		await layer('kept', 'v_kept', {
			unitCostINR: 100,
			quantityReceived: 5,
			quantityRemaining: 5,
			receivedAt: day('2025-05-01T06:30:00.000Z'),
		});
		const drawn = await layers.consumeFifo({ variantId: id('v_kept'), quantity: 2 });
		expect(drawn).toEqual([{ layerId: id('kept'), quantity: 2, unitCostINR: 100 }]);
		await layers.releaseFifo({ variantId: id('v_kept'), allocations: [{ layerId: id('kept'), quantity: 1 }] });
		await movement.consumeLayer(id('kept'), 3);
		const doc = await InventoryCostLayerModel.findById(id('kept')).lean().exec();
		expect(doc?.quantityRemaining).toBe(1);
		expect(doc?.draws?.map((draw) => draw.quantity)).toEqual([2, -1, 3]);
		expect(doc?.draws?.every((draw) => draw.at instanceof Date)).toBe(true);
	});
});
