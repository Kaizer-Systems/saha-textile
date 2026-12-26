import type { Order } from '@saha-textile/contracts';
import type { InsightSlice, PostalPlace } from '@saha-textile/core-domain';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { connectMongo, disconnectMongo } from '../src/connection';
import { AnalyticsDailyAggregateModel, LocationModel, OrderModel, PostalPlaceModel } from '../src/models/index';
import {
	globeContext,
	globeMatch,
	MongoInsightsGlobeRepository,
	MongoPostalPlaceRepository,
} from '../src/repositories/insights-globe.repository';

import { hasMongoEnv, insertRaw } from './mongo-test-env';

/**
 * The order globe against a real replica set: counts level by level and a place's orders, from summary rows
 * dated March 2034, and the postal-places reference under the user-assigned codes QZ and QY, so suites
 * sharing the database never meet them.
 *   node scripts/secrets/test-login.mjs run saha_textile_globe_test -- pnpm --filter @saha-textile/adapters-db-mongo exec vitest run test/insights-globe.persistence.test.ts
 */
const P = 'insglobe_';
const MARCH: InsightSlice = { range: { from: '2034-03-01', to: '2034-03-31' }, filters: {} };
const raw = (filter: object) => filter as never;

const place = (over: Partial<PostalPlace>): PostalPlace => ({
	kind: 'postal',
	country: 'QZ',
	postalCode: null,
	cityKey: null,
	city: null,
	state: null,
	lat: 0,
	lon: 0,
	area: null,
	population: null,
	cityLat: null,
	cityLon: null,
	...over,
});

const row = async (order: string, line: string, day: string, dims: Record<string, unknown>, hour = 10) =>
	insertRaw(AnalyticsDailyAggregateModel, {
		_id: `${day}:sales:${P}${order}:${line}`,
		date: day,
		grain: 'sales',
		key: `${P}${order}:${line}`,
		dims: { orderId: `${P}${order}`, lineId: line, hour, ...dims },
		metrics: { sales: 100 },
		updatedAt: new Date(),
		expiresAt: null,
	});

const KOL = {
	continent: 'Asia',
	country: 'IN',
	place: { state: 'IN-WB', city: 'Kolkata', postal: '700026', at: [88.35, 22.55], cityAt: [88.36, 22.57] },
};
const KOL2 = {
	continent: 'Asia',
	country: 'IN',
	place: { state: 'IN-WB', city: 'Kolkata', postal: '700019', at: [88.37, 22.53], cityAt: [88.36, 22.57] },
};
const DUBAI = {
	continent: 'Asia',
	country: 'AE',
	place: { state: 'AE-DU', city: 'Dubai', postal: null, at: null, cityAt: [55.3, 25.26] },
};
const LONDON = {
	continent: 'Europe',
	country: 'GB',
	place: { state: 'London', city: 'London', postal: 'SW1A', at: [-0.14, 51.5], cityAt: [-0.13, 51.51] },
};
const NOWHERE = {
	continent: null,
	country: 'XX',
	place: { state: null, city: null, postal: null, at: null, cityAt: null },
};

describe.runIf(hasMongoEnv())('order globe (MongoDB)', () => {
	const globe = new MongoInsightsGlobeRepository();
	const places = new MongoPostalPlaceRepository(2);

	const clean = async () => {
		await AnalyticsDailyAggregateModel.deleteMany(raw({ key: { $regex: `^${P}` } })).exec();
		await OrderModel.deleteMany(raw({ _id: { $regex: `^${P}` } })).exec();
		await LocationModel.deleteMany(raw({ _id: { $regex: `^${P}` } })).exec();
		await PostalPlaceModel.deleteMany(raw({ country: { $in: ['QZ', 'QY'] } })).exec();
	};

	beforeAll(async () => {
		await connectMongo();
		await clean();
		// Two lines of one Kolkata order, a second Kolkata order on a later day, Dubai (no postal codes),
		// London, and an order the map cannot place.
		await row('k1', 'l1', '2034-03-02', KOL);
		await row('k1', 'l2', '2034-03-02', KOL);
		await row('k2', 'l1', '2034-03-09', KOL2, 9);
		await row('k3', 'l1', '2034-03-09', KOL, 18);
		await row('d1', 'l1', '2034-03-05', DUBAI);
		await row('g1', 'l1', '2034-03-06', LONDON);
		await row('x1', 'l1', '2034-03-07', NOWHERE);
		await row('old', 'l1', '2034-02-27', KOL);
		const order = (id: string, createdAt: string, over: Record<string, unknown> = {}) =>
			insertRaw(OrderModel, {
				_id: `${P}${id}`,
				orderNumber: `GLB-${id}`,
				createdAt: new Date(createdAt),
				buyer: { name: `Buyer ${id}` },
				totalINR: 1000,
				status: 'delivered',
				...over,
			});
		await order('k1', '2034-03-02T05:00:00Z', { buyer: undefined, totalINR: undefined });
		await order('k2', '2034-03-09T04:00:00Z');
		await order('k3', '2034-03-09T04:00:00Z');
		await order('d1', '2034-03-04T18:30:00Z', { orderedOn: '2034-03-05' });
	});

	afterAll(async () => {
		await clean();
		await disconnectMongo();
	});

	it('narrows the slice to the place a path names', () => {
		expect(globeMatch(MARCH, { country: 'IN', state: 'IN-WB' })).toEqual({
			$and: [expect.objectContaining({ grain: 'sales' }), { 'dims.country': 'IN', 'dims.place.state': 'IN-WB' }],
		});
	});

	it('counts orders, not lines, at every level, most first, and leaves out what it cannot place', async () => {
		expect(await globe.globePlaces(MARCH, 'continent', {})).toEqual([
			{ key: 'Asia', orders: 4, at: null, leaf: false },
			{ key: 'Europe', orders: 1, at: null, leaf: false },
		]);
		expect(await globe.globePlaces(MARCH, 'country', { continent: 'Asia' })).toEqual([
			{ key: 'IN', orders: 3, at: null, leaf: false },
			{ key: 'AE', orders: 1, at: null, leaf: false },
		]);
		expect(await globe.globePlaces(MARCH, 'state', { continent: 'Asia', country: 'IN' })).toEqual([
			{ key: 'IN-WB', orders: 3, at: null, leaf: false },
		]);
	});

	it('places cities and postal codes, and marks a city without postal positions', async () => {
		expect(await globe.globePlaces(MARCH, 'city', { country: 'IN', state: 'IN-WB' })).toEqual([
			{ key: 'Kolkata', orders: 3, at: [88.36, 22.57], leaf: false },
		]);
		expect(await globe.globePlaces(MARCH, 'city', { country: 'AE', state: 'AE-DU' })).toEqual([
			{ key: 'Dubai', orders: 1, at: [55.3, 25.26], leaf: true },
		]);
		expect(await globe.globePlaces(MARCH, 'postal', { country: 'IN', state: 'IN-WB', city: 'Kolkata' })).toEqual([
			{ key: '700026', orders: 2, at: [88.35, 22.55], leaf: false },
			{ key: '700019', orders: 1, at: [88.37, 22.53], leaf: false },
		]);
	});

	it("lists a place's orders newest first, with the total and their countries", async () => {
		const kolkata = await globe.globeOrders(MARCH, { country: 'IN', city: 'Kolkata' }, 2);
		expect(kolkata.total).toBe(3);
		expect(kolkata.countries).toEqual(['IN']);
		// k3 (18:00) and k2 (09:00) share 9 March and their stored time; the later id comes first.
		expect(kolkata.orders.map((order) => order.orderNumber)).toEqual(['GLB-k3', 'GLB-k2']);
		const first = await globe.globeOrders(MARCH, { country: 'IN', postal: '700026' }, 5);
		expect(first.orders.at(-1)).toEqual({
			id: `${P}k1`,
			orderNumber: 'GLB-k1',
			createdAt: '2034-03-02T05:00:00.000Z',
			buyerName: '',
			totalINR: 0,
			status: 'delivered',
		});
		// An order keyed later answers with its own day, which is shown without a time.
		expect((await globe.globeOrders(MARCH, { country: 'AE' }, 5)).orders).toMatchObject([
			{ orderNumber: 'GLB-d1', createdAt: '2034-03-04T18:30:00.000Z', orderedOn: '2034-03-05' },
		]);
		expect((await globe.globeOrders(MARCH, { continent: 'Asia' }, 1)).countries).toEqual(['AE', 'IN']);
		expect(await globe.globeOrders(MARCH, { country: 'ZZ' }, 5)).toEqual({ total: 0, orders: [], countries: [] });
	});

	it('replaces a country of the reference and reads postal areas', async () => {
		const stored = await places.replaceCountry('QZ', [
			place({
				postalCode: '100001',
				state: 'QZ-A',
				city: 'Alpha',
				lat: 10,
				lon: 20,
				area: 'Main Office',
				cityLat: 10.1,
				cityLon: 20.1,
			}),
			place({ postalCode: '100002', state: 'QZ-A', lat: 11, lon: 21 }),
			place({ postalCode: '100002', state: 'QZ-B', lat: 11, lon: 21 }),
			place({ postalCode: '100003', lat: 12, lon: 22 }),
			place({
				kind: 'city',
				cityKey: 'alpha',
				city: 'Alpha',
				state: 'QZ-A',
				lat: 10.1,
				lon: 20.1,
				population: 90_000,
			}),
			place({
				kind: 'city',
				cityKey: 'alpha',
				city: 'Alpha',
				state: 'QZ-C',
				lat: 15,
				lon: 25,
				population: 20_000,
			}),
			place({ kind: 'city', cityKey: 'beta', city: 'Beta', state: null, lat: 12, lon: 22 }),
			place({ kind: 'city', cityKey: 'beta', city: null, state: 'QZ-D', lat: 13, lon: 23, population: 10 }),
			place({ kind: 'city', cityKey: 'beta', city: 'Beta', state: 'QZ-E', lat: 14, lon: 24 }),
		]);
		expect(stored).toBe(8);
		expect(await places.replaceCountry('QY', [place({ country: 'QY', postalCode: '9', lat: 1, lon: 1 })])).toBe(1);
		expect(await places.areas('QZ', ['100001', '100002', '999'])).toEqual({ '100001': 'Main Office' });
		expect(await places.areas('QZ', [])).toEqual({});
		expect(await places.count()).toBeGreaterThanOrEqual(9);
	});

	it('finds where each order of a batch ships, a counter sale at its store', async () => {
		await insertRaw(LocationModel, { _id: `${P}store`, shortCode: 'GLBS', pin: '100001', city: 'Alpha' });
		await insertRaw(LocationModel, { _id: `${P}bare`, shortCode: 'GLBB' });
		const delivered = (over: Record<string, unknown>) =>
			({
				id: 'o',
				addresses: { delivery: { countryCode: 'QZ', city: '', postalCode: '', ...over } },
			}) as unknown as Order;
		const counter = (location: string | null) => ({ id: 'c', shipsFromLocationId: location }) as unknown as Order;
		const context = await globeContext([
			delivered({ postalCode: '100001' }),
			delivered({ postalCode: '100 002' }),
			delivered({ postalCode: '100003' }),
			delivered({ city: 'Alpha' }),
			counter(`${P}store`),
			counter(`${P}bare`),
			counter(null),
		]);
		const at = (over: Record<string, unknown>) => ({
			country: 'QZ',
			postalCode: null,
			city: null,
			subdivisionCode: null,
			...over,
		});
		expect(context.storeAddress?.(`${P}store`)).toEqual({
			country: 'IN',
			postalCode: '100001',
			city: 'Alpha',
			subdivisionCode: null,
		});
		expect(context.storeAddress?.(`${P}bare`)).toEqual({
			country: 'IN',
			postalCode: null,
			city: null,
			subdivisionCode: null,
		});
		expect(context.storeAddress?.('elsewhere')).toBeNull();
		expect(context.storeAddress?.(null)).toBeNull();
		expect(context.place?.(at({ postalCode: '100001', city: 'Typed' }))).toEqual({
			state: 'QZ-A',
			city: 'Alpha',
			at: [20, 10],
			cityAt: [20.1, 10.1],
		});
		expect(context.place?.(at({ postalCode: '100002', city: 'Typed' }))).toEqual({
			state: 'QZ-B',
			city: 'Typed',
			at: [21, 11],
			cityAt: [21, 11],
		});
		expect(context.place?.(at({ postalCode: '100003' }))).toEqual({
			state: null,
			city: null,
			at: [22, 12],
			cityAt: [22, 12],
		});
		expect(context.place?.(at({ city: 'ALPHA' }))).toEqual({
			state: 'QZ-A',
			city: 'Alpha',
			at: null,
			cityAt: [20.1, 10.1],
		});
		expect(context.place?.(at({ city: 'Gamma' }))).toBeNull();

		const beta = await globeContext([delivered({ city: 'Beta', postalCode: '100002' })]);
		expect(beta.place?.(at({ city: 'Beta' }))).toEqual({ state: 'QZ-D', city: null, at: null, cityAt: [23, 13] });
		const unknownState = await globeContext([delivered({ city: 'beta' })]);
		await PostalPlaceModel.updateMany(
			raw({ country: 'QZ', cityKey: 'beta' }),
			raw({ $set: { state: null, population: 5 } }),
		).exec();
		const again = await globeContext([delivered({ city: 'beta' })]);
		expect(unknownState.place?.(at({ city: 'beta' }))?.state).toBe('QZ-D');
		expect(again.place?.(at({ city: 'beta' }))?.state).toBeNull();
		const nothing = await globeContext([{ id: 'n' } as unknown as Order]);
		expect(nothing.place?.(at({ city: 'Alpha' }))).toBeNull();
	});
});
