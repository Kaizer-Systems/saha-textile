import { count, dayLabel, inr, type Words } from '../charts/base';

import type { InsightParams } from '@core/insights/insights.gateway';
import type { InsightGlobeOrdersResponse, InsightGlobePlacesResponse } from '@saha-textile/contracts';
import type { AtlasLabels, AtlasPlace, AtlasSource } from '@shared/ui/order-atlas/order-atlas';
import type { AtlasFormat } from '@shared/ui/order-atlas/order-list-panel';

/**
 * The order globe on the Insights dashboard: its words (English or বাংলা, `ins_globe_` keys), how it writes
 * numbers and dates, the data source over the API, and what Open all hands to Admin › Orders.
 */

/** The date chips the globe offers (the brief's four: the last three use the admin's range picker). */
export const GLOBE_PRESETS = ['last_30_days', 'this_quarter', 'this_fy'] as const;
export type GlobePreset = (typeof GLOBE_PRESETS)[number] | 'custom';

/** The continents the map groups countries into, with their word keys. */
export const GLOBE_CONTINENTS = ['Africa', 'Asia', 'Europe', 'North America', 'South America', 'Oceania'] as const;
const continentKey = (name: string) => `ins_globe_continent_${name.toLowerCase().replace(/ /g, '_')}`;

export function globeLabels(w: Words): AtlasLabels {
	const t = (key: string) => w(`ins_globe_${key}`);
	return {
		globeAria: t('aria'),
		levels: t('levels'),
		world: t('world'),
		back: t('back'),
		continents: Object.fromEntries(GLOBE_CONTINENTS.map((name) => [name, w(continentKey(name))])),
		legend: [0, 1, 2, 3, 4, 5].map((level) => t(`legend_${level}`)),
		legendPin: t('legend_pin'),
		// Joins of words, the same in every language.
		legendRange: '{legend} · {range}',
		placeWithArea: '{code} · {area}',
		credit: t('credit'),
		numAria: t('num_aria'),
		numAriaLast: t('num_aria_last'),
		ordersIn: t('orders_in'),
		panelSub: t('panel_sub'),
		latestOf: t('latest_of'),
		allShown: t('all_shown'),
		openAll: t('open_all'),
		loading: t('loading'),
		empty: t('empty'),
		rowAria: t('row_aria'),
		tableTitle: t('table_title'),
		tableAria: t('table_aria'),
		columns: {
			no: t('col_no'),
			when: t('col_when'),
			who: t('col_who'),
			amount: t('col_amount'),
			status: t('col_status'),
		},
		dotAria: '{no} · {who} · {amount} · {when}',
		wheelHint: t('wheel_hint'),
		mapLoading: t('map_loading'),
		mapFailed: t('map_failed'),
		noOrders: t('no_orders'),
		announce: '{place}: {legend}',
	};
}

/** The day in India, as `2026-12-02`. */
const INDIA_DAY = new Intl.DateTimeFormat('en-CA', {
	timeZone: 'Asia/Kolkata',
	year: 'numeric',
	month: '2-digit',
	day: '2-digit',
});
/** The time in India, as the brief writes it: `10:25 pm`. */
const INDIA_CLOCK = new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', hour: 'numeric', minute: '2-digit' });

/** Numbers in Indian grouping, rupees whole, days and times in India's time with English digits. */
export function globeFormat(w: Words): AtlasFormat {
	const day = (iso: string) => `${dayLabel(iso, w)} ${iso.slice(0, 4)}`;
	return {
		count,
		amount: inr,
		day,
		// `2 Dec, 10:25 pm`: the day without its year, and the time in India. An order keyed later has a day alone.
		when: (iso) =>
			iso.length === 10
				? dayLabel(iso, w)
				: `${dayLabel(INDIA_DAY.format(new Date(iso)), w)}, ${INDIA_CLOCK.format(new Date(iso))}`,
	};
}

/** The query fields that name a place: each level's key, top down. */
export function placeParams(path: readonly AtlasPlace[]): InsightParams {
	const [continent, country, state, city, postal] = path;
	return {
		atContinent: continent?.key,
		atCountry: country?.key,
		atState: state?.key,
		atCity: city?.key,
		atPostal: postal?.key,
	};
}

export interface GlobeReads {
	places(params: InsightParams): Promise<InsightGlobePlacesResponse>;
	orders(params: InsightParams): Promise<InsightGlobeOrdersResponse>;
}

/**
 * The globe's data source over the API. `query` gives the dates and the page's filters at the moment of each
 * read; `seen` hears every answer's resolved dates and, for a place's orders, the countries they ship to.
 */
export function globeSource(
	api: GlobeReads,
	query: () => InsightParams,
	words: { status: (status: string) => string; walkIn: () => string },
	seen: (answer: { range: { from: string; to: string }; path?: readonly AtlasPlace[]; countries?: string[] }) => void,
): AtlasSource {
	return {
		counts: async (level, parents) => {
			const answer = await api.places({ ...query(), level, ...placeParams(parents) });
			seen({ range: answer.range });
			return answer.places.map((place) => ({
				key: place.key,
				count: place.orders,
				lat: place.lat,
				lon: place.lon,
				sub: place.area,
				leaf: place.leaf,
			}));
		},
		orders: async (path, _range, limit) => {
			const answer = await api.orders({ ...query(), ...placeParams(path), limit });
			seen({ range: answer.range, path, countries: answer.countries });
			return {
				total: answer.total,
				rows: answer.orders.map((order) => ({
					id: order.id,
					no: order.orderNumber,
					when: order.orderedOn ?? order.createdAt,
					who: order.buyerName || words.walkIn(),
					amount: order.totalINR,
					status: words.status(order.status),
				})),
			};
		},
	};
}

/**
 * What Admin › Orders is opened with for a place: the dates, the countries it ships to, and below a country its
 * postal code, else its city, else its State (where the map's code is the address's), as delivery addresses hold them.
 */
export function ordersScope(
	path: readonly AtlasPlace[],
	range: { from: string; to: string },
	countries: readonly string[],
): Record<string, string> {
	const [, country, state, city, postal] = path;
	const scope: Record<string, string> = { from: range.from, to: range.to };
	const codes = country ? [country.key] : countries;
	if (codes.length) scope['country'] = codes.join(',');
	if (postal) scope['postalCode'] = postal.key;
	else if (city) scope['city'] = city.key;
	// A State only at its own level: where the map's code is the address's (`IN-WB` → `WB`).
	else if (country && state?.key.startsWith(`${country.key}-`))
		scope['state'] = state.key.slice(country.key.length + 1);
	return scope;
}
