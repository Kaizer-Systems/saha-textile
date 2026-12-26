import { describe, expect, it, vi } from 'vitest';

import { PurchaseEntriesController, PurchasePlacesController } from '../src/purchasing/purchase-entries.controller';
import { PurchaseOrdersController } from '../src/purchasing/purchase-orders.controller';
import { PurchaseReturnsController } from '../src/purchasing/purchase-returns.controller';
import { StockController, StockCountsController } from '../src/purchasing/stock.controller';

/**
 * V-19 and §1 of the brief "Locations, refunds and money from abroad" (approved 7 Dec 2026) at the controllers: every
 * purchases and stock list takes the reader's reach, and the person choosing a location goes with the write.
 */
const principal = { userId: 'adm_mad', permissions: [] } as never;
const places = { listReach: vi.fn(async () => ['loc_mad']) };

describe('purchases and stock lists follow the reader’s reach', () => {
	it('purchase orders, entries and returns', async () => {
		const orders = { list: vi.fn(), create: vi.fn(), update: vi.fn() };
		const po = new PurchaseOrdersController(orders as never, {} as never, places as never);
		await po.list({ filter: 'all' } as never, principal);
		expect(orders.list).toHaveBeenCalledWith({ filter: 'all' }, ['loc_mad']);
		po.create({ supplierId: 'sup_1' } as never, principal);
		po.update('po_1', { supplierId: 'sup_1' } as never, undefined);
		expect(orders.create).toHaveBeenCalledWith({ supplierId: 'sup_1' }, 'adm_mad', principal);
		expect(orders.update).toHaveBeenCalledWith('po_1', { supplierId: 'sup_1' }, null, null);

		const entries = { list: vi.fn(), twoPlaces: vi.fn(), postPreview: vi.fn() };
		const pe = new PurchaseEntriesController(entries as never, places as never);
		await pe.list({ filter: 'all' } as never, principal);
		expect(entries.list).toHaveBeenCalledWith({ filter: 'all' }, ['loc_mad']);
		// Where a bill would go depends on who asks: a month closed for staff is open to an accountant.
		pe.twoPlaces({ billDate: '2026-04-28' } as never, principal);
		expect(entries.twoPlaces).toHaveBeenCalledWith({ billDate: '2026-04-28' }, principal);
		// Whether goods of a stock count's own day were counted: nobody has said, they were, they weren't.
		pe.postPreview('pe_1', principal);
		pe.postPreview('pe_1', principal, { counted: 'true' });
		pe.postPreview('pe_1', principal, { counted: 'false' });
		expect(entries.postPreview.mock.calls).toEqual([
			['pe_1', principal, null],
			['pe_1', principal, true],
			['pe_1', principal, false],
		]);

		const returns = { list: vi.fn(), create: vi.fn(), update: vi.fn(), send: vi.fn(), returnable: vi.fn() };
		const pr = new PurchaseReturnsController(returns as never, places as never);
		await pr.list({ filter: 'all' } as never, principal);
		expect(returns.list).toHaveBeenCalledWith({ filter: 'all' }, ['loc_mad']);
		pr.create({ purchaseEntryId: 'pe_1' } as never, principal);
		pr.update('pr_1', { purchaseEntryId: 'pe_1' } as never, undefined);
		pr.send('pr_1', { requestKey: 'k' } as never, principal);
		expect(returns.create).toHaveBeenCalledWith({ purchaseEntryId: 'pe_1' }, 'adm_mad', principal);
		expect(returns.update).toHaveBeenCalledWith('pr_1', { purchaseEntryId: 'pe_1' }, null, null);
		expect(returns.send).toHaveBeenCalledWith('pr_1', { requestKey: 'k' }, 'adm_mad', principal);
		pr.returnable({ entryId: 'pe_1', kind: 'return_goods', locationId: 'loc_mad' } as never);
		expect(returns.returnable).toHaveBeenCalledWith('pe_1', 'return_goods', null, null, 'loc_mad');
	});

	it('the purchase forms’ locations', async () => {
		const forReader = vi.fn(async () => []);
		await new PurchasePlacesController({ forReader }).list(principal);
		expect(forReader).toHaveBeenCalledWith(principal);
	});

	it('stock counts and the approvals queue', async () => {
		const counts = { list: vi.fn() };
		await new StockCountsController(counts as never, places as never).list({ filter: 'all' } as never, principal);
		expect(counts.list).toHaveBeenCalledWith({ filter: 'all' }, ['loc_mad']);
		const approvals = { list: vi.fn() };
		await new StockController({} as never, approvals as never, places as never).approvalsList(
			{ status: 'pending' } as never,
			principal,
		);
		expect(approvals.list).toHaveBeenCalledWith({ status: 'pending' }, principal, ['loc_mad']);
	});
});
