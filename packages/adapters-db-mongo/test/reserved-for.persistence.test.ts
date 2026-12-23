import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { connectMongo, disconnectMongo } from '../src/connection';
import { InventoryLedgerModel } from '../src/models/inventory.model';
import { MongoStockMovement } from '../src/repositories/purchasing.repository';
import { MongoTransactionManager } from '../src/transaction-manager';

import { hasMongoEnv } from './mongo-test-env';

/**
 * What one document still keeps, per variant and location, read from its own stock ledger rows (relayed by the droplet
 * scaling chat, 19 Dec 2026: a cancel must release where the pieces were kept, not at today's default location):
 *   node scripts/secrets/test-login.mjs run saha_textile_reserved_for_test -- pnpm --filter @saha-textile/adapters-db-mongo exec vitest run test/reserved-for.persistence.test.ts
 */
describe.skipIf(!hasMongoEnv())('pieces a document still keeps (integration, rs0)', () => {
	const stock = new MongoStockMovement();
	const tx = new MongoTransactionManager();
	const row = (id: string, over: Record<string, unknown>) => ({
		_id: id,
		variantId: 'var_rf_a',
		productId: 'prd_rf_test',
		quantityDelta: 0,
		heldDelta: 0,
		reservedDelta: 0,
		source: 'reservation',
		referenceType: 'order',
		referenceId: 'ord_rf_1',
		createdAt: new Date('2026-12-19T06:00:00.000Z'),
		...over,
	});
	const wipe = () => InventoryLedgerModel.deleteMany({ productId: 'prd_rf_test' });
	beforeAll(async () => {
		await connectMongo();
		await wipe();
		await InventoryLedgerModel.collection.insertMany([
			// Kept 2 at the old default, then 1 let go of there: 1 still kept.
			row('led_rf_1', { reservedDelta: 2, locationId: 'loc_old' }),
			row('led_rf_2', { reservedDelta: -1, locationId: 'loc_old', source: 'reservation_released' }),
			// Kept before the business had a location: no location on the row.
			row('led_rf_3', { reservedDelta: 1 }),
			// Moved to another place and let go of again: nets to nought, left out.
			row('led_rf_4', { reservedDelta: 1, locationId: 'loc_new' }),
			row('led_rf_5', { reservedDelta: -1, locationId: 'loc_new' }),
			// A held-only row and another variant of the same order.
			row('led_rf_6', { heldDelta: 1, locationId: 'loc_old', source: 'adjustment' }),
			row('led_rf_7', { variantId: 'var_rf_b', reservedDelta: 3, locationId: 'loc_new' }),
			// Another order's pieces never count.
			row('led_rf_8', { reservedDelta: 5, locationId: 'loc_old', referenceId: 'ord_rf_2' }),
		] as never);
	});
	afterAll(async () => {
		await wipe();
		await disconnectMongo();
	});

	it('sums each variant’s kept pieces per location, leaving out places that net to nought', async () => {
		expect(await stock.reservedFor('order', 'ord_rf_1')).toEqual([
			{ variantId: 'var_rf_a', locationId: null, reserved: 1 },
			{ variantId: 'var_rf_a', locationId: 'loc_old', reserved: 1 },
			{ variantId: 'var_rf_b', locationId: 'loc_new', reserved: 3 },
		]);
		expect(await stock.reservedFor('order', 'ord_rf_none')).toEqual([]);
	});

	it('reads inside the caller’s transaction', async () => {
		const rows = await tx.withTransaction((context) => stock.reservedFor('order', 'ord_rf_2', context));
		expect(rows).toEqual([{ variantId: 'var_rf_a', locationId: 'loc_old', reserved: 5 }]);
	});
});
