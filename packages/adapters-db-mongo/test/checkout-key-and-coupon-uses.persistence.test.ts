import { Coupon } from '@saha-textile/contracts';
import mongoose from 'mongoose';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { TEST_DATABASE_NAME } from '../src/config';
import { connectMongo, disconnectMongo } from '../src/connection';
import { keepCheckoutKeyAndCouponUsesInStep } from '../src/migrations/coupon-uses-follow-orders';
import { CHECKOUT_ORDER_KEY } from '../src/models/guarded-indexes';
import { CouponModel, CouponUseModel, OrderModel, ShipmentModel } from '../src/models/index';
import { MongoAdminOrderRepository, MongoCouponRepository } from '../src/repositories/orders-build.repository';
import { hasMongoEnv } from './mongo-test-env';

/**
 * Release step 0095 on the real replica set, on a database that ran step 0076 before an order could end Not delivered:
 * the key is built again under today's statuses, and each coupon use follows its order, once, with two runners at once.
 *
 *   node scripts/secrets/test-login.mjs run saha_textile_test -- pnpm --filter @saha-textile/adapters-db-mongo exec vitest run test/checkout-key-and-coupon-uses.persistence.test.ts
 */
const base = process.env.MONGODB_DB_NAME ?? '';
const ownDatabase = TEST_DATABASE_NAME.test(base);
if (ownDatabase) process.env.MONGODB_DB_NAME = `${base}_step_0095`;

const row = (id: string, status: string, checkoutKey?: string) => ({
	_id: id,
	orderNumber: id,
	currency: 'INR',
	subtotalINR: 1_000,
	subtotalPaid: 1_000,
	totalINR: 1_000,
	totalPaid: 1_000,
	status,
	...(checkoutKey ? { checkoutKey } : {}),
});

describe.skipIf(!hasMongoEnv() || !ownDatabase)('step 0095 (integration, rs0)', () => {
	const key = async () =>
		(await OrderModel.collection.indexes()).find((index) => index.name === CHECKOUT_ORDER_KEY.name);

	beforeAll(async () => {
		await connectMongo({ autoIndex: false });
		await mongoose.connection.db?.dropDatabase();
		for (const model of [OrderModel, CouponModel, CouponUseModel, ShipmentModel]) await model.createCollection();
	}, 120_000);

	beforeEach(async () => {
		await OrderModel.deleteMany({});
		await CouponModel.deleteMany({});
		await CouponUseModel.deleteMany({});
	});

	afterAll(async () => {
		await mongoose.connection.db?.dropDatabase();
		await disconnectMongo();
	}, 120_000);

	it('builds the key again where it was built before Not delivered, and an order that ended so holds its checkout', async () => {
		// As step 0076 built it before `not_delivered` was a status.
		const before = (CHECKOUT_ORDER_KEY.partialFilterExpression['status'] as { $in: string[] }).$in.filter(
			(status) => status !== 'not_delivered',
		);
		await OrderModel.collection.createIndex(CHECKOUT_ORDER_KEY.key, {
			name: CHECKOUT_ORDER_KEY.name,
			unique: true,
			partialFilterExpression: { checkoutKey: { $type: 'string' }, status: { $in: before } },
		});
		await OrderModel.collection.insertOne(row('ord_a', 'not_delivered', 'checkout-a') as never);
		// The old key lets a second order of that checkout in: the fault the step ends.
		await OrderModel.collection.insertOne(row('ord_b', 'awaiting_payment', 'checkout-a') as never);
		await OrderModel.collection.deleteOne({ _id: 'ord_b' } as never);

		expect(await keepCheckoutKeyAndCouponUsesInStep()).toContain('one order per checkout: the key was built');

		expect((await key())?.partialFilterExpression).toEqual(CHECKOUT_ORDER_KEY.partialFilterExpression);
		await expect(
			OrderModel.collection.insertOne(row('ord_b', 'awaiting_payment', 'checkout-a') as never),
		).rejects.toMatchObject({ code: 11000 });
		expect((await new MongoAdminOrderRepository().findByCheckoutKey('checkout-a'))?.id).toBe('ord_a');
		expect(await keepCheckoutKeyAndCouponUsesInStep()).toContain('one order per checkout: the key is in place');
	}, 120_000);

	it('makes each use follow its order, once, when two runners start together', async () => {
		const coupons = new MongoCouponRepository();
		await coupons.save(
			Coupon.parse({
				id: 'cpn',
				code: 'PUJA',
				title: 'Puja',
				kind: 'amountOff',
				value: 100,
				usesPerCustomer: null,
			}),
			null,
		);
		const statuses = {
			waits: 'awaiting_payment',
			placed: 'placed',
			delivered: 'delivered',
			notDelivered: 'not_delivered',
			cancelled: 'cancelled',
			oldCancelled: 'refunded',
		};
		for (const [id, status] of Object.entries(statuses)) {
			await OrderModel.collection.insertOne(row(id, status) as never);
			await coupons.recordUse('cpn', 'customer:cus_1', id);
		}
		// A use from before uses were held has no mark at all, and one whose order is gone says nothing.
		await CouponUseModel.collection.updateMany({}, { $unset: { held: '' } });
		await coupons.recordUse('cpn', 'customer:cus_1', 'gone');

		const said = await Promise.all([keepCheckoutKeyAndCouponUsesInStep(), keepCheckoutKeyAndCouponUsesInStep()]);

		const read = await CouponUseModel.find({})
			.sort({ orderId: 1 })
			.lean<Array<{ orderId: string; held?: boolean }>>();
		expect(read.map((use) => [use.orderId, use.held === true])).toEqual([
			['delivered', false],
			['gone', false],
			['notDelivered', false],
			['placed', false],
			['waits', true],
		]);
		expect((await CouponModel.findById('cpn').lean<{ usedCount: number }>())?.usedCount).toBe(5);
		// Both runs together gave each use back once.
		const given = said.map((words) => Number(/(\d+) given back/.exec(words)?.[1]));
		expect(given.reduce((sum, n) => sum + n, 0)).toBe(2);
		expect(await keepCheckoutKeyAndCouponUsesInStep()).toContain(
			'0 marked held on orders waiting for payment, 0 given back',
		);
	}, 120_000);
});
