import { randomUUID } from 'node:crypto';

import { Order } from '@saha-textile/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { connectMongo, disconnectMongo } from '../src/connection';
import { OrderModel } from '../src/models/order.model';
import { MongoAdminOrderRepository } from '../src/repositories/orders-build.repository';
import { hasMongoEnv, runPrefix } from './mongo-test-env';

/**
 * V-19 (owner, 2026-12-06): the order list and its counts follow the reader's store access. Orders ship from a
 * store; those with no ship-from store yet stay in every list. Rows carry this run's prefix and are removed.
 */
describe.runIf(hasMongoEnv())('order list by store access (rs0)', () => {
	const P = runPrefix('reach');
	const TAG = `RC${randomUUID().slice(0, 6).toUpperCase()}`;
	const orders = new MongoAdminOrderRepository();
	const query = { filter: 'all', page: 1, pageSize: 50, q: TAG } as never;

	const order = (key: string, shipsFromLocationId: string | null) =>
		Order.parse({
			id: `${P}${key}`,
			orderNumber: `${TAG}-${key}`,
			currency: 'INR',
			lines: [],
			subtotalINR: 0,
			subtotalPaid: 0,
			totalINR: 0,
			totalPaid: 0,
			channel: 'admin',
			status: 'placed',
			buyer: { kind: 'person', name: `Buyer ${TAG}`, customerId: `${P}cust` },
			shipsFromLocationId,
		});

	beforeAll(async () => {
		await connectMongo();
		for (const [key, at] of [
			['bar', 'loc_bar'],
			['mad', 'loc_mad'],
			['none', null],
		] as const)
			await orders.create(order(key, at), null);
	});

	afterAll(async () => {
		await OrderModel.deleteMany({ _id: new RegExp(`^${P}`) }).exec();
		await disconnectMongo();
	});

	const ids = async (reach?: readonly string[] | null) =>
		(await orders.list(query, reach)).orders.map((o) => o.id.slice(P.length)).sort();

	it('lists every store for no reach, the reached stores plus unrouted orders, and nothing for nobody’s place', async () => {
		expect(await ids()).toEqual(['bar', 'mad', 'none']);
		expect(await ids(null)).toEqual(['bar', 'mad', 'none']);
		expect(await ids(['loc_mad'])).toEqual(['mad', 'none']);
		expect(await ids([])).toEqual([]);
	});

	it('counts the same orders the list shows', async () => {
		expect((await orders.counts(query)).all).toBe(3);
		expect((await orders.counts(query, ['loc_bar'])).all).toBe(2);
		expect((await orders.counts(query, ['loc_bar'])).placed).toBe(2);
		expect((await orders.counts(query, [])).all).toBe(0);
	});
});
