import {
	AccountGroupModel,
	AnalyticsDailyAggregateModel,
	AttributeDefinitionModel,
	BillParcelRowModel,
	BillParcelsModel,
	buildMongoConfig,
	CategoryModel,
	connectMongo,
	CreditNoteModel,
	CustomerModel,
	disconnectMongo,
	ExpenseBillModel,
	getMongoose,
	InsightSettingModel,
	InventoryCostLayerModel,
	InventoryLedgerModel,
	JournalLineModel,
	LedgerModel,
	LocationModel,
	MongoDashboardRepository,
	MongoInsightsGlobeRepository,
	MongoInsightsRepository,
	OrderModel,
	OrderReturnModel,
	PaymentModel,
	ProductModel,
	ProductVariantModel,
	PurchaseInvoiceModel,
	PurchaseOrderModel,
	PurchaseReturnModel,
	ShipmentModel,
	ShopEventModel,
	SupplierModel,
	TaxInvoiceModel,
} from '@saha-textile/adapters-db-mongo';
import { InsightSettings } from '@saha-textile/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { InsightsCustomerMapService } from '../src/insights/insights-customer-map.service';
import { InsightsGlobeService } from '../src/insights/insights-globe.service';
import { InsightsReportSources } from '../src/insights/insights-report-sources';
import { InsightsSalesService } from '../src/insights/insights-sales.service';
import { InsightsSourceService } from '../src/insights/insights-source.service';
import { InsightsStockService } from '../src/insights/insights-stock.service';
import { context, NOW, principal, SETTINGS } from './insights-fixtures';

/**
 * Every Insights card and the home dashboard, on the real replica set, against one month of a small shop worked out by
 * hand. A card that stops agreeing with the invoices, the stock or the books of these days fails here.
 *
 *   RUN_DB_IT=1 node scripts/secrets/test-login.mjs run saha_textile_test -- pnpm --filter @saha-textile/api exec vitest run test/insights-reconcile-replica-set.test.ts
 *
 * THE MONTH (today is 29 Nov 2026; amounts in ₹, GST included)
 *
 *   sold                                   for      GST   cost    customer, where
 *   O1  5 Nov  2 red sarees              10,500    500   4,000   c1, West Bengal; delivery 105 (5 of GST)
 *   O2 10 Nov  2.5 m of cotton at 420     1,050     50     500   c1, West Bengal; not invoiced yet
 *   O3 12 Nov  1 red saree                8,000      0   2,000   c2, USA, PayPal: exported with no GST; delivery 1,500
 *   O4 15 Nov  a set: 1 red + 1 green     6,300    300   2,800   c3, Delhi, sent from the second shop
 *   O6 16 Nov  1 green saree              2,100      –       –   c4, never paid, cancelled: no sale
 *   O7 18 Nov  1 green saree              2,100    100     800   c4, Maharashtra
 *   O8 14 Nov  1 green saree              2,100    100     800   c5, Assam; the parcel came back
 *                                        ──────  ─────  ──────
 *                                        30,050  1,050  10,900   6 orders, 5 customers, 8 pieces (the cut is one)
 *
 *   given back   one red saree of O1, received 20 Nov, credit note 21 Nov: 5,250 (250 of GST, 2,000 of cost)
 *                O8 undelivered, credit note 24 Nov: 2,100 (100 of GST, 800 of cost)
 *   books        couriers 1,500; gateway 600, of which PayPal's fee on O3 is 400; rent 2,000. Packing: 20 an order.
 *
 * THE STOCK (cost ₹2,000 a red, ₹800 a green, ₹200 a metre of cotton, ₹1,000 a saree taken off sale)
 *
 *   red     10 on 1 Oct, −2 −1 −1 sold, +1 back             =  7      14,000  (5 in the first shop, 2 in the second)
 *   green    3 on 1 Oct, −1 −1 −1 sold, +1 back on 24 Nov   =  1         800  (none left from 18 to 23 Nov: 6 days)
 *   cotton  20 m received 2 Nov, −2.5 sold, −1 sent back    = 16.5 m   3,300
 *   old      5 on 1 Oct, off sale                           =  5       5,000
 *                                                                     ──────
 *                                                                     23,100
 */
process.env.MONGODB_DB_NAME = 'saha_textile_it_insights_reconcile';

function hasMongoEnv(): boolean {
	if (process.env.RUN_DB_IT !== '1') return false;
	try {
		buildMongoConfig();
		return true;
	} catch {
		return false;
	}
}

const noon = (day: string) => new Date(`${day}T06:30:00.000Z`);

type Row = Record<string, unknown> & { _id: string };
/** Straight to the collection, in the shape the shop's own stores leave there. */
const put = (model: { collection: { insertMany: (docs: never) => Promise<unknown> } }, rows: Row[]) =>
	model.collection.insertMany(rows as never);

const settings = InsightSettings.parse({
	...SETTINGS,
	seasons: [{ id: 'wed26', name: { en: 'Wedding season 2026' }, from: '2026-11-01', to: '2026-11-30' }],
});

/** `cost` is for one unit of stock: a saree, or a tenth of a metre of cotton. */
const GOODS = {
	red: { productId: 'p-red', variationId: 'v-red', sku: 'RED', title: { en: 'Red silk' }, cat: 'silk', cost: 2000 },
	grn: { productId: 'p-grn', variationId: 'v-grn', sku: 'GRN', title: { en: 'Green silk' }, cat: 'silk', cost: 800 },
	cot: { productId: 'p-cot', variationId: 'v-cot', sku: 'COT', title: { en: 'Cotton' }, cat: 'fabric', cost: 20 },
};
type Goods = keyof typeof GOODS;

const line = (
	goods: Goods,
	sold: { lineId: string; quantity: number; unitPriceINR: number; total: number; gst: number },
	over: Record<string, unknown> = {},
) => {
	const { cat, cost, ...item } = GOODS[goods];
	return {
		...item,
		lineId: sold.lineId,
		quantity: sold.quantity,
		unitPriceINR: sold.unitPriceINR,
		unitPricePaid: sold.unitPriceINR,
		lineTotalINR: sold.total,
		lineTotalPaid: sold.total,
		couponINR: 0,
		unitCostINR: cost,
		categoryIds: [cat],
		mainCategoryId: cat,
		role: 'product',
		tax: { hsn: '5007', ratePercent: 5, taxINR: sold.gst },
		...over,
	};
};

const order = (
	id: string,
	day: string,
	input: { customer: string; status: string; lines: Array<Record<string, unknown>>; total: number; to: object },
	over: Record<string, unknown> = {},
): Row => ({
	_id: id,
	orderNumber: `ST-${id}`,
	status: input.status,
	currency: 'INR',
	gateway: 'ccavenue',
	channel: 'shop',
	subtotalINR: input.total,
	subtotalPaid: input.total,
	totalINR: input.total,
	totalPaid: input.total,
	coupons: [],
	statusTimeline: [{ status: 'placed' }],
	userId: input.customer,
	buyer: { kind: 'person', customerId: input.customer },
	shipsFromLocationId: 'shop-1',
	addresses: { delivery: input.to },
	lines: input.lines,
	createdAt: noon(day),
	updatedAt: noon(day),
	...over,
});

const inIndia = (code: string, state: string, city: string, postalCode: string) => ({
	countryCode: 'IN',
	subdivisionCode: `IN-${code}`,
	state,
	city,
	postalCode,
});

const move = (id: string, goods: string, day: string, delta: number, balanceAfter: number, source: string): Row => ({
	_id: id,
	variantId: `v-${goods}`,
	productId: `p-${goods}`,
	quantityDelta: delta,
	balanceAfter,
	source,
	createdAt: noon(day),
});

const layer = (
	id: string,
	goods: string,
	locationId: string,
	stock: { cost: number; received: number; left: number; day: string; purchaseInvoiceId?: string },
): Row => ({
	_id: id,
	variantId: `v-${goods}`,
	locationId,
	purchaseInvoiceId: stock.purchaseInvoiceId ?? null,
	unitCostINR: stock.cost,
	quantityReceived: stock.received,
	quantityRemaining: stock.left,
	receivedAt: noon(stock.day),
});

const noteLine = (lineId: string, goods: Goods, totalINR: number, taxINR: number) => ({
	lineId,
	sku: GOODS[goods].sku,
	title: GOODS[goods].title.en,
	hsn: '5007',
	quantity: 1,
	unitPriceINR: totalINR,
	ratePercent: 5,
	taxableINR: totalINR - taxINR,
	igstINR: taxINR,
	totalINR,
	outcome: 'restock',
	unitCostINR: GOODS[goods].cost,
});

const invoice = (id: string, orderId: string, taxINR: number, totalINR: number): Row => ({
	_id: id,
	number: id,
	orderId,
	status: 'issued',
	lines: [{ lineId: 'l1', cgstINR: 0, sgstINR: 0, igstINR: taxINR, totalINR }],
});

async function seedShop(): Promise<void> {
	await put(CategoryModel, [
		{ _id: 'silk', name: { en: 'Silk sarees' }, slug: 'silk', path: ['silk'], depth: 0, displayOrder: 1 },
		{ _id: 'fabric', name: { en: 'Fabric' }, slug: 'fabric', path: ['fabric'], depth: 0, displayOrder: 2 },
	]);
	const terms = (codes: string[]) => codes.map((code) => ({ code, label: { en: code } }));
	await put(AttributeDefinitionModel, [
		{ _id: 'a-fabric', code: 'fabric', label: { en: 'Fabric' }, terms: terms(['silk', 'cotton']) },
		{ _id: 'a-colour', code: 'colour', label: { en: 'Colour' }, terms: terms(['red', 'green', 'blue']) },
	]);
	const product = (id: string, title: string, cat: string, fabric: string, over: object = {}): Row => ({
		_id: id,
		slug: id,
		sku: id,
		status: 'live',
		title: { en: title },
		soldBy: 'piece',
		categoryIds: [cat],
		attributes: [{ code: 'fabric', terms: [{ code: fabric, isBase: true }] }],
		...over,
	});
	await put(ProductModel, [
		product('p-red', 'Red silk', 'silk', 'silk'),
		product('p-grn', 'Green silk', 'silk', 'silk'),
		product('p-cot', 'Cotton', 'fabric', 'cotton', { soldBy: 'metre' }),
		product('p-old', 'Old silk', 'silk', 'silk', { status: 'draft' }),
	]);
	const variant = (goods: string, colour: string, quantity: number): Row => ({
		_id: `v-${goods}`,
		productId: `p-${goods}`,
		sku: goods.toUpperCase(),
		optionSelectionHash: goods,
		status: 'live',
		stock: { tracked: true, quantity },
		optionSelections: [{ attributeCode: 'colour', termCode: colour }],
	});
	await put(ProductVariantModel, [
		variant('red', 'red', 7),
		variant('grn', 'green', 1),
		variant('cot', 'blue', 165),
		variant('old', 'red', 5),
	]);
	await put(LocationModel, [
		{ _id: 'shop-1', shortCode: 'S1', name: 'First shop', active: true },
		{ _id: 'shop-2', shortCode: 'S2', name: 'Second shop', active: true },
	]);
	await put(
		CustomerModel,
		['c1', 'c2', 'c3', 'c4', 'c5'].map((id) => ({ _id: id, displayName: `Customer ${id}`, status: 'active' })),
	);
}

async function seedOrders(): Promise<void> {
	const bengal = inIndia('WB', 'West Bengal', 'Kolkata', '700001');
	const mumbai = inIndia('MH', 'Maharashtra', 'Mumbai', '400001');
	const greenSaree = line('grn', { lineId: 'l1', quantity: 1, unitPriceINR: 2100, total: 2100, gst: 100 });
	await put(OrderModel, [
		order(
			'O1',
			'2026-11-05',
			{
				customer: 'c1',
				status: 'delivered',
				total: 10605,
				to: bengal,
				lines: [line('red', { lineId: 'l1', quantity: 2, unitPriceINR: 5250, total: 10500, gst: 500 })],
			},
			{ shipping: { chargeINR: 105 }, statusTimeline: [{ status: 'placed' }, { status: 'shipped' }] },
		),
		order('O2', '2026-11-10', {
			customer: 'c1',
			status: 'paid',
			total: 1050,
			to: bengal,
			lines: [line('cot', { lineId: 'l1', quantity: 25, unitPriceINR: 420, total: 1050, gst: 50 })],
		}),
		order(
			'O3',
			'2026-11-12',
			{
				customer: 'c2',
				status: 'shipped',
				total: 9500,
				to: { countryCode: 'US', state: 'California', city: 'Fremont', postalCode: '94536' },
				// The line keeps the GST it would carry in India; its invoice charges none.
				lines: [line('red', { lineId: 'l1', quantity: 1, unitPriceINR: 8000, total: 8000, gst: 380.95 })],
			},
			{
				currency: 'USD',
				currencyRecord: { markupPercent: 5 },
				gateway: 'paypal',
				shipping: { chargeINR: 1500 },
			},
		),
		order(
			'O4',
			'2026-11-15',
			{
				customer: 'c3',
				status: 'delivered',
				total: 6300,
				to: inIndia('DL', 'Delhi', 'New Delhi', '110001'),
				lines: [
					line('red', { lineId: 'set', quantity: 1, unitPriceINR: 0, total: 0, gst: 0 }, { role: 'bundle' }),
					line(
						'red',
						{ lineId: 'l1', quantity: 1, unitPriceINR: 4200, total: 4200, gst: 200 },
						{ role: 'piece', parentLineId: 'set' },
					),
					line(
						'grn',
						{ lineId: 'l2', quantity: 1, unitPriceINR: 2100, total: 2100, gst: 100 },
						{ role: 'piece', parentLineId: 'set' },
					),
				],
			},
			{ shipsFromLocationId: 'shop-2' },
		),
		order(
			'O6',
			'2026-11-16',
			{ customer: 'c4', status: 'cancelled', total: 2100, to: mumbai, lines: [greenSaree] },
			{ statusTimeline: [{ status: 'awaiting_payment' }] },
		),
		order('O7', '2026-11-18', {
			customer: 'c4',
			status: 'paid',
			total: 2100,
			to: mumbai,
			lines: [greenSaree],
		}),
		order('O8', '2026-11-14', {
			customer: 'c5',
			status: 'shipped',
			total: 2100,
			to: inIndia('AS', 'Assam', 'Guwahati', '781001'),
			lines: [greenSaree],
		}),
	]);
	const paid = (orderId: string, amountINR: number, over: object = {}): Row => ({
		_id: `pay-${orderId}`,
		orderId,
		method: 'gateway',
		state: 'received',
		amountINR,
		...over,
	});
	await put(PaymentModel, [
		paid('O1', 10605),
		paid('O2', 1050),
		// A fee of 5 dollars at ₹80.
		paid('O3', 9500, { paypal: { paypalFee: 5, exchangeRate: { targetCurrency: 'INR', value: 80 } } }),
		paid('O4', 6300),
		paid('O7', 2100),
		paid('O8', 2100),
	]);
	await put(TaxInvoiceModel, [
		invoice('INV-1', 'O1', 500, 10500),
		invoice('INV-3', 'O3', 0, 8000),
		invoice('INV-8', 'O8', 100, 2100),
	]);
	const back = (id: string, orderId: string, status: string): Row => ({
		_id: id,
		number: id,
		orderId,
		status,
		reason: 'changed_mind',
		createdAt: '2026-11-20T06:30:00.000Z',
		lines: [{ lineId: 'l1', quantity: 1, unitPriceINR: 5250 }],
	});
	await put(OrderReturnModel, [
		back('R1', 'O1', 'credit_note'),
		// Asked for, and called off: nothing came back.
		back('R2', 'O4', 'requested'),
		back('R3', 'O7', 'cancelled'),
	]);
	await put(CreditNoteModel, [
		{
			_id: 'CN1',
			number: 'CN1',
			orderId: 'O1',
			kind: 'goods_returned',
			status: 'issued',
			date: '2026-11-21',
			totalINR: 5250,
			lines: [noteLine('l1', 'red', 5250, 250)],
		},
		{
			_id: 'CN2',
			number: 'CN2',
			orderId: 'O8',
			kind: 'undelivered',
			status: 'issued',
			date: '2026-11-24',
			totalINR: 2100,
			lines: [noteLine('l1', 'grn', 2100, 100)],
		},
	]);
	await put(ShipmentModel, [
		{ _id: 'S1', orderId: 'O1', shippedOn: '2026-11-06', deliveredOn: '2026-11-09' },
		{ _id: 'S4', orderId: 'O4', shippedOn: '2026-11-16', deliveredOn: '2026-11-20' },
		{ _id: 'S3', orderId: 'O3', shippedOn: '2026-11-14', deliveredOn: null },
	]);
	const missed = (id: string, date: string, noResults: number): Row => ({
		_id: id,
		grain: 'search_query',
		key: 'tussar',
		date,
		dims: { query: 'tussar' },
		metrics: { noResults },
	});
	// Looked for twice and once this month, and seven times the month before.
	await put(AnalyticsDailyAggregateModel, [
		missed('q1', '2026-11-04', 2),
		missed('q2', '2026-11-20', 1),
		missed('q3', '2026-10-20', 7),
	]);
	await put(ShopEventModel, [
		{
			_id: 'ev1',
			name: 'Wedding sale',
			title: { en: 'Wedding sale' },
			type: 'sale',
			status: 'ended',
			startsAt: noon('2026-11-12'),
			endsAt: noon('2026-11-16'),
			saleRecord: { discountINR: 500 },
		},
	]);
}

async function seedStock(): Promise<void> {
	await put(InventoryLedgerModel, [
		move('m1', 'red', '2026-10-01', 10, 10, 'opening_stock'),
		move('m2', 'red', '2026-11-05', -2, 8, 'order_placed'),
		move('m3', 'red', '2026-11-12', -1, 7, 'order_placed'),
		move('m4', 'red', '2026-11-15', -1, 6, 'order_placed'),
		move('m5', 'red', '2026-11-21', 1, 7, 'order_returned'),
		move('m6', 'grn', '2026-10-01', 3, 3, 'opening_stock'),
		move('m7', 'grn', '2026-11-14', -1, 2, 'order_placed'),
		move('m8', 'grn', '2026-11-15', -1, 1, 'order_placed'),
		move('m9', 'grn', '2026-11-18', -1, 0, 'order_placed'),
		move('m10', 'grn', '2026-11-24', 1, 1, 'order_returned'),
		move('m11', 'cot', '2026-11-02', 200, 200, 'purchase_invoice'),
		move('m12', 'cot', '2026-11-10', -25, 175, 'order_placed'),
		move('m13', 'cot', '2026-11-25', -10, 165, 'purchase_return'),
		move('m14', 'old', '2026-10-01', 5, 5, 'opening_stock'),
	]);
	await put(InventoryCostLayerModel, [
		layer('L1', 'red', 'shop-1', { cost: 2000, received: 7, left: 5, day: '2026-10-01' }),
		layer('L2', 'red', 'shop-2', { cost: 2000, received: 3, left: 2, day: '2026-10-01' }),
		layer('L3', 'grn', 'shop-1', { cost: 800, received: 2, left: 1, day: '2026-10-01' }),
		layer('L4', 'grn', 'shop-2', { cost: 800, received: 1, left: 0, day: '2026-10-01' }),
		layer('L5', 'cot', 'shop-1', {
			cost: 20,
			received: 200,
			left: 165,
			day: '2026-11-02',
			purchaseInvoiceId: 'PI1',
		}),
		layer('L6', 'old', 'shop-1', { cost: 1000, received: 5, left: 5, day: '2026-10-01' }),
	]);
	await put(SupplierModel, [{ _id: 's1', tradeName: 'Phulia Weavers' }]);
	const bought = (id: string, status: string, receivedQuantity: number, sentAt: string | null): Row => ({
		_id: id,
		number: id,
		supplierId: 's1',
		status,
		createdAt: '2026-11-01T05:00:00.000Z',
		sentAt,
		lines: [{ variantId: 'v-cot', quantity: 200, receivedQuantity }],
	});
	await put(PurchaseOrderModel, [
		bought('PO1', 'received', 200, '2026-11-01T06:30:00.000Z'),
		// Not sent yet, so not ordered yet.
		bought('PO2', 'draft', 0, null),
	]);
	await put(PurchaseInvoiceModel, [
		{
			_id: 'PI1',
			billNumberKey: 'pi1',
			supplierId: 's1',
			status: 'posted',
			purchaseOrderId: 'PO1',
			billDate: '2026-11-02',
			goodsReceivedOn: '2026-11-02',
			// 20 m at ₹200 a metre, and ₹200 of GST.
			totals: { totalINR: 4200 },
			lines: [{ variantId: 'v-cot', quantity: 200, soldBy: 'metre', unitCostINR: 200 }],
		},
	]);
	const sentBack = (id: string, status: string, quantity: number, sentAt: string | null): Row => ({
		_id: id,
		number: id,
		supplierId: 's1',
		status,
		createdAt: '2026-11-25T05:00:00.000Z',
		sentAt,
		lines: [{ variantId: 'v-cot', quantity }],
	});
	await put(PurchaseReturnModel, [
		sentBack('PR1', 'sent', 10, '2026-11-25T06:30:00.000Z'),
		sentBack('PR2', 'draft', 70, null),
	]);
}

async function seedBooks(): Promise<void> {
	await put(AccountGroupModel, [
		{ _id: 'g-direct', name: 'Direct expenses' },
		{ _id: 'g-indirect', name: 'Indirect expenses' },
	]);
	const ledger = (id: string, name: string, groupId: string, systemKey: string): Row => ({
		_id: id,
		name,
		groupId,
		nature: 'expense',
		systemKey,
	});
	await put(LedgerModel, [
		ledger('le-cogs', 'Cost of goods sold', 'g-direct', 'cost_of_goods_sold'),
		ledger('le-courier', 'Courier charges', 'g-direct', 'courier_charges'),
		ledger('le-gateway', 'Gateway charges', 'g-indirect', 'gateway_charges'),
		ledger('le-rent', 'Shop rent', 'g-indirect', 'rent'),
	]);
	const booked = (id: string, ledgerId: string, date: string, rupees: number): Row => ({
		_id: id,
		ledgerId,
		date,
		debitPaise: Math.max(0, rupees) * 100,
		creditPaise: Math.max(0, -rupees) * 100,
	});
	await put(JournalLineModel, [
		booked('J1', 'le-rent', '2026-11-03', 2000),
		booked('J2', 'le-courier', '2026-11-28', 1500),
		booked('J3', 'le-gateway', '2026-11-28', 600),
		booked('J4', 'le-cogs', '2026-11-28', 10900),
		booked('J5', 'le-cogs', '2026-11-28', -2800),
		// October's rent is not November's.
		booked('J6', 'le-rent', '2026-10-03', 2000),
	]);
	await put(ExpenseBillModel, [
		{ _id: 'EB1', number: 'EB1', status: 'posted' },
		{ _id: 'EB2', number: 'EB2', status: 'draft' },
	]);
	await put(BillParcelsModel, [
		{ _id: 'BP1', expenseBillId: 'EB1', mode: 'itemised', listId: 'list_1', month: '2026-11' },
		{ _id: 'BP2', expenseBillId: 'EB2', mode: 'itemised', listId: 'list_2', month: '2026-11' },
	]);
	const billed = (expenseBillId: string, listId: string, place: number, orderId: string, rupees: number) => ({
		_id: `${listId}:${place}`,
		expenseBillId,
		listId,
		place,
		orderId,
		amountPaise: rupees * 100,
	});
	await put(BillParcelRowModel, [
		billed('EB1', 'list_1', 1, 'O1', 120),
		billed('EB1', 'list_1', 2, 'O3', 1100),
		billed('EB1', 'list_1', 3, 'O4', 130),
		billed('EB1', 'list_1', 4, 'O8', 150),
		// A bill that is not posted has charged nothing yet.
		billed('EB2', 'list_2', 1, 'O2', 999),
	]);
}

const OWNER = principal([
	'insights.index',
	'stock.cost',
	'accounts.index',
	'order.index',
	'customer.index',
	'stock.index',
	'purchase.index',
]);

/** This month, compared with nothing, and what a card asks besides. */
const ask = <T>(extra: object = {}) => ({ preset: 'this_month', compare: 'none', ...extra }) as T;
/** Each row of an answer as `key: value`, whatever order it came in. */
const byKey = <T extends object>(rows: readonly T[], key: keyof T, value: keyof T) =>
	Object.fromEntries(rows.map((row) => [String(row[key]), row[value]]));
const total = (values: readonly number[]) => Math.round(values.reduce((sum, value) => sum + value, 0) * 100) / 100;

describe.skipIf(!hasMongoEnv())(
	'Insights and the home dashboard agree with the orders, the stock and the books',
	() => {
		const repo = new MongoInsightsRepository();
		const ctx = context(repo as never);
		const sales = new InsightsSalesService(ctx, { getSettings: async () => null });
		const stock = new InsightsStockService(ctx);
		const builder = new InsightsSourceService(ctx);
		const reports = new InsightsReportSources(ctx);
		const people = new InsightsCustomerMapService(ctx);
		const globe = new InsightsGlobeService(ctx, new MongoInsightsGlobeRepository(), { areas: async () => ({}) });
		const home = new MongoDashboardRepository();

		// A busy Mac's replica set can take half a minute to drop a database or build its indexes.
		beforeAll(async () => {
			await connectMongo();
			await getMongoose().connection.db?.dropDatabase();
			await seedShop();
			await seedOrders();
			await seedStock();
			await seedBooks();
			await put(InsightSettingModel, [{ _id: 'settings', ...settings }]);
			// Twice: making every row again leaves one row for each line, never two.
			for (let run = 0; run < 2; run++) await repo.refresh({ mode: 'all', settings, now: NOW });
		}, 180_000);

		afterAll(async () => {
			await getMongoose().connection.db?.dropDatabase();
			await disconnectMongo();
		}, 180_000);

		it('Overview: what was sold, to whom, and what came back', async () => {
			const out = await sales.overview(OWNER, ask());
			expect(out.range).toEqual({ from: '2026-11-01', to: '2026-11-29' });
			expect(out.totals).toEqual({
				sales: 30050,
				orders: 6,
				aov: 5008.33, // 30,050 ÷ 6
				pieces: 8,
				customers: 5,
				newCustomers: 5,
				discounts: 0,
				returns: 5250,
				margin: 18100, // 30,050 − 1,050 of GST − 10,900 of cost
			});
			expect(total(out.spark.map((point) => point.sales))).toBe(30050);
			expect(total(out.spark.map((point) => point.returns))).toBe(5250);
		});

		it('Sales over time, and customers by week: a customer of two weeks is counted in each', async () => {
			const money = await sales.series(OWNER, ask({ measure: 'sales', granularity: 'day' }));
			expect(money.points.filter((point) => point.value)).toEqual([
				{ start: '2026-11-05', value: 10500 },
				{ start: '2026-11-10', value: 1050 },
				{ start: '2026-11-12', value: 8000 },
				{ start: '2026-11-14', value: 2100 },
				{ start: '2026-11-15', value: 6300 },
				{ start: '2026-11-18', value: 2100 },
			]);
			const buyers = await sales.series(OWNER, ask({ measure: 'customers', granularity: 'week' }));
			expect(buyers.points.filter((point) => point.value)).toEqual([
				{ start: '2026-11-02', value: 1 }, // c1
				{ start: '2026-11-09', value: 4 }, // c1 again, c2, c5, c3
				{ start: '2026-11-16', value: 1 }, // c4
			]);
		});

		it('Sales by kind, colour, price, State, market and payment each add up to the month', async () => {
			const split = async (dim: string, measure = 'sales') => {
				const out = await sales.breakdown(OWNER, ask({ dim, measure, top: 50 }));
				return { rows: byKey(out.rows, 'key', 'value'), total: out.total };
			};
			expect(await split('kind')).toEqual({ rows: { silk: 29000, fabric: 1050 }, total: 30050 });
			expect(await split('colour')).toEqual({ rows: { red: 22700, green: 6300, blue: 1050 }, total: 30050 });
			// By the price of one saree, or of one metre.
			expect(await split('priceBand')).toEqual({
				rows: { '5000_8000': 10500, over_8000: 8000, '3000_5000': 4200, '1500_3000': 6300, under_1500: 1050 },
				total: 30050,
			});
			expect((await split('state')).rows).toMatchObject({ WB: 11550, DL: 6300, MH: 2100, AS: 2100 });
			expect(await split('market')).toEqual({ rows: { india: 22050, abroad: 8000 }, total: 30050 });
			expect(await split('payment')).toEqual({ rows: { ccavenue: 22050, paypal: 8000 }, total: 30050 });
			// Silk: 29,000 − 1,000 of GST − 10,400 of cost. Fabric: 1,050 − 50 − 500.
			expect(await split('kind', 'margin')).toEqual({ rows: { silk: 17600, fabric: 500 }, total: 18100 });
			expect((await split('kind', 'pieces')).rows).toEqual({ silk: 7, fabric: 1 });
		});

		it('Did we make money: the whole shop, one market and one kind', async () => {
			expect(await sales.profit(OWNER, ask())).toMatchObject({
				filtered: false,
				paid: 30050,
				returns: 5250,
				priceCuts: 0,
				undelivered: 2100,
				gst: 700, // 1,050 − 250 − 100
				cost: 8100, // 10,900 − 2,000 − 800
				delivery: 1600, // 105 less its 5 of GST, and 1,500 that carries none
				couriers: 1500,
				fees: 600,
				packing: 120,
				running: 2000,
				profit: 11280,
			});
			// 8,000 − 2,000 + 1,500 − 400 − 20
			expect(await sales.profit(OWNER, ask({ market: 'abroad' }))).toMatchObject({
				filtered: true,
				paid: 8000,
				gst: 0,
				cost: 2000,
				delivery: 1500,
				couriers: 0,
				fees: 400,
				packing: 20,
				running: 0,
				profit: 7080,
			});
			// 1,050 − 50 − 500 − 20
			expect(await sales.profit(OWNER, ask({ kind: 'fabric' }))).toMatchObject({
				filtered: true,
				paid: 1050,
				fees: 0,
				profit: 480,
			});
		});

		it('What one order leaves, in India and abroad', async () => {
			expect(await sales.unitEconomics(OWNER, ask({ market: 'india' }))).toMatchObject({
				orders: 5,
				bill: 4410, // 22,050 ÷ 5
				gst: 210,
				cost: 1780, // 8,900 ÷ 5
				delivery: 20, // 100 ÷ 5
				courier: 133.33, // (120 + 130 + 150) ÷ the 3 orders the bills name
				courierFrom: 'parcels',
				fees: 40, // (600 − PayPal's 400) ÷ 5
				packing: 20,
				markup: 0,
				left: 2246.67,
			});
			expect(await sales.unitEconomics(OWNER, ask({ market: 'abroad' }))).toMatchObject({
				orders: 1,
				bill: 8000,
				gst: 0,
				cost: 2000,
				delivery: 1500,
				courier: 1100,
				fees: 400,
				packing: 20,
				markup: 400, // 5% of 8,000
				left: 6380,
			});
		});

		it('Where the money goes, and what orders from abroad cost', async () => {
			const costs = await sales.costs(OWNER, ask());
			// Goods sold stay out: they are a step of their own in the profit.
			expect(byKey(costs.groups, 'name', 'value')).toEqual({
				'Direct expenses': 1500,
				'Indirect expenses': 2600,
			});
			expect((await sales.abroad(OWNER, ask())).rows).toEqual([
				{ country: 'US', currency: 'USD', sales: 8000, paypalFees: 400, markup: 400 },
			]);
		});

		it('Orders: where they stopped, how long they took, what came back and why', async () => {
			const flow = await sales.flow(OWNER, ask());
			expect(
				Object.fromEntries(flow.links.map((link) => [`${link.source} > ${link.target}`, link.value])),
			).toEqual({
				'placed > paid': 6,
				'placed > not_paid': 1,
				'not_paid > cancelled': 1,
				'paid > packed': 4, // O2 and O7 wait
				'packed > shipped': 4,
				'shipped > delivered': 2, // O1, O4; O3 is on its way
				'shipped > rto': 1, // O8
				'delivered > returned': 1, // O1
			});
			const zones = (await sales.delivery(OWNER, ask())).zones.filter((zone) => zone.count);
			expect(zones.map(({ zone, count, stats }) => [zone, count, stats])).toEqual([
				['kolkata', 1, [3, 3, 3, 3, 3]], // one parcel: every point of the box is its 3 days
				['metro', 1, [4, 4, 4, 4, 4]],
			]);
			const states = await sales.returnsByState(OWNER, ask());
			expect(
				Object.fromEntries(
					states.rows.map((row) => [row.state, [row.orders, row.pieces, row.returned, row.undelivered]]),
				),
			).toEqual({ WB: [2, 3, 1, 0], DL: [1, 2, 0, 0], MH: [1, 1, 0, 0], AS: [1, 1, 0, 1] });
			expect(states).toMatchObject({
				country: 'IN',
				homeCountry: 'IN',
				countries: [
					{ country: 'IN', orders: 5 },
					{ country: 'US', orders: 1 },
				],
			});
			expect((await sales.returnReasons(OWNER, ask())).rows).toEqual([
				{ key: 'changed_mind', label: 'changed_mind', count: 1, share: 100 },
			]);
		});

		it('Customers: how often they come back, what they spent and where they live', async () => {
			expect(await sales.repeatGap(OWNER)).toMatchObject({ medianDays: 5, repeatRate: 20 }); // c1, 5 and 10 Nov
			const { segments } = await sales.rfm(OWNER);
			expect(total(segments.map((segment) => segment.customers))).toBe(5);
			expect(total(segments.map((segment) => segment.sales))).toBe(30050);
			expect((await sales.cohorts(OWNER)).cohorts.filter((row) => row.customers)).toEqual([
				expect.objectContaining({ month: '2026-11', customers: 5 }),
			]);
			const map = await people.map(OWNER, ask());
			const tiles = [...map.states, ...(map.abroad ? [map.abroad] : [])];
			expect(
				Object.fromEntries(tiles.map((tile) => [tile.key, [tile.customers, tile.orders, tile.sales]])),
			).toEqual({
				WB: [1, 2, 11550],
				DL: [1, 1, 6300],
				MH: [1, 1, 2100],
				AS: [1, 1, 2100],
				abroad: [1, 1, 8000],
			});
			const countries = await globe.places(OWNER, ask({ level: 'country' }));
			expect(byKey(countries.places, 'key', 'orders')).toEqual({ IN: 5, US: 1 });
		});

		it('The year: every day, every month, the weeks and the sale', async () => {
			expect(total((await sales.calendar(OWNER)).days.map((day) => day.sales))).toBe(30050);
			expect((await sales.seasonWheel(OWNER)).years.at(-1)?.months.filter(Boolean)).toEqual([30050]);
			const forecast = await sales.forecast(OWNER);
			expect(forecast.enough).toBe(false); // a month of sales is no year to go by
			expect(total(forecast.weeks.map((week) => week.actual ?? 0))).toBe(30050);
			const event = (await sales.events(OWNER, undefined)).selected;
			expect(total((event?.days ?? []).map((day) => day.actual))).toBe(30050);
			// 12 to 16 Nov: 8,000 + 2,100 + 6,300, against nothing on the same days a year before.
			expect(event).toMatchObject({ extraSales: 16400, discounts: 500 });
			// Nothing sold in the four weeks before the season: there is no lift to work out.
			expect((await sales.festivalLift(OWNER)).rows).toMatchObject([{ india: null, abroad: null }]);
			const bridge = await sales.bridge(OWNER, ask());
			expect([bridge.previous, bridge.current]).toEqual([0, 30050]);
			expect(total([bridge.previous, bridge.volume, bridge.price, bridge.mix])).toBe(30050);
		});

		it('Products: the few that bring the most, how each kind does, and what an order comes to', async () => {
			const abc = await stock.abc(OWNER, ask());
			expect(abc.items.map((item) => [item.productId, item.sales, item.share, item.abc])).toEqual([
				['p-red', 22700, 75.54, 'A'],
				['p-grn', 6300, 20.97, 'A'], // starts at 75.54%, before the 80% line
				['p-cot', 1050, 3.49, 'C'],
			]);
			const kinds = await stock.portfolio(OWNER, ask());
			expect(Object.fromEntries(kinds.rows.map((row) => [row.kindId, [row.sales, row.marginPct]]))).toEqual({
				silk: [29000, 62.86], // 17,600 ÷ 28,000
				fabric: [1050, 50], // 500 ÷ 1,000
			});
			const values = await sales.orderValues(OWNER, ask());
			expect(byKey(values.kinds, 'kindId', 'median')).toEqual({ silk: 6300, fabric: 1050 });
			// Two sarees of one kind in a set are one kind bought, not a pair of kinds.
			expect(await sales.basket(OWNER, ask())).toMatchObject({ orders: 6, links: [] });
			// Two of the green in the two weeks before, one in the last two: nothing is rising.
			expect((await stock.rising(OWNER)).items).toEqual([]);
		});

		it('Stock on the shelf: what it cost, how long it lasts, and how much of it sold', async () => {
			const ageing = await stock.ageing(OWNER);
			expect(ageing.basis).toBe('cost');
			// Red and green sold this month; the old one never did, and came in 59 days ago.
			expect(byKey(ageing.rows, 'kindId', 'values')).toEqual({
				silk: [14800, 5000, 0, 0],
				fabric: [3300, 0, 0, 0],
			});
			expect((await stock.restock(OWNER)).rows.map((row) => [row.sku, row.inStock, row.daysLeft])).toEqual([
				['GRN', 1, 9.33], // 3 sold in 28 days
				['RED', 7, 49], // 4 in 28
				['COT', 16.5, 184.8], // 2.5 m in 28
			]);
			// What is on sale: 8 sarees at 7 in 8 weeks; 16.5 m at 2.5 m in 8 weeks.
			expect(byKey((await stock.cover(OWNER)).rows, 'kindId', 'value')).toEqual({ silk: 9.14, fabric: 52.8 });
			// 7 of 18 sarees, 2.5 of 20 m.
			expect(byKey((await stock.sellThrough(OWNER)).rows, 'kindId', 'current')).toEqual({
				silk: 38.89,
				fabric: 12.5,
			});
			const matrix = await stock.fabricColour(OWNER, ask());
			expect(
				Object.fromEntries(
					matrix.cells.map((cell) => [`${cell.row} ${cell.column}`, [cell.value, cell.pieces]]),
				),
			).toEqual({
				'silk red': [26.67, 4], // 4 of 15, the old one's 5 among them
				'silk green': [100, 3],
				'cotton blue': [12.5, 2.5],
			});
			// 17,600 ÷ 19,800 and 500 ÷ 3,300.
			expect(byKey((await stock.gmroi(OWNER, ask())).rows, 'kindId', 'value')).toEqual({
				silk: 0.89,
				fabric: 0.15,
			});
		});

		it('Stock that ran out, what it cost in sales, and when to buy again', async () => {
			// Green: 6 days sold out × 6,300 over the 23 days in stock. Cotton was not sold out on 1 Nov, it was not there yet.
			expect(byKey((await stock.missed(OWNER, ask())).rows, 'kindId', 'value')).toEqual({
				silk: 1643.48,
				fabric: 0,
			});
			expect((await stock.stockOuts(OWNER)).items).toEqual([]); // sold out once is not again and again
			const again = await stock.reorder(OWNER, 'v-cot');
			expect(again.stock.at(-1)).toBe(16.5);
			expect([again.leadDays, again.orders, again.arrivals]).toEqual([1, ['2026-11-01'], ['2026-11-02']]);
			expect((await stock.suppliers(OWNER, ask())).rows).toEqual([
				{
					supplierId: 's1',
					name: 'Phulia Weavers',
					leadDays: 1,
					sellThrough: 12.5,
					spent: 4200,
					fillRate: 100,
					returnedPieces: 1,
				},
			]);
			expect(await sales.searchMisses(OWNER, ask())).toMatchObject({
				daily: true,
				rows: [{ query: 'tussar', count: 3 }],
			});
			// The only one that ran out, and nothing else is asked for.
			expect((await sales.demand(OWNER, ask())).items.map((item) => item.productId)).toEqual(['p-grn']);
		});

		it('The chart builder reads the same returns, stock, purchases and costs', async () => {
			const read = async (source: string, measure: string, dim: string) => {
				const out = await builder.breakdown(OWNER, ask({ source, measure, dim, top: 50 }));
				return { rows: byKey(out.rows, 'key', 'value'), total: out.total };
			};
			expect(await read('returns', 'returnedValue', 'kind')).toEqual({ rows: { silk: 5250 }, total: 5250 });
			expect(await read('returns', 'returnedPieces', 'kind')).toEqual({ rows: { silk: 1 }, total: 1 });
			expect(await read('stock', 'stockValue', 'kind')).toEqual({
				rows: { silk: 19800, fabric: 3300 },
				total: 23100,
			});
			expect(await read('stock', 'stockPieces', 'kind')).toEqual({
				rows: { silk: 13, fabric: 16.5 },
				total: 29.5,
			});
			expect(await read('stock', 'stockValue', 'location')).toEqual({
				rows: { 'shop-1': 19100, 'shop-2': 4000 },
				total: 23100,
			});
			// The bill before GST, as goods are costed.
			expect(await read('purchases', 'purchaseSpend', 'kind')).toEqual({ rows: { fabric: 4000 }, total: 4000 });
			expect(await read('purchases', 'purchasePieces', 'kind')).toEqual({ rows: { fabric: 20 }, total: 20 });
			expect(await read('costs', 'runningCost', 'month')).toEqual({ rows: { '2026-11': 2000 }, total: 2000 });
		});

		it('The report builder reads the same rows, in paise', async () => {
			const read = (dataset: string) => reports.rows(dataset as never, '2026-11-01', '2026-11-29', OWNER);
			const add = (rows: ReadonlyArray<Record<string, unknown>>, field: string) =>
				total(rows.map((row) => Number(row[field])));
			for (const [dataset, count] of [
				['orderLines', 7],
				['orders', 6],
				['customers', 5],
			] as const) {
				const rows = await read(dataset);
				expect(rows).toHaveLength(count);
				expect(['pieces', 'sales', 'gst', 'margin'].map((field) => add(rows, field))).toEqual([
					8, 3005000, 105000, 1810000,
				]);
			}
			expect(await read('returns')).toEqual([expect.objectContaining({ returned: 525000, returnedPieces: 1 })]);
			const shelf = await read('stock');
			expect(byKey(shelf, 'sku', 'inStock')).toEqual({ RED: 7, GRN: 1, COT: 16.5, OLD: 5 });
			expect(add(shelf, 'valueAtCost')).toBe(2310000);
			expect(await read('purchases')).toEqual([
				expect.objectContaining({ orderedPieces: 20, receivedPieces: 20, returnedPieces: 1, spent: 420000 }),
			]);
			expect(await read('shipments')).toHaveLength(2);
		});

		it('Home dashboard: the orders with their delivery, the credit notes, the shops and the shelf', async () => {
			const range = { from: '2026-10-31T18:30:00.000Z', to: '2026-11-30T18:30:00.000Z' };
			// 30,050 of goods and 1,605 of delivery.
			expect(await home.salesTotals(range)).toEqual({ revenueINR: 31655, orders: 6 });
			expect(await home.revenueByMonth(range)).toEqual([{ month: '2026-11', revenueINR: 31655, orders: 6 }]);
			expect(await home.returnsByMonth(range)).toEqual([{ month: '2026-11', returnsINR: 7350 }]);
			expect(await home.salesByLocation(range)).toEqual([
				{ locationId: 'shop-1', revenueINR: 25355, orders: 5 },
				{ locationId: 'shop-2', revenueINR: 6300, orders: 1 },
			]);
			const top = await home.topProducts(range, 5);
			expect(
				top.map((row) => [
					row.productId,
					row.quantitySold,
					row.metresSold,
					row.revenueINR,
					row.averagePriceINR,
				]),
			).toEqual([
				['p-red', 4, null, 22700, 5675],
				['p-grn', 3, null, 6300, 2100],
				['p-cot', 1, 2.5, 1050, 420],
			]);
			expect((await home.lowestStock({ limit: 5 })).map((row) => [row.sku, row.quantity])).toEqual([
				['GRN', 1],
				['RED', 7],
				['COT', 165], // tenths of a metre, shown as 16.5 m
			]);
		});
	},
);
