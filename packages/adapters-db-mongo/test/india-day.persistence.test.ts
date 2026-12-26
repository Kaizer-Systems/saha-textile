import { describe, expect, it } from 'vitest';

import { keepSuppliersOnPapers } from '../src/migrations/suppliers-on-papers';
import { InventoryLedgerModel } from '../src/models/inventory.model';
import { PurchaseInvoiceModel, SupplierModel } from '../src/models/purchasing.model';
import { MongoStockReadRepository } from '../src/repositories/purchasing.repository';

import { hasMongoEnv } from './mongo-test-env';
import { ownDatabase, put } from './own-database';

/** Days read from stored times are days in India: 18:30 UTC is midnight there. */
describe.skipIf(!hasMongoEnv())('days read from stored times', () => {
	ownDatabase('india_day');

	it('an item was last sold on the day in India of its last sale', async () => {
		const sold = (id: string, variantId: string, at: string) => ({
			_id: id,
			variantId,
			productId: 'p1',
			quantityDelta: -1,
			balanceAfter: 0,
			source: 'order_placed',
			createdAt: new Date(at),
		});
		await put(
			InventoryLedgerModel,
			sold('l1', 'evening', '2027-03-31T18:29:59.999Z'),
			sold('l2', 'night', '2027-03-31T12:00:00.000Z'),
			sold('l3', 'night', '2027-03-31T20:30:00.000Z'),
			sold('l4', 'morning', '2027-04-01T00:00:00.000Z'),
		);
		const days = await new MongoStockReadRepository().lastSoldOn(['evening', 'night', 'morning', 'never']);
		expect(Object.fromEntries(days)).toEqual({
			evening: '2027-03-31',
			night: '2027-04-01',
			morning: '2027-04-01',
		});
	});

	it('release step 0079 names the papers to compare by the days printed on them', async () => {
		await put(SupplierModel, {
			_id: 'sup_a',
			legalName: 'Bengal Mills',
			stateCode: '19',
			deletedAt: null,
			updatedAt: '2026-12-08T19:00:00.000Z',
		});
		await put(PurchaseInvoiceModel, {
			_id: 'pe_1',
			number: 'PE/1',
			status: 'posted',
			supplierId: 'sup_a',
			postedAt: '2026-12-03T20:30:00.000Z',
		});
		expect(await keepSuppliersOnPapers()).toContain(
			'purchase entry PE/1 (issued 2026-12-04; Bengal Mills changed 2026-12-09)',
		);
	});
});
