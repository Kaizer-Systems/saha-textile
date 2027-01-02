import { InsightSettings } from '@saha-textile/contracts';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { ExpenseBillModel } from '../src/models/bank.model';
import { BillParcelRowModel, BillParcelsModel } from '../src/models/bill-parcels.model';
import { GstRegistrationModel } from '../src/models/company.model';
import {
	AnalyticsDailyAggregateModel,
	CategoryModel,
	CreditNoteModel,
	InsightOrderChangeModel,
	InventoryCostLayerModel,
	OrderModel,
	ProductModel,
	ProductVariantModel,
} from '../src/models/index';
import { AccountsTemplateModel, TaxInvoiceModel } from '../src/models/ledger.model';
import { LocationModel } from '../src/models/locations.model';
import { MongoInsightsRepository } from '../src/repositories/insights.repository';

import { hasMongoEnv } from './mongo-test-env';
import { allStored, type Doc, meanwhile, ownDatabase, put, refuseNext } from './own-database';
import {
	AT,
	creditNoteRow,
	invoiceLineRow,
	locationRow,
	orderLineRow,
	orderRow,
	registrationRow,
	taxInvoiceRow,
} from './row-fixtures';

/** Business Insights: the GST inside a sale before and after its invoice, and what the couriers billed for the orders shown. */
const NOW = new Date('2026-12-24T06:00:00.000Z');
const settings = InsightSettings.parse({
	seasons: [],
	attributeRoles: { fabric: null, colour: null, occasion: null },
	kindLevel: 1,
	demandWeights: { faster: 25, hearts: 25, searches: 25, alerts: 25, soldOut: 25 },
	packingPerOrder: 0,
	tabAccess: [],
	revision: 0,
	updatedAt: null,
	updatedBy: null,
});

describe.skipIf(!hasMongoEnv())('Insights: GST of a sale and the couriers’ bills (integration, rs0)', () => {
	ownDatabase('ins_tax');
	const insights = new MongoInsightsRepository(7);
	const refresh = () => insights.refresh({ mode: 'all', settings, now: NOW });
	const salesOf = async () =>
		Object.fromEntries(
			(await allStored(AnalyticsDailyAggregateModel, { grain: 'sales' })).map((row) => {
				const { sales, taxable, gst } = row.metrics as Record<string, number>;
				return [(row.dims as Doc).orderId, { sales, taxable, gst }];
			}),
		);
	beforeAll(async () => {
		// Written inside a transaction by the refresh: their collections are there before it runs.
		await InsightOrderChangeModel.createCollection();
		await AnalyticsDailyAggregateModel.createCollection();
	});
	afterEach(() => {
		vi.restoreAllMocks();
	});

	/** One paid order of ₹1,050 for one piece of a product, with no tax kept on its line. */
	const sale = (id: string, productId: string, over: Doc = {}): Doc =>
		orderRow(id, {
			status: 'delivered',
			channel: 'shop',
			coupons: [],
			totalINR: 1_050,
			lines: [
				orderLineRow('a', {
					productId,
					variationId: null,
					quantity: 1,
					unitPriceINR: 1_050,
					unitPricePaid: 1_050,
					lineTotalINR: 1_050,
					lineTotalPaid: 1_050,
					couponINR: 0,
					categoryIds: [],
					tax: undefined,
				}),
			],
			...over,
		});

	it('takes the invoice’s own GST once issued, none under composition, else the dated rate of the product’s or its category’s HSN', async () => {
		await put(AccountsTemplateModel, {
			_id: 'tpl_hsn',
			code: 'RS-HSN-RATES',
			kind: 'taxRules',
			name: 'GST rates by HSN',
			appliesTo: { all: true, kinds: [] },
			versions: [],
			createdAt: AT,
			updatedAt: AT,
		});
		await put(CategoryModel, { _id: 'c_silk', slug: 'silk', hsnCode: '5007' }, { _id: 'c_other', slug: 'other' });
		await put(
			ProductModel,
			{ _id: 'p_silk', sku: 'P1', slug: 'p1', categoryIds: ['c_silk'] },
			{ _id: 'p_own', sku: 'P2', slug: 'p2', categoryIds: ['c_silk'], hsnCode: '6204' },
			{ _id: 'p_other', sku: 'P3', slug: 'p3', categoryIds: ['c_other'] },
		);
		await put(LocationModel, locationRow('loc_wb', { gstRegistrationId: 'reg', shipsOnline: true }));
		await put(LocationModel, locationRow('loc_small', { gstRegistrationId: 'reg_small' }));
		await put(
			GstRegistrationModel,
			registrationRow('reg', '19DBYPS6736R1ZZ'),
			registrationRow('reg_small', '19AAKFR1234M1ZV', {
				terms: [{ from: '2020-04-01', kind: 'composition', scheme: 'monthly' }],
			}),
		);
		const invoiceLine = (over: Doc) =>
			invoiceLineRow('a', { cgstINR: 60, sgstINR: 60, igstINR: 0, totalINR: 1_050, ...over });
		await put(
			OrderModel,
			sale('o_silk', 'p_silk'),
			sale('o_own', 'p_own'),
			sale('o_other', 'p_other'),
			sale('o_small', 'p_silk', { shipsFromLocationId: 'loc_small' }),
			sale('o_billed', 'p_silk'),
			sale('o_unbilled', 'p_silk'),
		);
		await put(
			TaxInvoiceModel,
			taxInvoiceRow('ti1', 'o_billed', { lines: [invoiceLine({})] }),
			taxInvoiceRow('ti2', 'o_unbilled', { lines: [invoiceLine({})], status: 'cancelled' }),
		);
		await refresh();
		// Before the rate list is in the books nothing is taken out, except what an issued invoice charges: 60 + 60.
		expect(await salesOf()).toEqual({
			o_silk: { sales: 1_050, taxable: 1_050, gst: 0 },
			o_own: { sales: 1_050, taxable: 1_050, gst: 0 },
			o_other: { sales: 1_050, taxable: 1_050, gst: 0 },
			o_small: { sales: 1_050, taxable: 1_050, gst: 0 },
			o_billed: { sales: 1_050, taxable: 930, gst: 120 },
			o_unbilled: { sales: 1_050, taxable: 1_050, gst: 0 },
		});
		const rate = (code: string, ratePercent: number) => ({
			key: `hsn_${code}`,
			name: `HSN ${code}`,
			code,
			ratePercent,
			from: '2020-04-01',
			hsnRate: { aboveINR: null, upToINR: null },
		});
		await AccountsTemplateModel.collection.updateOne({ _id: 'tpl_hsn' } as never, {
			$set: {
				versions: [
					{
						version: 1,
						validFrom: '2026-12-01',
						publishedAt: AT,
						publishedBy: null,
						content: { kind: 'taxRules', entries: [rate('5007', 5), rate('6204', 12)] },
					},
				],
			},
		});
		await refresh();
		// 5% inside ₹1,050 is ₹50; 12% inside it is ₹112.50.
		expect(await salesOf()).toEqual({
			o_silk: { sales: 1_050, taxable: 1_000, gst: 50 },
			o_own: { sales: 1_050, taxable: 937.5, gst: 112.5 },
			o_other: { sales: 1_050, taxable: 1_050, gst: 0 },
			o_small: { sales: 1_050, taxable: 1_050, gst: 0 },
			o_billed: { sales: 1_050, taxable: 930, gst: 120 },
			o_unbilled: { sales: 1_050, taxable: 1_000, gst: 50 },
		});
	});

	it('makes no row of a credit note that keeps no lines, and one of the note that has them', async () => {
		await put(OrderModel, sale('o1', 'p1'));
		await put(
			CreditNoteModel,
			creditNoteRow('cn1', 'o1', { lines: undefined }),
			creditNoteRow('cn2', 'o1', { lines: [invoiceLineRow('a', { outcome: 'restock', unitCostINR: 400 })] }),
		);
		expect(await refresh()).toEqual({ orders: 1, rows: 2 });
		const rows = await allStored(AnalyticsDailyAggregateModel, { grain: 'credits' });
		expect(rows.map((row) => row.key)).toEqual(['cn2:a']);
	});

	it('leaves everything as it was when a refresh is refused half way, and starts over when another took the order', async () => {
		await put(OrderModel, sale('o1', 'p1'));
		refuseNext(AnalyticsDailyAggregateModel, 'bulkWrite', 121, 'the rows were refused');
		await expect(refresh()).rejects.toThrow('the rows were refused');
		expect(await allStored(AnalyticsDailyAggregateModel)).toEqual([]);
		// Still on the list, so the next refresh makes its row.
		expect((await allStored(InsightOrderChangeModel)).map((row) => row.orderId)).toEqual(['o1']);
		let taken = 0;
		meanwhile(OrderModel, 'find', {
			after: async () => {
				if (!taken) taken = (await InsightOrderChangeModel.collection.deleteMany({})).deletedCount;
			},
			everyTime: true,
		});
		expect(await refresh()).toEqual({ orders: 0, rows: 0 });
		expect(taken).toBeGreaterThan(0);
		expect(await allStored(AnalyticsDailyAggregateModel)).toEqual([]);
	});

	it('adds up what the couriers’ posted bills charged for the orders shown', async () => {
		const row = (id: string, orderId: string, date: string, channel = 'shop'): Doc => ({
			_id: id,
			date,
			grain: 'sales',
			key: id,
			dims: { orderId, channel },
			metrics: {},
		});
		const parcels = (id: string, month: string, over: Doc = {}): Doc => ({
			_id: `link_${id}`,
			expenseBillId: id,
			mode: 'itemised',
			listId: `list_${id}`,
			month,
			...over,
		});
		let rows = 0;
		const billed = (expenseBillId: string, orderId: string | null, rupees: number, over: Doc = {}): Doc => ({
			_id: `row_${(rows += 1)}`,
			expenseBillId,
			listId: `list_${expenseBillId}`,
			place: rows,
			orderId,
			amountPaise: rupees * 100,
			...over,
		});
		const slice = (from: string, to: string, filters = {}) => ({ range: { from, to }, filters });
		expect(await insights.courierBilled(slice('2026-12-01', '2026-12-31'))).toEqual({ orders: 0, amount: 0 });
		await put(
			AnalyticsDailyAggregateModel,
			row('r1', 'o1', '2026-12-01'),
			row('r2', 'o1', '2026-12-01'),
			row('r3', 'o2', '2026-12-20', 'counter'),
			row('r4', 'o3', '2026-11-30'),
			row('r5', 'o4', '2026-12-05'),
		);
		await put(
			ExpenseBillModel,
			{ _id: 'eb1', status: 'posted' },
			{ _id: 'eb2', status: 'draft' },
			{ _id: 'eb3', status: 'posted' },
			{ _id: 'eb4', status: 'posted' },
			{ _id: 'eb5', status: 'posted' },
			{ _id: 'eb6', status: 'posted' },
		);
		await put(
			BillParcelsModel,
			parcels('eb1', '2026-12'),
			parcels('eb2', '2026-12'),
			parcels('eb3', '2027-01'),
			parcels('eb4', '2026-11'),
			parcels('eb5', '2026-12', { listId: null }),
			parcels('eb6', '2026-12', { mode: 'one_sum' }),
		);
		await put(
			BillParcelRowModel,
			// Parcels of order o1 on two posted bills, the second a later month's: ₹82.50 + ₹17.50 + ₹40.
			billed('eb1', 'o1', 82.5),
			billed('eb1', 'o1', 17.5),
			billed('eb1', null, 999),
			billed('eb3', 'o1', 40),
			billed('eb3', 'o3', 5),
			// A parcel picked by hand stands beside the list: ₹60 of order o2.
			billed('eb1', 'o2', 60, { listId: null }),
			// A bill not posted, a month before the orders shown, and a bill kept as one sum.
			billed('eb2', 'o4', 500),
			billed('eb4', 'o2', 700),
			billed('eb6', 'o2', 800),
			// Lists that don't count: one still being brought in, and one the bill has no list instead of.
			billed('eb1', 'o4', 900, { listId: 'list_waiting' }),
			billed('eb5', 'o4', 950),
			// The list's amount couldn't be read: it is no amount, and no order of its own beside o1's.
			billed('eb1', 'o1', 0, { amountPaise: null }),
		);
		expect(await insights.courierBilled(slice('2026-12-01', '2026-12-31'))).toEqual({ orders: 2, amount: 200 });
		expect(await insights.courierBilled(slice('2026-12-01', '2026-12-31', { channel: 'counter' }))).toEqual({
			orders: 1,
			amount: 60,
		});
		expect(await insights.courierBilled(slice('2026-12-05', '2026-12-05'))).toEqual({ orders: 0, amount: 0 });
	});

	it('lists the stock of products that are there, not of a removed one', async () => {
		await put(ProductModel, { _id: 'p1', sku: 'P1', slug: 'p1', title: { en: 'Kantha saree' }, status: 'live' });
		const variant = (id: string, productId: string): Doc => ({
			_id: id,
			productId,
			sku: `SKU-${id}`,
			status: 'live',
			optionSelectionHash: id,
			stock: { tracked: true, quantity: 3 },
		});
		await put(ProductVariantModel, variant('v1', 'p1'), variant('v2', 'gone'));
		await put(InventoryCostLayerModel, {
			_id: 'l1',
			variantId: 'v1',
			quantityReceived: 5,
			quantityRemaining: 3,
			unitCostINR: 400,
			receivedAt: new Date(AT),
		});
		const items = await insights.stock();
		expect(items.map((item) => [item.variantId, item.inStock, item.valueAtCost, item.onSale])).toEqual([
			['v1', 3, 1_200, true],
		]);
	});
});
