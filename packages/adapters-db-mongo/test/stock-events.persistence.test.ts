import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { connectMongo, disconnectMongo } from '../src/connection';
import { InventoryLedgerModel } from '../src/models/inventory.model';
import { MongoStockEventsRepository } from '../src/repositories/stock-events.repository';

import { hasMongoEnv, insertRaw, runPrefix } from './mongo-test-env';

/**
 * Stock movements by the day they happened (audit 2 A-27), in MongoDB; only this file's own rows are touched:
 *   node scripts/secrets/test-login.mjs run saha_textile_y_test -- pnpm --filter @saha-textile/adapters-db-mongo exec vitest run test/stock-events.persistence.test.ts
 */
describe.skipIf(!hasMongoEnv())('stock movements by the day they happened (integration, rs0)', () => {
	const repo = new MongoStockEventsRepository();
	const prefix = runPrefix('stock_events');
	const v1 = `${prefix}v1`;
	const v2 = `${prefix}v2`;
	const row = (id: string, variantId: string, quantityDelta: number, createdAt: string, extra = {}) => ({
		_id: `${prefix}${id}`,
		variantId,
		productId: `${prefix}p`,
		quantityDelta,
		balanceAfter: 0,
		source: 'manual_adjustment',
		locationId: 'loc_bar',
		referenceId: null,
		createdAt: new Date(createdAt),
		...extra,
	});

	beforeAll(async () => {
		await connectMongo();
		for (const doc of [
			// A sale on 30 March entered on 5 April: before the year end, by its day.
			row('late_sale', v1, -1, '2027-04-05T06:00:00.000Z', { docDate: '2027-03-30' }),
			// A receipt on 2 April, recorded then (no day kept).
			row('receipt', v1, 12, '2027-04-02T06:00:00.000Z'),
			// A sale dated 3 April entered on 25 April, after the count.
			row('backdated', v1, -7, '2027-04-25T06:00:00.000Z', { docDate: '2027-04-03' }),
			// The count's own correction, and a move at another location.
			row('count', v1, 2, '2027-04-20T07:00:00.000Z', { referenceId: 'sc_late' }),
			row('shop', v2, 4, '2027-04-10T06:00:00.000Z', { locationId: 'loc_shop' }),
			row('bought', v2, 6, '2027-04-11T06:00:00.000Z', {
				source: 'purchase_invoice',
				docDate: '2027-04-09',
				locationId: 'loc_shop',
			}),
		])
			await insertRaw(InventoryLedgerModel, doc);
	});
	afterAll(async () => {
		await InventoryLedgerModel.deleteMany({ _id: { $regex: `^${prefix}` } });
		await disconnectMongo();
	});

	const yearEnd = '2027-03-31T18:29:59.999Z';

	it('counts each move on the day it happened, up to an instant, at a location, leaving a reference out', async () => {
		const between = await repo.movedBetween({
			variantIds: [v1, v2],
			after: yearEnd,
			until: '2027-04-20T05:00:00.000Z',
			locationId: 'loc_bar',
			excludeReferenceId: 'sc_late',
		});
		expect(Object.fromEntries(between)).toEqual({ [v1]: 5 });
		const everywhere = await repo.movedBetween({
			variantIds: [v1, v2],
			after: yearEnd,
			until: null,
			locationId: null,
			excludeReferenceId: null,
		});
		expect(Object.fromEntries(everywhere)).toEqual({ [v1]: 7, [v2]: 10 });
		const perVariant = await repo.movedBetween({
			variantIds: [v1, v2],
			after: yearEnd,
			until: new Map([[v1, '2027-04-02T07:00:00.000Z']]),
			locationId: null,
			excludeReferenceId: null,
		});
		// v1 up to 2 April; v2 has no instant, so up to now.
		expect(Object.fromEntries(perVariant)).toEqual({ [v1]: 12, [v2]: 10 });
		const only = await repo.movedBetween({
			variantIds: [v1, v2],
			after: yearEnd,
			until: null,
			locationId: null,
			excludeReferenceId: null,
			sources: { only: ['purchase_invoice'] },
		});
		expect(Object.fromEntries(only)).toEqual({ [v2]: 6 });
		const except = await repo.movedBetween({
			variantIds: [v1, v2],
			after: yearEnd,
			until: null,
			locationId: null,
			excludeReferenceId: null,
			sources: { except: ['purchase_invoice'] },
		});
		expect(Object.fromEntries(except)).toEqual({ [v1]: 7, [v2]: 4 });
	});

	it('sums each variant’s moves of the year by source, units in and out apart, by the day they happened', async () => {
		const rows = (await repo.movedBySource({ after: yearEnd, until: '2027-04-30T18:29:59.999Z' })).filter(
			(r) => r.variantId === v1 || r.variantId === v2,
		);
		expect(rows).toEqual([
			{ variantId: v1, source: 'manual_adjustment', inUnits: 14, outUnits: 7 },
			{ variantId: v2, source: 'manual_adjustment', inUnits: 4, outUnits: 0 },
			{ variantId: v2, source: 'purchase_invoice', inUnits: 6, outUnits: 0 },
		]);
	});
});
