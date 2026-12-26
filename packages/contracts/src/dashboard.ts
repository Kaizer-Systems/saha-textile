import { z } from 'zod';

import { I18nString, Id, IsoDateTime, PriceINR } from './common';
import { StoredOrderStatus } from './order';
import { ReviewStatus } from './content';

/**
 * Admin home page widgets (`DEC-ADMIN-HOME-WIDGETS`).
 *
 * TEMPORARY SHAPES. Every response below exists to get the home page onto real data during
 * the API build. They will change once the order, stock and report screens settle what these
 * figures should carry, so nothing outside the home page should depend on them.
 *
 * What the owner closed on 2026-11-07, and which stays true when the shapes change:
 *
 *   - Revenue is the amount paid: `totalINR` of purchased orders, with shipping and after
 *     discounts. The owner may revisit this later.
 *   - The Revenue and Orders tiles default to the last 12 months and each carries its own
 *     period choice.
 *   - Each widget has its own permission, enforced by the API.
 */

/** A custom period may span at most this many months, so no request can read everything. */
export const DASHBOARD_CUSTOM_RANGE_MAX_MONTHS = 24;

/** How many rows the home page lists. The API returns no more than this. */
export const DASHBOARD_LIST_LIMITS = { recentOrders: 5, topProducts: 4, stock: 8, reviews: 4 } as const;

/**
 * The periods the home page offers.
 *
 * The tiles use `last_12_months` to `custom`. `today`, `last_week` and `this_year` are the
 * Top Selling Products filter, which was already on the page.
 */
export const DashboardPeriod = z.enum([
	'last_12_months',
	'last_30_days',
	'last_month',
	'last_quarter',
	'current_quarter',
	'custom',
	'today',
	'last_week',
	'this_year',
]);
export type DashboardPeriod = z.infer<typeof DashboardPeriod>;

/** A calendar day, read as a day in India. */
const CalendarDay = z.iso.date();

function monthsBetween(from: string, to: string): number {
	const [fromYear = 0, fromMonth = 0, fromDay = 0] = from.split('-').map(Number);
	const [toYear = 0, toMonth = 0, toDay = 0] = to.split('-').map(Number);
	const months = (toYear - fromYear) * 12 + (toMonth - fromMonth);
	return toDay > fromDay ? months + 1 : months;
}

/** A custom period needs both days, in order, and no more than the most months a period may span. */
function checkCustomRange(query: { period: string; from?: string; to?: string }, ctx: z.RefinementCtx): void {
	if (query.period !== 'custom') return;
	if (!query.from || !query.to) {
		ctx.addIssue({ code: 'custom', message: 'a custom period needs a start and an end', path: ['from'] });
		return;
	}
	if (query.from > query.to) {
		ctx.addIssue({ code: 'custom', message: 'the start must not be after the end', path: ['from'] });
		return;
	}
	if (monthsBetween(query.from, query.to) > DASHBOARD_CUSTOM_RANGE_MAX_MONTHS) {
		ctx.addIssue({
			code: 'custom',
			message: `a custom period can cover at most ${DASHBOARD_CUSTOM_RANGE_MAX_MONTHS} months`,
			path: ['to'],
		});
	}
}

/** `?period=` plus, for `custom` only, `from` and `to` as calendar days. */
export const DashboardPeriodQuery = z
	.object({
		period: DashboardPeriod.default('last_12_months'),
		from: CalendarDay.optional(),
		to: CalendarDay.optional(),
	})
	.superRefine(checkCustomRange);
export type DashboardPeriodQuery = z.infer<typeof DashboardPeriodQuery>;

/**
 * The Monthly Revenue chart's own period (brief "Dropdowns, alerts and screen polish", da-period, 19 Dec 2026). The
 * financial years follow the company's year (Settings › Company), which the API reads; none is assumed here.
 */
export const DashboardMonthlyPeriod = z.enum(['last_12_months', 'this_fy', 'last_fy', 'custom']);
export type DashboardMonthlyPeriod = z.infer<typeof DashboardMonthlyPeriod>;

/** `?period=` for the chart plus, for `custom` only, `from` and `to` as calendar days. */
export const DashboardMonthlyQuery = z
	.object({
		period: DashboardMonthlyPeriod.default('last_12_months'),
		from: CalendarDay.optional(),
		to: CalendarDay.optional(),
	})
	.superRefine(checkCustomRange);
export type DashboardMonthlyQuery = z.infer<typeof DashboardMonthlyQuery>;

/** `?categoryId=` on the stock report. */
export const DashboardStockQuery = z.object({ categoryId: Id.optional() });
export type DashboardStockQuery = z.infer<typeof DashboardStockQuery>;

/** TEMPORARY SHAPE. The range actually read: `from` inclusive, `to` exclusive. */
export const DashboardRange = z.object({ from: IsoDateTime, to: IsoDateTime });
export type DashboardRange = z.infer<typeof DashboardRange>;

/** TEMPORARY SHAPE. `GET /admin/dashboard/revenue`. */
export const DashboardRevenueResponse = DashboardRange.extend({ revenueINR: PriceINR });
export type DashboardRevenueResponse = z.infer<typeof DashboardRevenueResponse>;

/** TEMPORARY SHAPE. `GET /admin/dashboard/orders`. */
export const DashboardOrdersResponse = DashboardRange.extend({ orders: z.number().int().nonnegative() });
export type DashboardOrdersResponse = z.infer<typeof DashboardOrdersResponse>;

/**
 * TEMPORARY SHAPE. `GET /admin/dashboard/revenue/monthly`: each month of the chosen period, oldest first, gaps as 0
 * (da-line, 19 Dec 2026): revenue, the number of orders, what went back on credit notes (returns and refunds) and the
 * same month a year earlier, which fills in as the shop's history grows.
 */
export const DashboardMonthlyRevenueResponse = z.object({
	months: z.array(
		z.object({
			month: z.string().regex(/^\d{4}-\d{2}$/),
			revenueINR: PriceINR,
			orders: z.number().int().nonnegative(),
			returnsINR: PriceINR,
			lastYearRevenueINR: PriceINR,
		}),
	),
});
export type DashboardMonthlyRevenueResponse = z.infer<typeof DashboardMonthlyRevenueResponse>;

/**
 * TEMPORARY SHAPE. `GET /admin/dashboard/sales-by-store` (da-right, 19 Dec 2026): the last 12 months' orders by the
 * location they ship from (an order with none belongs to the default stock location), every active store and
 * warehouse listed, the best first. `locationId: null` holds orders no location can take (no warehouse yet).
 */
export const DashboardSalesByStoreResponse = DashboardRange.extend({
	stores: z.array(
		z.object({
			locationId: Id.nullable(),
			name: z.string().nullable(),
			revenueINR: PriceINR,
			orders: z.number().int().nonnegative(),
		}),
	),
});
export type DashboardSalesByStoreResponse = z.infer<typeof DashboardSalesByStoreResponse>;

/** TEMPORARY SHAPE. `GET /admin/dashboard/orders/recent`. */
export const DashboardRecentOrdersResponse = z.object({
	items: z.array(
		z.object({
			id: Id,
			orderNumber: z.string().min(1),
			placedAt: IsoDateTime.nullable(),
			customerName: z.string().nullable(),
			totalINR: PriceINR,
			status: StoredOrderStatus,
		}),
	),
});
export type DashboardRecentOrdersResponse = z.infer<typeof DashboardRecentOrdersResponse>;

/** TEMPORARY SHAPE. `GET /admin/dashboard/customers`: everyone but deleted accounts. */
export const DashboardCustomersResponse = z.object({ customers: z.number().int().nonnegative() });
export type DashboardCustomersResponse = z.infer<typeof DashboardCustomersResponse>;

/** TEMPORARY SHAPE. `GET /admin/dashboard/top-products`. */
export const DashboardTopProductsResponse = z.object({
	items: z.array(
		z.object({
			productId: Id,
			title: I18nString,
			thumbnailUrl: z.string().nullable(),
			lastSoldAt: IsoDateTime,
			soldBy: z.enum(['piece', 'metre']),
			/** Amount ÷ pieces, or ÷ metres of fabric (da-top, 19 Dec 2026), not the price of the last sale. */
			averagePriceINR: PriceINR,
			/** Orders it sold in, each order once however many lines it had. */
			orders: z.number().int().nonnegative(),
			/** Pieces, as Insights counts them: a cut of fabric is one, and a set's own line (its pieces sell) is none. */
			quantitySold: z.number().int().nonnegative(),
			/** Metres of fabric in those cuts; null for a product sold by the piece. */
			metresSold: z.number().nonnegative().nullable(),
			/** What the lines came to after their coupons. */
			revenueINR: PriceINR,
			/** In stock units: pieces, or tenths of a metre of fabric. */
			stock: z.number().int(),
		}),
	),
});
export type DashboardTopProductsResponse = z.infer<typeof DashboardTopProductsResponse>;

export const DashboardStockState = z.enum(['out_of_stock', 'low_stock', 'in_stock']);
export type DashboardStockState = z.infer<typeof DashboardStockState>;

/** TEMPORARY SHAPE. `GET /admin/dashboard/stock`: live variants, lowest stock first. */
export const DashboardStockResponse = z.object({
	items: z.array(
		z.object({
			variantId: Id,
			productId: Id,
			sku: z.string().min(1),
			title: I18nString,
			thumbnailUrl: z.string().nullable(),
			soldBy: z.enum(['piece', 'metre']),
			/** In stock units: pieces, or tenths of a metre of fabric. */
			quantity: z.number().int(),
			state: DashboardStockState,
		}),
	),
});
export type DashboardStockResponse = z.infer<typeof DashboardStockResponse>;

/** TEMPORARY SHAPE. `GET /admin/dashboard/reviews`: newest first, in any moderation state. */
export const DashboardReviewsResponse = z.object({
	items: z.array(
		z.object({
			id: Id,
			productTitle: I18nString.nullable(),
			thumbnailUrl: z.string().nullable(),
			customerName: z.string().nullable(),
			rating: z.number().int().min(1).max(5),
			status: ReviewStatus,
			createdAt: IsoDateTime.nullable(),
		}),
	),
});
export type DashboardReviewsResponse = z.infer<typeof DashboardReviewsResponse>;
