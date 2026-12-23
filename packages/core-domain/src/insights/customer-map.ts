import type { InsightSignInMethod } from '@saha-textile/contracts';

/**
 * The customer map on the Customers tab of Insights: each customer placed on one tile (a State, or
 * Abroad) and counted in its splits. Pure: the same orders always give the same map.
 *
 * Rules, in plain words:
 * - **Place**: where most of the customer's orders in the dates picked were DELIVERED (the delivery
 *   address: a State in India, a country abroad), never the billing or GST invoice address, so a buyer
 *   abroad with an Indian billing address counts abroad. A tie goes to the place of their latest order.
 *   Orders to India without a known State don't count; a customer with no known place is left off.
 * - **Came back**: more than one paid order up to the end of the dates picked: two or more orders in
 *   the dates, or an order in the dates that was not their first.
 * - **Business**: a GSTIN on any of their orders in the dates.
 * - **Language**: the language most of their shop orders were placed in (a tie: their latest), else
 *   the language kept on their account, else English.
 * - **Sign-in**: one way each, see `customerSignIn`.
 * - **City**: the city most of their orders to that place went to, spelled as on the latest of them;
 *   cities that differ only in capitals or spaces are one.
 * - **Average bill**: all their sales in the dates ÷ all their orders in the dates.
 */

/** One order of a customer in the dates picked, as the map reads it. */
export interface InsightCustomerMapOrder {
	orderId: string;
	/** The day it was placed, in India. */
	day: string;
	sales: number;
	/** Where it was delivered: the delivery address's country, and its State in India. */
	country: string;
	state: string | null;
	city: string | null;
	/** Not the customer's first paid order. */
	returning: boolean;
	/** Placed in the shop, not by staff. */
	shop: boolean;
	/** The language of the page it was placed from. */
	locale: string | null;
	/** It carries a GSTIN. */
	gstin: boolean;
}

/** A customer and their orders in the dates picked, with how their account can sign in. */
export interface InsightCustomerMapFacts {
	customerId: string;
	orders: InsightCustomerMapOrder[];
	/** A shop account exists for them. */
	account: boolean;
	/** Sign-in providers linked to the account (`google`, `facebook`). */
	providers: string[];
	/** A password is set on the account. */
	password: boolean;
	/** The language kept on the account. */
	preferredLocale: string | null;
}

/** One tile's counts, before names are put on it. */
export interface InsightPlaceTally {
	/** A State's short code, or `abroad`. */
	key: string;
	customers: number;
	orders: number;
	sales: number;
	returning: number;
	business: number;
	languages: Array<{ code: string; customers: number }>;
	signIns: Array<{ method: InsightSignInMethod; customers: number }>;
	cities: Array<{ name: string; customers: number }>;
}

export interface InsightCustomerMapTally {
	/** States with customers, most customers first. */
	states: InsightPlaceTally[];
	abroad: InsightPlaceTally | null;
	/** Customers abroad by country, most first. */
	countries: Array<{ country: string; customers: number }>;
}

/**
 * `INSIGHT_SIGN_IN_METHODS` of the contracts, repeated because core takes only types from there; the
 * API's `insights-customer-map.test.ts` holds the two equal.
 */
export const INSIGHT_SIGN_IN_ORDER: readonly InsightSignInMethod[] = [
	'google',
	'facebook',
	'password',
	'email_code',
	'none',
];

/** The shop's own language, for a customer who never said otherwise. */
export const INSIGHT_DEFAULT_LANGUAGE = 'en';

/** The tile every customer abroad shares. */
export const INSIGHT_ABROAD_PLACE = 'abroad';

/** Orders oldest first: by day, then by id, so "the latest" is always the same order. */
function oldestFirst(orders: readonly InsightCustomerMapOrder[]): InsightCustomerMapOrder[] {
	return [...orders].sort((a, b) => a.day.localeCompare(b.day) || a.orderId.localeCompare(b.orderId));
}

/** The value most of the orders (oldest first) share; a tie goes to the latest order's. Null when none has one. */
export function mostOrders<T extends string>(
	orders: readonly InsightCustomerMapOrder[],
	valueOf: (order: InsightCustomerMapOrder) => T | null,
): T | null {
	const counts = new Map<T, { count: number; last: number }>();
	orders.forEach((order, index) => {
		const value = valueOf(order);
		if (value === null) return;
		counts.set(value, { count: (counts.get(value)?.count ?? 0) + 1, last: index });
	});
	let best: T | null = null;
	let top = { count: 0, last: -1 };
	for (const [value, seen] of counts) {
		if (seen.count > top.count || (seen.count === top.count && seen.last > top.last)) {
			best = value;
			top = seen;
		}
	}
	return best;
}

/** Where an order was delivered, as a map place: `IN:<State>` in India, the country abroad. */
export function deliveredTo(order: InsightCustomerMapOrder): string | null {
	if (order.country !== 'IN') return order.country;
	return order.state ? `IN:${order.state}` : null;
}

/** A name with its spaces tidied. */
const spaced = (text: string) => text.trim().replace(/\s+/g, ' ');

/** A city as one name, whatever its capitals and spaces; null when there is none. */
function cityKey(city: string | null): string | null {
	const name = spaced(city ?? '');
	return name ? name.toLowerCase() : null;
}

/** How a customer signs in, one way each: Google, else Facebook, else a password, else a code by email. */
export function customerSignIn(
	facts: Pick<InsightCustomerMapFacts, 'account' | 'providers' | 'password'>,
): InsightSignInMethod {
	if (!facts.account) return 'none';
	if (facts.providers.includes('google')) return 'google';
	if (facts.providers.includes('facebook')) return 'facebook';
	return facts.password ? 'password' : 'email_code';
}

/** The language the customer shops in: most of their shop orders', else their account's, else English. */
export function customerLanguage(facts: Pick<InsightCustomerMapFacts, 'orders' | 'preferredLocale'>): string {
	const shop = oldestFirst(facts.orders).filter((order) => order.shop);
	return mostOrders(shop, (order) => order.locale) ?? facts.preferredLocale ?? INSIGHT_DEFAULT_LANGUAGE;
}

interface Working {
	key: string;
	customers: number;
	orders: number;
	sales: number;
	returning: number;
	business: number;
	languages: Map<string, number>;
	signIns: Map<InsightSignInMethod, number>;
	cities: Map<string, { name: string; customers: number }>;
}

const bump = <K>(map: Map<K, number>, key: K) => map.set(key, (map.get(key) ?? 0) + 1);
const byCount =
	<T extends { customers: number }>(name: (item: T) => string) =>
	(a: T, b: T) =>
		b.customers - a.customers || name(a).localeCompare(name(b));

function finish(place: Working, cityLimit: number): InsightPlaceTally {
	return {
		key: place.key,
		customers: place.customers,
		orders: place.orders,
		sales: place.sales,
		returning: place.returning,
		business: place.business,
		languages: [...place.languages]
			.map(([code, customers]) => ({ code, customers }))
			.sort(byCount((item) => item.code)),
		signIns: INSIGHT_SIGN_IN_ORDER.flatMap((method) => {
			const customers = place.signIns.get(method);
			return customers ? [{ method, customers }] : [];
		}),
		cities: [...place.cities.values()].sort(byCount((item) => item.name)).slice(0, cityLimit),
	};
}

/** Every customer on their tile, with the counts each tile's splits are drawn from. */
export function customerMapTally(
	customers: readonly InsightCustomerMapFacts[],
	cityLimit = 4,
): InsightCustomerMapTally {
	const places = new Map<string, Working>();
	const countries = new Map<string, number>();
	for (const facts of customers) {
		const orders = oldestFirst(facts.orders);
		const place = mostOrders(orders, deliveredTo);
		if (place === null) continue;
		const abroad = !place.startsWith('IN:');
		const key = abroad ? INSIGHT_ABROAD_PLACE : place.slice('IN:'.length);
		const there = orders.filter((order) => deliveredTo(order) === place);
		const city = mostOrders(there, (order) => cityKey(order.city));
		const tile: Working = places.get(key) ?? {
			key,
			customers: 0,
			orders: 0,
			sales: 0,
			returning: 0,
			business: 0,
			languages: new Map(),
			signIns: new Map(),
			cities: new Map(),
		};
		tile.customers += 1;
		tile.orders += orders.length;
		tile.sales += orders.reduce((total, order) => total + order.sales, 0);
		if (orders.length > 1 || orders.some((order) => order.returning)) tile.returning += 1;
		if (orders.some((order) => order.gstin)) tile.business += 1;
		bump(tile.languages, customerLanguage(facts));
		bump(tile.signIns, customerSignIn(facts));
		if (city !== null) {
			// The latest order to that city names it; `mostOrders` found the city on one of them.
			const spelled = there.filter((order) => cityKey(order.city) === city).pop() as InsightCustomerMapOrder;
			const seen = tile.cities.get(city) ?? { name: spaced(spelled.city as string), customers: 0 };
			seen.customers += 1;
			tile.cities.set(city, seen);
		}
		if (abroad) bump(countries, place);
		places.set(key, tile);
	}
	const abroad = places.get(INSIGHT_ABROAD_PLACE);
	return {
		states: [...places.values()]
			.filter((place) => place.key !== INSIGHT_ABROAD_PLACE)
			.map((place) => finish(place, cityLimit))
			.sort(byCount((item) => item.key)),
		abroad: abroad ? finish(abroad, cityLimit) : null,
		countries: [...countries]
			.map(([country, count]) => ({ country, customers: count }))
			.sort(byCount((item) => item.country)),
	};
}
