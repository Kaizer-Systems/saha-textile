import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { AuditLogModel } from '@saha-textile/adapters-db-mongo';
import { PurchaseEntryWrite, PurchaseGoodsCheck, PurchaseOrderWrite, StockCountStart } from '@saha-textile/contracts';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { PurchaseEntriesService } from '../src/purchasing/purchase-entries.service';
import { PurchaseOrdersService } from '../src/purchasing/purchase-orders.service';
import { StockCountsService } from '../src/purchasing/stock-counts.service';
import { bootOn, canRun, key, OWNER_ID, owner, refusal, service, shutDown } from './accuracy/boot';
import { buy } from './accuracy/buying';
import { addCatalogue, CATALOGUE } from './accuracy/catalogue';
import { oneWithItsLine } from './accuracy/line-with-step';
import { TwoAccounts } from './accuracy/two-accounts';

/**
 * A purchase draft, a purchase order and a stock count are saved together with their line in the edit log, on the
 * whole API and the replica set (`oneWithItsLine`): the bill register's keys and the paper's number go with them.
 *
 *   MONGODB_URI=... MONGODB_DB_NAME=saha_textile_log_lines_purchases_test RUN_DB_IT=1 pnpm --filter @saha-textile/api exec vitest run test/log-lines-purchases-replica-set.test.ts
 */
const DATABASE = 'saha_textile_log_lines_purchases_test';
const TODAY = '2026-11-20';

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
});
