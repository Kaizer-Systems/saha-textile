import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { connectMongo, disconnectMongo } from '../src/connection';
import { PurchaseOrderModel } from '../src/models/index';
import { MongoPurchaseOrderRepository } from '../src/repositories/purchasing.repository';
import { hasMongoEnv, insertRaw } from './mongo-test-env';

/**
 * Create order's hover panel (co-hover, 19 Dec 2026): pieces still to come on purchase orders sent to suppliers, per
 * variant, on rows of this run only.
 */
const P = `it_potc_${randomUUID().slice(0, 8)}_`;
const id = (name: string) => `${P}${name}`;

const order = (name: string, status: string, lines: Array<[string, number, number | undefined]>) => ({
	_id: id(name),
	number: id(name),
	status,
	supplierId: id('sup'),
	lines: lines.map(([variant, quantity, received]) => ({
		variantId: id(variant),
		quantity,
		...(received === undefined ? {} : { receivedQuantity: received }),
	})),
});

describe.skipIf(!hasMongoEnv())('purchase orders: pieces still to come (integration, rs0)', () => {
	const orders = new MongoPurchaseOrderRepository();

	beforeAll(async () => {
		await connectMongo();
		for (const doc of [
			order('sent', 'sent', [
				['a', 10, 0],
				['b', 5, 0],
			]),
			// A row from before receiving was counted reads as nothing received.
			order('part', 'part_received', [
				['a', 6, 4],
				['c', 3, undefined],
			]),
			// More received than ordered never counts below nothing.
			order('over', 'part_received', [['d', 2, 5]]),
			order('draft', 'draft', [['a', 100, 0]]),
			order('done', 'received', [['a', 100, 100]]),
			order('cancelled', 'cancelled', [['b', 100, 0]]),
		]) {
			await insertRaw(PurchaseOrderModel, doc);
		}
	});

	afterAll(async () => {
		await PurchaseOrderModel.deleteMany({ _id: { $regex: `^${P}` } });
		await disconnectMongo();
	});

	it('adds up what sent and part-received orders still owe, for the variants asked about', async () => {
		const toCome = await orders.stillToCome([id('a'), id('c'), id('d'), id('none')]);
		expect(Object.fromEntries(toCome)).toEqual({ [id('a')]: 12, [id('c')]: 3 });
	});

	it('reads nothing for no variants', async () => {
		await expect(orders.stillToCome([])).resolves.toEqual(new Map());
	});
});
