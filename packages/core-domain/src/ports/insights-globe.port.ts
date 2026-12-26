import type { InsightGlobeLevel, InsightGlobeOrder, InsightGlobePath } from '@saha-textile/contracts';

import type { PostalPlace } from '../insights/places';
import type { InsightSlice } from './insights.repository';

/** A place with orders at one level of the order globe. */
export interface InsightGlobePlaceRow {
	key: string;
	orders: number;
	/** A city's or a postal code's position, [longitude, latitude]. */
	at: [number, number] | null;
	/** A city none of whose orders has a postal position. */
	leaf: boolean;
}

export interface InsightGlobeOrderRow {
	id: string;
	orderNumber: string;
	createdAt: string;
	/** The day of an order keyed later (`Order.orderedOn`). */
	orderedOn?: string;
	buyerName: string;
	totalINR: number;
	status: InsightGlobeOrder['status'];
}

/** The order globe's reads of the daily summaries (Insights › the order globe). */
export interface InsightsGlobeReader {
	/** The places of `level` inside the place `path` names, each with its count of orders, most first. */
	globePlaces(slice: InsightSlice, level: InsightGlobeLevel, path: InsightGlobePath): Promise<InsightGlobePlaceRow[]>;
	/** The newest `limit` orders of the place, how many it has in all, and the countries they ship to. */
	globeOrders(
		slice: InsightSlice,
		path: InsightGlobePath,
		limit: number,
	): Promise<{ total: number; orders: InsightGlobeOrderRow[]; countries: string[] }>;
}

/** The postal-places reference: postal codes and cities with their State on the map and their position. */
export interface PostalPlaceRepository {
	/** Replaces every place of one country; returns how many were stored. */
	replaceCountry(country: string, places: readonly PostalPlace[]): Promise<number>;
	/** Each postal code's area name (a post office's place), where the reference has one. */
	areas(country: string, postalCodes: readonly string[]): Promise<Record<string, string>>;
	/** How many places the reference holds. */
	count(): Promise<number>;
}
