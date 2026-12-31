import type { Order, OrderStatus } from '@saha-textile/contracts';

import type { PageQuery, Paginated } from './pagination';
import type { TransactionContext } from './transaction-manager.port';

/** One product from a paid order, with the moment it was paid for. */
export interface PurchasedProduct {
	productId: string;
	purchasedAt: string;
}

/** The product lines of one paid order, for the weekly analytics. */
export interface PurchasedOrder {
	placedAt: string;
	/** `quantity` in pieces, as Insights counts them: a cut of fabric is one. A line left out whole is not listed. */
	lines: Array<{ productId: string; quantity: number }>;
}

/** One SKU line of a paid order, for a sale's record of what it sold. */
export interface PaidOrderLine {
	orderId: string;
	productId: string;
	sku: string;
	/** Pieces, or tenths of a metre for cloth sold by the metre. */
	quantity: number;
	/** What the whole line cost: a price per metre is never multiplied by the tenths it is sold in. */
	lineTotalINR: number;
}

/** One line of a paid order that names a sale event as what set its price, for that sale's record. */
export interface PaidSaleLine {
	orderId: string;
	lineId: string;
	productId: string;
	title: string;
	sku: string;
	soldBy: 'piece' | 'metre';
	/** Ordered: pieces, or tenths of a metre for cloth sold by the metre. */
	quantity: number;
	/** What of it was sold, and for how much: pieces a stock-out note left out are neither sent nor charged for. */
	sold: { quantity: number; totalINR: number };
	/** For one piece or metre: before the sale, and in it. */
	regularUnitINR: number;
	saleUnitINR: number;
	/** The set this is a piece of, when the sale lowered the set itself; else null. */
	set: { lineId: string; productId: string; title: string; sku: string; quantity: number } | null;
}

/** Which of a person's orders to list: a part of the number, the id or the status, and when they were placed. */
export interface CustomerOrderListQuery extends PageQuery {
	search?: string;
	/** Placed from this moment, and before that one: a day's end is the first moment after it (ISO). */
	from?: string;
	to?: string;
}

export interface OrderRepository {
	findById(id: string): Promise<Order | null>;
	findByOrderNumber(orderNumber: string): Promise<Order | null>;
	/** Newest first; `total` counts every order the query finds, not the page. */
	listByUser(userId: string, query: CustomerOrderListQuery): Promise<Paginated<Order>>;
	/** Newest first, each product once, from at most `limit` paid orders placed since `since`. */
	listRecentlyPurchased(since: string, limit: number): Promise<PurchasedProduct[]>;
	/**
	 * Every paid order there has been, each once and one after the other, so a reader never holds them all. Cancelled,
	 * refunded and unpaid orders are not sales.
	 */
	eachPurchased(): AsyncIterable<PurchasedOrder>;
	/** The lines of paid orders placed in [from, to), for the products given. */
	listPaidLinesBetween(from: string, to: string, productIds: readonly string[]): Promise<PaidOrderLine[]>;
	/** The lines of paid orders that name this sale event as what set their price, whenever the order was placed. */
	listPaidLinesInSale(saleEventId: string): Promise<PaidSaleLine[]>;
	/** How many paid orders were placed in [from, to), and their total in INR (Page Builder SG-23). */
	paidTotalsBetween(from: string, to: string): Promise<{ orders: number; totalINR: number }>;
	/** True when any order, in any status, has a line for this product (Sold by is then fixed, P11). */
	hasLinesFor(productId: string): Promise<boolean>;
	save(order: Order, context?: TransactionContext): Promise<Order>;
	updateStatus(id: string, status: OrderStatus, note?: string): Promise<Order>;
}
