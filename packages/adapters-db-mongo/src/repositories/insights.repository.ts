import {
	CompanyProfile,
	CreditNoteLine,
	DEFAULT_INSIGHT_DEMAND_WEIGHTS,
	type I18nString,
	type LocationPlace,
	type InsightBoard,
	type InsightBuilderDimension,
	type InsightConditionGroup,
	type InsightDimension,
	type InsightFilters,
	type InsightLabel,
	type InsightNote,
	type InsightRange,
	type InsightSavedChart,
	InsightSettings,
	mainCategoryId,
	PURCHASED_STORED_ORDER_STATUSES,
	type SaveInsightBoardRequest,
	type SaveInsightChartRequest,
	type SaveInsightSettingsRequest,
	type AccountsTemplate,
	type TaxRuleEntry,
	type TaxInvoiceLine,
	type TaxRuleSetContent,
	type TemplateInstall,
} from '@saha-textile/contracts';
import {
	billedUnits,
	buildCreditRows,
	buildSalesRows,
	eachDay,
	emptySums,
	InsightStaleRevisionError,
	insightCustomerKey,
	hsnSoldUnder,
	latestVersion,
	priceBandOf,
	roundMoney,
	saleTaxSetup,
	istDay,
	daysBetween,
	firstMomentOf,
	firstMomentAfter,
	type InsightCreditNote,
	type InsightCreditPart,
	type InsightCreditSums,
	type InsightCustomerMapFacts,
	type InsightDelivery,
	type InsightFact,
	type InsightEventFacts,
	type InsightExpenseLine,
	type InsightGroup,
	type InsightOrderPath,
	type InsightRefreshMode,
	type InsightRefreshState,
	type InsightSalesRow,
	type InsightSlice,
	type InsightStockItem,
	type InsightSummaryLine,
	type InsightSums,
	type InsightSupplierFacts,
	type InsightsRepository,
	type SaleTaxLocation,
	type SaleTaxRegistration,
	type SaleTaxSetup,
	type TransactionContext,
	withDetailsOf,
} from '@saha-textile/core-domain';

import { toOrder } from '../mappers';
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
	InsightOrderChangeModel,
	InsightSettingModel,
	ExpenseBillModel,
	GstRegistrationModel,
	InventoryCostLayerModel,
	InventoryLedgerModel,
	JournalLineModel,
	LedgerModel,
	LocationModel,
	type OrderDoc,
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
	TaxInvoiceModel,
	WishlistItemModel,
} from '../models/index';
import { BillParcelRowModel, BillParcelsModel } from '../models/bill-parcels.model';
import { MongoTransactionManager, sessionFrom } from '../transaction-manager';
import { MongoCompanyRepository } from './company.repository';
import { MongoAccountsTemplateRepository, MongoTemplateInstallRepository } from './ledger.repository';
import { orderChanged } from './insight-order-changes';
import { readCustomerMapFacts } from './insights-customer-map';
import { globeContext } from './insights-globe.repository';
import { LOCATION_NAME_FIELDS, type NamedLocation, nameOfLocation } from './location.repository';
import { MongoShopDetailsRepository } from './purchasing.repository';
import { MongoShippingRuleRepository } from './shipping.repository';

/** A read or write joins a transaction only when the caller hands its context over (see `role.repository.ts`). */
const within = (context?: TransactionContext) => (context ? sessionFrom(context) : undefined);

/** The rule set of GST rates by HSN and SAC (K's RS-HSN-RATES). */
const HSN_RATES_SET = 'RS-HSN-RATES';

/** A tax rule set's entries at the version installed for the company, else its newest; none without the rule set. */
export function installedTaxRules(
	template: Pick<AccountsTemplate, 'code' | 'versions'> | null,
	installs: readonly Pick<TemplateInstall, 'code' | 'version'>[],
): readonly TaxRuleEntry[] {
	if (!template?.versions.length) return [];
	const version = installs.find((row) => row.code === template.code)?.version ?? latestVersion(template).version;
	const content = template.versions.find((row) => row.version === version)?.content;
	return content?.kind === 'taxRules' ? (content as TaxRuleSetContent).entries : [];
}

/* ------------------------------------------------------------------ fields ---- */

/** Filter bar field → summary field. */
const FILTER_FIELDS: Record<Exclude<keyof InsightFilters, 'exclude'>, string> = {
	kind: 'dims.kindId',
	category: 'dims.categoryPath',
	product: 'dims.productId',
	state: 'dims.state',
	city: 'dims.city',
	country: 'dims.country',
	market: 'dims.market',
	channel: 'dims.channel',
	customerType: 'dims.customerType',
	payment: 'dims.payment',
	currency: 'dims.currency',
	fabric: 'dims.fabric',
	colour: 'dims.colour',
	occasion: 'dims.occasion',
	priceBand: 'dims.priceBand',
	saleEvent: 'dims.saleEventId',
	coupon: 'dims.coupons',
	supplier: 'dims.supplierId',
};

/** Grouping → summary field; quarter and financial year are worked out from the month (`yearFields`). */
const DIM_FIELDS: Record<Exclude<InsightDimension, 'quarter' | 'fy'>, string> = {
	day: '$date',
	week: '$dims.week',
	month: '$dims.month',
	weekday: '$dims.weekday',
	hour: '$dims.hour',
	kind: '$dims.kindId',
	category: '$dims.categoryId',
	product: '$dims.productId',
	state: '$dims.state',
	city: '$dims.city',
	country: '$dims.country',
	market: '$dims.market',
	channel: '$dims.channel',
	payment: '$dims.payment',
	currency: '$dims.currency',
	customerType: '$dims.customerType',
	priceBand: '$dims.priceBand',
	fabric: '$dims.fabric',
	colour: '$dims.colour',
	occasion: '$dims.occasion',
	saleEvent: '$dims.saleEventId',
	supplier: '$dims.supplierId',
};

/** Grouping → summary field for returns: a return belongs to the day and month it came back, not the sale's. */
const RETURN_MONTH = { $substrBytes: ['$date', 0, 7] };
const RETURN_DIM_FIELDS: Partial<Record<InsightBuilderDimension, unknown>> = {
	...DIM_FIELDS,
	month: RETURN_MONTH,
	reason: '$dims.reason',
};

/**
 * Owner lock (12 Dec 2026, no year written in code): a summary row's financial year and quarter, worked out when read
 * from its month (`YYYY-MM`) and the company's year start, Settings › Company's "Financial year starts". The year is
 * named by the calendar year it starts in; Q1 is its first three months. The April years stored in `dims.fy` and
 * `dims.quarter` are no longer read (end-of-project clean-up). A row without a month groups as none.
 */
export function yearFields(month: unknown, startMonth: number): { fy: unknown; quarter: unknown } {
	const part = (at: number, size: number) => ({
		$convert: { input: { $substrBytes: [month, at, size] }, to: 'int', onError: null, onNull: null },
	});
	const [year, monthOf] = [part(0, 4), part(5, 2)];
	const fy = { $toString: { $cond: [{ $gte: [monthOf, startMonth] }, year, { $subtract: [year, 1] }] } };
	const into = { $mod: [{ $add: [{ $subtract: [monthOf, startMonth] }, 12] }, 12] };
	const quarter = { $toString: { $add: [{ $toInt: { $floor: { $divide: [into, 3] } } }, 1] } };
	return { fy, quarter: { $concat: [fy, '-Q', quarter] } };
}

/** The company's year start: Settings › Company's "Financial year starts", that setting's own default until saved. */
export async function companyYearStartMonth(): Promise<number> {
	return ((await new MongoCompanyRepository().getProfile()) ?? CompanyProfile.parse({})).financialYearStartMonth;
}

const SUM_FIELDS = [
	'sales',
	'taxable',
	'gst',
	'coupon',
	'saleDiscount',
	'pieces',
	'measured',
	'cost',
	'shipping',
	'shippingGst',
	'fees',
	'markup',
] as const;

/** A field's part in a sum. A row written before `measured` was kept counts its pieces until its order is next rebuilt. */
const summed = (field: (typeof SUM_FIELDS)[number]) => ({
	$sum: field === 'measured' ? { $ifNull: ['$metrics.measured', '$metrics.pieces'] } : `$metrics.${field}`,
});

/** Returns that count: the goods came back. */
const RETURNED_STATUSES = ['received', 'checked', 'credit_note', 'refunded'];
/** The grains whose rows are worked out from an order: what it sold, what came back, and what was given back. */
const ORDER_GRAINS = ['sales', 'returns', 'credits'] as const;
/** The nightly refresh lists every order placed or saved in these days, whether or not its writer listed it. */
const RECENT_DAYS = 35;

/** A row of the list of changed orders, as the refresh reads it. */
type InsightOrderChangeRow = { _id: unknown; orderId: string };

/** Another refresh took these orders off the list first: this one's rows are not written. */
class ListedOrdersTaken extends Error {}
const PAID_PAYMENT_STATES = ['received', 'partRefunded', 'refunded'];
const DAY_MS = 86_400_000;
/** The most cost layers and purchase entries one builder read walks. */
const STOCK_FACT_LIMIT = 200_000;
/** So many orders are asked about in one query, whatever number the slice has. */
const ORDERS_AT_ONCE = 1_000;
const PURCHASE_FACT_LIMIT = 50_000;
/** What stock and purchases read of a variant and its product. */
const GOODS_VARIANT_FIELDS = { productId: 1, optionSelections: 1, priceINR: 1, salePriceINR: 1 };
const GOODS_PRODUCT_FIELDS = { categoryIds: 1, attributes: 1, soldBy: 1 };

/** Builder condition field → summary field, and whether its values are numbers. */
const CONDITION_FIELDS: Record<string, { path: string; numeric: boolean }> = {
	state: { path: 'dims.state', numeric: false },
	city: { path: 'dims.city', numeric: false },
	country: { path: 'dims.country', numeric: false },
	market: { path: 'dims.market', numeric: false },
	channel: { path: 'dims.channel', numeric: false },
	payment: { path: 'dims.payment', numeric: false },
	currency: { path: 'dims.currency', numeric: false },
	customerType: { path: 'dims.customerType', numeric: false },
	priceBand: { path: 'dims.priceBand', numeric: false },
	month: { path: 'dims.month', numeric: false },
	weekday: { path: 'dims.weekday', numeric: true },
	hour: { path: 'dims.hour', numeric: true },
	reason: { path: 'dims.reason', numeric: false },
};

const escapeRegex = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const exactly = (text: string) => new RegExp(`^${escapeRegex(text.trim())}$`, 'i');
const anywhere = (text: string) => new RegExp(escapeRegex(text.trim()), 'i');

/** One condition as a database test on a summary field; text is compared without regard to case. */
function conditionTest(
	field: { path: string; numeric: boolean },
	condition: InsightConditionGroup['filters'][number],
): Record<string, unknown> {
	const { path, numeric } = field;
	const [first = '', second = ''] = condition.values;
	const typed = (value: string) => (numeric ? Number(value) : value);
	const one = (value: string) => (numeric ? Number(value) : exactly(value));
	const known = { [path]: { $nin: [null, ''] } };
	switch (condition.op) {
		case 'empty':
			return { [path]: { $in: [null, ''] } };
		case 'notEmpty':
			return known;
		case 'is':
			return { [path]: one(first) };
		case 'isNot':
			return { [path]: { $not: numeric ? { $eq: Number(first) } : exactly(first) } };
		case 'in':
			return { [path]: { $in: condition.values.map(one) } };
		case 'notIn':
			return { [path]: { $nin: condition.values.map(one) } };
		case 'contains':
			return { [path]: anywhere(first) };
		case 'notContains':
			return { [path]: { $not: anywhere(first) } };
		case 'startsWith':
			return { [path]: new RegExp(`^${escapeRegex(first.trim())}`, 'i') };
		case 'endsWith':
			return { [path]: new RegExp(`${escapeRegex(first.trim())}$`, 'i') };
		case 'gt':
			return { [path]: { $gt: typed(first) } };
		case 'gte':
			return { [path]: { $gte: typed(first) } };
		case 'lt':
			return { [path]: { $lt: typed(first) } };
		case 'lte':
			return { [path]: { $lte: typed(first) } };
		case 'between':
			return { [path]: { $gte: typed(first), $lte: typed(second) } };
		case 'notBetween':
			return {
				$and: [
					known,
					{
						$nor: [
							{
								[path]: {
									$gte: typed(first),
									$lte: typed(second),
								},
							},
						],
					},
				],
			};
	}
}

/**
 * The chart builder's conditions as a `$match`: conditions and groups joined by all, any or none. A field the
 * summaries don't hold is ignored (the API refuses those first). Null when the tree holds nothing to test.
 */
export function conditionMatch(group: InsightConditionGroup): Record<string, unknown> | null {
	const parts = [
		...group.filters.flatMap((condition) => {
			const field = CONDITION_FIELDS[condition.field];
			return field ? [conditionTest(field, condition)] : [];
		}),
		...(group.groups ?? []).flatMap((inner) => {
			const match = conditionMatch(inner);
			return match ? [match] : [];
		}),
	];
	if (!parts.length) return null;
	if (group.match === 'any') return { $or: parts };
	if (group.match === 'none') return { $nor: parts };
	return { $and: parts };
}

/** Builds the `$match` for a slice of one grain. */
export function sliceMatch(grain: 'sales' | 'returns' | 'credits', slice: InsightSlice): Record<string, unknown> {
	const match: Record<string, unknown> = { grain, date: { $gte: slice.range.from, $lte: slice.range.to } };
	for (const [name, field] of Object.entries(FILTER_FIELDS)) {
		const value = slice.filters[name as keyof typeof FILTER_FIELDS];
		if (value !== undefined) match[field] = value;
	}
	const excluded = new Map<string, unknown[]>();
	for (const item of slice.filters.exclude ?? []) {
		const at = item.indexOf(':');
		const field = FILTER_FIELDS[item.slice(0, at) as keyof typeof FILTER_FIELDS];
		if (!field) continue;
		excluded.set(field, [...(excluded.get(field) ?? []), item.slice(at + 1)]);
	}
	for (const [field, values] of excluded) {
		const kept = match[field];
		match[field] = kept === undefined ? { $nin: values } : { $eq: kept, $nin: values };
	}
	const conditions = slice.conditions ? conditionMatch(slice.conditions) : null;
	return conditions ? { $and: [match, conditions] } : match;
}

function sumsOf(row: Record<string, unknown>): InsightSums {
	const sums = emptySums();
	for (const field of [...SUM_FIELDS, 'orders', 'customers', 'newCustomers'] as const)
		sums[field] = Number(row[field]);
	return sums;
}
export const asDay = (value: unknown): string | null => {
	if (value instanceof Date) return istDay(value);
	if (typeof value === 'string' && value.length >= 10) return value.length === 10 ? value : istDay(new Date(value));
	return null;
};
const amountOf = (payment: { amountINR?: number }): number =>
	typeof payment.amountINR === 'number' ? payment.amountINR : 0;
export const supplierName = (doc: Record<string, unknown>): string =>
	String(doc.tradeName || doc.shortName || doc.legalName || doc._id);

/* ------------------------------------------------------------------- types ---- */

interface ProductRow {
	_id: string;
	status?: string;
	title?: I18nString;
	soldBy?: 'piece' | 'metre';
	/** Sold under it when the variant has no code of its own. */
	hsnCode?: string | null;
	categoryIds?: string[];
	attributes?: Array<{ code?: string; terms?: Array<{ code?: string; isBase?: boolean }> }>;
}
interface VariantRow {
	_id: string;
	status?: string;
	productId: string;
	sku: string;
	optionSelections?: Array<{ attributeCode: string; termCode: string }>;
	taxProfile?: { hsnCode?: string | null } | null;
	stock?: { quantity?: number; held?: number; reserved?: number };
}
interface CostLayerRow {
	variantId: string;
	purchaseInvoiceId?: string | null;
	unitCostINR: number;
	quantityReceived: number;
	quantityRemaining: number;
	receivedAt?: Date;
	locationId?: string | null;
}

/** A product's base term per attribute: the term marked base, else the first. */
export function productTerms(product: ProductRow): Record<string, string> {
	const terms: Record<string, string> = {};
	for (const attribute of product.attributes ?? []) {
		const list = attribute.terms ?? [];
		const term = list.find((item) => item.isBase) ?? list[0];
		if (attribute.code && term?.code) terms[attribute.code] = term.code;
	}
	return terms;
}

export function variantTerms(variant: VariantRow | undefined): Record<string, string> {
	return Object.fromEntries((variant?.optionSelections ?? []).map((item) => [item.attributeCode, item.termCode]));
}

/** A variant as stock and purchases read it: its product, its own terms and what a piece sells for. */
type GoodsVariantRow = Pick<VariantRow, '_id' | 'productId' | 'optionSelections'> & {
	priceINR?: number;
	salePriceINR?: number | null;
};

/**
 * What the filter bar can narrow goods by besides their category, product and supplier: the fabric, colour and
 * occasion terms (the variant's own, else the product's base term) and the band its selling price falls in.
 */
export function goodsDims(
	variant: GoodsVariantRow | undefined,
	product: ProductRow | undefined,
	roles: InsightSettings['attributeRoles'],
): Record<string, string | null> {
	const terms = { ...(product ? productTerms(product) : {}), ...variantTerms(variant as VariantRow | undefined) };
	const term = (code: string | null) => (code ? (terms[code] ?? null) : null);
	const price = variant?.salePriceINR ?? variant?.priceINR;
	return {
		fabric: term(roles.fabric),
		colour: term(roles.colour),
		occasion: term(roles.occasion),
		priceBand: typeof price === 'number' ? priceBandOf(price) : null,
	};
}

/** Rupees PayPal kept on a payment: the fee times the payment's own rate, or by the share of rupees received. */
export function paypalFeeINR(paypal: Record<string, unknown> | null | undefined): number {
	const fee = Number(paypal?.paypalFee ?? 0);
	if (!fee) return 0;
	const rate = paypal?.exchangeRate as { targetCurrency?: string; value?: number } | null | undefined;
	if (rate?.targetCurrency === 'INR' && rate.value) return fee * rate.value;
	const receivable = Number(paypal?.receivableINR ?? 0);
	const net = Number(paypal?.netAmount ?? 0);
	return receivable && net ? (fee * receivable) / net : 0;
}

/* -------------------------------------------------------------- repository ---- */

export class MongoInsightsRepository implements InsightsRepository {
	/** Orders written per round; small in tests to walk several rounds. */
	constructor(
		private readonly batchSize = 400,
		/** The company's year start, read when a breakdown is by quarter or financial year. */
		private readonly yearStartMonth: () => Promise<number> = companyYearStartMonth,
	) {}

	/** Grouping → field, with quarter and financial year from `month` when one of `dims` asks for them. */
	private async fieldsFor(
		fields: Partial<Record<InsightBuilderDimension, unknown>>,
		month: unknown,
		...dims: Array<InsightBuilderDimension | null>
	): Promise<Partial<Record<InsightBuilderDimension, unknown>>> {
		if (!dims.some((dim) => dim === 'quarter' || dim === 'fy')) return fields;
		return { ...fields, ...yearFields(month, await this.yearStartMonth()) };
	}

	/* ----- refresh ----- */

	/**
	 * Every Insights row is a derived copy of an order, its payments, its returns and its credit notes, and can be made
	 * again from them at any time. The rows follow their sources by this queued refresh, and only by it: whatever is to
	 * be rewritten is first put on the list of changed orders, and the list is then worked off (`rewriteListed`).
	 *
	 * - `changed` (every two minutes, and before a page that finds the summaries older than that) works the list off.
	 *   Each store adds an order to it in the same write that changes its money or goods (`orderChanged`), and a move of a
	 *   category adds the orders that sold from it (`categoriesMoved`), so nothing is found by comparing saved times: a
	 *   write that commits late shows its row late, and no copy's clock is read.
	 * - `recent` (nightly) first lists every order placed or saved in the look-back days and every paid order with no
	 *   rows at all: the net under a write that did not list its order.
	 * - `all` first lists every order.
	 *
	 * The nightly run and `all` also remove the rows of orders that no longer exist. A change of the settings the rows are
	 * written with asks for every order in the step that saves it (`saveSettings`): whichever refresh runs next lists
	 * them, so a server that stops after the save leaves no row written the old way.
	 */
	async refresh(input: {
		mode: InsightRefreshMode;
		settings: InsightSettings;
		now: Date;
	}): Promise<{ orders: number; rows: number }> {
		if (input.mode === 'recent') {
			const since = new Date(input.now.getTime() - RECENT_DAYS * DAY_MS);
			await this.listOrders({ $or: [{ createdAt: { $gte: since } }, { updatedAt: { $gte: since } }] });
			await this.listMissing();
		}
		const { everyOrderFor } = await this.refreshRecord();
		if (input.mode === 'all' || everyOrderFor) await this.listOrders({});
		// Listed now. Settings saved meanwhile ask again, under their own revision.
		if (everyOrderFor)
			await InsightSettingModel.updateOne(
				{ _id: 'refresh', everyOrderFor },
				{ $unset: { everyOrderFor: '' } },
			).exec();
		if (input.mode !== 'changed') await this.dropGone();
		const done = await this.rewriteListed(input.settings);
		await InsightSettingModel.updateOne(
			{ _id: 'refresh' },
			{ $set: { refreshedAt: input.now.toISOString() } },
			{ upsert: true },
		).exec();
		return done;
	}

	/**
	 * Works the list of changed orders off: rewrites the rows of the orders on it and takes them off it, a batch at a
	 * time. For each batch every list row of its orders is read first, then the orders and what they are worked out
	 * from, and then, in one transaction, exactly those list rows are deleted and the new rows are written.
	 *
	 * Any number of refreshes may run at once, in any copies. A list row can be deleted once only, so of two refreshes
	 * holding the same order one saves and the other's transaction is given up (`rewrite` answers null) and it reads the
	 * list again: rows worked out from an older reading of an order can never land over newer ones. A row added
	 * meanwhile, for a change the reading may have missed, was not among those read and stays for the next round. A
	 * refresh that stops half-way has saved whole batches only, and the rest are still listed.
	 */
	private async rewriteListed(given: InsightSettings): Promise<{ orders: number; rows: number }> {
		let orders = 0;
		let rows = 0;
		for (;;) {
			const next = await InsightOrderChangeModel.find({}, { orderId: 1 })
				.sort({ _id: 1 })
				.limit(this.batchSize)
				.lean<InsightOrderChangeRow[]>()
				.exec();
			if (!next.length) break;
			// All the rows of these orders, those past the batch included: the claim must be on the whole order.
			const listed = await InsightOrderChangeModel.find(
				{ orderId: { $in: [...new Set(next.map((row) => row.orderId))] } },
				{ orderId: 1 },
			)
				.lean<InsightOrderChangeRow[]>()
				.exec();
			// Read after the list: an order listed because the settings changed is rewritten with the changed ones, also by a
			// refresh that began before the change.
			const stored = await this.settings();
			const written = await this.rewrite(listed, stored.revision > given.revision ? stored : given);
			if (!written) continue;
			orders += written.orders;
			rows += written.rows;
			// A short batch was the end of the list. What was added since waits for the next refresh, so a busy shop
			// never keeps one refresh (and the page waiting for it) running. The same customers' orders this batch listed
			// again (`wronglyMarked`) are this batch's own work, so they are done now.
			if (next.length < this.batchSize && !written.again) break;
		}
		return { orders, rows };
	}

	/** Puts every order the filter finds on the list of changed orders. */
	private async listOrders(filter: Record<string, unknown>): Promise<void> {
		let ids: string[] = [];
		for await (const doc of OrderModel.find(filter, { _id: 1 }).lean<Array<{ _id: string }>>().cursor()) {
			ids.push((doc as { _id: string })._id);
			if (ids.length === this.batchSize) {
				await orderChanged(ids, null);
				ids = [];
			}
		}
		await orderChanged(ids, null);
	}

	/**
	 * Lists the paid orders with no rows at all (brief "Dropdowns, alerts and screen polish", ins-d30): written by
	 * something other than the app's own stores, such as an import or a back-dated order.
	 */
	private async listMissing(): Promise<void> {
		const missing = await OrderModel.aggregate<{ _id: string }>([
			{ $match: { status: { $in: [...PURCHASED_STORED_ORDER_STATUSES] } } },
			{ $project: { _id: 1 } },
			{
				$lookup: {
					from: AnalyticsDailyAggregateModel.collection.name,
					localField: '_id',
					foreignField: 'dims.orderId',
					pipeline: [{ $match: { grain: 'sales' } }, { $limit: 1 }, { $project: { _id: 1 } }],
					as: 'rows',
				},
			},
			{ $match: { rows: { $size: 0 } } },
		])
			.allowDiskUse(true)
			.exec();
		await orderChanged(
			missing.map((row) => row._id),
			null,
		);
	}

	/** Removes the rows of orders that no longer exist, and any row that names no order. */
	private async dropGone(): Promise<void> {
		const grains = { $in: [...ORDER_GRAINS] };
		const gone = await AnalyticsDailyAggregateModel.aggregate<{ _id: string | null }>([
			{ $match: { grain: grains } },
			{ $group: { _id: '$dims.orderId' } },
			{
				$lookup: {
					from: OrderModel.collection.name,
					localField: '_id',
					foreignField: '_id',
					pipeline: [{ $project: { _id: 1 } }],
					as: 'order',
				},
			},
			{ $match: { order: { $size: 0 } } },
		])
			.allowDiskUse(true)
			.exec();
		if (gone.length)
			await AnalyticsDailyAggregateModel.deleteMany({
				grain: grains,
				'dims.orderId': { $in: gone.map((row) => row._id) },
			}).exec();
	}

	async refreshState(): Promise<InsightRefreshState> {
		const { watermark, refreshedAt } = await this.refreshRecord();
		return { watermark: watermark ?? null, refreshedAt: refreshedAt ?? null };
	}

	/** What the refreshes keep about themselves; `everyOrderFor` is the settings' revision every order is still to follow. */
	private async refreshRecord(): Promise<Partial<InsightRefreshState> & { everyOrderFor?: number }> {
		const doc = await InsightSettingModel.findById('refresh')
			.lean<Partial<InsightRefreshState> & { everyOrderFor?: number }>()
			.exec();
		return doc ?? {};
	}

	private async categoryPaths(): Promise<Map<string, string[]>> {
		const docs = await CategoryModel.find({}, { path: 1 }).lean<Array<{ _id: string; path?: string[] }>>().exec();
		return new Map(docs.map((doc) => [doc._id, doc.path?.length ? doc.path : [doc._id]]));
	}

	/**
	 * RS-HSN-RATES as installed (the version Settings installed, else the newest shipped), read only: the GST rate list
	 * a sold line with no stored rate is valued at. Empty before the rule sets are in the database.
	 */
	private async gstRates(): Promise<readonly TaxRuleEntry[]> {
		const [template, installs] = await Promise.all([
			new MongoAccountsTemplateRepository().findByCode(HSN_RATES_SET),
			new MongoTemplateInstallRepository().list(),
		]);
		return installedTaxRules(template, installs);
	}

	/** Each category's own HSN, for the pieces sold under it. */
	private async categoryHsnCodes(): Promise<Map<string, string>> {
		const docs = await CategoryModel.find({ hsnCode: { $type: 'string' } }, { hsnCode: 1 })
			.lean<Array<{ _id: string; hsnCode: string }>>()
			.exec();
		return new Map(docs.map((doc) => [doc._id, doc.hsnCode]));
	}

	/**
	 * What a tax invoice reads to charge GST or none, for the sales that have none yet. A row made from it follows a
	 * changed setting, letter of undertaking or HSN by the nightly refresh of the look-back days, and its own invoice at
	 * once: the store that issues or cancels one lists the order.
	 */
	private async taxSetup(): Promise<SaleTaxSetup> {
		const [locations, registrations, shop, shipping] = await Promise.all([
			// Only the fields the rule reads, so one incomplete record never stops every row from being made again.
			LocationModel.find(
				{},
				{
					stateCode: 1,
					gstRegistrationId: 1,
					active: 1,
					warehouse: 1,
					shipsOnline: 1,
					createdAt: 1,
					places: 1,
				},
			)
				.lean<Array<Omit<SaleTaxLocation, 'id'> & { _id: string; places?: LocationPlace[] }>>()
				.exec(),
			GstRegistrationModel.find({}, { gstin: 1, stateCode: 1, terms: 1, lut: 1 })
				.lean<Array<Omit<SaleTaxRegistration, 'id'> & { _id: string }>>()
				.exec(),
			new MongoShopDetailsRepository().get(),
			new MongoShippingRuleRepository().getSettings(),
		]);
		return saleTaxSetup({
			locations: locations.map(({ _id, places, ...location }) => ({
				...withDetailsOf(location, places, new Date()),
				id: _id,
			})),
			registrations: registrations.map(({ _id, ...registration }) => ({ ...registration, id: _id })),
			shopGstin: shop?.gstin,
			shipping,
		});
	}

	/**
	 * Works out the rows of the listed orders and saves them with the orders' leaving the list, in one transaction. Null
	 * when another refresh took any of these list rows first: nothing is written then. An order that is no longer there
	 * has its rows removed.
	 */
	private async rewrite(
		listed: readonly InsightOrderChangeRow[],
		settings: InsightSettings,
	): Promise<{ orders: number; rows: number; again: number } | null> {
		const replaced = [...new Set(listed.map((row) => row.orderId))];
		// Read after the list, so whatever listed these orders is in what is read here.
		const docs = await OrderModel.find({ _id: { $in: replaced } })
			.lean<OrderDoc[]>()
			.exec();
		const orders = docs.map(toOrder);
		const ids = orders.map((order) => order.id);
		const paid = orders.filter((order) => PURCHASED_STORED_ORDER_STATUSES.includes(order.status));
		const productIds = [...new Set(paid.flatMap((order) => order.lines.map((line) => line.productId)))];
		const variantIds = [
			...new Set(
				paid.flatMap((order) => order.lines.flatMap((line) => (line.variationId ? [line.variationId] : []))),
			),
		];
		const customers = await this.customersOf(paid, replaced);
		// Owner lock (12 Dec 2026): a line with no invoice yet takes the dated rate list's GST, never a fixed 5%.
		const [gstRates, taxSetup, categoryHsn, categories] = await Promise.all([
			this.gstRates(),
			this.taxSetup(),
			this.categoryHsnCodes(),
			// After the list too: a move of a category lists the orders that sold from it.
			this.categoryPaths(),
		]);
		const [products, variants, layers, payments, firsts, returns, notes, taxInvoices] = await Promise.all([
			ProductModel.find({ _id: { $in: productIds } }, { soldBy: 1, hsnCode: 1, categoryIds: 1, attributes: 1 })
				.lean<ProductRow[]>()
				.exec(),
			ProductVariantModel.find(
				{ _id: { $in: variantIds } },
				{ optionSelections: 1, productId: 1, sku: 1, 'taxProfile.hsnCode': 1 },
			)
				.lean<VariantRow[]>()
				.exec(),
			InventoryCostLayerModel.find({ variantId: { $in: variantIds } })
				.sort({ receivedAt: 1 })
				.lean<CostLayerRow[]>()
				.exec(),
			PaymentModel.find({ orderId: { $in: ids }, state: { $in: PAID_PAYMENT_STATES } })
				.lean<
					Array<{
						orderId: string;
						method?: string;
						amountINR?: number;
						paypal?: Record<string, unknown> | null;
					}>
				>()
				.exec(),
			this.firstOrders(customers),
			OrderReturnModel.find({ orderId: { $in: ids }, status: { $in: RETURNED_STATUSES } })
				.lean<
					Array<{
						_id: string;
						orderId: string;
						reason?: string | null;
						createdAt?: string;
						lines?: Array<{ lineId: string; quantity: number }>;
					}>
				>()
				.exec(),
			// Issued credit notes only: a draft gives nothing back yet, and a cancelled note nets off by leaving.
			CreditNoteModel.find(
				{ orderId: { $in: ids }, status: 'issued' },
				{
					status: 1,
					kind: 1,
					commercial: 1,
					reason: 1,
					date: 1,
					orderId: 1,
					debitNoteId: 1,
					lines: 1,
					courierClaim: 1,
				},
			)
				.lean<Array<Omit<InsightCreditNote, 'id' | 'lines'> & { _id: string; lines?: unknown[] }>>()
				.exec(),
			// An order line is on one issued invoice at most; a cancelled one says nothing.
			TaxInvoiceModel.find({ orderId: { $in: ids }, status: 'issued' }, { orderId: 1, lines: 1 })
				.lean<Array<{ orderId: string; lines: TaxInvoiceLine[] }>>()
				.exec(),
		]);
		const invoiced = new Map(
			taxInvoices.flatMap((invoice) =>
				invoice.lines.map((line): [string, { taxINR: number; totalINR: number }] => [
					`${invoice.orderId}:${line.lineId}`,
					{ taxINR: line.cgstINR + line.sgstINR + line.igstINR, totalINR: line.totalINR },
				]),
			),
		);
		const invoiceIds = [
			...new Set(layers.flatMap((layer) => (layer.purchaseInvoiceId ? [layer.purchaseInvoiceId] : []))),
		];
		const invoices = await PurchaseInvoiceModel.find({ _id: { $in: invoiceIds } }, { supplierId: 1 })
			.lean<Array<{ _id: string; supplierId?: string }>>()
			.exec();
		const supplierOfInvoice = new Map(invoices.map((invoice) => [invoice._id, invoice.supplierId ?? null]));
		const productById = new Map(products.map((product) => [product._id, product]));
		const variantById = new Map(variants.map((variant) => [variant._id, variant]));
		const supplierOf = new Map<string, string | null>();
		const cost = new Map<string, { value: number; pieces: number }>();
		for (const layer of layers) {
			if (layer.purchaseInvoiceId)
				supplierOf.set(layer.variantId, supplierOfInvoice.get(layer.purchaseInvoiceId) ?? null);
			const entry = cost.get(layer.variantId) ?? { value: 0, pieces: 0 };
			entry.value += layer.unitCostINR * layer.quantityReceived;
			entry.pieces += layer.quantityReceived;
			cost.set(layer.variantId, entry);
		}
		const paymentsOf = new Map<string, typeof payments>();
		for (const payment of payments)
			paymentsOf.set(payment.orderId, [...(paymentsOf.get(payment.orderId) ?? []), payment]);

		// The order globe: where each order ships to, from the postal-places reference.
		const globe = await globeContext(paid);
		const rows: InsightSalesRow[] = [];
		for (const order of paid) {
			const mine = paymentsOf.get(order.id) ?? [];
			// A set-off settles an invoice with a refund (wallet brief W24): no money came in, so it never says how they paid.
			const main = mine
				.filter((payment) => payment.method !== 'setOff')
				.sort((a, b) => amountOf(b) - amountOf(a))[0];
			const unpaidAs = order.placedWith === 'onAccount' ? 'onAccount' : 'unpaid';
			const placedAt = new Date(order.createdAt as string);
			const customer = insightCustomerKey(order);
			rows.push(
				...buildSalesRows(order, {
					placedAt,
					// A paid order is among its customer's paid orders, so the first is always found.
					firstOrder: customer === null || (firsts.get(customer) as number) >= placedAt.getTime(),
					categoryPath: (id) => categories.get(id) ?? [id],
					kindLevel: settings.kindLevel,
					product: (id) => {
						const product = productById.get(id);
						return product
							? {
									soldBy: product.soldBy ?? 'piece',
									categoryIds: product.categoryIds ?? [],
									terms: productTerms(product),
								}
							: null;
					},
					variantTerms: (id) => variantTerms(variantById.get(id)),
					attributeRoles: settings.attributeRoles,
					supplierOf: (id) => supplierOf.get(id) ?? null,
					averageCost: (id) => {
						const entry = cost.get(id);
						return entry && entry.pieces > 0 ? entry.value / entry.pieces : null;
					},
					payment: {
						method: main?.method === 'gateway' ? (order.gateway ?? 'gateway') : (main?.method ?? unpaidAs),
						feesINR: mine.reduce((total, payment) => total + paypalFeeINR(payment.paypal), 0),
					},
					invoiced: (lineId) => invoiced.get(`${order.id}:${lineId}`) ?? null,
					taxSetup,
					hsnOf: (line) => {
						const product = productById.get(line.productId);
						const main = mainCategoryId(product?.categoryIds ?? []);
						return hsnSoldUnder(
							variantById.get(line.variationId ?? '')?.taxProfile?.hsnCode,
							product?.hsnCode,
							main ? categoryHsn.get(main) : null,
						);
					},
					gstRates,
					...globe,
				}),
			);
		}
		const byLine = new Map(rows.map((row) => [row.key, row]));
		const returnRows = returns.flatMap((item) =>
			(item.lines ?? []).flatMap((line) => {
				const sale = byLine.get(`${item.orderId}:${line.lineId}`);
				const day = asDay(item.createdAt);
				if (!sale || !day) return [];
				return [
					{
						key: `${item._id}:${line.lineId}`,
						date: day,
						dims: { ...sale.dims, reason: item.reason ?? null, returnId: item._id },
						metrics: {
							// Its part of what the line was sold for: the invoice's price of a tenth of a metre is rounded,
							// and multiplied out again would be some paise off.
							returns: roundMoney((sale.metrics.sales * line.quantity) / sale.metrics.quantity),
							// Counted as the sale counts them: a cut of fabric is one piece, so part of it back is part of one.
							returnedPieces: (line.quantity * sale.metrics.pieces) / sale.metrics.quantity,
						},
					},
				];
			}),
		);
		// Money given back: one row per credit note line, beside its sale (`buildCreditRows` says which notes count).
		const creditRows = buildCreditRows(
			notes.map(({ _id, lines, ...note }) => ({
				...note,
				id: _id,
				debitNoteId: note.debitNoteId ?? null,
				lines: (lines ?? []).map((line) => CreditNoteLine.parse(line)),
			})),
			byLine,
		);
		const wronglyMarked = await this.wronglyMarked(firsts, replaced);
		const now = new Date();
		const docsToWrite = [
			...rows.map((row) => ({
				_id: `${row.date}:sales:${row.key}`,
				date: row.date,
				grain: 'sales' as const,
				key: row.key,
				dims: row.dims,
				metrics: row.metrics,
				updatedAt: now,
				expiresAt: null,
			})),
			...returnRows.map((row) => ({
				_id: `${row.date}:returns:${row.key}`,
				date: row.date,
				grain: 'returns' as const,
				key: row.key,
				dims: row.dims,
				metrics: row.metrics,
				updatedAt: now,
				expiresAt: null,
			})),
			...creditRows.map((row) => ({
				_id: `${row.date}:credits:${row.key}`,
				date: row.date,
				grain: 'credits' as const,
				key: row.key,
				dims: row.dims,
				metrics: row.metrics,
				updatedAt: now,
				expiresAt: null,
			})),
		];
		// Written in place, then whatever these orders no longer have is removed (N-14), all in the transaction that takes
		// them off the list: a reader sees an order's rows as they were or as they are, never some of each.
		const saved = await new MongoTransactionManager()
			.withTransaction(async (context) => {
				const session = sessionFrom(context);
				const taken = await InsightOrderChangeModel.deleteMany(
					{ _id: { $in: listed.map((row) => row._id) } },
					{ session },
				).exec();
				if (taken.deletedCount !== listed.length) throw new ListedOrdersTaken();
				await orderChanged(wronglyMarked, session);
				if (docsToWrite.length)
					await AnalyticsDailyAggregateModel.bulkWrite(
						docsToWrite.map(({ _id, dims, metrics, ...row }) => ({
							updateOne: {
								filter: { _id },
								// Every field is set, so the row ends exactly as written.
								update: { $set: { ...row, dims: { ...dims }, metrics: { ...metrics } } },
								upsert: true,
							},
						})),
						{ ordered: false, throwOnValidationError: true, session },
					);
				await AnalyticsDailyAggregateModel.deleteMany(
					{
						grain: { $in: [...ORDER_GRAINS] },
						'dims.orderId': { $in: replaced },
						_id: { $nin: docsToWrite.map((doc) => doc._id) },
					},
					{ session },
				).exec();
				return true;
			})
			.catch((error: unknown) => {
				if (error instanceof ListedOrdersTaken) return false;
				throw error;
			});
		return saved ? { orders: docs.length, rows: docsToWrite.length, again: wronglyMarked.length } : null;
	}

	/** The customers of these orders, and those the orders' rows were last written for (an order can change hands). */
	private async customersOf(
		orders: ReturnType<typeof toOrder>[],
		orderIds: readonly string[],
	): Promise<readonly string[]> {
		const before = await AnalyticsDailyAggregateModel.aggregate<{ _id: string | null }>([
			{ $match: { grain: 'sales', 'dims.orderId': { $in: [...orderIds] } } },
			{ $group: { _id: '$dims.customerId' } },
		]).exec();
		const keys = [...orders.map(insightCustomerKey), ...before.map((row) => row._id)];
		return [...new Set(keys.filter((key): key is string => !!key))];
	}

	/**
	 * The same customers' other orders whose rows call them new, or not new, wrongly now: the first order was cancelled,
	 * or an earlier one was paid at last. Their mark follows their customer's first paid order by this queued refresh.
	 */
	private async wronglyMarked(firsts: ReadonlyMap<string, number>, but: readonly string[]): Promise<string[]> {
		if (!firsts.size) return [];
		const rows = await AnalyticsDailyAggregateModel.aggregate<{
			_id: { order: string; customer: string };
			type: string;
		}>([
			{
				$match: {
					grain: 'sales',
					'dims.customerId': { $in: [...firsts.keys()] },
					'dims.orderId': { $nin: [...but] },
					$or: [
						{ 'dims.customerType': 'new' },
						{ date: { $in: [...new Set([...firsts.values()].map((first) => istDay(new Date(first))))] } },
					],
				},
			},
			{
				$group: {
					_id: { order: '$dims.orderId', customer: '$dims.customerId' },
					type: { $first: '$dims.customerType' },
				},
			},
		]).exec();
		const placed = await OrderModel.find({ _id: { $in: rows.map((row) => row._id.order) } }, { createdAt: 1 })
			.lean<Array<{ _id: string; createdAt: Date }>>()
			.exec();
		const placedAt = new Map(placed.map((order) => [order._id, new Date(order.createdAt).getTime()]));
		return rows
			.filter(({ _id, type }) => {
				const at = placedAt.get(_id.order);
				return at !== undefined && (firsts.get(_id.customer) as number) >= at !== (type === 'new');
			})
			.map((row) => row._id.order);
	}

	/** Each customer's first paid order time, over all their orders. */
	private async firstOrders(keys: readonly string[]): Promise<Map<string, number>> {
		if (!keys.length) return new Map();
		const plain = keys.filter((key) => !key.startsWith('business:'));
		const businesses = keys
			.filter((key) => key.startsWith('business:'))
			.map((key) => key.slice('business:'.length));
		const rows = await OrderModel.aggregate<{ _id: string; first: Date }>([
			{
				$match: {
					status: { $in: [...PURCHASED_STORED_ORDER_STATUSES] },
					$or: [
						{ 'buyer.customerId': { $in: plain } },
						{ userId: { $in: plain } },
						{ 'buyer.businessId': { $in: businesses } },
					],
				},
			},
			{
				$group: {
					_id: {
						$ifNull: [
							'$buyer.customerId',
							{
								$ifNull: [
									'$userId',
									{ $concat: ['business:', { $ifNull: ['$buyer.businessId', ''] }] },
								],
							},
						],
					},
					first: { $min: '$createdAt' },
				},
			},
		]).exec();
		return new Map(rows.map((row) => [row._id, new Date(row.first).getTime()]));
	}

	/* ----- summary reads ----- */

	async grouped(
		slice: InsightSlice,
		dim: InsightDimension | null,
		split: InsightDimension | null,
	): Promise<InsightGroup[]> {
		const sums = Object.fromEntries(SUM_FIELDS.map((field) => [field, summed(field)]));
		const carried = Object.fromEntries(SUM_FIELDS.map((field) => [field, { $sum: `$${field}` }]));
		const fields = await this.fieldsFor(DIM_FIELDS, DIM_FIELDS.month, dim, split);
		const rows = await AnalyticsDailyAggregateModel.aggregate<
			Record<string, unknown> & { _id: { k: unknown; s: unknown } }
		>([
			{ $match: sliceMatch('sales', slice) },
			{
				$group: {
					_id: {
						k: dim ? { $ifNull: [fields[dim], null] } : null,
						s: split ? { $ifNull: [fields[split], null] } : null,
						o: '$dims.orderId',
						c: '$dims.customerId',
						n: '$dims.customerType',
					},
					...sums,
				},
			},
			{
				$group: {
					_id: { k: '$_id.k', s: '$_id.s' },
					...carried,
					orders: { $sum: 1 },
					customers: { $addToSet: '$_id.c' },
					newCustomers: { $addToSet: { $cond: [{ $eq: ['$_id.n', 'new'] }, '$_id.c', '$$REMOVE'] } },
				},
			},
			{
				$addFields: {
					customers: { $size: { $setDifference: ['$customers', [null]] } },
					newCustomers: { $size: { $setDifference: ['$newCustomers', [null]] } },
				},
			},
		]).exec();
		return rows.map((row) => ({
			key: row._id.k === null ? null : String(row._id.k),
			split: row._id.s === null ? null : String(row._id.s),
			sums: sumsOf(row),
		}));
	}

	async returnsByDay(slice: InsightSlice): Promise<Array<{ day: string; amount: number; pieces: number }>> {
		const rows = await this.returnsGroupedBy(slice, '$date');
		return rows
			.map((row) => ({ day: String(row.key), amount: row.amount, pieces: row.pieces }))
			.sort((a, b) => a.day.localeCompare(b.day));
	}

	async creditsByPart(slice: InsightSlice): Promise<InsightCreditSums[]> {
		const sum = (field: string) => ({ $sum: `$metrics.${field}` });
		const rows = await AnalyticsDailyAggregateModel.aggregate<
			{ _id: InsightCreditPart } & Omit<InsightCreditSums, 'part'>
		>([
			{ $match: sliceMatch('credits', slice) },
			{
				$group: {
					_id: '$dims.part',
					credited: sum('credited'),
					gst: sum('gst'),
					cost: sum('cost'),
					claims: sum('claims'),
					delivery: sum('delivery'),
				},
			},
		]).exec();
		return rows.map(({ _id, ...sums }) => ({ part: _id, ...sums }));
	}

	async returnsGrouped(
		slice: InsightSlice,
		dim: InsightDimension,
	): Promise<Array<{ key: string | null; amount: number; pieces: number }>> {
		return this.returnsGroupedBy(slice, (await this.fieldsFor(DIM_FIELDS, DIM_FIELDS.month, dim))[dim]);
	}

	private async returnsGroupedBy(
		slice: InsightSlice,
		field: unknown,
	): Promise<Array<{ key: string | null; amount: number; pieces: number }>> {
		const rows = await AnalyticsDailyAggregateModel.aggregate<{ _id: unknown; amount: number; pieces: number }>([
			{ $match: sliceMatch('returns', slice) },
			{
				$group: {
					_id: { $ifNull: [field, null] },
					amount: { $sum: '$metrics.returns' },
					pieces: { $sum: '$metrics.returnedPieces' },
				},
			},
		]).exec();
		return rows.map((row) => ({
			key: row._id === null ? null : String(row._id),
			amount: row.amount,
			pieces: row.pieces,
		}));
	}

	async returnsCube(
		slice: InsightSlice,
		dim: InsightBuilderDimension,
		split: InsightBuilderDimension | null,
	): Promise<Array<{ key: string | null; split: string | null; amount: number; pieces: number }>> {
		const fields = await this.fieldsFor(RETURN_DIM_FIELDS, RETURN_MONTH, dim, split);
		const field = (name: InsightBuilderDimension) => ({ $ifNull: [fields[name], null] });
		const rows = await AnalyticsDailyAggregateModel.aggregate<{
			_id: { k: unknown; s: unknown };
			amount: number;
			pieces: number;
		}>([
			{ $match: sliceMatch('returns', slice) },
			{
				$group: {
					_id: { k: field(dim), s: split ? field(split) : null },
					amount: { $sum: '$metrics.returns' },
					pieces: { $sum: '$metrics.returnedPieces' },
				},
			},
		]).exec();
		return rows.map((row) => ({
			key: row._id.k === null ? null : String(row._id.k),
			split: row._id.s === null ? null : String(row._id.s),
			amount: row.amount,
			pieces: row.pieces,
		}));
	}

	async orderKinds(slice: InsightSlice): Promise<Array<{ orderId: string; kinds: string[]; sales: number }>> {
		const rows = await AnalyticsDailyAggregateModel.aggregate<{
			_id: string;
			kinds: Array<string | null>;
			sales: number;
		}>([
			{ $match: sliceMatch('sales', slice) },
			{
				$group: {
					_id: '$dims.orderId',
					kinds: { $addToSet: '$dims.kindId' },
					sales: { $sum: '$metrics.sales' },
				},
			},
			{ $sort: { _id: 1 } },
			{ $limit: 50_000 },
		]).exec();
		return rows.map((row) => ({
			orderId: row._id,
			kinds: row.kinds.filter((kind): kind is string => kind !== null),
			sales: row.sales,
		}));
	}

	async customerOrders(
		slice: InsightSlice,
	): Promise<Array<{ customerId: string; orders: Array<{ day: string; sales: number }> }>> {
		const rows = await AnalyticsDailyAggregateModel.aggregate<{
			_id: string;
			orders: Array<{ day: string; sales: number }>;
		}>([
			{ $match: { ...sliceMatch('sales', slice), 'dims.customerId': { $ne: null } } },
			{
				$group: {
					_id: { c: '$dims.customerId', o: '$dims.orderId' },
					day: { $min: '$date' },
					sales: { $sum: '$metrics.sales' },
				},
			},
			{ $sort: { day: 1 } },
			{ $group: { _id: '$_id.c', orders: { $push: { day: '$day', sales: '$sales' } } } },
			{ $limit: 200_000 },
		]).exec();
		return rows.map((row) => ({ customerId: row._id, orders: row.orders }));
	}

	async customerMapFacts(slice: InsightSlice, limit: number): Promise<InsightCustomerMapFacts[]> {
		return readCustomerMapFacts(sliceMatch('sales', slice), limit);
	}

	async variantDaily(
		range: InsightRange,
	): Promise<Array<{ variantId: string; productId: string; day: string; measured: number; sales: number }>> {
		const rows = await AnalyticsDailyAggregateModel.aggregate<{
			_id: { v: string; p: string; d: string };
			measured: number;
			sales: number;
		}>([
			{ $match: { grain: 'sales', date: { $gte: range.from, $lte: range.to }, 'dims.variantId': { $ne: null } } },
			{
				$group: {
					_id: { v: '$dims.variantId', p: '$dims.productId', d: '$date' },
					measured: summed('measured'),
					sales: { $sum: '$metrics.sales' },
				},
			},
		]).exec();
		return rows.map((row) => ({
			variantId: row._id.v,
			productId: row._id.p,
			day: row._id.d,
			measured: row.measured,
			sales: row.sales,
		}));
	}

	/* ----- labels ----- */

	async summaryLines(grain: 'sales' | 'returns', range: InsightRange, limit: number): Promise<InsightSummaryLine[]> {
		return AnalyticsDailyAggregateModel.find(
			{ grain, date: { $gte: range.from, $lte: range.to } },
			{ _id: 0, date: 1, dims: 1, metrics: 1 },
		)
			.sort({ date: 1, _id: 1 })
			.limit(limit)
			.lean<InsightSummaryLine[]>()
			.exec();
	}

	async reportNames(
		orderIds: readonly string[],
		customerIds: readonly string[],
	): Promise<{ orders: Record<string, string>; customers: Record<string, string> }> {
		const [orders, customers] = await Promise.all([
			orderIds.length
				? OrderModel.find({ _id: { $in: [...orderIds] } }, { orderNumber: 1 })
						.lean<Array<{ _id: string; orderNumber: string }>>()
						.exec()
				: [],
			customerIds.length
				? CustomerModel.find({ _id: { $in: [...customerIds] } }, { displayName: 1 })
						.lean<Array<{ _id: string; displayName?: string }>>()
						.exec()
				: [],
		]);
		return {
			orders: Object.fromEntries(orders.map((order) => [order._id, order.orderNumber])),
			customers: Object.fromEntries(
				customers.flatMap((customer) => (customer.displayName ? [[customer._id, customer.displayName]] : [])),
			),
		};
	}

	async labels(dim: InsightBuilderDimension, keys: readonly string[]): Promise<Record<string, InsightLabel>> {
		if (!keys.length) return {};
		const list = [...keys];
		switch (dim) {
			case 'kind':
			case 'category': {
				const docs = await CategoryModel.find({ _id: { $in: list } }, { name: 1 })
					.lean<Array<{ _id: string; name: I18nString }>>()
					.exec();
				return Object.fromEntries(docs.map((doc) => [doc._id, doc.name]));
			}
			case 'product': {
				const docs = await ProductModel.find({ _id: { $in: list } }, { title: 1 })
					.lean<Array<{ _id: string; title: I18nString }>>()
					.exec();
				return Object.fromEntries(docs.map((doc) => [doc._id, doc.title]));
			}
			case 'supplier': {
				const docs = await SupplierModel.find({ _id: { $in: list } })
					.lean<Array<Record<string, unknown> & { _id: string }>>()
					.exec();
				return Object.fromEntries(docs.map((doc) => [doc._id, supplierName(doc)]));
			}
			case 'saleEvent': {
				const docs = await ShopEventModel.find({ _id: { $in: list } }, { name: 1, title: 1 })
					.lean<Array<{ _id: string; name?: string; title?: I18nString }>>()
					.exec();
				return Object.fromEntries(
					docs.map((doc) => [doc._id, doc.title?.en ? doc.title : String(doc.name ?? doc._id)]),
				);
			}
			case 'fabric':
			case 'colour':
			case 'occasion': {
				const docs = await AttributeDefinitionModel.find({ 'terms.code': { $in: list } }, { terms: 1 })
					.sort({ code: 1 })
					.lean<Array<{ terms: Array<{ code: string; label: I18nString }> }>>()
					.exec();
				const out: Record<string, InsightLabel> = {};
				for (const doc of docs)
					for (const term of doc.terms)
						if (list.includes(term.code) && !out[term.code]) out[term.code] = term.label;
				return out;
			}
			case 'state': {
				const rows = await AnalyticsDailyAggregateModel.aggregate<{ _id: string; name: string | null }>([
					{ $match: { grain: 'sales', 'dims.state': { $in: list } } },
					{ $group: { _id: '$dims.state', name: { $last: '$dims.stateName' } } },
				]).exec();
				return Object.fromEntries(rows.filter((row) => row.name).map((row) => [row._id, row.name as string]));
			}
			case 'location': {
				const docs = await LocationModel.find({ _id: { $in: list } }, LOCATION_NAME_FIELDS)
					.lean<NamedLocation[]>()
					.exec();
				return Object.fromEntries(docs.map((doc) => [doc._id, nameOfLocation(doc)]));
			}
			case 'ledger': {
				const docs = await LedgerModel.find({ _id: { $in: list } }, { name: 1 })
					.lean<Array<{ _id: string; name: string }>>()
					.exec();
				return Object.fromEntries(docs.map((doc) => [doc._id, doc.name]));
			}
			case 'ledgerGroup': {
				const docs = await AccountGroupModel.find({ _id: { $in: list } }, { name: 1 })
					.lean<Array<{ _id: string; name: string }>>()
					.exec();
				return Object.fromEntries(docs.map((doc) => [doc._id, doc.name]));
			}
			default:
				return {};
		}
	}

	async swatches(keys: readonly string[]): Promise<Record<string, string[]>> {
		if (!keys.length) return {};
		const list = [...keys];
		const docs = await AttributeDefinitionModel.find({ 'terms.code': { $in: list } }, { terms: 1 })
			.sort({ code: 1 })
			.lean<Array<{ terms: Array<{ code: string; hex?: string | null; moreHex?: string[] }> }>>()
			.exec();
		const out: Record<string, string[]> = {};
		for (const doc of docs)
			for (const { code, hex, moreHex = [] } of doc.terms)
				if (hex && list.includes(code) && !out[code]) out[code] = [hex, ...moreHex];
		return out;
	}

	async kinds(level: number): Promise<Array<{ id: string; label: I18nString }>> {
		const docs = await CategoryModel.find({ depth: level - 1 }, { name: 1, displayOrder: 1 })
			.sort({ displayOrder: 1, _id: 1 })
			.lean<Array<{ _id: string; name: I18nString }>>()
			.exec();
		return docs.map((doc) => ({ id: doc._id, label: doc.name }));
	}

	async attributes(): Promise<Array<{ code: string; name: I18nString }>> {
		const docs = await AttributeDefinitionModel.find({}, { code: 1, label: 1 })
			.sort({ code: 1 })
			.lean<Array<{ code: string; label: I18nString }>>()
			.exec();
		return docs.map((doc) => ({ code: doc.code, name: doc.label }));
	}

	/* ----- stock ----- */

	/**
	 * Turns a variant's stock units into what Insights counts in: metres for fabric sold by the metre, whose stock is
	 * kept in tenths of a metre, and pieces as they are. Sales are counted the same way (`measured`), so the two always
	 * meet in one unit.
	 */
	private async counting(variantIds: Iterable<string>): Promise<(variantId: string, units: number) => number> {
		const variants = await ProductVariantModel.find({ _id: { $in: [...new Set(variantIds)] } }, { productId: 1 })
			.lean<Array<{ _id: string; productId: string }>>()
			.exec();
		const fabrics = await ProductModel.find(
			{ _id: { $in: [...new Set(variants.map((variant) => variant.productId))] }, soldBy: 'metre' },
			{ _id: 1 },
		)
			.lean<Array<{ _id: string }>>()
			.exec();
		const byTheMetre = new Set(fabrics.map((product) => product._id));
		const fabric = new Set(
			variants.filter((variant) => byTheMetre.has(variant.productId)).map((variant) => variant._id),
		);
		return (variantId, units) => billedUnits(units, fabric.has(variantId) ? 'metre' : 'piece');
	}

	async stock(): Promise<InsightStockItem[]> {
		const variants = await ProductVariantModel.find(
			{ 'stock.tracked': true },
			{ status: 1, productId: 1, sku: 1, stock: 1, optionSelections: 1 },
		)
			.lean<VariantRow[]>()
			.exec();
		const variantIds = variants.map((variant) => variant._id);
		const productIds = [...new Set(variants.map((variant) => variant.productId))];
		const [products, layers, openOrders, entries, lastSold, categories] = await Promise.all([
			ProductModel.find(
				{ _id: { $in: productIds } },
				{ status: 1, title: 1, categoryIds: 1, attributes: 1, soldBy: 1 },
			)
				.lean<ProductRow[]>()
				.exec(),
			InventoryCostLayerModel.find({ variantId: { $in: variantIds } })
				.sort({ receivedAt: 1 })
				.lean<CostLayerRow[]>()
				.exec(),
			// The purchase-order schema doesn't declare `lines`, so the filter must be kept explicitly.
			PurchaseOrderModel.find(
				{ status: { $in: ['sent', 'part_received'] }, 'lines.variantId': { $in: variantIds } },
				{ lines: 1 },
				{ strictQuery: false },
			)
				.lean<Array<{ lines: Array<{ variantId?: string; quantity?: number; receivedQuantity?: number }> }>>()
				.exec(),
			PurchaseInvoiceModel.find(
				{ status: 'posted', purchaseOrderId: { $ne: null }, 'lines.variantId': { $in: variantIds } },
				{ purchaseOrderId: 1, goodsReceivedOn: 1, billDate: 1, lines: 1 },
			)
				.lean<
					Array<{
						purchaseOrderId: string;
						goodsReceivedOn?: string;
						billDate?: string;
						lines: Array<{ variantId?: string }>;
					}>
				>()
				.exec(),
			AnalyticsDailyAggregateModel.aggregate<{ _id: string; day: string }>([
				{ $match: { grain: 'sales', 'dims.variantId': { $in: variantIds } } },
				{ $group: { _id: '$dims.variantId', day: { $max: '$date' } } },
			]).exec(),
			this.categoryPaths(),
		]);
		const purchaseOrders = await PurchaseOrderModel.find(
			{ _id: { $in: entries.map((entry) => entry.purchaseOrderId) } },
			{ createdAt: 1, sentAt: 1 },
		)
			.lean<Array<{ _id: string; createdAt?: string; sentAt?: string | null }>>()
			.exec();
		const orderedOn = new Map(purchaseOrders.map((order) => [order._id, asDay(order.sentAt ?? order.createdAt)]));
		const lead = new Map<string, number[]>();
		for (const entry of entries) {
			const from = orderedOn.get(entry.purchaseOrderId);
			const to = asDay(entry.goodsReceivedOn ?? entry.billDate);
			if (!from || !to) continue;
			for (const line of entry.lines)
				if (line.variantId)
					lead.set(line.variantId, [...(lead.get(line.variantId) ?? []), Math.max(0, daysBetween(from, to))]);
		}
		const onOrder = new Map<string, number>();
		for (const order of openOrders)
			for (const line of order.lines)
				if (line.variantId)
					onOrder.set(
						line.variantId,
						(onOrder.get(line.variantId) ?? 0) +
							Math.max(0, Number(line.quantity ?? 0) - Number(line.receivedQuantity ?? 0)),
					);
		const invoiceIds = [
			...new Set(layers.flatMap((layer) => (layer.purchaseInvoiceId ? [layer.purchaseInvoiceId] : []))),
		];
		const invoices = await PurchaseInvoiceModel.find({ _id: { $in: invoiceIds } }, { supplierId: 1 })
			.lean<Array<{ _id: string; supplierId?: string }>>()
			.exec();
		const suppliers = await SupplierModel.find({
			_id: { $in: [...new Set(invoices.flatMap((invoice) => (invoice.supplierId ? [invoice.supplierId] : [])))] },
		})
			.lean<Array<Record<string, unknown> & { _id: string }>>()
			.exec();
		const supplierById = new Map(
			suppliers.map((supplier) => [supplier._id, { id: supplier._id, name: supplierName(supplier) }]),
		);
		const supplierOfInvoice = new Map(invoices.map((invoice) => [invoice._id, invoice.supplierId ?? '']));
		const supplierOf = new Map<string, { id: string; name: string } | null>();
		const value = new Map<string, number>();
		const oldest = new Map<string, string>();
		for (const layer of layers) {
			// Oldest first, so the first layer with pieces left is the one that has been on the shelf longest.
			if (layer.quantityRemaining > 0 && !oldest.has(layer.variantId))
				oldest.set(layer.variantId, istDay(layer.receivedAt as Date));
			value.set(layer.variantId, (value.get(layer.variantId) ?? 0) + layer.unitCostINR * layer.quantityRemaining);
			if (layer.purchaseInvoiceId)
				supplierOf.set(
					layer.variantId,
					supplierById.get(supplierOfInvoice.get(layer.purchaseInvoiceId) ?? '') ?? null,
				);
		}
		const productById = new Map(products.map((product) => [product._id, product]));
		const soldOn = new Map(lastSold.map((row) => [row._id, row.day]));
		return variants.flatMap((variant) => {
			const product = productById.get(variant.productId);
			if (!product) return [];
			const main = product.categoryIds?.[0];
			const leads = lead.get(variant._id);
			const soldBy = product.soldBy ?? 'piece';
			// Only tracked variants are read above, so each one has its stock.
			const stock = variant.stock as NonNullable<VariantRow['stock']>;
			const onHand = stock.quantity ?? 0;
			return [
				{
					productId: variant.productId,
					variantId: variant._id,
					title: product.title ?? { en: variant.sku },
					sku: variant.sku,
					soldBy,
					onSale: variant.status === 'live' && product.status === 'live',
					categoryPath: main ? (categories.get(main) ?? [main]) : [],
					inStock: billedUnits(onHand, soldBy),
					freeToSell: billedUnits(onHand - (stock.held ?? 0) - (stock.reserved ?? 0), soldBy),
					onOrder: billedUnits(onOrder.get(variant._id) ?? 0, soldBy),
					leadDays: leads ? leads.reduce((a, b) => a + b, 0) / leads.length : null,
					supplier: supplierOf.get(variant._id) ?? null,
					valueAtCost: value.get(variant._id) ?? 0,
					lastSoldDay: soldOn.get(variant._id) ?? null,
					onShelfSince: oldest.get(variant._id) ?? null,
					terms: { ...productTerms(product), ...variantTerms(variant) },
				},
			];
		});
	}

	async balances(variantIds: readonly string[], range: InsightRange): Promise<Map<string, Array<number | null>>> {
		const days = eachDay(range);
		const [opening, count] = await Promise.all([
			this.openingFor([...variantIds], range.from),
			this.counting(variantIds),
		]);
		const moves = await InventoryLedgerModel.find(
			{
				variantId: { $in: [...variantIds] },
				createdAt: {
					$gte: new Date(firstMomentOf(range.from)),
					$lt: new Date(firstMomentAfter(range.to)),
				},
			},
			{ variantId: 1, balanceAfter: 1, createdAt: 1 },
		)
			.sort({ createdAt: 1 })
			.lean<Array<{ variantId: string; balanceAfter: number; createdAt: Date }>>()
			.exec();
		const closing = new Map<string, Map<string, number>>();
		for (const move of moves) {
			const byDay = closing.get(move.variantId) ?? new Map<string, number>();
			byDay.set(istDay(move.createdAt), count(move.variantId, move.balanceAfter));
			closing.set(move.variantId, byDay);
		}
		const out = new Map<string, Array<number | null>>();
		for (const id of variantIds) {
			// Null until the first movement of all: a saree is not sold out before it first came in.
			let balance = opening.get(id) ?? null;
			const byDay = closing.get(id);
			out.set(
				id,
				days.map((day) => {
					balance = byDay?.get(day) ?? balance;
					return balance;
				}),
			);
		}
		return out;
	}

	async openingStock(day: string): Promise<Map<string, number>> {
		return this.openingFor(null, day);
	}

	private async openingFor(variantIds: string[] | null, day: string): Promise<Map<string, number>> {
		const rows = await InventoryLedgerModel.aggregate<{ _id: string; balance: number }>([
			{
				$match: {
					...(variantIds ? { variantId: { $in: variantIds } } : {}),
					createdAt: { $lt: new Date(firstMomentOf(day)) },
				},
			},
			{ $sort: { createdAt: -1 } },
			{ $group: { _id: '$variantId', balance: { $first: '$balanceAfter' } } },
		]).exec();
		const count = await this.counting(rows.map((row) => row._id));
		return new Map(rows.map((row) => [row._id, count(row._id, row.balance)]));
	}

	async received(range: InsightRange): Promise<Map<string, number>> {
		const rows = await InventoryLedgerModel.aggregate<{ _id: string; units: number }>([
			{
				$match: {
					source: { $in: ['purchase_invoice', 'opening_stock'] },
					quantityDelta: { $gt: 0 },
					createdAt: {
						$gte: new Date(firstMomentOf(range.from)),
						$lt: new Date(firstMomentAfter(range.to)),
					},
				},
			},
			{ $group: { _id: '$variantId', units: { $sum: '$quantityDelta' } } },
		]).exec();
		const count = await this.counting(rows.map((row) => row._id));
		return new Map(rows.map((row) => [row._id, count(row._id, row.units)]));
	}

	async reorderHistory(variantId: string, range: InsightRange): Promise<{ orders: string[]; arrivals: string[] }> {
		const [orders, arrivals] = await Promise.all([
			PurchaseOrderModel.find(
				{ 'lines.variantId': variantId, status: { $nin: ['draft', 'cancelled'] } },
				{ createdAt: 1, sentAt: 1 },
				{ strictQuery: false },
			)
				.lean<Array<{ createdAt?: string; sentAt?: string | null }>>()
				.exec(),
			InventoryLedgerModel.find(
				{
					variantId,
					source: 'purchase_invoice',
					quantityDelta: { $gt: 0 },
					createdAt: {
						$gte: new Date(firstMomentOf(range.from)),
						$lt: new Date(firstMomentAfter(range.to)),
					},
				},
				{ createdAt: 1 },
			)
				.lean<Array<{ createdAt: Date }>>()
				.exec(),
		]);
		const inRange = (day: string | null): day is string => day !== null && day >= range.from && day <= range.to;
		return {
			orders: [...new Set(orders.map((order) => asDay(order.sentAt ?? order.createdAt)).filter(inRange))].sort(),
			arrivals: [...new Set(arrivals.map((move) => istDay(move.createdAt)))].sort(),
		};
	}

	async suppliers(range: InsightRange): Promise<InsightSupplierFacts[]> {
		const from = firstMomentOf(range.from);
		const to = firstMomentAfter(range.to);
		const [orders, entries, returns] = await Promise.all([
			// A draft has not been ordered yet, and a return counts once its goods have gone back.
			PurchaseOrderModel.find({ status: { $nin: ['draft', 'cancelled'] }, createdAt: { $gte: from, $lt: to } })
				.lean<
					Array<{
						_id: string;
						supplierId: string;
						supplierName?: string;
						createdAt?: string;
						sentAt?: string | null;
						lines?: Array<{ variantId?: string; quantity?: number; receivedQuantity?: number }>;
					}>
				>()
				.exec(),
			PurchaseInvoiceModel.find({ status: 'posted', billDate: { $gte: range.from, $lte: range.to } })
				.lean<
					Array<{
						supplierId: string;
						purchaseOrderId?: string | null;
						goodsReceivedOn?: string;
						billDate?: string;
						totals?: { totalINR?: number };
						lines?: Array<{ variantId?: string }>;
					}>
				>()
				.exec(),
			PurchaseReturnModel.find({ status: { $in: ['sent', 'settled'] }, sentAt: { $gte: from, $lt: to } })
				.lean<Array<{ supplierId?: string; lines?: Array<{ variantId?: string; quantity?: number }> }>>()
				.exec(),
		]);
		const count = await this.counting(
			[...orders, ...returns].flatMap((item) =>
				(item.lines ?? []).flatMap((line) => (line.variantId ? [line.variantId] : [])),
			),
		);
		const allOrders = await PurchaseOrderModel.find(
			{ _id: { $in: entries.flatMap((entry) => (entry.purchaseOrderId ? [entry.purchaseOrderId] : [])) } },
			{ createdAt: 1, sentAt: 1 },
		)
			.lean<Array<{ _id: string; createdAt?: string; sentAt?: string | null }>>()
			.exec();
		const orderedOn = new Map(allOrders.map((order) => [order._id, asDay(order.sentAt ?? order.createdAt)]));
		const facts = new Map<string, InsightSupplierFacts>();
		const factsOf = (id: string): InsightSupplierFacts => {
			const existing = facts.get(id);
			if (existing) return existing;
			const created: InsightSupplierFacts = {
				supplierId: id,
				name: id,
				leadDays: [],
				orderedPieces: 0,
				receivedPieces: 0,
				spent: 0,
				returnedPieces: 0,
				variantIds: [],
			};
			facts.set(id, created);
			return created;
		};
		for (const order of orders) {
			const entry = factsOf(order.supplierId);
			for (const line of order.lines ?? []) {
				entry.orderedPieces += count(line.variantId ?? '', Number(line.quantity ?? 0));
				entry.receivedPieces += count(line.variantId ?? '', Number(line.receivedQuantity ?? 0));
			}
		}
		for (const invoice of entries) {
			const entry = factsOf(invoice.supplierId);
			entry.spent += Number(invoice.totals?.totalINR ?? 0);
			const ordered = invoice.purchaseOrderId ? orderedOn.get(invoice.purchaseOrderId) : null;
			const arrived = asDay(invoice.goodsReceivedOn ?? invoice.billDate);
			if (ordered && arrived) entry.leadDays.push(Math.max(0, daysBetween(ordered, arrived)));
			for (const line of invoice.lines ?? [])
				if (line.variantId && !entry.variantIds.includes(line.variantId)) entry.variantIds.push(line.variantId);
		}
		for (const item of returns) {
			if (!item.supplierId) continue;
			factsOf(item.supplierId).returnedPieces += (item.lines ?? []).reduce(
				(total, line) => total + count(line.variantId ?? '', Number(line.quantity ?? 0)),
				0,
			);
		}
		const names = await SupplierModel.find({ _id: { $in: [...facts.keys()] } })
			.lean<Array<Record<string, unknown> & { _id: string }>>()
			.exec();
		for (const doc of names) factsOf(doc._id).name = supplierName(doc);
		return [...facts.values()];
	}

	/* ----- orders ----- */

	async orderPaths(range: InsightRange): Promise<InsightOrderPath[]> {
		const orders = await OrderModel.find(
			{
				createdAt: {
					$gte: new Date(firstMomentOf(range.from)),
					$lt: new Date(firstMomentAfter(range.to)),
				},
				status: { $ne: 'open' },
			},
			{ status: 1, statusTimeline: 1, paymentStatus: 1 },
		)
			.limit(100_000)
			.lean<
				Array<{
					_id: string;
					status: string;
					paymentStatus?: string;
					statusTimeline?: Array<{ status: string }>;
				}>
			>()
			.exec();
		const ids = orders.map((order) => order._id);
		const [returns, undelivered] = await Promise.all([
			OrderReturnModel.distinct('orderId', { orderId: { $in: ids }, status: { $in: RETURNED_STATUSES } }).exec(),
			CreditNoteModel.distinct('orderId', {
				orderId: { $in: ids },
				kind: { $in: ['undelivered', 'lost_in_transit'] },
				status: 'issued',
			}).exec(),
		]);
		const returned = new Set(returns.map(String));
		const lost = new Set(undelivered.map(String));
		return orders.map((order) => {
			const statuses = (order.statusTimeline ?? []).map((event) => event.status);
			const purchased =
				PURCHASED_STORED_ORDER_STATUSES.includes(order.status) ||
				statuses.some((status) => PURCHASED_STORED_ORDER_STATUSES.includes(status));
			return {
				statuses: [...statuses, order.status],
				paid: purchased,
				cancelled: order.status === 'cancelled' || order.status === 'refunded',
				returned: returned.has(order._id),
				undelivered: lost.has(order._id),
			};
		});
	}

	async deliveries(range: InsightRange): Promise<InsightDelivery[]> {
		const shipments = await ShipmentModel.find(
			{ deliveredOn: { $gte: range.from, $lte: range.to }, shippedOn: { $ne: null } },
			{ orderId: 1, shippedOn: 1, deliveredOn: 1 },
		)
			.limit(100_000)
			.lean<Array<{ orderId: string; shippedOn: string; deliveredOn: string }>>()
			.exec();
		const orders = await OrderModel.find(
			{ _id: { $in: [...new Set(shipments.map((item) => item.orderId))] } },
			{ addresses: 1, shipping: 1 },
		)
			.lean<
				Array<{
					_id: string;
					addresses?: { delivery?: Record<string, string | undefined> };
					shipping?: { deliveryCountry?: string };
				}>
			>()
			.exec();
		const placeOf = new Map(orders.map((order) => [order._id, order]));
		return shipments.map((item) => {
			const order = placeOf.get(item.orderId);
			const delivery = order?.addresses?.delivery;
			return {
				orderId: item.orderId,
				shippedOn: item.shippedOn,
				deliveredOn: item.deliveredOn,
				// As found: a parcel kept as delivered before it left has a wrong day, which a minus shows and a 0 would hide.
				days: daysBetween(item.shippedOn, item.deliveredOn),
				country: delivery?.countryCode ?? order?.shipping?.deliveryCountry ?? null,
				state: delivery?.subdivisionCode ?? delivery?.state ?? null,
				city: delivery?.city ?? null,
				postalCode: delivery?.postalCode ?? null,
			};
		});
	}

	async returnReasons(slice: InsightSlice): Promise<Array<{ reason: string; count: number }>> {
		// The returns rows, as every other returns figure reads them: goods received, and the page's own filters.
		const rows = await AnalyticsDailyAggregateModel.aggregate<{ _id: string | null; count: number }>([
			{ $match: sliceMatch('returns', slice) },
			{ $group: { _id: { reason: '$dims.reason', id: '$dims.returnId' } } },
			{ $group: { _id: '$_id.reason', count: { $sum: 1 } } },
		]).exec();
		return rows.map((row) => ({ reason: row._id ?? 'other', count: row.count })).sort((a, b) => b.count - a.count);
	}

	async undeliveredByState(slice: InsightSlice): Promise<Map<string, number>> {
		// The credit notes' rows, so a filter or a country narrows these parcels as it narrows the sales beside them. A
		// courier's later payment for a lost parcel has a row of its own (`credited` 0) and is no second parcel.
		const rows = await AnalyticsDailyAggregateModel.aggregate<{ _id: string; count: number }>([
			{ $match: sliceMatch('credits', slice) },
			{ $match: { 'dims.part': 'undelivered', 'metrics.credited': { $gt: 0 }, 'dims.state': { $ne: null } } },
			{ $group: { _id: { state: '$dims.state', order: '$dims.orderId' } } },
			{ $group: { _id: '$_id.state', count: { $sum: 1 } } },
		]).exec();
		return new Map(rows.map((row) => [row._id, row.count]));
	}

	/* ----- demand ----- */

	async hearts(range: InsightRange): Promise<Map<string, number>> {
		return this.countByProduct(
			WishlistItemModel.aggregate<{ _id: string; count: number }>([
				{
					$match: {
						addedAt: {
							$gte: new Date(firstMomentOf(range.from)),
							$lt: new Date(firstMomentAfter(range.to)),
						},
					},
				},
				{ $group: { _id: '$productId', count: { $sum: 1 } } },
			]).exec(),
		);
	}

	/**
	 * Back-in-stock requests asked within the range, per product: those still waiting and those whose email went (owner,
	 * 23 Dec 2026: a sent request leaves `stockAlerts` for `sentStockAlerts`, which keeps when it was asked).
	 */
	async alerts(range: InsightRange): Promise<Map<string, number>> {
		const within = {
			$gte: new Date(firstMomentOf(range.from)),
			$lt: new Date(firstMomentAfter(range.to)),
		};
		return this.countByProduct(
			StockAlertModel.aggregate<{ _id: string; count: number }>([
				{ $match: { createdAt: within } },
				{ $project: { productId: 1 } },
				{
					$unionWith: {
						coll: SentStockAlertModel.collection.collectionName,
						pipeline: [{ $match: { askedAt: within } }, { $project: { productId: 1 } }],
					},
				},
				{ $group: { _id: '$productId', count: { $sum: 1 } } },
			]).exec(),
		);
	}

	async searchClicks(range: InsightRange): Promise<Map<string, number>> {
		return this.countByProduct(
			AnalyticsDailyAggregateModel.aggregate<{ _id: string; count: number }>([
				{ $match: { grain: 'product', date: { $gte: range.from, $lte: range.to } } },
				{ $group: { _id: '$key', count: { $sum: '$metrics.searchClicks' } } },
			]).exec(),
		);
	}

	private async countByProduct(rows: Promise<Array<{ _id: string; count: number }>>): Promise<Map<string, number>> {
		return new Map((await rows).map((row) => [row._id, row.count]));
	}

	async searchMisses(
		range: InsightRange,
		limit: number,
	): Promise<{ daily: boolean; rows: Array<{ query: string; count: number }> }> {
		const daily = await AnalyticsDailyAggregateModel.aggregate<{ _id: string; count: number }>([
			{ $match: { grain: 'search_query', date: { $gte: range.from, $lte: range.to } } },
			{ $group: { _id: '$dims.query', count: { $sum: '$metrics.noResults' } } },
			{ $match: { count: { $gt: 0 } } },
			{ $sort: { count: -1, _id: 1 } },
			{ $limit: limit },
		]).exec();
		if (daily.length) return { daily: true, rows: daily.map((row) => ({ query: row._id, count: row.count })) };
		const totals = await SearchQueryAggregateModel.find({ noResultCount: { $gt: 0 } })
			.sort({ noResultCount: -1, _id: 1 })
			.limit(limit)
			.lean<Array<{ normalizedQuery: string; noResultCount: number }>>()
			.exec();
		return { daily: false, rows: totals.map((row) => ({ query: row.normalizedQuery, count: row.noResultCount })) };
	}

	/* ----- events and costs ----- */

	async events(): Promise<InsightEventFacts[]> {
		const docs = await ShopEventModel.find({ status: { $in: ['live', 'ended'] }, startsAt: { $ne: null } })
			.sort({ startsAt: -1 })
			.limit(100)
			.lean<
				Array<{
					_id: string;
					name?: string;
					title?: I18nString;
					type: string;
					startsAt: Date;
					endsAt?: Date | null;
					saleRecord?: { discountINR?: number } | null;
				}>
			>()
			.exec();
		const today = istDay(new Date());
		return docs.map((doc) => ({
			id: doc._id,
			name: doc.title?.en ? doc.title : { en: String(doc.name ?? doc._id) },
			kind: doc.type,
			from: istDay(new Date(doc.startsAt)),
			to: doc.endsAt ? istDay(new Date(doc.endsAt)) : today,
			discounts: Number(doc.saleRecord?.discountINR ?? 0),
		}));
	}

	async expenses(range: InsightRange): Promise<InsightExpenseLine[]> {
		const rows = await JournalLineModel.aggregate<{ _id: string; paise: number }>([
			{ $match: { date: { $gte: range.from, $lte: range.to }, closing: { $ne: true } } },
			{
				$group: {
					_id: '$ledgerId',
					paise: { $sum: { $subtract: [{ $ifNull: ['$debitPaise', 0] }, { $ifNull: ['$creditPaise', 0] }] } },
				},
			},
		]).exec();
		const ledgers = await LedgerModel.find({ _id: { $in: rows.map((row) => row._id) }, nature: 'expense' })
			.lean<Array<{ _id: string; name: string; groupId: string; systemKey?: string | null }>>()
			.exec();
		const groups = await AccountGroupModel.find({
			_id: { $in: [...new Set(ledgers.map((ledger) => ledger.groupId))] },
		})
			.lean<Array<{ _id: string; name: string }>>()
			.exec();
		const groupName = new Map(groups.map((group) => [group._id, group.name]));
		const paise = new Map(rows.map((row) => [row._id, row.paise]));
		return ledgers.map((ledger) => ({
			groupId: ledger.groupId,
			groupName: groupName.get(ledger.groupId) ?? ledger.groupId,
			ledgerId: ledger._id,
			ledgerName: ledger.name,
			systemKey: ledger.systemKey ?? null,
			amount: (paise.get(ledger._id) as number) / 100,
		}));
	}

	async courierBilled(slice: InsightSlice): Promise<{ orders: number; amount: number }> {
		const inSlice = await AnalyticsDailyAggregateModel.aggregate<{ _id: string }>([
			{ $match: sliceMatch('sales', slice) },
			{ $group: { _id: '$dims.orderId' } },
		]).exec();
		const billed = new Map<string, number>();
		for (let at = 0; at < inSlice.length; at += ORDERS_AT_ONCE) {
			const some = inSlice.slice(at, at + ORDERS_AT_ONCE).map((order) => order._id);
			const charged = await BillParcelRowModel.aggregate<{
				_id: { orderId: string; expenseBillId: string; listId: string | null };
				paise: number;
			}>([
				{ $match: { orderId: { $in: some } } },
				{
					$group: {
						_id: { orderId: '$orderId', expenseBillId: '$expenseBillId', listId: '$listId' },
						paise: { $sum: '$amountPaise' },
					},
				},
			]).exec();
			const bills = [...new Set(charged.map((each) => each._id.expenseBillId))];
			// A parcel is billed in its order's month or a later one.
			const links = await BillParcelsModel.find(
				{ expenseBillId: { $in: bills }, mode: 'itemised', month: { $gte: slice.range.from.slice(0, 7) } },
				{ expenseBillId: 1, listId: 1 },
			)
				.lean<Array<{ expenseBillId: string; listId: string | null }>>()
				.exec();
			const posted = new Set<unknown>(
				await ExpenseBillModel.distinct('_id', { _id: { $in: bills }, status: 'posted' }).exec(),
			);
			// Of a bill's rows only those of the list that counts stand, and the parcels picked by hand.
			const listOf = new Map(
				links.flatMap((link) =>
					posted.has(link.expenseBillId) ? [[link.expenseBillId, link.listId] as const] : [],
				),
			);
			for (const { _id: by, paise } of charged) {
				const list = listOf.get(by.expenseBillId);
				if (list === undefined || (by.listId !== null && by.listId !== list)) continue;
				billed.set(by.orderId, (billed.get(by.orderId) ?? 0) + paise);
			}
		}
		const paise = [...billed.values()].reduce((total, amount) => total + amount, 0);
		return { orders: billed.size, amount: paise / 100 };
	}

	async stockFacts(roles: InsightSettings['attributeRoles']): Promise<InsightFact[]> {
		const layers = await InventoryCostLayerModel.find({ quantityRemaining: { $gt: 0 } })
			.limit(STOCK_FACT_LIMIT)
			.lean<CostLayerRow[]>()
			.exec();
		const [variants, categories, invoices, places] = await Promise.all([
			ProductVariantModel.find(
				{ _id: { $in: [...new Set(layers.map((layer) => layer.variantId))] } },
				GOODS_VARIANT_FIELDS,
			)
				.lean<GoodsVariantRow[]>()
				.exec(),
			this.categoryPaths(),
			PurchaseInvoiceModel.find(
				{ _id: { $in: layers.flatMap((layer) => (layer.purchaseInvoiceId ? [layer.purchaseInvoiceId] : [])) } },
				{ supplierId: 1 },
			)
				.lean<Array<{ _id: string; supplierId: string }>>()
				.exec(),
			LocationModel.find({}, LOCATION_NAME_FIELDS).lean<NamedLocation[]>().exec(),
		]);
		const variantById = new Map(variants.map((variant) => [variant._id, variant]));
		const products = await ProductModel.find(
			{ _id: { $in: [...new Set(variants.map((variant) => variant.productId))] } },
			GOODS_PRODUCT_FIELDS,
		)
			.lean<ProductRow[]>()
			.exec();
		const productById = new Map(products.map((product) => [product._id, product]));
		const supplierOfInvoice = new Map(invoices.map((invoice) => [invoice._id, invoice.supplierId]));
		const suppliers = await this.supplierNames([...new Set(supplierOfInvoice.values())]);
		const placeName = new Map(places.map((place) => [place._id, nameOfLocation(place)]));
		return layers.map((layer) => {
			const variant = variantById.get(layer.variantId);
			const productId = variant?.productId ?? null;
			const product = productId ? productById.get(productId) : undefined;
			const main = product?.categoryIds?.[0];
			const supplierId = layer.purchaseInvoiceId
				? (supplierOfInvoice.get(layer.purchaseInvoiceId) ?? null)
				: null;
			const locationId = layer.locationId ?? null;
			return {
				day: istDay(layer.receivedAt as Date),
				path: main ? (categories.get(main) ?? [main]) : [],
				dims: {
					product: productId,
					supplier: supplierId,
					location: locationId,
					...goodsDims(variant, product, roles),
				},
				attrs: {
					supplier: supplierId ? (suppliers.get(supplierId) ?? supplierId) : null,
					location: locationId ? (placeName.get(locationId) ?? locationId) : null,
				},
				values: {
					stockPieces: billedUnits(layer.quantityRemaining, product?.soldBy ?? 'piece'),
					stockValue: layer.quantityRemaining * layer.unitCostINR,
				},
			};
		});
	}

	async purchaseFacts(range: InsightRange, roles: InsightSettings['attributeRoles']): Promise<InsightFact[]> {
		const entries = await PurchaseInvoiceModel.find({
			status: 'posted',
			billDate: { $gte: range.from, $lte: range.to },
		})
			.limit(PURCHASE_FACT_LIMIT)
			.lean<
				Array<{
					supplierId: string;
					billDate: string;
					lines?: Array<{
						variantId?: string;
						quantity?: number;
						soldBy?: 'piece' | 'metre';
						unitCostINR?: number;
					}>;
				}>
			>()
			.exec();
		const variantIds = [
			...new Set(
				entries.flatMap((entry) =>
					(entry.lines ?? []).flatMap((line) => (line.variantId ? [line.variantId] : [])),
				),
			),
		];
		const variants = await ProductVariantModel.find({ _id: { $in: variantIds } }, GOODS_VARIANT_FIELDS)
			.lean<GoodsVariantRow[]>()
			.exec();
		const variantById = new Map(variants.map((variant) => [variant._id, variant]));
		const [products, categories, suppliers] = await Promise.all([
			ProductModel.find(
				{ _id: { $in: [...new Set(variants.map((variant) => variant.productId))] } },
				GOODS_PRODUCT_FIELDS,
			)
				.lean<ProductRow[]>()
				.exec(),
			this.categoryPaths(),
			this.supplierNames([...new Set(entries.map((entry) => entry.supplierId))]),
		]);
		const productById = new Map(products.map((product) => [product._id, product]));
		return entries.flatMap((entry) =>
			(entry.lines ?? []).map((line) => {
				const variant = line.variantId ? variantById.get(line.variantId) : undefined;
				const productId = variant?.productId ?? null;
				const product = productId ? productById.get(productId) : undefined;
				const main = product?.categoryIds?.[0];
				const supplierId = entry.supplierId;
				// A bill's cost is per piece, or per metre of fabric (its quantity in tenths), unlike a cost layer's.
				const bought = billedUnits(Number(line.quantity ?? 0), line.soldBy ?? product?.soldBy ?? 'piece');
				return {
					day: entry.billDate,
					path: main ? (categories.get(main) ?? [main]) : [],
					dims: { product: productId, supplier: supplierId, ...goodsDims(variant, product, roles) },
					attrs: { supplier: suppliers.get(supplierId) ?? supplierId },
					values: { purchasePieces: bought, purchaseSpend: bought * Number(line.unitCostINR ?? 0) },
				};
			}),
		);
	}

	async costFacts(range: InsightRange): Promise<InsightFact[]> {
		const rows = await JournalLineModel.aggregate<{ _id: { l: string; d: string }; paise: number }>([
			{ $match: { date: { $gte: range.from, $lte: range.to }, closing: { $ne: true } } },
			{
				$group: {
					_id: { l: '$ledgerId', d: '$date' },
					paise: { $sum: { $subtract: [{ $ifNull: ['$debitPaise', 0] }, { $ifNull: ['$creditPaise', 0] }] } },
				},
			},
		]).exec();
		const ledgers = await LedgerModel.find({
			_id: { $in: [...new Set(rows.map((row) => row._id.l))] },
			nature: 'expense',
		})
			.lean<Array<{ _id: string; name: string; groupId: string; systemKey?: string | null }>>()
			.exec();
		const groups = await AccountGroupModel.find({
			_id: { $in: [...new Set(ledgers.map((ledger) => ledger.groupId))] },
		})
			.lean<Array<{ _id: string; name: string }>>()
			.exec();
		const groupName = new Map(groups.map((group) => [group._id, group.name]));
		const ledgerById = new Map(ledgers.map((ledger) => [ledger._id, ledger]));
		return rows.flatMap((row) => {
			const ledger = ledgerById.get(row._id.l);
			if (!ledger) return [];
			return [
				{
					day: row._id.d,
					path: [],
					dims: { ledger: ledger._id, ledgerGroup: ledger.groupId },
					attrs: {
						ledger: ledger.name,
						ledgerGroup: groupName.get(ledger.groupId) ?? ledger.groupId,
						systemKey: ledger.systemKey ?? null,
					},
					values: { runningCost: row.paise / 100 },
				},
			];
		});
	}

	private async supplierNames(ids: readonly string[]): Promise<Map<string, string>> {
		const docs = await SupplierModel.find({ _id: { $in: [...ids] } })
			.lean<Array<Record<string, unknown> & { _id: string }>>()
			.exec();
		return new Map(docs.map((doc) => [doc._id, supplierName(doc)]));
	}

	/* ----- settings ----- */

	async settings(context?: TransactionContext): Promise<InsightSettings> {
		const doc = await InsightSettingModel.findById('settings')
			.session(within(context) ?? null)
			.lean<Record<string, unknown>>()
			.exec();
		return InsightSettings.parse({
			seasons: [],
			attributeRoles: { fabric: null, colour: null, occasion: null },
			kindLevel: 1,
			demandWeights: DEFAULT_INSIGHT_DEMAND_WEIGHTS,
			packingPerOrder: 0,
			tabAccess: [],
			revision: 0,
			updatedAt: null,
			updatedBy: null,
			...(doc ?? {}),
		});
	}

	async saveSettings(
		input: SaveInsightSettingsRequest,
		by: string,
		at: Date,
		context?: TransactionContext,
	): Promise<InsightSettings> {
		const current = await this.settings(context);
		if (current.revision !== input.revision) throw new InsightStaleRevisionError();
		const next = { ...input, revision: current.revision + 1, updatedAt: at.toISOString(), updatedBy: by };
		await InsightSettingModel.updateOne(
			{ _id: 'settings' },
			{ $set: next },
			{ upsert: true, session: within(context) },
		).exec();
		// Kinds and fabric, colour and occasion are written into every row: asked for here, done by the next refresh.
		const written = ({ kindLevel, attributeRoles }: Pick<InsightSettings, 'kindLevel' | 'attributeRoles'>) =>
			JSON.stringify([kindLevel, attributeRoles.fabric, attributeRoles.colour, attributeRoles.occasion]);
		if (written(next) !== written(current))
			await InsightSettingModel.updateOne(
				{ _id: 'refresh' },
				{ $set: { everyOrderFor: next.revision } },
				{ upsert: true, session: within(context) },
			).exec();
		return InsightSettings.parse(next);
	}

	/* ----- notes ----- */

	async notes(range: InsightRange): Promise<Array<Omit<InsightNote, 'mine'> & { createdById: string }>> {
		const docs = await InsightNoteModel.find({ day: { $gte: range.from, $lte: range.to } })
			.sort({ day: 1, createdAt: 1 })
			.limit(500)
			.lean<Array<Omit<InsightNote, 'mine' | 'id'> & { _id: string; createdById: string }>>()
			.exec();
		return docs.map(({ _id, ...note }) => ({ ...note, id: _id }));
	}

	async note(id: string): Promise<(Omit<InsightNote, 'mine'> & { createdById: string }) | null> {
		const doc = await InsightNoteModel.findById(id)
			.session(sessionFrom() ?? null)
			.lean<Omit<InsightNote, 'mine' | 'id'> & { _id: string; createdById: string }>()
			.exec();
		if (!doc) return null;
		const { _id, ...note } = doc;
		return { ...note, id: _id };
	}

	async addNote(note: Omit<InsightNote, 'mine'> & { createdById: string }): Promise<void> {
		const { id, ...rest } = note;
		await InsightNoteModel.create([{ _id: id, ...rest }], { session: sessionFrom() });
	}

	async deleteNote(id: string): Promise<boolean> {
		return (await InsightNoteModel.deleteOne({ _id: id }).exec()).deletedCount > 0;
	}

	/* ----- charts ----- */

	async charts(): Promise<Array<Omit<InsightSavedChart, 'mine'>>> {
		const docs = await InsightChartModel.find()
			.sort({ updatedAt: -1 })
			.limit(500)
			.lean<Array<Omit<InsightSavedChart, 'mine' | 'id'> & { _id: string }>>()
			.exec();
		return docs.map(({ _id, ...chart }) => ({ ...chart, id: _id }));
	}

	async chart(id: string): Promise<Omit<InsightSavedChart, 'mine'> | null> {
		const doc = await InsightChartModel.findById(id)
			.session(sessionFrom() ?? null)
			.lean<Omit<InsightSavedChart, 'mine' | 'id'> & { _id: string }>()
			.exec();
		if (!doc) return null;
		const { _id, ...chart } = doc;
		return { ...chart, id: _id };
	}

	async saveChart(
		id: string,
		input: SaveInsightChartRequest,
		owner: { id: string; name: string },
		at: Date,
	): Promise<Omit<InsightSavedChart, 'mine'>> {
		const existing = await this.chart(id);
		const revision = existing ? existing.revision + 1 : 0;
		if (existing && input.revision !== existing.revision) throw new InsightStaleRevisionError();
		const doc = {
			name: input.name,
			spec: input.spec,
			openTo: input.openTo,
			roleIds: input.roleIds,
			ownerId: existing?.ownerId ?? owner.id,
			ownerName: existing?.ownerName ?? owner.name,
			revision,
			createdAt: existing?.createdAt ?? at.toISOString(),
			updatedAt: at.toISOString(),
		};
		await InsightChartModel.updateOne({ _id: id }, { $set: doc }, { upsert: true, session: sessionFrom() }).exec();
		return { ...doc, id };
	}

	async deleteChart(id: string): Promise<boolean> {
		return (await InsightChartModel.deleteOne({ _id: id }).exec()).deletedCount > 0;
	}

	/* ----- boards ----- */

	async boards(): Promise<Array<Omit<InsightBoard, 'mine' | 'home'> & { homeFor: string[] }>> {
		const docs = await InsightBoardModel.find()
			.sort({ updatedAt: -1 })
			.limit(500)
			.lean<Array<Omit<InsightBoard, 'mine' | 'home' | 'id'> & { _id: string; homeFor?: string[] }>>()
			.exec();
		return docs.map(({ _id, homeFor, ...board }) => ({ ...board, homeFor: homeFor ?? [], id: _id }));
	}

	async board(id: string): Promise<(Omit<InsightBoard, 'mine' | 'home'> & { homeFor: string[] }) | null> {
		const doc = await InsightBoardModel.findById(id)
			.session(sessionFrom() ?? null)
			.lean<Omit<InsightBoard, 'mine' | 'home' | 'id'> & { _id: string; homeFor?: string[] }>()
			.exec();
		if (!doc) return null;
		const { _id, homeFor, ...board } = doc;
		return { ...board, homeFor: homeFor ?? [], id: _id };
	}

	/** One step: the board, and each other board that was home to somebody who takes this one. */
	saveBoard(...board: Parameters<InsightsRepository['saveBoard']>): ReturnType<InsightsRepository['saveBoard']> {
		return new MongoTransactionManager().withTransaction(() => this.writeBoard(...board));
	}

	private async writeBoard(
		id: string,
		input: Omit<SaveInsightBoardRequest, 'home'> & { homeFor: string[] },
		owner: { id: string; name: string },
		at: Date,
	): Promise<Omit<InsightBoard, 'mine' | 'home'> & { homeFor: string[] }> {
		const existing = await this.board(id);
		if (existing && input.revision !== existing.revision) throw new InsightStaleRevisionError();
		const doc = {
			name: input.name,
			cards: input.cards,
			dates: input.dates,
			openTo: input.openTo,
			roleIds: input.roleIds,
			homeFor: input.homeFor,
			ownerId: existing?.ownerId ?? owner.id,
			ownerName: existing?.ownerName ?? owner.name,
			revision: existing ? existing.revision + 1 : 0,
			createdAt: existing?.createdAt ?? at.toISOString(),
			updatedAt: at.toISOString(),
		};
		await InsightBoardModel.updateOne({ _id: id }, { $set: doc }, { upsert: true, session: sessionFrom() }).exec();
		// One home board per person: taking a board as home lets go of any other.
		for (const person of input.homeFor)
			await InsightBoardModel.updateMany(
				{ _id: { $ne: id }, homeFor: person },
				{ $pull: { homeFor: person } },
				{ session: sessionFrom() },
			).exec();
		return { ...doc, id };
	}

	async deleteBoard(id: string): Promise<boolean> {
		return (await InsightBoardModel.deleteOne({ _id: id }).exec()).deletedCount > 0;
	}
}
