import { randomUUID } from 'node:crypto';

import { Order, OrderListQuery } from '@saha-textile/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { connectMongo, disconnectMongo } from '../src/connection';
import { OrderModel } from '../src/models/index';
import { MongoAdminOrderRepository } from '../src/repositories/orders-build.repository';
import { MongoTransactionManager } from '../src/transaction-manager';
import { hasMongoEnv, runPrefix } from './mongo-test-env';

/**
 * Copy check 9 (owner, 19 Dec 2026): a buyer renamed after ordering. Their orders keep the name they were placed under
 * and are found by the new name, and by each of its words, from then on; later saves of an order keep it findable.
 *
 *   node scripts/secrets/test-login.mjs run saha_textile_cp_test -- pnpm --filter @saha-textile/adapters-db-mongo \
 *     exec vitest run test/order-buyer-rename.persistence.test.ts
 */
describe.runIf(hasMongoEnv())('a renamed buyer’s orders in the orders list (rs0)', () => {
	const P = runPrefix('rename');
	const TAG = `RN${randomUUID().slice(0, 6).toUpperCase()}`;
	const orders = new MongoAdminOrderRepository();
	const transactions = new MongoTransactionManager();
	const order = (key: string, buyer: Record<string, unknown>) =>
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
			status: 'open',
			buyer,
		});
	const found = async (q: string) =>
		(await orders.list(OrderListQuery.parse({ q, page: 1, pageSize: 50 }))).orders
			.map((row) => row.id)
			.filter((id) => id.startsWith(P))
			.sort();

	beforeAll(async () => {
		await connectMongo();
		const person = { kind: 'person', name: `Ananya Sen${TAG}`, customerId: `${P}cus` };
		await orders.create(order('a', person), null);
		await orders.create(order('b', person), null);
		await orders.create(order('c', { kind: 'person', name: `Rina Paul${TAG}`, customerId: `${P}other` }), null);
		await orders.create(
			order('d', { kind: 'business', name: `Basak Textiles${TAG}`, businessId: `${P}biz`, customerId: null }),
			null,
		);
	});

	afterAll(async () => {
		await OrderModel.deleteMany({ _id: new RegExp(`^${P}`) }).exec();
		await disconnectMongo();
	});

	it('finds a customer’s orders by the new name and its words, keeps the old one, and touches nobody else', async () => {
		await orders.addBuyerSearchName({ customerId: `${P}cus` }, `Ananya Das${TAG}`);
		expect(await found(`Ananya Das${TAG}`)).toEqual([`${P}a`, `${P}b`]);
		expect(await found(`Das${TAG}`)).toEqual([`${P}a`, `${P}b`]);
		expect(await found(`Ananya Sen${TAG}`)).toEqual([`${P}a`, `${P}b`]);
		const stored = await orders.findById(`${P}a`);
		expect(stored?.buyer?.name).toBe(`Ananya Sen${TAG}`);
		// A later save of the order folds its kept words back in.
		await orders.update({ ...(stored as Order), status: 'cancelled' }, stored?.revision ?? 0);
		expect(await found(`Das${TAG}`)).toEqual([`${P}a`, `${P}b`]);
		// Adding the same name again changes nothing.
		await orders.addBuyerSearchName({ customerId: `${P}cus` }, `Ananya Das${TAG}`);
		const doc = await OrderModel.findById(`${P}b`).lean<{ searchExtras: string[] }>().exec();
		expect(doc?.searchExtras.filter((word) => word === `Das${TAG}`)).toHaveLength(1);
	});

	it('finds a business’s orders by its new name inside the rename’s transaction', async () => {
		await transactions.withTransaction(async (context) => {
			await orders.addBuyerSearchName({ businessId: `${P}biz` }, `Basak Silk House${TAG}`, context);
		});
		expect(await found(`Basak Silk House${TAG}`)).toEqual([`${P}d`]);
		expect(await found(`House${TAG}`)).toEqual([`${P}d`]);
	});

	it('adds nothing for a name too short to search by', async () => {
		const before = await OrderModel.findById(`${P}c`).lean<{ searchKeys: string[] }>().exec();
		await orders.addBuyerSearchName({ customerId: `${P}other` }, ' R ');
		const after = await OrderModel.findById(`${P}c`).lean<{ searchKeys: string[] }>().exec();
		expect(after?.searchKeys).toEqual(before?.searchKeys);
	});
});
