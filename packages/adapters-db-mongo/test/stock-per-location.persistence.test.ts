import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { connectMongo, disconnectMongo } from '../src/connection';
import {
	InventoryCostLayerModel,
	InventoryLedgerModel,
	LocationStockModel,
	ProductModel,
	ProductVariantModel,
	StockHoldModel,
} from '../src/models/index';
import { MongoProductVariantRepository } from '../src/repositories/merchandising.repository';
import {
	MongoStockHoldRepository,
	MongoStockMovement,
	MongoStockReadRepository,
} from '../src/repositories/purchasing.repository';
import { hasMongoEnv } from './mongo-test-env';

/**
 * Stock per location and stock for the website (brief "Locations, refunds and money from abroad" §2, decisions 3 and
 * 4, approved 2026-12-07) against a real replica set. Rows of this run only:
 *   node scripts/secrets/test-login.mjs run saha_textile_test -- pnpm --filter @saha-textile/adapters-db-mongo exec vitest run test/stock-per-location.persistence.test.ts
 */
const RUN = randomUUID().slice(0, 8);
const id = (name: string) => `it_spl_${name}_${RUN}`;
const BAR = id('loc_bar');
const MAD = id('loc_mad');
const raw = (model: { collection: { insertOne: (doc: never) => Promise<unknown> } }, doc: Record<string, unknown>) =>
	model.collection.insertOne(doc as never);

const move = (variantId: string, patch: Record<string, unknown>) => ({
	variantId,
	productId: id('p_saree'),
	quantityDelta: 0,
	heldDelta: 0,
	source: 'manual_adjustment',
	reasonCode: null,
	note: null,
	referenceType: null,
	referenceId: null,
	referenceNumber: null,
	actorUserId: null,
	approverUserId: null,
	at: '2026-12-07T10:00:00.000Z',
	...patch,
});

describe.skipIf(!hasMongoEnv())('stock per location and for the website (integration, rs0)', () => {
	const movement = new MongoStockMovement();
	const stock = new MongoStockReadRepository();
	const holds = new MongoStockHoldRepository();
	const variants = new MongoProductVariantRepository();
	const variantIds = [id('v_silk'), id('v_cotton'), id('v_far')];

	const wipe = () =>
		Promise.all([
			LocationStockModel.deleteMany({ variantId: { $in: variantIds } }),
			InventoryLedgerModel.deleteMany({ productId: id('p_saree') }),
			InventoryCostLayerModel.deleteMany({ variantId: { $in: variantIds } }),
			StockHoldModel.deleteMany({ variantId: { $in: variantIds } }),
			ProductVariantModel.collection.deleteMany({ _id: { $in: variantIds } } as never),
			ProductModel.collection.deleteMany({ _id: id('p_saree') } as never),
		]);

	beforeAll(async () => {
		await connectMongo();
		await wipe();
		await raw(ProductModel, {
			_id: id('p_saree'),
			type: 'variable',
			sku: `SPL-${RUN}`,
			slug: id('p_saree'),
			status: 'live',
			title: { en: `Per location saree ${RUN}` },
		});
		for (const [name, sku] of [
			['v_silk', 'A'],
			['v_cotton', 'B'],
			['v_far', 'C'],
		] as const)
			await raw(ProductVariantModel, {
				_id: id(name),
				optionSelectionHash: `h_${name}_${RUN}`,
				productId: id('p_saree'),
				sku: `SPL-${RUN}-${sku}`,
				status: 'live',
				priceINR: 1000,
				stock: { tracked: true, quantity: 0, held: 0, reserved: 0, lowStockThreshold: 2 },
			});
	});
	afterAll(async () => {
		await wipe();
		await disconnectMongo();
	});

	it('keeps free pieces at a location off the website with the move, and works them out again', async () => {
		// Silk: 10 in at the warehouse (ships online), 4 in at the store (doesn't), 1 of those held there.
		await movement.move(move(id('v_silk'), { quantityDelta: 10, locationId: BAR }));
		await movement.move(move(id('v_silk'), { quantityDelta: 4, locationId: MAD, offWebsite: true }));
		await movement.move(move(id('v_silk'), { heldDelta: 1, locationId: MAD, offWebsite: true }));
		// A move that frees nothing at the store keeps the figure as it is.
		await movement.move(move(id('v_silk'), { quantityDelta: 1, heldDelta: 1, locationId: MAD, offWebsite: true }));
		const silk = await variants.findById(id('v_silk'), 'public');
		expect(silk?.stock).toMatchObject({ quantity: 15, held: 2, offWebsite: 3 });
		// Cotton: only at the warehouse, so nothing is kept off the website (the field stays out).
		await movement.move(move(id('v_cotton'), { quantityDelta: 2, locationId: BAR }));
		expect((await variants.findById(id('v_cotton'), 'public'))?.stock.offWebsite).toBeUndefined();

		// Worked out from the split: the same figure, so nothing changes.
		expect(await movement.recountOffWebsite([MAD])).toEqual({ variants: 0, productIds: [] });
		// The warehouse stops shipping online: its free pieces leave the website too.
		expect(await movement.recountOffWebsite([MAD, BAR])).toEqual({ variants: 2, productIds: [id('p_saree')] });
		expect((await variants.findById(id('v_silk'), 'public'))?.stock.offWebsite).toBe(13);
		expect((await variants.findById(id('v_cotton'), 'public'))?.stock.offWebsite).toBe(2);
		// Every location ships online again: nothing kept off.
		expect(await movement.recountOffWebsite([])).toEqual({ variants: 2, productIds: [id('p_saree')] });
		expect((await variants.findById(id('v_silk'), 'admin'))?.stock.offWebsite).toBeUndefined();
		await movement.recountOffWebsite([MAD]);
	});

	it('lists one location’s items with its own figures, tiles and sales', async () => {
		// The far variant was held at the store once and has none left there.
		await movement.move(move(id('v_far'), { quantityDelta: 1, locationId: MAD }));
		await movement.move(move(id('v_far'), { quantityDelta: -1, locationId: MAD, source: 'order_placed' }));
		await raw(InventoryCostLayerModel, {
			_id: id('lay_old'),
			variantId: id('v_silk'),
			unitCostINR: 500,
			quantityReceived: 4,
			quantityRemaining: 4,
			receivedAt: new Date('2025-01-01T00:00:00.000Z'),
			locationId: MAD,
		});
		const olderThan = '2026-06-01T00:00:00.000Z';
		const page = await stock.list({
			filter: 'all',
			page: 1,
			pageSize: 10,
			olderThan,
			at: { locationId: MAD, orUnplaced: false },
		});
		expect(page.items.map((item) => [item.variantId, item.onHand, item.held])).toEqual([
			[id('v_silk'), 5, 2],
			[id('v_far'), 0, 0],
		]);
		expect(page.counts).toEqual({ low: 0, out: 1, held: 1, older180: 1 });
		const older = await stock.list({
			filter: 'older_180',
			page: 1,
			pageSize: 10,
			olderThan,
			at: { locationId: BAR, orUnplaced: true },
		});
		expect(older.items).toEqual([]);
		expect(await stock.totals({ locationId: MAD, orUnplaced: false })).toEqual({
			pieces: 5,
			metresTenths: 0,
			low: 0,
			out: 1,
			held: 2,
		});
		const sold = await stock.soldSince(variantIds, '2026-12-01T00:00:00.000Z', MAD);
		expect(sold.get(id('v_far'))).toBe(1);
		expect((await stock.soldSince(variantIds, '2026-12-01T00:00:00.000Z', BAR)).size).toBe(0);
	});

	it('reads the holds at one location; holds made before locations count as the default location’s', async () => {
		const hold = (name: string, locationId?: string) => ({
			id: id(name),
			variantId: id('v_silk'),
			productId: id('p_saree'),
			quantity: 1,
			reason: 'photoshoot' as const,
			note: '',
			since: '2026-12-07T10:00:00.000Z',
			byId: null,
			status: 'open' as const,
			closedAt: null,
			closedBy: null,
			entryId: null,
			...(locationId ? { locationId } : {}),
		});
		await holds.save(hold('hold_store', MAD));
		await holds.save(hold('hold_old'));
		const atStore = await holds.openForVariant(id('v_silk'), { locationId: MAD, orUnplaced: false });
		expect(atStore.map((row) => row.id)).toEqual([id('hold_store')]);
		const atHome = await holds.openForVariant(id('v_silk'), { locationId: BAR, orUnplaced: true });
		expect(atHome.map((row) => row.id)).toEqual([id('hold_old')]);
		const open = await holds.open({
			reason: 'photoshoot',
			variantIds: [id('v_silk')],
			page: 1,
			pageSize: 5,
			at: { locationId: MAD, orUnplaced: false },
		});
		expect(open.total).toBe(1);
		expect((await holds.openForVariant(id('v_silk'))).length).toBe(2);
	});
});
