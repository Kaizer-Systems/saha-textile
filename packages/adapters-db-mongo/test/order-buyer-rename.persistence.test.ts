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

	it('moves a business’s new email and phone to its orders under way, where they had the old ones', async () => {
		const phone = (number: string) => ({ countryCallingCode: '91', number });
		const was = { email: 'old@example.com', mobile: phone('9000000001') };
		const is = { email: 'new@example.com', mobile: phone('9000000002') };
		const place = {
			fullName: 'Nila',
			line1: '1 Road',
			city: 'Kolkata',
			state: 'West Bengal',
			postalCode: '700004',
			country: 'India',
		};
		const at = (mobile: object | null) => ({ billing: { ...place, mobile }, delivery: place });
		const mine = (key: string, more: object, status = 'placed') => ({
			...order(key, { kind: 'business', name: `Nila${TAG}`, businessId: `${P}nila`, ...was, ...more }),
			status,
		});
		const made = [
			{ ...mine('n1', {}), addresses: at(was.mobile) },
			// Somebody typed another contact on this one: it stays.
			{ ...mine('n2', { email: 'other@example.com', mobile: null }), addresses: at(phone('9000000009')) },
			mine('n3', {}, 'delivered'),
		];
		for (const one of made) await orders.create(Order.parse(one), null);
		await transactions.withTransaction((context) => orders.moveBuyerContact(`${P}nila`, was, is, context));
		const contact = async (key: string) => {
			const { buyer, addresses } = (await orders.findById(`${P}${key}`)) as Order;
			return [buyer?.email, buyer?.mobile?.number, addresses?.billing.mobile?.number];
		};
		expect(await contact('n1')).toEqual(['new@example.com', '9000000002', '9000000002']);
		expect(await contact('n2')).toEqual(['other@example.com', undefined, '9000000009']);
		expect(await contact('n3')).toEqual(['old@example.com', '9000000001', undefined]);
		expect(await found('new@example.com')).toEqual([`${P}n1`]);
		// A copy of the order read before is no longer the newest.
		expect((await orders.findById(`${P}n1`))?.revision).toBeGreaterThan(0);
		// Only a first phone where there was none, and nothing when neither changed.
		await orders.moveBuyerContact(`${P}nila`, { email: null, mobile: null }, { email: null, mobile: is.mobile });
		expect(await contact('n2')).toEqual(['other@example.com', '9000000002', '9000000009']);
		const before = await orders.findById(`${P}n1`);
		await orders.moveBuyerContact(`${P}nila`, is, is);
		await orders.moveBuyerContact(`${P}nila`, { ...is, email: 'x' }, { ...is, email: null });
		expect(await orders.findById(`${P}n1`)).toEqual(before);
		// A phone taken away goes from the order; the address keeps the one its parcel may need.
		await orders.moveBuyerContact(`${P}nila`, is, { ...is, mobile: null });
		expect(await contact('n1')).toEqual(['new@example.com', undefined, '9000000002']);
	});

	it('still finds an order by the name and GSTIN it was placed under', async () => {
		const buyer = { kind: 'business', name: `Mitra LLP${TAG}`, businessId: `${P}mit` };
		const before = [
			{ until: '2027-01-02T06:00:00.000Z', name: `Mitra Bros${TAG}`, gstin: `G${TAG}`, billing: null },
		];
		await orders.create({ ...order('m', buyer), buyerBefore: before }, null);
		for (const q of [`Mitra LLP${TAG}`, `Bros${TAG}`, `G${TAG}`]) expect(await found(q)).toEqual([`${P}m`]);
		expect((await orders.findById(`${P}m`))?.buyerBefore).toEqual(before);
	});

	it('adds nothing for a name too short to search by', async () => {
		const before = await OrderModel.findById(`${P}c`).lean<{ searchKeys: string[] }>().exec();
		await orders.addBuyerSearchName({ customerId: `${P}other` }, ' R ');
		const after = await OrderModel.findById(`${P}c`).lean<{ searchKeys: string[] }>().exec();
		expect(after?.searchKeys).toEqual(before?.searchKeys);
	});
});
