import type {
	I18nString,
	InsightBoard,
	InsightBuilderDimension,
	InsightConditionGroup,
	InsightDimension,
	InsightFilters,
	InsightLabel,
	InsightNote,
	InsightRange,
	InsightSavedChart,
	InsightSettings,
	SaveInsightBoardRequest,
	SaveInsightChartRequest,
	SaveInsightSettingsRequest,
} from '@saha-textile/contracts';

import type { InsightCreditSums } from '../insights/credit-rows';
import type { InsightCustomerMapFacts } from '../insights/customer-map';
import type { InsightFact } from '../insights/facts';
import type { InsightSums } from '../insights/measures';
import type { InsightSalesDims } from '../insights/sales-rows';
import type { TransactionContext } from './transaction-manager.port';

/** A slice of the daily summaries: days plus the filter bar. */
export interface InsightSlice {
	range: InsightRange;
	filters: InsightFilters;
	/** The chart builder's "＋ Filter" conditions, on top of the filter bar. */
	conditions?: InsightConditionGroup | null;
}

/** One group of a breakdown. `key` is null when the slice is not grouped. */
export interface InsightGroup {
	key: string | null;
	split: string | null;
	sums: InsightSums;
}

export interface InsightRefreshState {
	/**
	 * Where the refresh by each order's last-saved time had reached. Nothing moves or reads it: the refresh works from
	 * the list of changed orders. Kept as stored.
	 */
	watermark: string | null;
	refreshedAt: string | null;
}

/**
 * `changed`: the orders on the list of changed orders, which every write of an order's money or goods adds to.
 * `recent`: every order placed or saved in the look-back days, the net under the list. `all`: every order.
 */
export type InsightRefreshMode = 'changed' | 'recent' | 'all';

/** A live, tracked saree with what restocking needs. */
export interface InsightStockItem {
	productId: string;
	variantId: string;
	title: I18nString;
	sku: string;
	/** Sold by the piece or by the metre: `inStock`, `freeToSell` and `onOrder` are pieces, or metres. */
	soldBy: 'piece' | 'metre';
	/** False for a draft, switched-off or discontinued saree: its stock is still the shop's, but it is not selling. */
	onSale: boolean;
	categoryPath: string[];
	/** On hand: what is on the shelf, held pieces and those kept for orders included. */
	inStock: number;
	/** On hand, less held, less kept for orders and transfers: what buyers can still have. */
	freeToSell: number;
	onOrder: number;
	/** Days from purchase order to goods received, over this variant's past orders. */
	leadDays: number | null;
	supplier: { id: string; name: string } | null;
	/** Rupees at cost of what is on the shelf (remaining cost layers). */
	valueAtCost: number;
	/** The last day a piece of it sold, from the summaries. */
	lastSoldDay: string | null;
	/** The day the oldest of what is on the shelf came in. */
	onShelfSince: string | null;
	terms: Record<string, string>;
}

export interface InsightOrderPath {
	statuses: string[];
	paid: boolean;
	cancelled: boolean;
	returned: boolean;
	undelivered: boolean;
}

export interface InsightDelivery {
	/** The order, and the days it was shipped and delivered (India), for the report builder. */
	orderId: string;
	shippedOn: string;
	deliveredOn: string;
	days: number;
	country: string | null;
	state: string | null;
	city: string | null;
	postalCode: string | null;
}

/** Quantities are pieces, or metres of fabric. */
export interface InsightSupplierFacts {
	supplierId: string;
	name: string;
	leadDays: number[];
	orderedPieces: number;
	receivedPieces: number;
	spent: number;
	returnedPieces: number;
	variantIds: string[];
}

export interface InsightExpenseLine {
	groupId: string;
	groupName: string;
	ledgerId: string;
	ledgerName: string;
	systemKey: string | null;
	amount: number;
}

export interface InsightEventFacts {
	id: string;
	name: I18nString;
	kind: string;
	from: string;
	to: string;
	discounts: number;
}

/** One summary row as the report builder reads it: its day, what it is described by and its sums. */
export interface InsightSummaryLine {
	date: string;
	dims: InsightSalesDims;
	metrics: Readonly<Record<string, number>>;
}

/**
 * Reads and writes for Business Insights. Every read is bounded by a range or a row limit, and every
 * figure comes from the daily summaries the refresh writes, never from a page-load scan of orders.
 */
export interface InsightsRepository {
	/** Rewrites the summaries of the orders on the list of changed orders, of the look-back days, or of everything. */
	refresh(input: {
		mode: InsightRefreshMode;
		settings: InsightSettings;
		now: Date;
	}): Promise<{ orders: number; rows: number }>;
	refreshState(): Promise<InsightRefreshState>;

	grouped(slice: InsightSlice, dim: InsightDimension | null, split: InsightDimension | null): Promise<InsightGroup[]>;
	returnsByDay(slice: InsightSlice): Promise<Array<{ day: string; amount: number; pieces: number }>>;
	returnsGrouped(
		slice: InsightSlice,
		dim: InsightDimension,
	): Promise<Array<{ key: string | null; amount: number; pieces: number }>>;
	/** Money given back on credit notes in the slice, by what it went back for (returned goods, a price cut, a parcel not delivered). */
	creditsByPart(slice: InsightSlice): Promise<InsightCreditSums[]>;
	/** Returns grouped (and split) by any dimension a return holds, for the chart builder. */
	returnsCube(
		slice: InsightSlice,
		dim: InsightBuilderDimension,
		split: InsightBuilderDimension | null,
	): Promise<Array<{ key: string | null; split: string | null; amount: number; pieces: number }>>;
	/**
	 * Stock on the shelf by what was bought: one fact per cost layer with something left (pieces, or metres of fabric;
	 * value at cost).
	 * `roles` names the attributes that are fabric, colour and occasion, so a fact carries those terms.
	 */
	stockFacts(roles: InsightSettings['attributeRoles']): Promise<InsightFact[]>;
	/** Purchase lines on posted entries billed in the range (spend at cost, pieces or metres), with the same terms. */
	purchaseFacts(range: InsightRange, roles: InsightSettings['attributeRoles']): Promise<InsightFact[]>;
	/** Each expense ledger's net debit per month in the range. */
	costFacts(range: InsightRange): Promise<InsightFact[]>;
	orderKinds(slice: InsightSlice): Promise<Array<{ orderId: string; kinds: string[]; sales: number }>>;
	customerOrders(
		slice: InsightSlice,
	): Promise<Array<{ customerId: string; orders: Array<{ day: string; sales: number }> }>>;
	/**
	 * The customer map: each customer in the slice with their orders (from the summaries, so placed by the
	 * delivery address), each order's language and GSTIN, and how their account signs in. At most `limit`.
	 */
	customerMapFacts(slice: InsightSlice, limit: number): Promise<InsightCustomerMapFacts[]>;
	/** What each variant sold per day: `measured` is pieces, or metres of fabric, the unit `stock()` counts in. */
	variantDaily(
		range: InsightRange,
	): Promise<Array<{ variantId: string; productId: string; day: string; measured: number; sales: number }>>;

	/** The summary rows of one grain in a range, oldest first, at most `limit`, for the report builder. */
	summaryLines(grain: 'sales' | 'returns', range: InsightRange, limit: number): Promise<InsightSummaryLine[]>;
	/** Order numbers, and customers' names where the customer has one, for the report builder. */
	reportNames(
		orderIds: readonly string[],
		customerIds: readonly string[],
	): Promise<{ orders: Record<string, string>; customers: Record<string, string> }>;

	labels(dim: InsightBuilderDimension, keys: readonly string[]): Promise<Record<string, InsightLabel>>;
	/** Each colour term's colours (`#rrggbb`), its first one first, for the terms that have any. */
	swatches(keys: readonly string[]): Promise<Record<string, string[]>>;
	kinds(level: number): Promise<Array<{ id: string; label: I18nString }>>;
	attributes(): Promise<Array<{ code: string; name: I18nString }>>;

	stock(): Promise<InsightStockItem[]>;
	/**
	 * Closing balance per day for each variant, from the stock ledger, in pieces or metres of fabric. Null for the days
	 * before its first stock movement: it was not sold out then, it was not there yet.
	 */
	balances(variantIds: readonly string[], range: InsightRange): Promise<Map<string, Array<number | null>>>;
	/** Each variant's stock at the start of a day, from the stock ledger, in pieces or metres of fabric. */
	openingStock(day: string): Promise<Map<string, number>>;
	/** Pieces, or metres of fabric, received into stock per variant within a range (purchases and opening stock). */
	received(range: InsightRange): Promise<Map<string, number>>;
	/** Days on which a variant's purchase orders went out and their goods came in. */
	reorderHistory(variantId: string, range: InsightRange): Promise<{ orders: string[]; arrivals: string[] }>;
	suppliers(range: InsightRange): Promise<InsightSupplierFacts[]>;

	orderPaths(range: InsightRange): Promise<InsightOrderPath[]>;
	deliveries(range: InsightRange): Promise<InsightDelivery[]>;
	/** Returns whose goods came back in the slice, by reason. */
	returnReasons(slice: InsightSlice): Promise<Array<{ reason: string; count: number }>>;
	/** Orders of the slice whose parcel came back undelivered or was lost, by State. */
	undeliveredByState(slice: InsightSlice): Promise<Map<string, number>>;

	hearts(range: InsightRange): Promise<Map<string, number>>;
	alerts(range: InsightRange): Promise<Map<string, number>>;
	searchClicks(range: InsightRange): Promise<Map<string, number>>;
	searchMisses(
		range: InsightRange,
		limit: number,
	): Promise<{ daily: boolean; rows: Array<{ query: string; count: number }> }>;

	events(): Promise<InsightEventFacts[]>;
	expenses(range: InsightRange): Promise<InsightExpenseLine[]>;
	/**
	 * What couriers' posted bills charge, before GST, for the parcels of the slice's orders, and how many of those orders
	 * the bills name. A bill kept as one sum names none.
	 */
	courierBilled(slice: InsightSlice): Promise<{ orders: number; amount: number }>;

	settings(context?: TransactionContext): Promise<InsightSettings>;
	/** Refuses with `stale_revision` when someone saved first. */
	saveSettings(
		input: SaveInsightSettingsRequest,
		by: string,
		at: Date,
		context?: TransactionContext,
	): Promise<InsightSettings>;

	notes(range: InsightRange): Promise<Array<Omit<InsightNote, 'mine'> & { createdById: string }>>;
	addNote(note: Omit<InsightNote, 'mine'> & { createdById: string }): Promise<void>;
	note(id: string): Promise<(Omit<InsightNote, 'mine'> & { createdById: string }) | null>;
	deleteNote(id: string): Promise<boolean>;

	charts(): Promise<Array<Omit<InsightSavedChart, 'mine'>>>;
	chart(id: string): Promise<Omit<InsightSavedChart, 'mine'> | null>;
	saveChart(
		id: string,
		input: SaveInsightChartRequest,
		owner: { id: string; name: string },
		at: Date,
	): Promise<Omit<InsightSavedChart, 'mine'>>;
	deleteChart(id: string): Promise<boolean>;

	boards(): Promise<Array<Omit<InsightBoard, 'mine' | 'home'> & { homeFor: string[] }>>;
	board(id: string): Promise<(Omit<InsightBoard, 'mine' | 'home'> & { homeFor: string[] }) | null>;
	saveBoard(
		id: string,
		input: Omit<SaveInsightBoardRequest, 'home'> & { homeFor: string[] },
		owner: { id: string; name: string },
		at: Date,
	): Promise<Omit<InsightBoard, 'mine' | 'home'> & { homeFor: string[] }>;
	deleteBoard(id: string): Promise<boolean>;
}

/** Thrown by a save whose revision is older than the stored one. */
export class InsightStaleRevisionError extends Error {
	constructor() {
		super('stale_revision');
	}
}
