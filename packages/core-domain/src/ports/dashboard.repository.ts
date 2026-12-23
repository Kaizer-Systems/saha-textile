import type { DashboardRange, I18nString, Order, Review } from '@saha-textile/contracts';

/** Revenue and order count for one range. */
export interface DashboardSalesTotals {
	revenueINR: number;
	orders: number;
}

/** One `YYYY-MM` month in India with its revenue and order count. Months with no sales are absent. */
export interface DashboardMonthRevenue {
	month: string;
	revenueINR: number;
	orders: number;
}

/** One `YYYY-MM` month in India with what issued credit notes gave back. Months with none are absent. */
export interface DashboardMonthReturns {
	month: string;
	returnsINR: number;
}

/** Sales from one location (the one the orders ship from; null: orders with none). */
export interface DashboardLocationSales {
	locationId: string | null;
	revenueINR: number;
	orders: number;
}

/** A product's sales within a range, from the order-line snapshots. */
export interface DashboardProductSales {
	productId: string;
	title: I18nString;
	lastSoldAt: string;
	/** Amount ÷ pieces, rounded to the rupee. */
	averagePriceINR: number;
	/** Orders it sold in, each once however many of its lines it had. */
	orders: number;
	quantitySold: number;
	revenueINR: number;
}

/** A live variant with what its report row needs from the product. */
export interface DashboardVariantStock {
	variantId: string;
	productId: string;
	sku: string;
	title: I18nString;
	galleryAssetId: string | null;
	quantity: number;
	variantThreshold: number | null;
	productThreshold: number | null;
}

/**
 * Read-only figures for the admin home page.
 *
 * Every method is bounded: sales reads take a range and listings take a limit, so nothing here
 * can walk a whole collection on a page load. The range comes from `resolveDashboardPeriod`.
 */
export interface DashboardRepository {
	/** Purchased orders only. Pending, cancelled and refunded orders are not sales. */
	salesTotals(range: DashboardRange): Promise<DashboardSalesTotals>;
	revenueByMonth(range: DashboardRange): Promise<DashboardMonthRevenue[]>;
	/** Issued credit notes (returns, undelivered and lost parcels, price adjustments) by their own date's month. */
	returnsByMonth(range: DashboardRange): Promise<DashboardMonthReturns[]>;
	/** Purchased orders by the location they ship from. */
	salesByLocation(range: DashboardRange): Promise<DashboardLocationSales[]>;
	/** Newest first, in any status. */
	/**
	 * The newest orders, at some locations: absent or null is every location; an EMPTY list is none (audit IB-1). An
	 * order with no location yet is shown to anyone who has at least one.
	 */
	recentOrders(limit: number, locationIds?: readonly string[] | null): Promise<Order[]>;
	topProducts(range: DashboardRange, limit: number): Promise<DashboardProductSales[]>;
	/** Every customer except deleted accounts. */
	customerCount(): Promise<number>;
	/** Live, tracked variants of live products, lowest stock first. */
	lowestStock(input: { limit: number; categoryId?: string }): Promise<DashboardVariantStock[]>;
	/** Newest first, in any moderation state. */
	latestReviews(limit: number): Promise<Review[]>;
}
