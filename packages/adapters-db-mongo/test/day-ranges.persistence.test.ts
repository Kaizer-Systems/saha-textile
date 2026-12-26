import { firstMomentAfter, istDayBounds, lastMomentOf } from '@saha-textile/core-domain';
import type { Model } from 'mongoose';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { connectMongo, disconnectMongo } from '../src/connection';
import { AuditLogModel, InventoryLedgerModel, MessageOutboxModel, OrderModel } from '../src/models/index';
import { MongoAuditLogRepository, MongoMessageOutboxRepository } from '../src/repositories/governance.repository';
import { MongoInventoryRepository } from '../src/repositories/inventory.repository';
import { MongoOrderRepository } from '../src/repositories/order.repository';
import { MongoStockReadRepository } from '../src/repositories/purchasing.repository';

import { hasMongoEnv } from './mongo-test-env';

/**
 * Lists asked for a run of India's days hold their last day to its last moment and nothing of the day after: a row made
 * in the last second of 31 March is March's, one made at midnight is April's.
 */
describe.skipIf(!hasMongoEnv())('a list asked for some days (integration)', () => {
	const RUN = `dr_${process.pid}_${Date.now().toString(36)}`;
	const LAST = lastMomentOf('2027-03-31');
	const NEXT = firstMomentAfter('2027-03-31');
	const [from, to] = istDayBounds('2027-03-01', '2027-03-31');
	const both = async (model: Model<never>, row: Record<string, unknown>) => {
		const rows = [LAST, NEXT].map((at, i) => ({
			_id: `${RUN}_${i}`,
			orderNumber: `${RUN}_${i}`,
			...row,
			createdAt: new Date(at),
		}));
		await model.collection.insertMany(rows as never);
	};
	const models = [AuditLogModel, MessageOutboxModel, InventoryLedgerModel, OrderModel] as unknown as Model<never>[];

	beforeAll(async () => {
		await connectMongo();
		await both(AuditLogModel as never, { action: 'test.day', entityType: RUN, entityId: RUN, audience: 'admin' });
		await both(MessageOutboxModel as never, { userId: RUN, channel: 'email', status: 'sent' });
		await both(InventoryLedgerModel as never, { variantId: RUN, productId: RUN, quantityDelta: 1, source: 'x' });
		await both(OrderModel as never, { userId: RUN, status: 'placed', items: [], statusTimeline: [] });
	});
	afterAll(async () => {
		for (const model of models)
			await model.collection.deleteMany({ _id: { $in: [`${RUN}_0`, `${RUN}_1`] } } as never);
		await disconnectMongo();
	});

	it.each([
		['the audit trail', () => new MongoAuditLogRepository().list({ entityType: RUN, from, to } as never)],
		['messages sent', () => new MongoMessageOutboxRepository().list({ userId: RUN, from, to })],
		['stock movements', () => new MongoInventoryRepository().listLedger({ variantId: RUN, from, to })],
		[
			'the movements report',
			() => new MongoStockReadRepository().ledger({ variantId: RUN, from, to, page: 1, pageSize: 10 }),
		],
		['a buyer’s orders', () => new MongoOrderRepository().listByUser(RUN, { from, to })],
	])('holds the last second of the last day in %s, and not midnight', async (_name, list) => {
		const { items, total } = await list();
		expect([total, items.map((row) => (row as { id: string }).id)]).toEqual([1, [`${RUN}_0`]]);
	});
});
