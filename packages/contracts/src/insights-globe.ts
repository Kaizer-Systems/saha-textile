import { z } from 'zod';

import { Id, IsoDateTime } from './common';
import { InsightFrame, InsightQuery } from './insights';
import { StoredOrderStatus } from './order';

/**
 * The order globe on the Insights dashboard (owner-approved 2 Dec 2026): orders counted where they ship to
 * (the delivery address; a counter sale at its store), level by level from the continents down to postal
 * codes, for the dates and the filter bar picked.
 */

/** What a level lists: continents, a continent's countries, a country's States, a State's cities, a city's postal codes. */
export const INSIGHT_GLOBE_LEVELS = ['continent', 'country', 'state', 'city', 'postal'] as const;
export const InsightGlobeLevel = z.enum(INSIGHT_GLOBE_LEVELS);
export type InsightGlobeLevel = z.infer<typeof InsightGlobeLevel>;

/** The most orders a place's list returns (the panel shows 40, the table under the globe 100). */
export const INSIGHT_GLOBE_MAX_ORDERS = 100;

/** A place, as the keys of every level above it and its own: `country` is ISO alpha-2, `state` the map's State code. */
export const InsightGlobePath = z.object({
	continent: z.string().trim().min(1).max(40).optional(),
	country: z
		.string()
		.trim()
		.regex(/^[A-Za-z]{2}$/)
		.transform((value) => value.toUpperCase())
		.optional(),
	state: z.string().trim().min(1).max(80).optional(),
	city: z.string().trim().min(1).max(120).optional(),
	postal: z.string().trim().min(1).max(16).optional(),
});
export type InsightGlobePath = z.infer<typeof InsightGlobePath>;

/**
 * The path as query fields, `at` first: the filter bar already uses `country`, `state` and `city` for its own
 * filters, which apply at every level too.
 */
export const INSIGHT_GLOBE_PATH_PARAMS = {
	continent: 'atContinent',
	country: 'atCountry',
	state: 'atState',
	city: 'atCity',
	postal: 'atPostal',
} as const satisfies Record<keyof InsightGlobePath, string>;

const PathParams = {
	atContinent: InsightGlobePath.shape.continent,
	atCountry: InsightGlobePath.shape.country,
	atState: InsightGlobePath.shape.state,
	atCity: InsightGlobePath.shape.city,
	atPostal: InsightGlobePath.shape.postal,
};

/** `GET admin/insights/globe/places`: the places of one level inside the place the path names. */
export const InsightGlobeQuery = InsightQuery.safeExtend({ level: InsightGlobeLevel, ...PathParams });
export type InsightGlobeQuery = z.infer<typeof InsightGlobeQuery>;

/** `GET admin/insights/globe/orders`: the orders of the place the path names, newest first. */
export const InsightGlobeOrdersQuery = InsightQuery.safeExtend({
	...PathParams,
	limit: z.coerce.number().int().min(1).max(INSIGHT_GLOBE_MAX_ORDERS).default(40),
});
export type InsightGlobeOrdersQuery = z.infer<typeof InsightGlobeOrdersQuery>;

/** A place with orders. Positions only for cities and postal codes; the map gives the others'. */
export const InsightGlobePlace = z.object({
	/** The place's key at its level: a continent's name, ISO alpha-2, a map State code, a city's name, a postal code. */
	key: z.string(),
	orders: z.number().int().nonnegative(),
	lat: z.number().nullable(),
	lon: z.number().nullable(),
	/** A postal code's area (its post office's place). */
	area: z.string().nullable(),
	/** A city whose orders have no postal position: opening it shows its orders. */
	leaf: z.boolean(),
});
export type InsightGlobePlace = z.infer<typeof InsightGlobePlace>;

export const InsightGlobePlacesResponse = InsightFrame.extend({
	level: InsightGlobeLevel,
	/** Most orders first. */
	places: z.array(InsightGlobePlace),
});
export type InsightGlobePlacesResponse = z.infer<typeof InsightGlobePlacesResponse>;

export const InsightGlobeOrder = z.object({
	id: Id,
	orderNumber: z.string(),
	createdAt: IsoDateTime,
	/** The day of an order keyed later (`Order.orderedOn`): shown without a time. */
	orderedOn: z.string().optional(),
	buyerName: z.string(),
	totalINR: z.number(),
	status: StoredOrderStatus,
});
export type InsightGlobeOrder = z.infer<typeof InsightGlobeOrder>;

export const InsightGlobeOrdersResponse = InsightFrame.extend({
	/** Every order of the place in the dates; `orders` holds the newest `limit` of them. */
	total: z.number().int().nonnegative(),
	orders: z.array(InsightGlobeOrder),
	/** The countries those orders ship to (Open all in Orders filters by them). */
	countries: z.array(z.string()),
});
export type InsightGlobeOrdersResponse = z.infer<typeof InsightGlobeOrdersResponse>;
