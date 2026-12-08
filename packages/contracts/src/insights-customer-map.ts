import { z } from 'zod';

import { InsightFrame, InsightLabel } from './insights';

/**
 * The customer map on the Customers tab of Insights (Admin › Insights): who buys from where, State by
 * State, without age or gender (the shop records neither).
 *
 * A customer is placed where their orders were delivered, never by the billing or invoice address: a
 * buyer abroad with an Indian address for GST counts abroad.
 */

/** The most cities a place lists, most customers first. */
export const INSIGHT_CUSTOMER_MAP_CITIES = 4;

/**
 * How a customer signs in to the shop, one way each: Google when they linked it, else Facebook, else a
 * password they set, else a code sent by email. `none`: no shop account (an order staff placed for a
 * business, or a buyer whose account is gone).
 */
export const INSIGHT_SIGN_IN_METHODS = ['google', 'facebook', 'password', 'email_code', 'none'] as const;
export const InsightSignInMethod = z.enum(INSIGHT_SIGN_IN_METHODS);
export type InsightSignInMethod = z.infer<typeof InsightSignInMethod>;

const Count = z.number().int().nonnegative();

/** One tile: a State in India, or every customer abroad. Counts are customers unless named otherwise. */
export const InsightCustomerMapPlace = z.object({
	/** The State's short code (`WB`), or `abroad`. */
	key: z.string().min(1),
	label: InsightLabel,
	customers: Count,
	/** Their orders and sales in the dates picked, for the average bill. */
	orders: Count,
	sales: z.number(),
	/** Ordered more than once, counting every order up to the end of the dates picked. */
	returning: Count,
	/** A GSTIN on one of their orders in the dates picked. */
	business: Count,
	/** By the language the shop was used in, most customers first. */
	languages: z.array(z.object({ code: z.string().min(1), customers: Count })),
	/** By how they sign in, in the order of `INSIGHT_SIGN_IN_METHODS`; ways nobody uses are left out. */
	signIns: z.array(z.object({ method: InsightSignInMethod, customers: Count })),
	cities: z.array(z.object({ name: z.string().min(1), customers: Count })).max(INSIGHT_CUSTOMER_MAP_CITIES),
});
export type InsightCustomerMapPlace = z.infer<typeof InsightCustomerMapPlace>;

export const InsightCustomerMapResponse = InsightFrame.extend({
	/** States with at least one customer, most customers first. */
	states: z.array(InsightCustomerMapPlace),
	/** Every customer abroad as one tile; null when there is none. */
	abroad: InsightCustomerMapPlace.nullable(),
	/** The countries behind the Abroad tile, most customers first. */
	countries: z.array(z.object({ country: z.string().min(1), customers: Count })),
});
export type InsightCustomerMapResponse = z.infer<typeof InsightCustomerMapResponse>;
