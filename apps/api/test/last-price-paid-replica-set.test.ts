import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { DATA_MIGRATIONS, getMongoose } from '@saha-textile/adapters-db-mongo';
import { PurchaseOrderUpdate } from '@saha-textile/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { PurchaseItemsService } from '../src/purchasing/purchase-items.service';
import { PurchaseOrdersService } from '../src/purchasing/purchase-orders.service';
import { StockReportsService } from '../src/purchasing/stock-reports.service';
import { bootOn, canRun, gstin, OWNER_ID, owner, refusal, service, shutDown } from './accuracy/boot';
import { buy } from './accuracy/buying';
import { addCatalogue, CATALOGUE } from './accuracy/catalogue';
import { oneStore, supplierOf } from './accuracy/one-store';

/**
 * The last price paid for an item: kept on the bill's line before GST, read by the next bill's warning, the item picker,
 * and the re-order list's order. An item nobody has a price for is left blank, never ₹0. The GST estimate of an order is
 * the rate of each item's own HSN on the day.
 *
 *   bash .claude/audit-verdict-23dec/dbtest.sh saha_textile_s35_prices_test pnpm --filter @saha-textile/api exec vitest run test/last-price-paid-replica-set.test.ts
 */
const DATABASE = 'saha_textile_s35_prices_test';
const { tant, kurta, banarasi } = CATALOGUE;
const step0111 = () => DATA_MIGRATIONS.find((step) => step.id === '0111-last-prices-paid')?.up();

describe.skipIf(!canRun())('the last price paid', () => {
	let app: NestFastifyApplication;
	let warehouse = '';
	let supplierId = '';

	const lastCost = async (sku: string) =>
		(await service(app, PurchaseItemsService).search({ q: sku, limit: 5 })).find((item) => item.sku === sku)
			?.lastCostINR;
	const stored = async (collection: string, id: string) =>
		getMongoose()
			.connection.collection(collection)
			.findOne({ _id: id as never });

	beforeAll(async () => {
		app = await bootOn(DATABASE);
		({ storeId: warehouse } = await oneStore(app, '2026-04-01'));
		await addCatalogue();
		supplierId = (
			await supplierOf(app, 'Phulia Weavers', {
				kind: 'regular',
				gstin: gstin('19', 'AAACP1234A'),
				pan: 'AAACP1234A',
			})
		).id;
	}, 180_000);
	afterAll(async () => {
		await getMongoose().connection.dropDatabase();
		await shutDown(app);
	});

	it('warns that a bill is dearer than last time, and shows the last price before GST', async () => {
		expect(await lastCost(tant.sku)).toBeNull();
		await buy(app, {
			supplierId,
			locationId: warehouse,
			number: 'PW-1',
			date: '2026-08-10',
			lines: [{ variantId: tant.variantId, quantity: 10, unitPriceINR: 500 }],
		});
		expect(await lastCost(tant.sku)).toBe(500);

		const second = await buy(app, {
			supplierId,
			locationId: warehouse,
			number: 'PW-2',
			date: '2026-08-20',
			lines: [{ variantId: tant.variantId, quantity: 4, unitPriceINR: 900 }],
		});
		expect(second.warnings).toEqual(
			expect.arrayContaining([
				expect.objectContaining({ code: 'price_jump', values: { risePct: 80, lastPriceINR: 500 } }),
			]),
		);
		expect(await lastCost(tant.sku)).toBe(900);
	}, 60_000);

	it('prices the re-order list’s order at it, and leaves an unknown price for the person to type', async () => {
		const orders = service(app, PurchaseOrdersService);
		const [made] = await service(app, StockReportsService).reorderToOrders(
			[
				{ variantId: tant.variantId, quantity: 6 },
				{ variantId: kurta.variantId, quantity: 2, supplierId },
			],
			owner,
		);
		expect(made?.lines).toMatchObject([
			{ sku: tant.sku, agreedPriceINR: 900, lastCostINR: 900, gstRatePct: 5 },
			{ sku: kurta.sku, agreedPriceINR: null, lastCostINR: null, gstRatePct: null },
		]);
		expect(made).toMatchObject({ orderedValueINR: 5_400, estimatedGstINR: 270 });
		expect(await refusal(orders.send(made?.id as string, { via: 'pdf', to: [] } as never, OWNER_ID))).toBe(
			'agreed_price_missing',
		);

		// Typed on the draft: the estimate then takes the garment's own rate at that price.
		const priced = await orders.update(
			made?.id as string,
			PurchaseOrderUpdate.parse({
				supplierId,
				expectedBy: made?.expectedBy,
				deliverToLocationId: warehouse,
				lines: made?.lines.map((line) => ({
					lineId: line.lineId,
					variantId: line.variantId,
					quantity: line.quantity,
					agreedPriceINR: line.agreedPriceINR ?? 2_600,
				})),
				version: made?.version,
			}),
			OWNER_ID,
		);
		expect(priced.lines.map((line) => line.gstRatePct)).toEqual([5, 18]);
		expect(priced).toMatchObject({ orderedValueINR: 10_600, estimatedGstINR: 1_206 });
		const sent = await orders.send(priced.id, { via: 'pdf', to: [] } as never, OWNER_ID);
		expect(sent.status).toBe('sent');
	}, 60_000);

	it('gives entries posted before their price, once (release step 0111)', async () => {
		const { entry } = await buy(app, {
			supplierId,
			locationId: warehouse,
			number: 'PW-3',
			date: '2026-09-01',
			lines: [{ variantId: banarasi.variantId, quantity: 3, unitPriceINR: 1_000 }],
		});
		const db = getMongoose().connection;
		// As the entry and the draft order stood before the price was kept.
		await db
			.collection('purchaseInvoices')
			.updateOne(
				{ _id: entry.id as never },
				{ $unset: { 'lines.0.unitPriceExGstINR': 1 }, $set: { 'lines.0.lastCostINR': 0 } },
			);
		expect(await lastCost(banarasi.sku)).toBeNull();
		const [draft] = await service(app, StockReportsService).reorderToOrders(
			[{ variantId: banarasi.variantId, quantity: 1 }],
			owner,
		);
		await db
			.collection('purchaseOrders')
			.updateOne(
				{ _id: draft?.id as never },
				{ $set: { 'lines.0.lastCostINR': 0, 'lines.0.agreedPriceINR': 0 } },
			);

		expect(await step0111()).toBe(
			'purchase entry lines given their price before GST: 1 (entries: 1); purchase orders that no longer show ₹0 for a last cost nobody knew: 1; draft order lines waiting for a price to be typed: 1',
		);
		expect((await stored('purchaseInvoices', entry.id))?.lines).toMatchObject([
			{ unitPriceExGstINR: 1_000, lastCostINR: null, sku: banarasi.sku, taxableINR: 3_000 },
		]);
		expect((await stored('purchaseOrders', draft?.id as string))?.lines).toMatchObject([
			{ agreedPriceINR: null, lastCostINR: null },
		]);
		expect(await lastCost(banarasi.sku)).toBe(1_000);
		expect(await step0111()).toBe('every purchase line has its price before GST');
	}, 60_000);
});
