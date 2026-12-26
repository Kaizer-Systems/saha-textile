import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { connectMongo, disconnectMongo } from '../src/connection';
import {
	InventoryCostLayerModel,
	PurchaseInvoiceModel,
	PurchaseOrderModel,
	PurchaseReturnModel,
	StockAdjustmentModel,
	StockCountModel,
} from '../src/models/index';
import {
	MongoAdjustmentRequestRepository,
	MongoPurchaseEntryRepository,
	MongoPurchaseOrderRepository,
	MongoPurchaseReturnRepository,
	MongoStockCountRepository,
	MongoStockReadRepository,
} from '../src/repositories/purchasing.repository';
import { hasMongoEnv, insertRaw, runPrefix } from './mongo-test-env';

/**
 * V-19 (owner, 2026-12-06) for purchases and stock: purchase orders, entries, returns, stock counts and adjustments
 * list only what is at the reader's locations, plus records with no location; with no reach, everything. Cost layers
 * read back where they sit. Rows carry this run's prefix and are removed.
 */
describe.runIf(hasMongoEnv())('purchases and stock lists by location reach (rs0)', () => {
	const P = runPrefix('preach');
	const TAG = P.toUpperCase();
	const today = '2026-12-07';
	const orders = new MongoPurchaseOrderRepository();
	const entries = new MongoPurchaseEntryRepository();
	const returns = new MongoPurchaseReturnRepository();
	const counts = new MongoStockCountRepository();
	const requests = new MongoAdjustmentRequestRepository();
	const stock = new MongoStockReadRepository();
	const at = [
		['bar', 'loc_bar'],
		['mad', 'loc_mad'],
		['none', null],
	] as const;
	const createdAt = '2026-12-07T06:00:00.000Z';

	beforeAll(async () => {
		await connectMongo();
		for (const [key, location] of at) {
			await insertRaw(PurchaseOrderModel, {
				_id: `${P}po_${key}`,
				number: `${TAG}PO-${key}`,
				status: 'draft',
				supplierId: `${P}sup`,
				supplierName: `Supplier ${TAG}`,
				expectedBy: today,
				version: 1,
				createdAt,
				...(location ? { deliverToLocationId: location } : {}),
			});
			await insertRaw(PurchaseInvoiceModel, {
				_id: `${P}pe_${key}`,
				number: null,
				status: 'draft',
				paymentStatus: 'unpaid',
				supplierId: `${P}sup`,
				supplierName: `Supplier ${TAG}`,
				billNumber: `${TAG}${key}`,
				billNumberKey: `${TAG}${key}`.toLowerCase(),
				billDate: today,
				dueOn: today,
				version: 1,
				createdAt,
				locationId: location,
			});
			await insertRaw(PurchaseReturnModel, {
				_id: `${P}pr_${key}`,
				number: null,
				status: 'draft',
				kind: 'return_goods',
				purchaseEntryId: `${P}pe_${key}`,
				supplierId: `${P}sup`,
				supplierName: `Supplier ${TAG}`,
				version: 1,
				createdAt,
				locationId: location,
			});
			await insertRaw(StockCountModel, {
				_id: `${P}sc_${key}`,
				number: `${TAG}SC-${key}`,
				status: 'posted',
				startedAt: createdAt,
				version: 1,
				lines: [],
				locationId: location,
			});
			await insertRaw(StockAdjustmentModel, {
				_id: `${P}adj_${key}`,
				kind: 'adjustment',
				status: 'pending',
				variantId: `${P}var`,
				sku: `${TAG}SKU`,
				title: `Item ${TAG}`,
				requestedAt: createdAt,
				...(location ? { locationId: location } : {}),
			});
		}
		await insertRaw(InventoryCostLayerModel, {
			_id: `${P}lay_mad`,
			variantId: `${P}var`,
			purchaseInvoiceId: `${P}pe_mad`,
			unitCostINR: 100,
			quantityReceived: 2,
			quantityRemaining: 2,
			receivedAt: new Date(createdAt),
			locationId: 'loc_mad',
		});
		await insertRaw(InventoryCostLayerModel, {
			_id: `${P}lay_none`,
			variantId: `${P}var`,
			purchaseInvoiceId: `${P}pe_none`,
			unitCostINR: 100,
			quantityReceived: 1,
			quantityRemaining: 1,
			receivedAt: new Date(createdAt),
		});
	});

	afterAll(async () => {
		const ours = { _id: new RegExp(`^${P}`) };
		await Promise.all(
			[
				PurchaseOrderModel,
				PurchaseInvoiceModel,
				PurchaseReturnModel,
				StockCountModel,
				StockAdjustmentModel,
				InventoryCostLayerModel,
			].map((model) => (model as typeof PurchaseOrderModel).deleteMany(ours).exec()),
		);
		await disconnectMongo();
	});

	const ids = (rows: ReadonlyArray<{ id: string }>) => rows.map((row) => row.id.slice(P.length)).sort();
	const list = (reach?: readonly string[] | null) => ({
		q: TAG,
		filter: 'all',
		page: 1,
		pageSize: 50,
		today,
		...(reach === undefined ? {} : { reach }),
	});

	it('lists purchase orders delivering to the reader’s locations and those with none, under a search', async () => {
		const page = await orders.list(list(['loc_mad']));
		expect(ids(page.items)).toEqual(['po_mad', 'po_none']);
		expect(page.counts.all).toBe(2);
		expect(ids((await orders.list(list(null))).items)).toEqual(['po_bar', 'po_mad', 'po_none']);
		expect(ids((await orders.list(list())).items)).toEqual(['po_bar', 'po_mad', 'po_none']);
	});

	it('lists entries and returns received at or sent from the reader’s locations', async () => {
		const page = await entries.list(list(['loc_bar']));
		expect(ids(page.items)).toEqual(['pe_bar', 'pe_none']);
		expect(page.counts.draft).toBe(2);
		expect(ids((await returns.list(list(['loc_bar']))).items)).toEqual(['pr_bar', 'pr_none']);
		expect(ids((await returns.list(list([]))).items)).toEqual(['pr_none']);
	});

	it.each([
		['orders', orders, 'po'],
		['entries', entries, 'pe'],
		['returns', returns, 'pr'],
	] as const)('gives %s saved in one moment one place each, the same on every page', async (_name, rows, start) => {
		const pages = await Promise.all([1, 2, 3].map((page) => rows.list({ ...list(), page, pageSize: 1 })));
		expect(pages.flatMap(({ items }) => items.map(({ id }) => id.slice(P.length)))).toEqual([
			`${start}_none`,
			`${start}_mad`,
			`${start}_bar`,
		]);
	});

	it('lists counts of the reader’s locations and of every location, with the tab counts', async () => {
		const page = await counts.list({ filter: 'posted', page: 1, pageSize: 500, reach: ['loc_mad'] });
		const ours = page.items.filter((row) => row.id.startsWith(P));
		expect(ids(ours)).toEqual(['sc_mad', 'sc_none']);
		expect(page.items.some((row) => row.locationId === 'loc_bar' && row.id.startsWith(P))).toBe(false);
		const unknown = await counts.list({ filter: 'unknown', page: 1, pageSize: 500, reach: ['loc_mad'] });
		expect(ids(unknown.items.filter((row) => row.id.startsWith(P)))).toEqual(['sc_mad', 'sc_none']);
	});

	it('lists adjustment requests at the reader’s locations and those made before locations', async () => {
		const page = await requests.list({ status: 'pending', q: TAG, page: 1, pageSize: 50, reach: ['loc_bar'] });
		expect(ids(page.items)).toEqual(['adj_bar', 'adj_none']);
		expect(page.items.find((row) => row.id.endsWith('adj_bar'))?.locationId).toBe('loc_bar');
	});

	it('reads each cost layer with where it sits (none before locations)', async () => {
		const layers = await stock.openLayers([`${P}var`]);
		expect(
			layers
				.map((layer) => [layer.id.slice(P.length), layer.locationId])
				.sort((a, b) => String(a[0]).localeCompare(String(b[0]))),
		).toEqual([
			['lay_mad', 'loc_mad'],
			['lay_none', null],
		]);
	});
});
