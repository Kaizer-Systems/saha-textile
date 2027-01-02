import type { InsightGlobeLevel, InsightGlobePath, LocationPlace, Order } from '@saha-textile/contracts';
import {
	cityKey,
	type InsightGlobeOrderRow,
	type InsightGlobePlaceRow,
	type InsightPlaceFacts,
	type InsightRowContext,
	type InsightShipTo,
	type InsightSlice,
	type InsightsGlobeReader,
	type PostalPlace,
	type PostalPlaceRepository,
	postalKey,
	shipToOf,
	withDetailsOf,
} from '@saha-textile/core-domain';

import { AnalyticsDailyAggregateModel, LocationModel, OrderModel, PostalPlaceModel } from '../models/index';
import { sliceMatch } from './insights.repository';

/**
 * The order globe (Insights): counts of orders level by level, and a place's orders, from the daily sales
 * summaries. Every summary row is placed where its order ships to (core `buildSalesRows`: the delivery
 * address, never the billing or invoice address; a counter sale at its store), so every level reads the
 * same place.
 */

/** Where each level's key sits on a summary row, top down. */
const LEVEL_FIELD: Readonly<Record<InsightGlobeLevel, string>> = {
	continent: 'dims.continent',
	country: 'dims.country',
	state: 'dims.place.state',
	city: 'dims.place.city',
	postal: 'dims.place.postal',
};
const PATH_KEYS = ['continent', 'country', 'state', 'city', 'postal'] as const;
/** The most places one level lists. */
const MAX_PLACES = 2_000;

type Point = [number, number];
const pointOf = (value: unknown): Point | null =>
	Array.isArray(value) && typeof value[0] === 'number' && typeof value[1] === 'number' ? [value[0], value[1]] : null;

/** The slice's `$match` narrowed to the place a path names. */
export function globeMatch(slice: InsightSlice, path: InsightGlobePath): Record<string, unknown> {
	const place: Record<string, unknown> = {};
	for (const key of PATH_KEYS) if (path[key] !== undefined) place[LEVEL_FIELD[key]] = path[key];
	return { $and: [sliceMatch('sales', slice), place] };
}

export class MongoInsightsGlobeRepository implements InsightsGlobeReader {
	async globePlaces(
		slice: InsightSlice,
		level: InsightGlobeLevel,
		path: InsightGlobePath,
	): Promise<InsightGlobePlaceRow[]> {
		const field = LEVEL_FIELD[level];
		const position = level === 'city' ? '$dims.place.cityAt' : level === 'postal' ? '$dims.place.at' : null;
		const rows = await AnalyticsDailyAggregateModel.aggregate<{
			_id: unknown;
			orders: number;
			at: unknown;
			located: unknown;
		}>([
			{ $match: globeMatch(slice, path) },
			{ $match: { [field]: { $ne: null } } },
			// One per order first: an order's lines share its place.
			{
				$group: {
					_id: { k: `$${field}`, o: '$dims.orderId' },
					at: { $max: position },
					located: { $max: '$dims.place.at' },
				},
			},
			{ $group: { _id: '$_id.k', orders: { $sum: 1 }, at: { $max: '$at' }, located: { $max: '$located' } } },
			{ $sort: { orders: -1, _id: 1 } },
			{ $limit: MAX_PLACES },
		]).exec();
		return rows.map((row) => ({
			key: String(row._id),
			orders: row.orders,
			at: pointOf(row.at),
			leaf: level === 'city' && !pointOf(row.located),
		}));
	}

	async globeOrders(
		slice: InsightSlice,
		path: InsightGlobePath,
		limit: number,
	): Promise<{ total: number; orders: InsightGlobeOrderRow[]; countries: string[] }> {
		type Facet = { total: Array<{ n: number }>; countries: Array<{ _id: string }>; rows: Array<{ _id: string }> };
		// `$facet` always answers with exactly one document, even when nothing matched.
		const facets = await AnalyticsDailyAggregateModel.aggregate<Facet>([
			{ $match: globeMatch(slice, path) },
			{
				$group: {
					_id: '$dims.orderId',
					date: { $max: '$date' },
					hour: { $max: '$dims.hour' },
					country: { $first: '$dims.country' },
				},
			},
			{
				$facet: {
					total: [{ $count: 'n' }],
					countries: [{ $group: { _id: '$country' } }, { $sort: { _id: 1 } }],
					rows: [{ $sort: { date: -1, hour: -1, _id: -1 } }, { $limit: limit }],
				},
			},
		]).exec();
		const facet = facets[0] as Facet;
		const ids = facet.rows.map((row) => row._id);
		const docs = ids.length
			? await OrderModel.find(
					{ _id: { $in: ids } },
					{ orderNumber: 1, createdAt: 1, orderedOn: 1, buyer: 1, totalINR: 1, status: 1 },
				)
					.lean<
						Array<{
							_id: string;
							orderNumber: string;
							createdAt: Date | string;
							orderedOn?: string;
							buyer?: { name?: string };
							totalINR?: number;
							status: InsightGlobeOrderRow['status'];
						}>
					>()
					.exec()
			: [];
		const orders = docs
			.map((doc) => ({
				id: doc._id,
				orderNumber: doc.orderNumber,
				createdAt: new Date(doc.createdAt).toISOString(),
				...(doc.orderedOn ? { orderedOn: doc.orderedOn } : {}),
				buyerName: doc.buyer?.name ?? '',
				totalINR: doc.totalINR ?? 0,
				status: doc.status,
			}))
			.sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id));
		return {
			total: facet.total[0]?.n ?? 0,
			orders,
			countries: facet.countries.map((row) => row._id),
		};
	}
}

/* ------------------------------------------------------------ the postal-places reference ---- */

interface PlaceDoc {
	_id: string;
	kind: 'postal' | 'city';
	country: string;
	postalCode?: string | null;
	cityKey?: string | null;
	city?: string | null;
	state?: string | null;
	lat: number;
	lon: number;
	area?: string | null;
	population?: number | null;
	cityLat?: number | null;
	cityLon?: number | null;
}

const idOf = (place: PostalPlace) =>
	place.kind === 'postal'
		? `p:${place.country}:${place.postalCode}`
		: `c:${place.country}:${place.cityKey}:${place.state ?? ''}`;

export class MongoPostalPlaceRepository implements PostalPlaceRepository {
	/** Places written per round. */
	constructor(private readonly batchSize = 5_000) {}

	async replaceCountry(country: string, places: readonly PostalPlace[]): Promise<number> {
		// One document per id: a later duplicate (the same code twice in the source) replaces the earlier.
		const docs = new Map(places.map((place) => [idOf(place), { _id: idOf(place), ...place }]));
		await PostalPlaceModel.deleteMany({ country }).exec();
		const list = [...docs.values()];
		for (let at = 0; at < list.length; at += this.batchSize)
			await PostalPlaceModel.insertMany(list.slice(at, at + this.batchSize), { ordered: false });
		return list.length;
	}

	async areas(country: string, postalCodes: readonly string[]): Promise<Record<string, string>> {
		if (!postalCodes.length) return {};
		const docs = await PostalPlaceModel.find(
			{ country, kind: 'postal', postalCode: { $in: [...postalCodes] }, area: { $ne: null } },
			{ postalCode: 1, area: 1 },
		)
			.lean<Array<{ postalCode: string; area: string }>>()
			.exec();
		return Object.fromEntries(docs.map((doc) => [doc.postalCode, doc.area]));
	}

	count(): Promise<number> {
		return PostalPlaceModel.estimatedDocumentCount().exec();
	}
}

/**
 * What the order globe adds to the context `buildSalesRows` takes for a batch of orders: the store each
 * order without a delivery address was sold from, and what the reference knows about every place they ship to.
 */
export async function globeContext(
	orders: readonly Order[],
): Promise<Pick<InsightRowContext, 'place' | 'storeAddress'>> {
	const locationIds = [
		...new Set(
			orders.flatMap((order) =>
				!order.addresses?.delivery && order.shipsFromLocationId ? [order.shipsFromLocationId] : [],
			),
		),
	];
	const locations = locationIds.length
		? await LocationModel.find({ _id: { $in: locationIds } }, { pin: 1, city: 1, places: 1 })
				.lean<Array<{ _id: string; pin?: string; city?: string; places?: LocationPlace[] }>>()
				.exec()
		: [];
	const stores = new Map<string, InsightShipTo>(
		locations.map((location) => {
			const { pin, city } = withDetailsOf(location, location.places, new Date());
			return [
				location._id,
				{ country: 'IN', postalCode: pin || null, city: city || null, subdivisionCode: null },
			];
		}),
	);
	const storeAddress = (id: string | null) => (id ? (stores.get(id) ?? null) : null);

	const shipTos = orders.flatMap((order) => {
		const shipTo = shipToOf(order, { storeAddress });
		return shipTo ? [shipTo] : [];
	});
	const postal = new Map<string, Set<string>>();
	const cities = new Map<string, Set<string>>();
	const add = (into: Map<string, Set<string>>, country: string, key: string | null) => {
		if (key) into.set(country, (into.get(country) ?? new Set()).add(key));
	};
	for (const shipTo of shipTos) {
		add(postal, shipTo.country, postalKey(shipTo.country, shipTo.postalCode));
		add(cities, shipTo.country, cityKey(shipTo.city));
	}
	const or = [
		...[...postal].map(([country, keys]) => ({ country, kind: 'postal', postalCode: { $in: [...keys] } })),
		...[...cities].map(([country, keys]) => ({ country, kind: 'city', cityKey: { $in: [...keys] } })),
	];
	const docs = or.length ? await PostalPlaceModel.find({ $or: or }).lean<PlaceDoc[]>().exec() : [];
	const byPostal = new Map<string, PlaceDoc>();
	const byCity = new Map<string, PlaceDoc>();
	for (const doc of docs) {
		if (doc.kind === 'postal') byPostal.set(`${doc.country}:${doc.postalCode}`, doc);
		else {
			// The same name in two States: the bigger city.
			const key = `${doc.country}:${doc.cityKey}`;
			const kept = byCity.get(key);
			if (!kept || (doc.population ?? 0) > (kept.population ?? 0)) byCity.set(key, doc);
		}
	}
	const place = (shipTo: InsightShipTo): InsightPlaceFacts | null => {
		const code = byPostal.get(`${shipTo.country}:${postalKey(shipTo.country, shipTo.postalCode)}`);
		if (code) {
			const at: Point = [code.lon, code.lat];
			return {
				state: code.state ?? null,
				city: code.city ?? shipTo.city,
				at,
				cityAt:
					typeof code.cityLon === 'number' && typeof code.cityLat === 'number'
						? [code.cityLon, code.cityLat]
						: at,
			};
		}
		const city = byCity.get(`${shipTo.country}:${cityKey(shipTo.city)}`);
		return city
			? { state: city.state ?? null, city: city.city ?? null, at: null, cityAt: [city.lon, city.lat] }
			: null;
	};
	return { place, storeAddress };
}
