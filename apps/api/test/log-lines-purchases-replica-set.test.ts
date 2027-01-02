import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { AuditLogModel, MongoSupplierRepository, OrderModel, SupplierModel } from '@saha-textile/adapters-db-mongo';
import {
	PurchaseEntryWrite,
	PurchaseGoodsCheck,
	PurchaseOrderSend,
	PurchaseOrderWrite,
	ShopDetailsWrite,
	StockCountStart,
	SupplierWrite,
} from '@saha-textile/contracts';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { raceAtOnce } from '../../../scripts/test-support/race.mjs';
import { PurchaseEntriesService } from '../src/purchasing/purchase-entries.service';
import { PurchaseOrdersService } from '../src/purchasing/purchase-orders.service';
import { ShopDetailsService } from '../src/purchasing/shop-details.service';
import { StockCountsService } from '../src/purchasing/stock-counts.service';
import { SuppliersService } from '../src/purchasing/suppliers.service';
import { bootOn, canRun, gstin, key, OWNER_ID, owner, refusal, service, shutDown } from './accuracy/boot';
import { buy } from './accuracy/buying';
import { addCatalogue, CATALOGUE } from './accuracy/catalogue';
import { oneWithItsLine } from './accuracy/line-with-step';
import { TwoAccounts } from './accuracy/two-accounts';

/**
 * A purchase draft, a purchase order, a stock count, a supplier and the shop's own details are saved together with their
 * line in the edit log, on the whole API and the replica set (`oneWithItsLine`): the bill register's keys and the paper's
 * number go with them. An order closed or cancelled and a count finished or sent back are saved the same way.
 *
 *   MONGODB_URI=... MONGODB_DB_NAME=saha_textile_log_lines_purchases_test RUN_DB_IT=1 pnpm --filter @saha-textile/api exec vitest run test/log-lines-purchases-replica-set.test.ts
 */
const DATABASE = 'saha_textile_log_lines_purchases_test';
const TODAY = '2026-11-20';
const taxOf = (row: object) => (row as { taxType?: string }).taxType;

describe.skipIf(!canRun())('a purchases step and its line in the edit log', { timeout: 90_000 }, () => {
	let app: NestFastifyApplication;
	let shop: TwoAccounts;
	let supplierId = '';

	beforeAll(async () => {
		app = await bootOn(DATABASE);
		vi.useFakeTimers({ toFake: ['Date'] });
		shop = new TwoAccounts(app);
		await shop.setUp('2026-04-01', TODAY);
		await addCatalogue();
		supplierId = await shop.business({}, null);
	}, 240_000);
	beforeEach(() => shop.today(TODAY));
	afterAll(async () => {
		vi.useRealTimers();
		vi.restoreAllMocks();
		await shutDown(app);
	});

	it('a draft typed, changed, its goods checked, and another deleted', async () => {
		const entries = service(app, PurchaseEntriesService);
		const write = {
			supplierId,
			billNumber: 'P/1',
			billDate: '2026-11-02',
			goodsReceivedOn: '2026-11-02',
			locationId: shop.storeId,
			lines: [{ variantId: CATALOGUE.tant.variantId, quantity: 10, unitPriceINR: 100, gstRatePct: 5 }],
		};
		const typed = await oneWithItsLine('purchase.entry.create', () =>
			entries.create(PurchaseEntryWrite.parse(write), owner),
		);
		expect(typed.line).toMatchObject({
			actorUserId: OWNER_ID,
			entityType: 'purchase_entry',
			entityId: typed.done.id,
			metadata: { text: expect.stringMatching(/ made a draft for .+, bill P\/1: 1 lines, 10 pieces\.$/) },
		});
		const { id, lines, totals, version } = typed.done;
		// The same bill typed again is refused, and leaves no line.
		const made = () => AuditLogModel.countDocuments({ action: 'purchase.entry.create' });
		const had = await made();
		expect(await refusal(entries.create(PurchaseEntryWrite.parse(write), owner))).toBe('duplicate_bill_draft');
		expect(await made()).toBe(had);
		const change = PurchaseEntryWrite.parse({
			...write,
			lines: write.lines.map((line) => ({ ...line, lineId: lines[0]?.lineId })),
			printedTotalINR: totals.totalINR,
			version,
		});
		const changed = await oneWithItsLine('purchase.entry.update', () => entries.update(id, change, owner));
		expect(changed.line).toMatchObject({
			entityId: id,
			metadata: { text: expect.stringMatching(/ changed the bill details\.$/) },
		});
		const check = PurchaseGoodsCheck.parse({
			lines: changed.done.lines.map((line) => ({
				lineId: line.lineId,
				accepted: 9,
				damaged: 1,
				missing: 0,
				damageReason: 'damaged_on_arrival',
			})),
		});
		const checked = await oneWithItsLine('purchase.entry.goods_check', () => entries.checkGoods(id, check, owner));
		expect(checked.done).toMatchObject({ status: 'checked' });
		expect(checked.line).toMatchObject({
			entityId: id,
			metadata: {
				text: expect.stringMatching(
					/ checked goods on the draft for .+ P\/1: 9 pieces good, 1 damaged \(ACC-TNT-01\)\.$/,
				),
			},
		});
		const other = await entries.create(PurchaseEntryWrite.parse({ ...write, billNumber: 'P/2' }), owner);
		const deleted = await oneWithItsLine('purchase.entry.delete', () => entries.remove(other.id, OWNER_ID));
		expect(deleted.line).toMatchObject({
			entityId: other.id,
			metadata: { text: expect.stringMatching(/ deleted the draft for .+, bill P\/2\.$/) },
		});
	});

	it('a purchase order with its number', async () => {
		const write = PurchaseOrderWrite.parse({
			supplierId,
			expectedBy: '2026-12-01',
			deliverToLocationId: shop.storeId,
			lines: [{ variantId: CATALOGUE.tant.variantId, quantity: 6, agreedPriceINR: 100, gstRatePct: 5 }],
		});
		const { done, line } = await oneWithItsLine('purchase.order.create', () =>
			service(app, PurchaseOrdersService).create(write, OWNER_ID, owner),
		);
		expect(line).toMatchObject({
			entityType: 'purchase_order',
			entityId: done.id,
			metadata: { text: expect.stringContaining(` made purchase order ${done.number} for `) },
		});
	});

	it('an order closed short and another cancelled, by two at once too', async () => {
		const orders = service(app, PurchaseOrdersService);
		const sent = async () => {
			const write = PurchaseOrderWrite.parse({
				supplierId,
				expectedBy: '2026-12-01',
				deliverToLocationId: shop.storeId,
				lines: [{ variantId: CATALOGUE.tant.variantId, quantity: 6, agreedPriceINR: 100, gstRatePct: 5 }],
			});
			const { id } = await orders.create(write, OWNER_ID, owner);
			return orders.send(id, PurchaseOrderSend.parse({ via: 'pdf' }), OWNER_ID);
		};
		const short = await sent();
		const closed = await oneWithItsLine('purchase.order.close_short', () =>
			orders.closeShort(short.id, 'Nothing more will come', OWNER_ID),
		);
		expect(closed.done).toMatchObject({ status: 'closed_short', version: short.version + 1 });
		expect(closed.line).toMatchObject({
			entityId: short.id,
			metadata: {
				text: expect.stringContaining(` closed ${short.number} with 6 short: "Nothing more will come"`),
			},
		});
		const wrong = await sent();
		const gone = await oneWithItsLine('purchase.order.cancel', () =>
			orders.cancel(wrong.id, 'Ordered by mistake', OWNER_ID),
		);
		expect(gone.done).toMatchObject({ status: 'cancelled', version: wrong.version + 1 });
		expect(gone.line).toMatchObject({
			entityId: wrong.id,
			metadata: { text: expect.stringContaining(` cancelled ${wrong.number}: "Ordered by mistake"`) },
		});
		// Pressed by two people at once: one of them cancels it, and there is one line.
		const twice = await sent();
		const lines = () => AuditLogModel.countDocuments({ action: 'purchase.order.cancel', entityId: twice.id });
		const runs = await raceAtOnce(2, () => orders.cancel(twice.id, 'Ordered by mistake', OWNER_ID));
		expect(runs.filter((run) => run.ok)).toHaveLength(1);
		expect(await lines()).toBe(1);
	});

	it('a stock count with its number', async () => {
		await buy(app, {
			supplierId,
			locationId: shop.storeId,
			number: `P/${key().slice(0, 8)}`,
			date: '2026-11-02',
			lines: [{ variantId: CATALOGUE.tant.variantId, quantity: 10, unitPriceINR: 100 }],
		});
		const start = StockCountStart.parse({
			scope: { kind: 'skus', categoryIds: [], variantIds: [CATALOGUE.tant.variantId] },
			locationId: shop.storeId,
			blind: true,
			counterIds: [],
			label: 'Tant',
		});
		const { done, line } = await oneWithItsLine('stock.count.start', () =>
			service(app, StockCountsService).start(start, OWNER_ID),
		);
		expect(line).toMatchObject({
			entityType: 'stock_count',
			entityId: done.id,
			metadata: { text: expect.stringContaining(` started count ${done.number} (Tant): 1 SKUs, blind.`) },
		});
	});

	it('a count’s empty lines confirmed, its counting finished, and a line sent back', async () => {
		const counts = service(app, StockCountsService);
		const [tant, kurta] = [CATALOGUE.tant.variantId, CATALOGUE.kurta.variantId];
		const { id, number } = await counts.start(
			StockCountStart.parse({
				scope: { kind: 'skus', categoryIds: [], variantIds: [tant, kurta] },
				locationId: shop.storeId,
				blind: false,
				counterIds: [],
				label: 'Tant and kurta',
			}),
			OWNER_ID,
		);
		const none = await oneWithItsLine('stock.count.none_found', () => counts.confirmZeroLines(id, owner));
		expect(none.line).toMatchObject({
			entityId: id,
			metadata: { text: expect.stringContaining(` confirmed none found for the rest of ${number}: 1 line with`) },
		});
		const counted = async () => (await counts.get(id, owner)).lines.map((line) => [line.variantId, line.counted]);
		expect(new Map((await counted()) as [string, number | null][])).toEqual(
			new Map([
				[tant, null],
				[kurta, 0],
			]),
		);
		const review = await oneWithItsLine('stock.count.review', () => counts.finish(id, OWNER_ID, owner));
		expect(review.done).toMatchObject({ status: 'review', warning: { code: 'lines_uncounted', uncounted: 1 } });
		expect(review.line).toMatchObject({
			entityId: id,
			metadata: { text: expect.stringContaining(` finished counting ${number}: 1 of 2 SKUs counted.`) },
		});
		const back = await oneWithItsLine('stock.count.recount', () => counts.recount(id, [kurta], OWNER_ID));
		expect(back.done).toMatchObject({ status: 'counting' });
		expect(back.line).toMatchObject({
			entityId: id,
			metadata: { text: expect.stringContaining(` sent 1 line of ${number} back for a recount.`) },
		});
		expect((await counted()).map(([, pieces]) => pieces)).toEqual([null, null]);
	});

	it('a supplier changed, and one without bills deleted', async () => {
		const suppliers = service(app, SuppliersService);
		const saved = await suppliers.get(supplierId);
		const { line } = await oneWithItsLine('purchase.supplier.update', () =>
			suppliers.update(supplierId, SupplierWrite.parse({ ...saved, paymentTermsDays: 45 }), OWNER_ID),
		);
		expect(line).toMatchObject({
			actorUserId: OWNER_ID,
			entityId: supplierId,
			metadata: { text: expect.stringContaining('paymentTermsDays 15 → 45') },
		});
		const unused = await shop.business({}, null);
		await oneWithItsLine('purchase.supplier.delete', () => suppliers.remove(unused, OWNER_ID));
		await expect(suppliers.get(unused)).rejects.toMatchObject({ status: 404 });
		// One record is the supplier and the customer: with an order it placed it stays, and what it owes with it.
		const buyer = await shop.business({}, null);
		await OrderModel.collection.insertOne({
			_id: 'ord_of_a_supplier',
			orderNumber: 'ST-SUPPLIER',
			buyer: { kind: 'business', businessId: buyer },
		} as never);
		expect(await refusal(suppliers.remove(buyer, OWNER_ID))).toBe('supplier_has_documents');
		expect(await suppliers.get(buyer)).toMatchObject({ id: buyer, active: true });
		// Another party's GSTIN is told in words, and nothing of the save stays.
		const other = await suppliers.get(await shop.business({}, null));
		const { gstin: theirs, pan } = other;
		vi.spyOn(MongoSupplierRepository.prototype, 'findByGstin').mockResolvedValueOnce(null);
		const same = SupplierWrite.parse({ ...saved, gstin: theirs, pan });
		expect(await refusal(suppliers.update(supplierId, same, OWNER_ID))).toBe('gstin_taken');
		expect((await suppliers.get(supplierId)).gstin).toBe(saved.gstin);
	});

	// Last: from here the shop is in another State.
	it('the shop’s own GSTIN in another State, with the tax type of every supplier it moves', async () => {
		const details = service(app, ShopDetailsService);
		const suppliers = service(app, SuppliersService);
		expect((await suppliers.get(supplierId)).taxType).toBe('intra_state');
		const { updatedAt } = await details.view(true);
		const moved = ShopDetailsWrite.parse({
			legalName: 'Sample Textile',
			gstin: gstin('27', 'AABCS1234K'),
			address: '1 Sample Road',
			city: 'Mumbai',
			pin: '400001',
			expectedUpdatedAt: updatedAt,
		});
		// The server stops after the first supplier it moves: neither the shop nor any supplier is changed.
		const taxes = async () => (await SupplierModel.find({}, { taxType: 1 }).sort({ _id: 1 }).lean()).map(taxOf);
		const before = await taxes();
		const save = MongoSupplierRepository.prototype.save;
		let saves = 0;
		const stopped = vi.spyOn(MongoSupplierRepository.prototype, 'save').mockImplementation(function (
			this: MongoSupplierRepository,
			supplier,
			context,
		) {
			saves += 1;
			if (saves === 2) throw new Error('the server stops');
			return save.call(this, supplier, context);
		});
		await expect(details.update(moved, OWNER_ID, { canEdit: true })).rejects.toThrow('the server stops');
		stopped.mockRestore();
		expect(await taxes()).toEqual(before);
		expect(await details.view(true)).toMatchObject({ homeStateCode: '19', updatedAt });

		const { line } = await oneWithItsLine('shop_details.suppliers_retaxed', () =>
			details.update(moved, OWNER_ID, { canEdit: true }),
		);
		expect(line.metadata).toMatchObject({ toInterState: expect.arrayContaining([supplierId]) });
		expect((await suppliers.get(supplierId)).taxType).toBe('inter_state');
		expect(await AuditLogModel.countDocuments({ action: 'shop_details.update' })).toBe(2);
	});
});
