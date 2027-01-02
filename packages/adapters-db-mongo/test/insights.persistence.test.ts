import { InsightSettings } from '@saha-textile/contracts';
import { InsightStaleRevisionError } from '@saha-textile/core-domain';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { connectMongo, disconnectMongo } from '../src/connection';
import {
	AccountGroupModel,
	AnalyticsDailyAggregateModel,
	AttributeDefinitionModel,
	CategoryModel,
	CreditNoteModel,
	CustomerModel,
	InsightBoardModel,
	InsightChartModel,
	InsightNoteModel,
	InsightSettingModel,
	InventoryCostLayerModel,
	InventoryLedgerModel,
	JournalLineModel,
	LedgerModel,
	LocationModel,
	OrderModel,
	OrderReturnModel,
	PaymentModel,
	ProductModel,
	ProductVariantModel,
	PurchaseInvoiceModel,
	PurchaseOrderModel,
	PurchaseReturnModel,
	SearchQueryAggregateModel,
	SentStockAlertModel,
	ShipmentModel,
	ShopEventModel,
	StockAlertModel,
	SupplierModel,
	WishlistItemModel,
} from '../src/models/index';
import { orderChanged } from '../src/repositories/insight-order-changes';
import { conditionMatch, MongoInsightsRepository } from '../src/repositories/insights.repository';

import { hasMongoEnv, insertRaw } from './mongo-test-env';

/**
 * Business Insights summaries and reads against a real replica set. Every row this file writes is
 * dated in 2031 or carries its prefix, so suites sharing the database never meet it.
 *   node scripts/secrets/test-login.mjs run saha_textile_insights_test -- pnpm --filter @saha-textile/adapters-db-mongo exec vitest run test/insights.persistence.test.ts
 */
const P = 'insdbt_';
const MARCH = { from: '2031-03-01', to: '2031-03-31' };
const at = (iso: string) => new Date(iso);

const MODELS = [
	AccountGroupModel,
	LocationModel,
	AttributeDefinitionModel,
	CategoryModel,
	CreditNoteModel,
	CustomerModel,
	InsightBoardModel,
	InsightChartModel,
	InsightNoteModel,
	InventoryCostLayerModel,
	InventoryLedgerModel,
	JournalLineModel,
	LedgerModel,
	OrderModel,
	OrderReturnModel,
	PaymentModel,
	ProductModel,
	ProductVariantModel,
	PurchaseInvoiceModel,
	PurchaseOrderModel,
	PurchaseReturnModel,
	SearchQueryAggregateModel,
	SentStockAlertModel,
	ShipmentModel,
	ShopEventModel,
	StockAlertModel,
	SupplierModel,
	WishlistItemModel,
];

const settings = (over: Partial<InsightSettings> = {}): InsightSettings =>
	InsightSettings.parse({
		seasons: [],
		attributeRoles: { fabric: `${P}fabric`, colour: `${P}colour`, occasion: null },
		kindLevel: 2,
		demandWeights: { faster: 25, hearts: 25, searches: 25, alerts: 25, soldOut: 25 },
		packingPerOrder: 0,
		tabAccess: [],
		revision: 0,
		updatedAt: null,
		updatedBy: null,
		...over,
	});

const line = (over: Record<string, unknown>) => ({
	productId: `${P}p1`,
	variationId: `${P}v1`,
	title: { en: 'Red Katan' },
	sku: 'V1',
	quantity: 1,
	unitPriceINR: 5000,
	unitPricePaid: 5000,
	lineTotalINR: 5000,
	lineTotalPaid: 5000,
	couponINR: 0,
	categoryIds: [`${P}katan`],
	mainCategoryId: `${P}katan`,
	role: 'product',
	...over,
});

/** One line of a credit note, as far as the Insights rows read it. */
const noteLine = (lineId: string, totalINR: number) => ({
	lineId,
	sku: lineId,
	title: lineId,
	hsn: '5007',
	quantity: 1,
	unitPriceINR: totalINR,
	ratePercent: 5,
	taxableINR: totalINR,
	totalINR,
	outcome: 'write_off',
});

const order = (id: string, over: Record<string, unknown>) => ({
	_id: `${P}${id}`,
	orderNumber: `INS-${id}`,
	currency: 'INR',
	subtotalINR: 0,
	subtotalPaid: 0,
	totalINR: 0,
	totalPaid: 0,
	channel: 'shop',
	coupons: [],
	statusTimeline: [],
	userId: null,
	...over,
});

/** A raw driver filter; the collections' own types know nothing of these test rows. */
const raw = (filter: object) => filter as never;

async function wipe(): Promise<void> {
	const prefixed = raw({ _id: { $regex: `^${P}` } });
	await Promise.all(MODELS.map((model) => model.collection.deleteMany(prefixed)));
	await Promise.all([
		InventoryLedgerModel.collection.deleteMany(raw({ variantId: { $regex: `^${P}` } })),
		InventoryCostLayerModel.collection.deleteMany(raw({ variantId: { $regex: `^${P}` } })),
		AnalyticsDailyAggregateModel.collection.deleteMany(
			raw({ $or: [{ date: { $regex: '^2031-' } }, { _id: { $regex: `^${P}` } }] }),
		),
		InsightSettingModel.collection.deleteMany(raw({ _id: { $in: ['settings', 'refresh'] } })),
		SearchQueryAggregateModel.collection.deleteMany(raw({ normalizedQuery: { $regex: `^${P}` } })),
	]);
}

async function seed(): Promise<void> {
	await Promise.all([
		insertRaw(CategoryModel, {
			_id: `${P}sarees`,
			name: { en: 'Sarees' },
			slug: `${P}sarees`,
			parentId: null,
			path: [`${P}sarees`],
			depth: 0,
			displayOrder: 1,
		}),
		insertRaw(CategoryModel, {
			_id: `${P}banarasi`,
			name: { en: 'Banarasi' },
			slug: `${P}banarasi`,
			path: [`${P}sarees`, `${P}banarasi`],
			depth: 1,
		}),
		insertRaw(CategoryModel, {
			_id: `${P}katan`,
			name: { en: 'Katan' },
			slug: `${P}katan`,
			path: [`${P}sarees`, `${P}banarasi`, `${P}katan`],
			depth: 2,
		}),
		insertRaw(CategoryModel, { _id: `${P}flat`, name: { en: 'Flat' }, slug: `${P}flat`, path: [], depth: 1 }),
		insertRaw(AttributeDefinitionModel, {
			_id: `${P}attr-colour`,
			code: `${P}colour`,
			label: { en: 'Colour' },
			terms: [
				{ code: `${P}red`, label: { en: 'Red' }, hex: '#b22222', moreHex: ['#ffffff'] },
				{ code: `${P}gold`, label: { en: 'Gold' }, hex: '#d4af37' },
			],
		}),
		insertRaw(AttributeDefinitionModel, {
			_id: `${P}attr-fabric`,
			code: `${P}fabric`,
			label: { en: 'Fabric' },
			terms: [
				{ code: `${P}red`, label: { en: 'Red silk' }, hex: '#000000' },
				{ code: `${P}silk`, label: { en: 'Silk' } },
			],
		}),
		insertRaw(ProductModel, {
			_id: `${P}p1`,
			slug: `${P}p1`,
			sku: `${P}p1`,
			status: 'live',
			title: { en: 'Red Katan' },
			soldBy: 'piece',
			categoryIds: [`${P}katan`],
			attributes: [
				{ code: `${P}fabric`, terms: [{ code: `${P}cotton` }, { code: `${P}silk`, isBase: true }] },
				{ code: `${P}colour`, terms: [{ code: `${P}gold` }] },
			],
		}),
		insertRaw(ProductModel, { _id: `${P}p2`, slug: `${P}p2`, sku: `${P}p2`, status: 'live', soldBy: 'metre' }),
		insertRaw(ProductModel, {
			_id: `${P}p3`,
			slug: `${P}p3`,
			sku: `${P}p3`,
			status: 'draft',
			title: { en: 'Draft' },
		}),
		insertRaw(ProductModel, {
			_id: `${P}p5`,
			slug: `${P}p5`,
			sku: `${P}p5`,
			status: 'live',
			title: { en: 'Flat one' },
			categoryIds: [`${P}ghost`],
		}),
		insertRaw(ProductVariantModel, {
			_id: `${P}v1`,
			optionSelectionHash: 'v1',
			productId: `${P}p1`,
			sku: 'V1',
			status: 'live',
			stock: { tracked: true, quantity: 5, held: 1, reserved: 2 },
			optionSelections: [{ attributeCode: `${P}colour`, termCode: `${P}red` }],
			priceINR: 2500,
		}),
		insertRaw(ProductVariantModel, {
			_id: `${P}v2`,
			optionSelectionHash: 'v2',
			productId: `${P}p2`,
			sku: 'V2',
			status: 'live',
			stock: { tracked: true },
		}),
		insertRaw(ProductVariantModel, {
			_id: `${P}v3`,
			optionSelectionHash: 'v3',
			productId: `${P}p3`,
			sku: 'V3',
			status: 'live',
			stock: { tracked: true, quantity: 1 },
		}),
		insertRaw(ProductVariantModel, {
			_id: `${P}v4`,
			optionSelectionHash: 'v4',
			productId: `${P}p1`,
			sku: 'V4',
			status: 'live',
			stock: { tracked: true, quantity: 2 },
			priceINR: 9000,
			salePriceINR: 1200,
		}),
		insertRaw(ProductVariantModel, {
			_id: `${P}v6`,
			optionSelectionHash: 'v6',
			productId: `${P}p1`,
			sku: 'V6',
			status: 'live',
			stock: { tracked: true, quantity: 1 },
		}),
		insertRaw(ProductVariantModel, {
			_id: `${P}v5`,
			optionSelectionHash: 'v5',
			productId: `${P}p5`,
			sku: 'V5',
			status: 'live',
			stock: { tracked: true, quantity: 1 },
		}),
		insertRaw(SupplierModel, { _id: `${P}s1`, tradeName: 'Varanasi Weavers' }),
		insertRaw(SupplierModel, { _id: `${P}s2`, shortName: 'Phulia' }),
		insertRaw(SupplierModel, { _id: `${P}s3`, legalName: 'Legal Co' }),
		insertRaw(PurchaseOrderModel, {
			_id: `${P}po1`,
			number: `${P}po1`,
			supplierId: `${P}s1`,
			status: 'sent',
			createdAt: '2031-02-01T04:00:00.000Z',
			sentAt: '2031-02-02T04:00:00.000Z',
			lines: [{ variantId: `${P}v1`, quantity: 10, receivedQuantity: 4 }, { quantity: 3 }],
		}),
		insertRaw(PurchaseOrderModel, {
			_id: `${P}po2`,
			number: `${P}po2`,
			supplierId: `${P}s2`,
			status: 'received',
			createdAt: '2031-02-10T04:00:00.000Z',
			lines: [{ variantId: `${P}v1`, quantity: 5, receivedQuantity: 5 }],
		}),
		insertRaw(PurchaseOrderModel, {
			_id: `${P}po3`,
			number: `${P}po3`,
			supplierId: `${P}s1`,
			status: 'cancelled',
			createdAt: '2031-02-15T04:00:00.000Z',
			lines: [{ variantId: `${P}v1`, quantity: 1 }],
		}),
		insertRaw(PurchaseOrderModel, {
			_id: `${P}po5`,
			number: `${P}po5`,
			supplierId: `${P}s2`,
			status: 'sent',
			createdAt: '2031-02-11T04:00:00.000Z',
			lines: [{ variantId: `${P}v2` }],
		}),
		insertRaw(PurchaseOrderModel, {
			_id: `${P}po6`,
			number: `${P}po6`,
			supplierId: `${P}s2`,
			status: 'sent',
			createdAt: '2031-02-11T05:00:00.000Z',
		}),
		insertRaw(PurchaseOrderModel, {
			_id: `${P}po4`,
			number: `${P}po4`,
			supplierId: `${P}s3`,
			status: 'part_received',
			lines: [{ variantId: `${P}v4`, quantity: 1, receivedQuantity: 0 }],
		}),
		insertRaw(PurchaseInvoiceModel, {
			_id: `${P}pi1`,
			billNumberKey: `${P}pi1`,
			supplierId: `${P}s1`,
			status: 'posted',
			purchaseOrderId: `${P}po1`,
			goodsReceivedOn: '2031-02-12',
			billDate: '2031-02-11',
			totals: { totalINR: 10000 },
			lines: [
				{ variantId: `${P}v1`, quantity: 2, unitCostINR: 1000 },
				{ variantId: `${P}v1` },
				{ variantId: `${P}nov` },
				{},
			],
		}),
		insertRaw(PurchaseInvoiceModel, {
			_id: `${P}pi2`,
			billNumberKey: `${P}pi2`,
			supplierId: `${P}s2`,
			status: 'posted',
			purchaseOrderId: `${P}po2`,
			billDate: '2031-02-20',
			lines: [{ variantId: `${P}v1` }, { variantId: `${P}v5`, quantity: 1, unitCostINR: 5 }],
		}),
		insertRaw(PurchaseInvoiceModel, {
			_id: `${P}pi3`,
			billNumberKey: `${P}pi3`,
			supplierId: `${P}s3`,
			status: 'posted',
			purchaseOrderId: null,
			billDate: '2031-02-21',
		}),
		insertRaw(PurchaseInvoiceModel, { _id: `${P}pi4`, billNumberKey: `${P}pi4`, status: 'draft' }),
		insertRaw(PurchaseInvoiceModel, {
			_id: `${P}pi5`,
			billNumberKey: `${P}pi5`,
			supplierId: `${P}s3`,
			status: 'posted',
			purchaseOrderId: `${P}po4`,
			billDate: '2031-02-22',
			lines: [{ variantId: `${P}v4` }],
		}),
		insertRaw(InventoryCostLayerModel, {
			_id: `${P}cl1`,
			variantId: `${P}v1`,
			purchaseInvoiceId: `${P}pi1`,
			unitCostINR: 2000,
			quantityReceived: 4,
			quantityRemaining: 3,
			receivedAt: at('2031-02-12T05:00:00Z'),
		}),
		insertRaw(LocationModel, { _id: `${P}loc1`, shortCode: `${P}L1`, name: 'Shop' }),
		insertRaw(LocationModel, { _id: `${P}loc2`, shortCode: `${P}L2` }),
		insertRaw(InventoryCostLayerModel, {
			_id: `${P}cl2`,
			variantId: `${P}v1`,
			locationId: `${P}loc1`,
			purchaseInvoiceId: null,
			unitCostINR: 3000,
			quantityReceived: 1,
			quantityRemaining: 1,
			receivedAt: at('2031-02-13T05:00:00Z'),
		}),
		insertRaw(InventoryCostLayerModel, {
			_id: `${P}cl3`,
			variantId: `${P}v4`,
			purchaseInvoiceId: `${P}pi4`,
			unitCostINR: 1000,
			quantityReceived: 0,
			quantityRemaining: 0,
			receivedAt: at('2031-02-14T05:00:00Z'),
		}),
		insertRaw(PurchaseInvoiceModel, {
			_id: `${P}pi6`,
			billNumberKey: `${P}pi6`,
			supplierId: `${P}sgone`,
			status: 'draft',
		}),
		insertRaw(PurchaseInvoiceModel, {
			_id: `${P}pi7`,
			billNumberKey: `${P}pi7`,
			supplierId: `${P}sgone`,
			status: 'posted',
			purchaseOrderId: null,
			billDate: '2031-02-24',
			lines: [{ variantId: `${P}v1`, quantity: 1, unitCostINR: 1 }],
		}),
		insertRaw(InventoryCostLayerModel, {
			_id: `${P}cl6`,
			variantId: `${P}ghostv`,
			locationId: `${P}locgone`,
			purchaseInvoiceId: `${P}pi6`,
			unitCostINR: 1,
			quantityReceived: 1,
			quantityRemaining: 1,
			receivedAt: at('2031-02-16T05:00:00Z'),
		}),
		insertRaw(InventoryCostLayerModel, {
			_id: `${P}cl5`,
			variantId: `${P}v5`,
			purchaseInvoiceId: `${P}pi2`,
			unitCostINR: 5,
			quantityReceived: 1,
			quantityRemaining: 1,
			receivedAt: at('2031-02-15T05:00:00Z'),
		}),
		insertRaw(InventoryCostLayerModel, {
			_id: `${P}cl4`,
			variantId: `${P}v2`,
			locationId: `${P}loc2`,
			purchaseInvoiceId: `${P}missing`,
			unitCostINR: 100,
			quantityReceived: 10,
			quantityRemaining: 10,
			receivedAt: at('2031-02-14T05:00:00Z'),
		}),
		insertRaw(PurchaseReturnModel, {
			_id: `${P}pr1`,
			supplierId: `${P}s1`,
			status: 'settled',
			createdAt: '2031-01-31T05:00:00.000Z',
			sentAt: '2031-02-25T05:00:00.000Z',
			lines: [{ quantity: 2 }, {}],
		}),
		// Not gone back: still a draft, and one that was cancelled.
		...(['draft', 'cancelled'] as const).map((status) =>
			insertRaw(PurchaseReturnModel, {
				_id: `${P}pr_${status}`,
				supplierId: `${P}s1`,
				status,
				createdAt: '2031-02-25T05:00:00.000Z',
				sentAt: status === 'cancelled' ? '2031-02-25T05:30:00.000Z' : null,
				lines: [{ quantity: 7 }],
			}),
		),
		insertRaw(PurchaseReturnModel, {
			_id: `${P}pr3`,
			supplierId: `${P}s3`,
			status: 'sent',
			createdAt: '2031-02-26T06:00:00.000Z',
			sentAt: '2031-02-26T06:00:00.000Z',
		}),
		insertRaw(PurchaseReturnModel, {
			_id: `${P}pr2`,
			status: 'sent',
			createdAt: '2031-02-25T06:00:00.000Z',
			sentAt: '2031-02-25T06:00:00.000Z',
			lines: [{ quantity: 1 }],
		}),
		insertRaw(InventoryLedgerModel, {
			_id: `${P}il1`,
			variantId: `${P}v1`,
			productId: `${P}p1`,
			quantityDelta: 2,
			balanceAfter: 2,
			source: 'opening_stock',
			createdAt: at('2031-01-31T05:00:00Z'),
		}),
		insertRaw(InventoryLedgerModel, {
			_id: `${P}il2`,
			variantId: `${P}v1`,
			productId: `${P}p1`,
			quantityDelta: 4,
			balanceAfter: 6,
			source: 'purchase_invoice',
			createdAt: at('2031-02-12T05:00:00Z'),
		}),
		insertRaw(InventoryLedgerModel, {
			_id: `${P}il3`,
			variantId: `${P}v1`,
			productId: `${P}p1`,
			quantityDelta: -1,
			balanceAfter: 5,
			source: 'order_placed',
			createdAt: at('2031-03-01T05:00:00Z'),
		}),
		insertRaw(InventoryLedgerModel, {
			_id: `${P}il4`,
			variantId: `${P}v1`,
			productId: `${P}p1`,
			quantityDelta: -5,
			balanceAfter: 0,
			source: 'order_placed',
			createdAt: at('2031-03-01T09:00:00Z'),
		}),
		insertRaw(InventoryLedgerModel, {
			_id: `${P}il5`,
			variantId: `${P}v4`,
			productId: `${P}p1`,
			quantityDelta: 2,
			balanceAfter: 2,
			source: 'opening_stock',
			createdAt: at('2031-02-05T05:00:00Z'),
		}),
	]);

	await Promise.all([
		insertRaw(
			OrderModel,
			order('o1', {
				status: 'delivered',
				gateway: 'ccavenue',
				buyer: { kind: 'person', customerId: `${P}c1` },
				userId: `${P}c1`,
				addresses: {
					delivery: {
						subdivisionCode: 'IN-WB',
						state: 'West Bengal',
						city: 'Kolkata',
						postalCode: '700001',
						countryCode: 'IN',
					},
				},
				coupons: [{ code: 'PUJA' }],
				shipping: { chargeINR: 100 },
				statusTimeline: [{ status: 'placed' }, { status: 'shipped' }],
				lines: [
					line({
						lineId: 'l1',
						quantity: 2,
						unitPriceINR: 5000,
						lineTotalINR: 10000,
						unitCostINR: 2000,
						pricing: { regularUnitINR: 6000, saleEventId: `${P}ev1` },
					}),
					line({
						lineId: 'l2',
						productId: `${P}p2`,
						variationId: `${P}v2`,
						quantity: 15,
						unitPriceINR: 200,
						lineTotalINR: 3000,
						mainCategoryId: null,
						categoryIds: [],
					}),
				],
				createdAt: at('2031-03-01T10:00:00Z'),
				updatedAt: at('2031-03-05T10:00:00Z'),
			}),
		),
		insertRaw(
			OrderModel,
			order('o2', {
				status: 'placed',
				currency: 'USD',
				currencyRecord: { markupPercent: 6 },
				buyer: { kind: 'person', customerId: `${P}c1` },
				addresses: { delivery: { countryCode: 'US', state: 'CA' } },
				lines: [
					line({ lineId: 'b1', variationId: `${P}v4`, sku: 'V4', unitPriceINR: 8000, lineTotalINR: 8000 }),
				],
				createdAt: at('2031-03-10T10:00:00Z'),
				updatedAt: at('2031-03-10T10:00:00Z'),
			}),
		),
		insertRaw(
			OrderModel,
			order('o3', {
				status: 'shipped',
				buyer: { kind: 'business', customerId: null, businessId: `${P}b1` },
				addresses: { delivery: { state: 'Tripura' } },
				shipping: { deliveryCountry: 'in' },
				lines: [
					line({ lineId: 'a1', unitPriceINR: 4000, lineTotalINR: 4000 }),
					line({ lineId: 'set', role: 'bundle', lineTotalINR: 0 }),
				],
				createdAt: at('2031-03-12T10:00:00Z'),
				updatedAt: at('2031-03-12T10:00:00Z'),
			}),
		),
		insertRaw(
			OrderModel,
			order('o4', {
				status: 'cancelled',
				statusTimeline: [{ status: 'awaiting_payment' }],
				lines: [line({ lineId: 'x' })],
				createdAt: at('2031-03-03T10:00:00Z'),
				updatedAt: at('2031-03-03T10:00:00Z'),
			}),
		),
		insertRaw(
			OrderModel,
			order('o5', {
				status: 'awaiting_payment',
				lines: [line({ lineId: 'x' })],
				createdAt: at('2031-03-04T10:00:00Z'),
				updatedAt: at('2031-03-04T10:00:00Z'),
			}),
		),
		insertRaw(
			OrderModel,
			order('o6', {
				status: 'paid',
				placedWith: 'onAccount',
				lines: [
					line({
						lineId: 'g1',
						productId: `${P}gone`,
						variationId: null,
						mainCategoryId: `${P}flat`,
						categoryIds: [`${P}flat`],
					}),
				],
				createdAt: at('2031-03-15T10:00:00Z'),
				updatedAt: at('2031-03-15T10:00:00Z'),
			}),
		),
		insertRaw(
			OrderModel,
			order('o7', {
				status: 'refunded',
				statusTimeline: [{ status: 'placed' }],
				lines: [line({ lineId: 'x' })],
				createdAt: at('2031-03-16T10:00:00Z'),
				updatedAt: at('2031-03-16T10:00:00Z'),
			}),
		),
		insertRaw(
			OrderModel,
			order('o8', {
				status: 'open',
				lines: [],
				createdAt: at('2031-03-17T10:00:00Z'),
				updatedAt: at('2031-03-17T10:00:00Z'),
			}),
		),
		insertRaw(
			OrderModel,
			order('o9', {
				status: 'placed',
				userId: `${P}u9`,
				lines: [
					line({ lineId: 'old', variationId: `${P}v5`, productId: `${P}p5`, mainCategoryId: `${P}ghost` }),
				],
				createdAt: at('2031-03-18T10:00:00Z'),
				updatedAt: at('2020-01-01T00:00:00Z'),
			}),
		),
		insertRaw(
			OrderModel,
			order('o10', {
				status: 'cancelled',
				statusTimeline: null,
				lines: [],
				createdAt: at('2031-03-19T10:00:00Z'),
			}),
		),
		insertRaw(OrderModel, order('o11', { status: 'cancelled', lines: [], createdAt: at('2031-03-19T11:00:00Z') })),
		insertRaw(PaymentModel, {
			_id: `${P}pay1`,
			orderId: `${P}o1`,
			method: 'gateway',
			state: 'received',
			amountINR: 13000,
		}),
		insertRaw(PaymentModel, {
			_id: `${P}pay2`,
			orderId: `${P}o1`,
			method: 'wallet',
			state: 'received',
			amountINR: 100,
		}),
		insertRaw(PaymentModel, {
			_id: `${P}pay3`,
			orderId: `${P}o2`,
			method: 'gateway',
			state: 'received',
			amountINR: 8000,
			paypal: { paypalFee: 5, exchangeRate: { targetCurrency: 'INR', value: 84 } },
		}),
		insertRaw(PaymentModel, {
			_id: `${P}pay4`,
			orderId: `${P}o2`,
			method: 'gateway',
			state: 'refunded',
			paypal: { paypalFee: 1, receivableINR: 840, netAmount: 10 },
		}),
		insertRaw(PaymentModel, {
			_id: `${P}pay5`,
			orderId: `${P}o3`,
			method: 'bankTransfer',
			state: 'received',
			amountINR: 4000,
		}),
		insertRaw(PaymentModel, {
			_id: `${P}pay7`,
			orderId: `${P}o3`,
			method: 'setOff',
			state: 'received',
			amountINR: 5000,
		}),
		insertRaw(PaymentModel, {
			_id: `${P}pay8`,
			orderId: `${P}o6`,
			method: 'setOff',
			state: 'received',
			amountINR: 900,
		}),
		insertRaw(PaymentModel, {
			_id: `${P}pay6`,
			orderId: `${P}o3`,
			method: 'card',
			state: 'failed',
			amountINR: 9999,
		}),
		insertRaw(OrderReturnModel, {
			_id: `${P}r1`,
			number: `${P}r1`,
			orderId: `${P}o1`,
			status: 'received',
			reason: 'damaged_on_arrival',
			createdAt: '2031-03-08T05:00:00.000Z',
			lines: [
				{ lineId: 'l1', quantity: 1, unitPriceINR: 5000 },
				{ lineId: 'zz', quantity: 1, unitPriceINR: 1 },
			],
		}),
		insertRaw(OrderReturnModel, {
			_id: `${P}r2`,
			number: `${P}r2`,
			orderId: `${P}o1`,
			status: 'refunded',
			lines: [{ lineId: 'l1', quantity: 1, unitPriceINR: 1 }],
		}),
		insertRaw(OrderReturnModel, {
			_id: `${P}r3`,
			number: `${P}r3`,
			orderId: `${P}o3`,
			status: 'checked',
			createdAt: '2031-03-14T05:00:00.000Z',
			lines: [{ lineId: 'a1', quantity: 1, unitPriceINR: 4000 }],
		}),
		insertRaw(OrderReturnModel, {
			_id: `${P}r4`,
			number: `${P}r4`,
			orderId: `${P}o3`,
			status: 'cancelled',
			reason: 'changed_mind',
			createdAt: '2031-03-14T06:00:00.000Z',
			lines: [],
		}),
		insertRaw(OrderReturnModel, { _id: `${P}r5`, number: `${P}r5`, orderId: `${P}o9`, status: 'received' }),
		insertRaw(CreditNoteModel, {
			_id: `${P}cn1`,
			orderId: `${P}o3`,
			kind: 'undelivered',
			status: 'issued',
			date: '2031-03-20',
			lines: [noteLine('a1', 4000)],
		}),
		insertRaw(CreditNoteModel, {
			_id: `${P}cn2`,
			orderId: `${P}o2`,
			kind: 'lost_in_transit',
			status: 'issued',
			date: '2031-03-21',
			lines: [noteLine('b1', 8000)],
		}),
		insertRaw(CreditNoteModel, {
			_id: `${P}cn3`,
			orderId: `${P}nope`,
			kind: 'undelivered',
			status: 'issued',
			date: '2031-03-21',
		}),
		insertRaw(CreditNoteModel, {
			_id: `${P}cn4`,
			orderId: `${P}o6`,
			kind: 'undelivered',
			status: 'issued',
			date: '2031-03-22',
			lines: [noteLine('g1', 5000)],
		}),
		insertRaw(CreditNoteModel, {
			_id: `${P}cn5`,
			orderId: `${P}o3`,
			kind: 'undelivered',
			status: 'issued',
			date: '2031-03-23',
			lines: [noteLine('a1', 0)],
		}),
		// B3: one customer with a name, one without.
		insertRaw(CustomerModel, { _id: `${P}c1`, email: null, displayName: 'Rina Das' }),
		insertRaw(CustomerModel, { _id: `${P}c2`, email: null }),
		insertRaw(ShipmentModel, {
			_id: `${P}sh1`,
			orderId: `${P}o1`,
			shippedOn: '2031-03-02',
			deliveredOn: '2031-03-05',
		}),
		insertRaw(ShipmentModel, {
			_id: `${P}sh2`,
			orderId: `${P}nope`,
			shippedOn: '2031-03-03',
			deliveredOn: '2031-03-04',
		}),
		insertRaw(ShipmentModel, {
			_id: `${P}sh3`,
			orderId: `${P}o3`,
			shippedOn: '2031-03-12',
			deliveredOn: '2031-03-20',
		}),
		// Shipped and not delivered yet, as a new parcel is saved; and one delivered after March.
		insertRaw(ShipmentModel, { _id: `${P}sh4`, orderId: `${P}o1`, shippedOn: '2031-03-25', deliveredOn: null }),
		insertRaw(ShipmentModel, {
			_id: `${P}sh5`,
			orderId: `${P}o1`,
			shippedOn: '2031-03-28',
			deliveredOn: '2031-04-02',
		}),
		insertRaw(WishlistItemModel, {
			_id: `${P}w1`,
			customerId: `${P}c1`,
			productId: `${P}p1`,
			addedAt: at('2031-03-02T05:00:00Z'),
		}),
		insertRaw(WishlistItemModel, {
			_id: `${P}w2`,
			customerId: `${P}c2`,
			productId: `${P}p1`,
			addedAt: at('2031-03-03T05:00:00Z'),
		}),
		insertRaw(StockAlertModel, {
			_id: `${P}a1`,
			customerId: `${P}c1`,
			productId: `${P}p1`,
			variantId: `${P}v1`,
			createdAt: at('2031-03-02T05:00:00Z'),
		}),
		// Asked in March and already emailed (owner, 23 Dec 2026: it left the waiting list), so it still counts; one asked
		// before the range does not.
		insertRaw(SentStockAlertModel, {
			_id: `${P}a2`,
			productId: `${P}p1`,
			variantId: `${P}v1`,
			askedAt: at('2031-03-04T05:00:00Z'),
			sentAt: at('2031-03-20T05:00:00Z'),
		}),
		insertRaw(SentStockAlertModel, {
			_id: `${P}a3`,
			productId: `${P}p1`,
			variantId: `${P}v1`,
			askedAt: at('2031-02-27T05:00:00Z'),
			sentAt: at('2031-03-02T05:00:00Z'),
		}),
		insertRaw(AnalyticsDailyAggregateModel, {
			_id: `2031-03-02:product:${P}p1`,
			date: '2031-03-02',
			grain: 'product',
			key: `${P}p1`,
			metrics: { searchClicks: 3 },
			updatedAt: new Date(),
			expiresAt: null,
		}),
		insertRaw(AnalyticsDailyAggregateModel, {
			_id: `2031-03-02:search_query:en:${P}garad`,
			date: '2031-03-02',
			grain: 'search_query',
			key: `en:${P}garad`,
			dims: { query: `${P}garad` },
			metrics: { count: 5, noResults: 4 },
			updatedAt: new Date(),
			expiresAt: null,
		}),
		insertRaw(AnalyticsDailyAggregateModel, {
			_id: `2031-03-02:search_query:en:${P}tant`,
			date: '2031-03-02',
			grain: 'search_query',
			key: `en:${P}tant`,
			dims: { query: `${P}tant` },
			metrics: { count: 5, noResults: 0 },
			updatedAt: new Date(),
			expiresAt: null,
		}),
		insertRaw(SearchQueryAggregateModel, {
			_id: `en:${P}korial`,
			normalizedQuery: `${P}korial`,
			locale: 'en',
			count: 9,
			noResultCount: 99_999_999,
			lastSeenAt: new Date(),
		}),
		insertRaw(ShopEventModel, {
			_id: `${P}ev1`,
			type: 'sale',
			name: 'Puja sale',
			title: { en: 'Puja Sale' },
			status: 'ended',
			startsAt: at('2031-03-01T00:00:00Z'),
			endsAt: at('2031-03-05T00:00:00Z'),
			saleRecord: { discountINR: 1200 },
		}),
		insertRaw(ShopEventModel, {
			_id: `${P}ev2`,
			type: 'launch',
			name: 'Launch',
			title: {},
			status: 'live',
			startsAt: at('2031-03-10T00:00:00Z'),
			endsAt: null,
			saleRecord: null,
		}),
		insertRaw(ShopEventModel, {
			_id: `${P}ev3`,
			type: 'sale',
			status: 'ended',
			startsAt: at('2031-03-11T00:00:00Z'),
		}),
		insertRaw(AccountGroupModel, { _id: `${P}g1`, name: 'Indirect expenses', nature: 'expense' }),
		insertRaw(LedgerModel, {
			_id: `${P}L1`,
			name: 'Rent',
			groupId: `${P}g1`,
			systemKey: `${P}rent`,
			nature: 'expense',
		}),
		insertRaw(LedgerModel, { _id: `${P}L2`, name: 'Courier', groupId: `${P}gMissing`, nature: 'expense' }),
		insertRaw(LedgerModel, { _id: `${P}L3`, name: 'Sales', groupId: `${P}g1`, nature: 'income' }),
		insertRaw(JournalLineModel, { _id: `${P}j1:0`, ledgerId: `${P}L1`, date: '2031-03-02', debitPaise: 50000 }),
		insertRaw(JournalLineModel, { _id: `${P}j2:0`, ledgerId: `${P}L1`, date: '2031-03-02', creditPaise: 10000 }),
		insertRaw(JournalLineModel, { _id: `${P}j3:0`, ledgerId: `${P}L2`, date: '2031-03-03', debitPaise: 2000 }),
		insertRaw(JournalLineModel, {
			_id: `${P}j4:0`,
			ledgerId: `${P}L1`,
			date: '2031-03-31',
			debitPaise: 999,
			closing: true,
		}),
		insertRaw(JournalLineModel, { _id: `${P}j5:0`, ledgerId: `${P}L3`, date: '2031-03-02', creditPaise: 7000 }),
	]);
}

describe.skipIf(!hasMongoEnv())('Business Insights summaries (integration, rs0)', () => {
	const repo = new MongoInsightsRepository(2);
	const rowsOf = (orderId: string, grain: 'sales' | 'returns' = 'sales') =>
		AnalyticsDailyAggregateModel.find({ grain, 'dims.orderId': `${P}${orderId}` })
			.sort({ key: 1 })
			.lean<
				Array<{ key: string; date: string; dims: Record<string, unknown>; metrics: Record<string, number> }>
			>()
			.exec();

	beforeAll(async () => {
		await connectMongo();
		await wipe();
		await seed();
	});
	afterAll(async () => {
		await wipe();
		await disconnectMongo();
	});

	describe('refresh', () => {
		it('writes one row per paid line, none for unpaid orders, and returns by their day', async () => {
			const result = await repo.refresh({ mode: 'all', settings: settings(), now: at('2031-03-31T00:00:00Z') });
			expect(result.orders).toBeGreaterThanOrEqual(11);
			const o1 = await rowsOf('o1');
			expect(o1.map((row) => row.key)).toEqual([`${P}o1:l1`, `${P}o1:l2`]);
			expect(o1[0]?.dims).toMatchObject({
				customerId: `${P}c1`,
				customerType: 'new',
				kindId: `${P}banarasi`,
				fabric: `${P}silk`,
				colour: `${P}red`,
				state: 'WB',
				payment: 'ccavenue',
				saleEventId: `${P}ev1`,
				supplierId: `${P}s1`,
			});
			expect(o1[0]?.metrics).toMatchObject({ cost: 4000, costKnown: 1, saleDiscount: 2000 });
			expect(o1[1]?.dims).toMatchObject({ categoryId: null, supplierId: null });
			expect(o1[1]?.metrics).toMatchObject({ pieces: 1, cost: 1500, costKnown: 0 });
			const [o2] = await rowsOf('o2');
			expect(o2?.dims).toMatchObject({
				customerType: 'returning',
				payment: 'gateway',
				market: 'abroad',
				supplierId: null,
			});
			expect(o2?.metrics.fees).toBeCloseTo(504);
			expect(o2?.metrics.cost).toBe(0);
			expect((await rowsOf('o3')).map((row) => row.dims.customerId)).toEqual([`business:${P}b1`]);
			expect((await rowsOf('o3'))[0]?.dims.payment).toBe('bankTransfer');
			const [o6] = await rowsOf('o6');
			expect(o6?.dims).toMatchObject({
				customerId: null,
				customerType: 'new',
				// Settled only by a set-off: sold on account, and the set-off is not how it was paid.
				payment: 'onAccount',
				kindId: `${P}flat`,
				fabric: null,
			});
			expect((await rowsOf('o9'))[0]?.dims.payment).toBe('unpaid');
			expect(await rowsOf('o4')).toEqual([]);
			expect(await rowsOf('o5')).toEqual([]);
			const returns = await rowsOf('o1', 'returns');
			expect(returns.map((row) => [row.date, row.metrics.returns])).toEqual([['2031-03-08', 5000]]);
			expect((await repo.refreshState()).refreshedAt).not.toBeNull();
		});

		it('rewrites only the orders on the list of changed orders, and takes them off it', async () => {
			expect((await repo.refresh({ mode: 'changed', settings: settings(), now: new Date() })).orders).toBe(0);
			await OrderModel.collection.updateOne({ _id: `${P}o5` as never }, { $set: { status: 'placed' } });
			await orderChanged(`${P}o5`, null);
			const changed = await repo.refresh({ mode: 'changed', settings: settings(), now: new Date() });
			expect(changed.orders).toBe(1);
			expect((await rowsOf('o5')).length).toBe(1);
			expect((await repo.refresh({ mode: 'changed', settings: settings(), now: new Date() })).orders).toBe(0);
			await OrderModel.collection.updateOne({ _id: `${P}o5` as never }, { $set: { status: 'awaiting_payment' } });
		});

		it('works recent orders out again at night, and a rebuild takes changed settings into every row', async () => {
			const recent = await repo.refresh({
				mode: 'recent',
				settings: settings(),
				now: at('2031-03-20T00:00:00Z'),
			});
			expect(recent.orders).toBeGreaterThan(0);
			expect(await rowsOf('o5')).toEqual([]);
			await InsightSettingModel.collection.deleteOne({ _id: 'refresh' as never });
			expect(await repo.refreshState()).toEqual({ watermark: null, refreshedAt: null });
			const fresh = await repo.refresh({
				mode: 'all',
				settings: settings({ kindLevel: 1 }),
				now: new Date(),
			});
			expect(fresh.orders).toBeGreaterThan(0);
			expect((await rowsOf('o1'))[0]?.dims.kindId).toBe(`${P}sarees`);
			await repo.refresh({ mode: 'all', settings: settings(), now: new Date() });
		});

		it('catches, nightly, a paid order nothing listed and drops the rows of a deleted one (ins-d30)', async () => {
			const late = order('o40', {
				status: 'delivered',
				buyer: { kind: 'person', customerId: `${P}c1` },
				userId: `${P}c1`,
				addresses: {
					delivery: { state: 'West Bengal', city: 'Kolkata', postalCode: '700001', countryCode: 'IN' },
				},
				lines: [line({ lineId: 'l1' })],
				// Written by something that lists nothing (an import, a back-dated order): the change refresh never sees it.
				createdAt: at('2031-03-04T05:00:00Z'),
				updatedAt: at('2031-01-01T00:00:00Z'),
			});
			await insertRaw(OrderModel, late);
			expect((await repo.refresh({ mode: 'changed', settings: settings(), now: new Date() })).orders).toBe(0);
			expect(await rowsOf('o40')).toEqual([]);
			// A summarised order then deleted from the books.
			await AnalyticsDailyAggregateModel.collection.insertOne(
				raw({
					_id: `2031-03-06:sales:${P}o41:l1`,
					date: '2031-03-06',
					grain: 'sales',
					key: `${P}o41:l1`,
					dims: { orderId: `${P}o41`, state: 'MH' },
					metrics: { sales: 900 },
					updatedAt: new Date(),
					expiresAt: null,
				}),
			);
			// The nightly run, long after both were created.
			const nightly = await repo.refresh({
				mode: 'recent',
				settings: settings(),
				now: at('2031-09-01T00:00:00Z'),
			});
			expect(nightly.orders).toBeGreaterThanOrEqual(1);
			expect((await rowsOf('o40')).map((row) => row.date)).toEqual(['2031-03-04']);
			expect(await rowsOf('o41')).toEqual([]);
			// Already summarised: the next night finds nothing more to do for it.
			await repo.refresh({ mode: 'recent', settings: settings(), now: at('2031-09-02T00:00:00Z') });
			expect((await rowsOf('o40')).length).toBe(1);
			await OrderModel.collection.deleteOne(raw({ _id: `${P}o40` }));
			await repo.refresh({ mode: 'recent', settings: settings(), now: at('2031-09-03T00:00:00Z') });
			expect(await rowsOf('o40')).toEqual([]);
		});

		it('lets two refreshes run at once: both finish and every order keeps one set of rows (N-14)', async () => {
			const ours = {
				grain: { $in: ['sales' as const, 'returns' as const, 'credits' as const] },
				'dims.orderId': { $regex: `^${P}` },
			};
			const before = await AnalyticsDailyAggregateModel.countDocuments(ours).exec();
			const now = at('2031-03-20T00:00:00Z');
			const [first, second] = await Promise.all([
				repo.refresh({ mode: 'recent', settings: settings(), now }),
				repo.refresh({ mode: 'recent', settings: settings(), now }),
			]);
			// Each order leaves the list once, taken by one run or the other.
			expect(first.rows + second.rows).toBeGreaterThanOrEqual(before);
			expect(await AnalyticsDailyAggregateModel.countDocuments(ours).exec()).toBe(before);
		});
	});

	describe('reads', () => {
		const slice = (filters = {}) => ({ range: MARCH, filters });

		it('groups sales by any dimension with distinct orders and customers', async () => {
			const [all] = await repo.grouped(slice(), null, null);
			expect(all?.key).toBeNull();
			expect(all?.sums).toMatchObject({ sales: 35000, orders: 5, customers: 3, newCustomers: 3 });
			const byKind = await repo.grouped(slice(), 'kind', 'customerType');
			expect(byKind.find((row) => row.key === `${P}banarasi` && row.split === 'returning')?.sums.sales).toBe(
				8000,
			);
			const byFabric = await repo.grouped(slice({ exclude: [`kind:${P}flat`] }), 'occasion', null);
			expect(byFabric).toEqual([expect.objectContaining({ key: null })]);
			const byFy = await repo.grouped(slice({ market: 'india' }), 'fy', null);
			expect(byFy[0]?.key).toBe('2030');
		});

		it('reads returns by day and by grouping', async () => {
			expect(await repo.returnsByDay(slice())).toEqual([
				{ day: '2031-03-08', amount: 5000, pieces: 1 },
				{ day: '2031-03-14', amount: 4000, pieces: 1 },
			]);
			expect(
				(await repo.returnsGrouped(slice(), 'state')).sort((a, b) =>
					String(a.key).localeCompare(String(b.key)),
				),
			).toEqual([
				{ key: 'TRIPURA', amount: 4000, pieces: 1 },
				{ key: 'WB', amount: 5000, pieces: 1 },
			]);
			expect(await repo.returnsGrouped(slice(), 'occasion')).toEqual([{ key: null, amount: 9000, pieces: 2 }]);
		});

		it('reads kinds per order, customers with their orders and pieces per variant per day', async () => {
			const kinds = await repo.orderKinds(slice());
			expect(kinds.find((row) => row.orderId === `${P}o1`)).toEqual({
				orderId: `${P}o1`,
				kinds: [`${P}banarasi`],
				sales: 13000,
			});
			const customers = await repo.customerOrders(slice());
			expect(customers.find((row) => row.customerId === `${P}c1`)?.orders).toEqual([
				{ day: '2031-03-01', sales: 13000 },
				{ day: '2031-03-10', sales: 8000 },
			]);
			const daily = await repo.variantDaily(MARCH);
			expect(daily.find((row) => row.variantId === `${P}v1` && row.day === '2031-03-01')?.measured).toBe(2);
			// 15 tenths of p2, sold by the metre.
			expect(daily.find((row) => row.variantId === `${P}v2`)?.measured).toBe(1.5);
		});
	});

	describe('the chart builder', () => {
		const slice = (conditions?: never) => ({ range: MARCH, filters: {}, ...(conditions ? { conditions } : {}) });

		it('groups returns by reason, month and State, with a split', async () => {
			const byReason = await repo.returnsCube(slice(), 'reason', null);
			expect(byReason.find((row) => row.key === 'damaged_on_arrival')).toMatchObject({ amount: 5000, pieces: 1 });
			expect(byReason.find((row) => row.key === null)).toMatchObject({ amount: 4000 });
			const byMonth = await repo.returnsCube(slice(), 'month', 'state');
			expect(byMonth.map((row) => [row.key, row.split, row.amount]).sort()).toEqual([
				['2031-03', 'TRIPURA', 4000],
				['2031-03', 'WB', 5000],
			]);
			expect(await repo.returnsCube(slice(), 'occasion', null)).toEqual([
				{ key: null, split: null, amount: 9000, pieces: 2 },
			]);
		});

		it('filters by conditions, joined by all, any or none, nested', async () => {
			const test = (conditions: object) => repo.returnsCube(slice(conditions as never), 'state', null);
			const filter = (field: string, op: string, ...values: string[]) => ({ field, op, values });
			const keys = async (conditions: object) => (await test(conditions)).map((row) => row.key).sort();
			expect(await keys({ match: 'all', filters: [filter('state', 'is', 'wb')] })).toEqual(['WB']);
			expect(await keys({ match: 'none', filters: [filter('state', 'is', 'wb')] })).toEqual(['TRIPURA']);
			expect(
				await keys({
					match: 'all',
					filters: [],
					groups: [
						{
							match: 'any',
							filters: [filter('state', 'in', 'wb', 'x'), filter('state', 'startsWith', 'tri')],
						},
					],
				}),
			).toEqual(['TRIPURA', 'WB']);
			expect(await keys({ match: 'all', filters: [], groups: [{ match: 'all', filters: [] }] })).toEqual([
				'TRIPURA',
				'WB',
			]);
			expect(await keys({ match: 'all', filters: [filter('nope', 'is', 'x')] })).toEqual(['TRIPURA', 'WB']);
			const ops: Array<[string, string[], string[]]> = [
				['isNot', ['WB'], ['TRIPURA']],
				['notIn', ['WB'], ['TRIPURA']],
				['contains', ['rip'], ['TRIPURA']],
				['notContains', ['rip'], ['WB']],
				['startsWith', ['w'], ['WB']],
				['endsWith', ['b'], ['WB']],
				['notEmpty', [], ['TRIPURA', 'WB']],
				['empty', [], []],
				['gt', ['WA'], ['WB']],
				['gte', ['WB'], ['WB']],
				['lt', ['WC'], ['TRIPURA', 'WB']],
				['lte', ['TRIPURA'], ['TRIPURA']],
				['between', ['A', 'U'], ['TRIPURA']],
				['notBetween', ['A', 'U'], ['WB']],
			];
			for (const [op, values, expected] of ops)
				expect(await keys({ match: 'all', filters: [filter('state', op, ...values)] }), op).toEqual(expected);
			const numeric: Array<[string, string[], number]> = [
				['is', ['10'], 0],
				['isNot', ['10'], 2],
				['in', ['10', '11'], 0],
				['between', ['0', '23'], 2],
			];
			for (const [op, values, count] of numeric)
				expect((await test({ match: 'all', filters: [filter('hour', op, ...values)] })).length, op).toBe(count);
			expect(conditionMatch({ match: 'all', filters: [], groups: [] })).toBeNull();
		});

		it('reads sales with conditions too', async () => {
			const all = await repo.grouped(slice(), null, null);
			const abroad = await repo.grouped(
				slice({ match: 'all', filters: [{ field: 'market', op: 'is', values: ['abroad'] }] } as never),
				null,
				null,
			);
			expect((abroad[0]?.sums.sales ?? 0) < (all[0]?.sums.sales ?? 0)).toBe(true);
		});

		const roles = { fabric: `${P}fabric`, colour: `${P}colour`, occasion: null };

		it('lists stock by what was bought: pieces, value, supplier, place and product kind', async () => {
			const all = await repo.stockFacts(roles);
			const orphan = all.find(
				(fact) => fact.attrs['location'] === `${P}locgone` && fact.dims['product'] === null,
			);
			expect(orphan).toMatchObject({ path: [], attrs: { supplier: `${P}sgone` } });
			const facts = all.filter((fact) => String(fact.dims['product']).startsWith(P));
			const v1 = facts.filter((fact) => fact.values['stockPieces'] === 3);
			expect(v1[0]).toMatchObject({
				day: '2031-02-12',
				dims: {
					product: `${P}p1`,
					supplier: `${P}s1`,
					location: null,
					fabric: `${P}silk`,
					colour: `${P}red`,
					occasion: null,
					priceBand: '1500_3000',
				},
				attrs: { supplier: 'Varanasi Weavers', location: null },
				values: { stockPieces: 3, stockValue: 6000 },
			});
			expect(v1[0]?.path.length).toBeGreaterThan(0);
			expect(orphan?.dims).toMatchObject({ fabric: null, colour: null, priceBand: null });
			expect(facts.some((fact) => fact.dims['supplier'] === null)).toBe(true);
			expect(facts.find((fact) => fact.dims['location'] === `${P}loc1`)?.attrs['location']).toBe('Shop');
			expect(facts.find((fact) => fact.dims['location'] === `${P}loc2`)?.attrs['location']).toBe(`${P}L2`);
		});

		it('lists purchase lines and expense months as facts', async () => {
			const purchases = (await repo.purchaseFacts({ from: '2031-02-01', to: '2031-02-28' }, roles)).filter(
				(fact) => fact.dims['supplier'] === `${P}s1`,
			);
			expect(purchases[0]).toMatchObject({
				day: '2031-02-11',
				dims: {
					product: `${P}p1`,
					supplier: `${P}s1`,
					fabric: `${P}silk`,
					colour: `${P}red`,
					priceBand: '1500_3000',
				},
				attrs: { supplier: 'Varanasi Weavers' },
				values: { purchasePieces: 2, purchaseSpend: 2000 },
			});
			expect(purchases.some((fact) => fact.values['purchasePieces'] === 0)).toBe(true);
			// A variant's sale price sets its band, and with no colour of its own it takes the product's.
			const v4 = (await repo.purchaseFacts({ from: '2031-02-22', to: '2031-02-22' }, roles)).find(
				(fact) => fact.dims['supplier'] === `${P}s3`,
			);
			expect(v4?.dims).toMatchObject({ colour: `${P}gold`, fabric: `${P}silk`, priceBand: 'under_1500' });
			const gone = await repo.purchaseFacts({ from: '2031-02-24', to: '2031-02-24' }, roles);
			expect(gone.find((fact) => fact.dims['supplier'] === `${P}sgone`)?.attrs['supplier']).toBe(`${P}sgone`);
			const costs = (await repo.costFacts(MARCH)).filter((fact) => String(fact.dims['ledger']).startsWith(P));
			// On the day it was booked, so part of a month holds what was spent in it.
			expect(costs.find((fact) => fact.dims['ledger'] === `${P}L1`)).toMatchObject({
				day: '2031-03-02',
				dims: { ledgerGroup: `${P}g1` },
				attrs: { ledger: 'Rent', ledgerGroup: 'Indirect expenses', systemKey: `${P}rent` },
				values: { runningCost: 400 },
			});
			expect(costs.find((fact) => fact.dims['ledger'] === `${P}L2`)?.attrs['ledgerGroup']).toBe(`${P}gMissing`);
			expect(costs.some((fact) => fact.dims['ledger'] === `${P}L3`)).toBe(false);
		});

		it('names locations, ledgers and ledger groups', async () => {
			expect(await repo.labels('ledger', [`${P}L1`])).toEqual({ [`${P}L1`]: 'Rent' });
			expect(await repo.labels('ledgerGroup', [`${P}g1`])).toEqual({ [`${P}g1`]: 'Indirect expenses' });
			expect(await repo.labels('location', [`${P}loc1`, `${P}loc2`])).toEqual({
				[`${P}loc1`]: 'Shop',
				[`${P}loc2`]: `${P}L2`,
			});
			expect(await repo.labels('location', [])).toEqual({});
			expect(await repo.labels('reason', ['x'])).toEqual({});
		});
	});

	describe('report sources (B3)', () => {
		it('reads one grain’s summary rows in a range, oldest first, up to a limit', async () => {
			const sales = await repo.summaryLines('sales', MARCH, 1000);
			expect(sales.length).toBeGreaterThan(2);
			expect(sales.map((row) => row.date)).toEqual([...sales.map((row) => row.date)].sort());
			expect(sales[0]).toEqual({
				date: expect.stringMatching(/^2031-03-/),
				dims: expect.objectContaining({ orderId: expect.stringContaining(P) }),
				metrics: expect.objectContaining({ sales: expect.any(Number) }),
			});
			expect(Object.keys(sales[0] as object)).toEqual(['date', 'dims', 'metrics']);
			expect(await repo.summaryLines('sales', MARCH, 2)).toHaveLength(2);
			const returns = await repo.summaryLines('returns', MARCH, 10);
			expect(returns.map((row) => [row.date, row.metrics['returns']])).toEqual([
				['2031-03-08', 5000],
				['2031-03-14', 4000],
			]);
			expect(await repo.summaryLines('sales', { from: '2031-05-01', to: '2031-05-31' }, 10)).toEqual([]);
		});

		it('names orders by their number and customers who have a name', async () => {
			expect(await repo.reportNames([`${P}o1`, `${P}nope`], [`${P}c1`, `${P}c2`, `${P}nope`])).toEqual({
				orders: { [`${P}o1`]: 'INS-o1' },
				customers: { [`${P}c1`]: 'Rina Das' },
			});
			expect(await repo.reportNames([], [])).toEqual({ orders: {}, customers: {} });
		});
	});

	describe('labels', () => {
		it('names kinds, products, suppliers, events, terms and states', async () => {
			expect(await repo.labels('kind', [])).toEqual({});
			expect(await repo.labels('kind', [`${P}banarasi`])).toEqual({ [`${P}banarasi`]: { en: 'Banarasi' } });
			expect(await repo.labels('category', [`${P}katan`])).toEqual({ [`${P}katan`]: { en: 'Katan' } });
			expect(await repo.labels('product', [`${P}p1`])).toEqual({ [`${P}p1`]: { en: 'Red Katan' } });
			expect(await repo.labels('supplier', [`${P}s2`])).toEqual({ [`${P}s2`]: 'Phulia' });
			expect(await repo.labels('saleEvent', [`${P}ev1`, `${P}ev2`, `${P}ev3`])).toEqual({
				[`${P}ev1`]: { en: 'Puja Sale' },
				[`${P}ev2`]: 'Launch',
				[`${P}ev3`]: `${P}ev3`,
			});
			expect(await repo.labels('colour', [`${P}red`, `${P}silk`])).toEqual({
				[`${P}red`]: { en: 'Red' },
				[`${P}silk`]: { en: 'Silk' },
			});
			expect(await repo.labels('state', ['WB', 'TRIPURA', 'CA'])).toEqual({
				WB: 'West Bengal',
				TRIPURA: 'Tripura',
				CA: 'CA',
			});
			expect(await repo.labels('fabric', [`${P}silk`])).toEqual({ [`${P}silk`]: { en: 'Silk' } });
			expect(await repo.labels('occasion', [`${P}none`])).toEqual({});
			expect(await repo.labels('channel', ['shop'])).toEqual({});
		});

		it('reads colour swatches, the first attribute winning a shared code', async () => {
			expect(await repo.swatches([])).toEqual({});
			expect(await repo.swatches([`${P}red`, `${P}silk`])).toEqual({ [`${P}red`]: ['#b22222', '#ffffff'] });
		});

		it('lists kinds at a level and the attributes', async () => {
			expect((await repo.kinds(2)).filter((kind) => kind.id.startsWith(P)).map((kind) => kind.id)).toEqual([
				`${P}banarasi`,
				`${P}flat`,
			]);
			expect(
				(await repo.attributes()).filter((item) => item.code.startsWith(P)).map((item) => item.code),
			).toEqual([`${P}colour`, `${P}fabric`]);
		});
	});

	describe('stock and buying', () => {
		it('lists tracked variants, on sale or not, with stock, orders, lead time, supplier and value', async () => {
			const items = (await repo.stock()).filter((item) => item.variantId.startsWith(P));
			expect(items.map((item) => item.variantId).sort()).toEqual([
				`${P}v1`,
				`${P}v2`,
				`${P}v3`,
				`${P}v4`,
				`${P}v5`,
				`${P}v6`,
			]);
			// Its product is off sale: the stock is still listed, marked so.
			expect(items.filter((item) => !item.onSale).map((item) => item.variantId)).toEqual([`${P}v3`]);
			const v1 = items.find((item) => item.variantId === `${P}v1`);
			expect(v1).toMatchObject({
				inStock: 5,
				// 1 held and 2 kept for orders: 2 can still be sold.
				freeToSell: 2,
				onOrder: 6,
				supplier: { id: `${P}s1`, name: 'Varanasi Weavers' },
				valueAtCost: 9000,
				lastSoldDay: '2031-03-12',
				categoryPath: [`${P}sarees`, `${P}banarasi`, `${P}katan`],
			});
			expect(v1?.leadDays).toBeCloseTo((10 + 10 + 10) / 3);
			expect(v1?.terms).toEqual({ [`${P}fabric`]: `${P}silk`, [`${P}colour`]: `${P}red` });
			const v2 = items.find((item) => item.variantId === `${P}v2`);
			expect(v2).toMatchObject({
				title: { en: 'V2' },
				inStock: 0,
				freeToSell: 0,
				supplier: null,
				leadDays: null,
				categoryPath: [],
				lastSoldDay: '2031-03-01',
			});
			expect(items.find((item) => item.variantId === `${P}v4`)).toMatchObject({
				onOrder: 1,
				supplier: null,
				leadDays: null,
			});
			expect(items.find((item) => item.variantId === `${P}v5`)?.categoryPath).toEqual([`${P}ghost`]);
			expect(items.find((item) => item.variantId === `${P}v6`)).toMatchObject({ lastSoldDay: null, onOrder: 0 });
			expect(items.find((item) => item.variantId === `${P}v2`)?.onOrder).toBe(0);
		});

		it('reads balances, opening stock, receipts and reorder history from the ledger', async () => {
			const balances = await repo.balances([`${P}v1`, `${P}v4`, `${P}none`], {
				from: '2031-02-28',
				to: '2031-03-02',
			});
			expect(balances.get(`${P}v1`)).toEqual([6, 0, 0]);
			expect(balances.get(`${P}v4`)).toEqual([2, 2, 2]);
			// Never in stock at all, and not in stock yet on the first of two days.
			expect(balances.get(`${P}none`)).toEqual([null, null, null]);
			const first = await repo.balances([`${P}v4`], { from: '2031-02-04', to: '2031-02-05' });
			expect(first.get(`${P}v4`)).toEqual([null, 2]);
			const opening = await repo.openingStock('2031-03-01');
			expect(opening.get(`${P}v1`)).toBe(6);
			const received = await repo.received({ from: '2031-02-01', to: '2031-02-28' });
			expect(received.get(`${P}v1`)).toBe(4);
			expect(received.get(`${P}v4`)).toBe(2);
			expect(await repo.reorderHistory(`${P}v1`, { from: '2031-02-01', to: '2031-02-28' })).toEqual({
				orders: ['2031-02-02', '2031-02-10'],
				arrivals: ['2031-02-12'],
			});
			expect(await repo.reorderHistory(`${P}v1`, { from: '2031-02-05', to: '2031-02-08' })).toEqual({
				orders: [],
				arrivals: [],
			});
		});

		it('scores suppliers on orders, receipts, spend, lead time and returns', async () => {
			const facts = (await repo.suppliers({ from: '2031-02-01', to: '2031-02-28' })).filter((item) =>
				item.supplierId.startsWith(P),
			);
			const s1 = facts.find((item) => item.supplierId === `${P}s1`);
			expect(s1).toMatchObject({
				name: 'Varanasi Weavers',
				orderedPieces: 13,
				receivedPieces: 4,
				spent: 10000,
				returnedPieces: 2,
				leadDays: [10],
				variantIds: [`${P}v1`, `${P}nov`],
			});
			expect(facts.find((item) => item.supplierId === `${P}s2`)).toMatchObject({ spent: 0, leadDays: [10] });
			expect(facts.find((item) => item.supplierId === `${P}s3`)).toMatchObject({
				name: 'Legal Co',
				leadDays: [],
				variantIds: [`${P}v4`],
			});
		});
	});

	describe('orders and returns', () => {
		it('follows each order from placing to delivery or loss', async () => {
			const paths = await repo.orderPaths(MARCH);
			expect(paths).toHaveLength(10);
			expect(paths.filter((path) => path.paid)).toHaveLength(6);
			expect(paths.filter((path) => path.cancelled)).toHaveLength(4);
			expect(paths.filter((path) => path.returned)).toHaveLength(3);
			expect(paths.filter((path) => path.undelivered)).toHaveLength(3);
			expect(paths.some((path) => path.statuses.join() === 'placed,shipped,delivered')).toBe(true);
		});

		it('measures delivery days with the place delivered to', async () => {
			const rows = await repo.deliveries(MARCH);
			expect(rows).toContainEqual({
				orderId: `${P}o1`,
				shippedOn: '2031-03-02',
				deliveredOn: '2031-03-05',
				days: 3,
				country: 'IN',
				state: 'IN-WB',
				city: 'Kolkata',
				postalCode: '700001',
			});
			expect(rows).toContainEqual(
				expect.objectContaining({ days: 1, country: null, state: null, city: null, postalCode: null }),
			);
			expect(rows).toContainEqual(
				expect.objectContaining({ days: 8, country: 'in', state: 'Tripura', city: null, postalCode: null }),
			);
			// Only parcels delivered in the range: not one still on its way, nor one delivered after it.
			expect(
				rows.filter((row) => row.orderId.startsWith(P)).map((row) => `${row.shippedOn}>${row.deliveredOn}`),
			).toEqual(
				expect.arrayContaining(['2031-03-02>2031-03-05', '2031-03-03>2031-03-04', '2031-03-12>2031-03-20']),
			);
			expect(rows.filter((row) => row.orderId.startsWith(P))).toHaveLength(3);
		});

		it('shows a parcel kept as delivered before it left with its days below nothing', async () => {
			// 2 April to 30 March: a day written wrong. Shown as found, so it is seen and put right.
			await insertRaw(ShipmentModel, {
				_id: `${P}wrong`,
				orderId: `${P}o1`,
				shippedOn: '2031-04-02',
				deliveredOn: '2031-03-30',
			});
			const wrong = (await repo.deliveries(MARCH)).filter((row) => row.shippedOn === '2031-04-02');
			await ShipmentModel.deleteOne({ _id: `${P}wrong` });
			expect(wrong.map((row) => row.days)).toEqual([-3]);
		});

		it('counts return reasons and parcels that came back by State', async () => {
			expect(
				(await repo.returnReasons({ range: MARCH, filters: {} })).sort((a, b) =>
					a.reason.localeCompare(b.reason),
				),
			).toEqual([
				{ reason: 'damaged_on_arrival', count: 1 },
				{ reason: 'other', count: 1 },
			]);
			const lost = await repo.undeliveredByState({ range: MARCH, filters: {} });
			expect(Object.fromEntries(lost)).toEqual({ TRIPURA: 1, CA: 1 });
			// Both follow the page's filters.
			expect(await repo.undeliveredByState({ range: MARCH, filters: { country: 'US' } })).toEqual(
				new Map([['CA', 1]]),
			);
			expect(await repo.returnReasons({ range: MARCH, filters: { country: 'US' } })).toEqual([]);
		});
	});

	describe('demand', () => {
		it('counts hearts, back-in-stock asks (waiting and sent) and search clicks per product', async () => {
			expect((await repo.hearts(MARCH)).get(`${P}p1`)).toBe(2);
			expect((await repo.alerts(MARCH)).get(`${P}p1`)).toBe(2);
			expect((await repo.searchClicks(MARCH)).get(`${P}p1`)).toBe(3);
		});

		it('lists searches that found nothing, daily when kept, else from the totals', async () => {
			expect(await repo.searchMisses(MARCH, 5)).toEqual({
				daily: true,
				rows: [{ query: `${P}garad`, count: 4 }],
			});
			const totals = await repo.searchMisses({ from: '2031-04-01', to: '2031-04-30' }, 1);
			expect(totals).toEqual({ daily: false, rows: [{ query: `${P}korial`, count: 99_999_999 }] });
		});
	});

	describe('events and costs', () => {
		it('lists sale and launch events with their days and discounts', async () => {
			const events = (await repo.events()).filter((event) => event.id.startsWith(P));
			expect(events.find((event) => event.id === `${P}ev1`)).toEqual({
				id: `${P}ev1`,
				name: { en: 'Puja Sale' },
				kind: 'sale',
				from: '2031-03-01',
				to: '2031-03-05',
				discounts: 1200,
			});
			expect(events.find((event) => event.id === `${P}ev2`)).toMatchObject({
				name: { en: 'Launch' },
				discounts: 0,
			});
			expect(events.find((event) => event.id === `${P}ev3`)?.name).toEqual({ en: `${P}ev3` });
		});

		it('sums expense ledgers from the books, leaving out year-close lines', async () => {
			const lines = (await repo.expenses(MARCH)).filter((item) => item.ledgerId.startsWith(P));
			expect(lines).toContainEqual({
				groupId: `${P}g1`,
				groupName: 'Indirect expenses',
				ledgerId: `${P}L1`,
				ledgerName: 'Rent',
				systemKey: `${P}rent`,
				amount: 400,
			});
			expect(lines).toContainEqual({
				groupId: `${P}gMissing`,
				groupName: `${P}gMissing`,
				ledgerId: `${P}L2`,
				ledgerName: 'Courier',
				systemKey: null,
				amount: 20,
			});
			expect(lines.some((item) => item.ledgerId === `${P}L3`)).toBe(false);
		});
	});

	describe('settings, notes, charts and boards', () => {
		it('reads defaults, saves, and refuses a stale save', async () => {
			expect((await repo.settings()).revision).toBe(0);
			const { updatedAt: _u, updatedBy: _b, ...input } = settings({ kindLevel: 3 });
			const saved = await repo.saveSettings(input, 'Owner', at('2031-03-02T00:00:00Z'));
			expect(saved).toMatchObject({ kindLevel: 3, revision: 1, updatedBy: 'Owner' });
			expect((await repo.settings()).kindLevel).toBe(3);
			await expect(repo.saveSettings(input, 'Owner', new Date())).rejects.toBeInstanceOf(
				InsightStaleRevisionError,
			);
		});

		it('keeps notes on days', async () => {
			await repo.addNote({
				id: `${P}n1`,
				day: '2031-03-02',
				text: 'Puja sale started',
				by: 'Owner',
				createdById: 'u1',
				createdAt: '2031-03-02T00:00:00.000Z',
			});
			expect(await repo.notes(MARCH)).toEqual([
				{
					id: `${P}n1`,
					day: '2031-03-02',
					text: 'Puja sale started',
					by: 'Owner',
					createdById: 'u1',
					createdAt: '2031-03-02T00:00:00.000Z',
				},
			]);
			expect((await repo.note(`${P}n1`))?.createdById).toBe('u1');
			expect(await repo.note(`${P}none`)).toBeNull();
			expect(await repo.deleteNote(`${P}n1`)).toBe(true);
			expect(await repo.deleteNote(`${P}n1`)).toBe(false);
		});

		it('saves charts over the revision read', async () => {
			const spec = {
				measure: 'sales',
				dim: 'month',
				split: null,
				type: 'bar',
				preset: 'this_fy',
				from: null,
				to: null,
				compare: 'none',
				filters: {},
				top: 12,
			} as const;
			const first = await repo.saveChart(
				`${P}ch1`,
				{ name: 'By month', spec, openTo: 'me', roleIds: [] },
				{ id: 'u1', name: 'Owner' },
				at('2031-03-02T00:00:00Z'),
			);
			expect(first).toMatchObject({ id: `${P}ch1`, revision: 0, ownerName: 'Owner' });
			const second = await repo.saveChart(
				`${P}ch1`,
				{ name: 'Renamed', spec, openTo: 'all', roleIds: [], revision: 0 },
				{ id: 'u2', name: 'Other' },
				at('2031-03-03T00:00:00Z'),
			);
			expect(second).toMatchObject({ revision: 1, ownerId: 'u1', createdAt: '2031-03-02T00:00:00.000Z' });
			await expect(
				repo.saveChart(
					`${P}ch1`,
					{ name: 'x', spec, openTo: 'me', roleIds: [], revision: 0 },
					{ id: 'u1', name: 'Owner' },
					new Date(),
				),
			).rejects.toBeInstanceOf(InsightStaleRevisionError);
			expect((await repo.charts()).some((chart) => chart.id === `${P}ch1`)).toBe(true);
			expect(await repo.chart(`${P}missing`)).toBeNull();
			expect(await repo.deleteChart(`${P}ch1`)).toBe(true);
			expect(await repo.deleteChart(`${P}ch1`)).toBe(false);
		});

		it('saves boards, keeping one home board per person', async () => {
			const card = { id: 'c1', widget: 'E2' as const, chartId: null, size: 'm' as const };
			await repo.saveBoard(
				`${P}bd1`,
				{ name: 'Monday', cards: [card], dates: 'page', openTo: 'me', roleIds: [], homeFor: ['u1'] },
				{ id: 'u1', name: 'Owner' },
				at('2031-03-02T00:00:00Z'),
			);
			const second = await repo.saveBoard(
				`${P}bd2`,
				{ name: 'Puja', cards: [], dates: 'this_fy', openTo: 'all', roleIds: [], homeFor: ['u1'] },
				{ id: 'u1', name: 'Owner' },
				at('2031-03-02T00:00:00Z'),
			);
			expect(second.revision).toBe(0);
			expect((await repo.board(`${P}bd1`))?.homeFor).toEqual([]);
			const renamed = await repo.saveBoard(
				`${P}bd2`,
				{
					name: 'Puja 2031',
					cards: [card],
					dates: 'page',
					openTo: 'me',
					roleIds: [],
					homeFor: [],
					revision: 0,
				},
				{ id: 'u2', name: 'Other' },
				at('2031-03-03T00:00:00Z'),
			);
			expect(renamed).toMatchObject({ revision: 1, ownerName: 'Owner', createdAt: '2031-03-02T00:00:00.000Z' });
			await expect(
				repo.saveBoard(
					`${P}bd2`,
					{ name: 'x', cards: [], dates: 'page', openTo: 'me', roleIds: [], homeFor: [], revision: 0 },
					{ id: 'u1', name: 'Owner' },
					new Date(),
				),
			).rejects.toBeInstanceOf(InsightStaleRevisionError);
			await InsightBoardModel.collection.insertOne({
				_id: `${P}bd3`,
				name: 'Old',
				cards: [],
				ownerId: 'u1',
			} as never);
			expect((await repo.boards()).find((board) => board.id === `${P}bd3`)?.homeFor).toEqual([]);
			expect((await repo.board(`${P}bd3`))?.homeFor).toEqual([]);
			expect(await repo.board(`${P}missing`)).toBeNull();
			expect(await repo.deleteBoard(`${P}bd2`)).toBe(true);
			expect(await repo.deleteBoard(`${P}bd2`)).toBe(false);
		});
	});
});
