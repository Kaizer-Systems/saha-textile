import type { StockOutNote } from '@saha-textile/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { connectMongo, disconnectMongo } from '../src/connection';
import { StockOutNoteModel } from '../src/models/stock-out-note.model';
import { MongoStockOutNoteRepository } from '../src/repositories/stock-out-note.repository';
import { MongoTransactionManager } from '../src/transaction-manager';

import { hasMongoEnv } from './mongo-test-env';

/**
 * Stock-out notes (Order to Invoice brief) in MongoDB:
 *   node scripts/secrets/test-login.mjs run saha_textile_stock_out_test -- pnpm --filter @saha-textile/adapters-db-mongo exec vitest run test/stock-out-note.persistence.test.ts
 */
describe.skipIf(!hasMongoEnv())('stock-out notes (integration, rs0)', () => {
	const repo = new MongoStockOutNoteRepository();
	const tx = new MongoTransactionManager();
	const note = (id: string, over: Partial<StockOutNote> = {}): StockOutNote => ({
		id,
		number: `SN/26-27/${id}`,
		orderId: 'ord_1',
		orderNumber: 'ST-2612-257560',
		locationId: 'loc_bar',
		status: 'open',
		rows: [
			{
				rowId: 'a~1',
				lineId: 'a',
				variantId: 'v_tant',
				quantity: 1,
				check: 'good',
				reason: null,
				comment: '',
				photoAssetIds: [],
				outcome: null,
				checkedBy: null,
				checkedAt: null,
			},
			{
				rowId: 'b~1',
				lineId: 'b',
				variantId: 'v_kala',
				quantity: 1,
				check: 'cant_go',
				reason: 'damaged',
				comment: 'Tear near border',
				photoAssetIds: [],
				outcome: 'leave_out',
				checkedBy: null,
				checkedAt: null,
			},
			{
				rowId: 'c~1',
				lineId: 'c',
				variantId: 'v_tant',
				quantity: 2,
				check: 'unchecked',
				reason: null,
				comment: '',
				photoAssetIds: [],
				outcome: null,
				checkedBy: null,
				checkedAt: null,
			},
		],
		printedAt: null,
		printedBy: null,
		invoiceId: null,
		createdAt: '2026-12-22T00:40:00.000Z',
		createdBy: 'adm_1',
		updatedAt: '2026-12-22T00:40:00.000Z',
		revision: 0,
		...over,
	});

	beforeAll(async () => {
		await connectMongo();
		await StockOutNoteModel.syncIndexes();
		await StockOutNoteModel.deleteMany({});
	});
	afterAll(async () => {
		await StockOutNoteModel.deleteMany({});
		await disconnectMongo();
	});

	it('keeps one open note per order and place, and saves only over the revision read', async () => {
		await repo.insert(note('n1'));
		await expect(repo.insert(note('n2'))).rejects.toThrow('stock_out_note_exists');
		await expect(repo.insert(note('n3', { number: 'SN/26-27/n1', locationId: 'loc_mad' }))).rejects.toMatchObject({
			code: 11000,
		});
		const saved = await tx.withTransaction(async (context) => {
			const first = (await repo.get('n1', context)) as StockOutNote;
			return repo.save({ ...first, status: 'invoiced', invoiceId: 'inv_1' }, 0, context);
		});
		expect(saved.revision).toBe(1);
		await expect(repo.save({ ...saved, status: 'cancelled' }, 0)).rejects.toThrow('stock_out_note_changed');
		expect(await repo.get('none')).toBeNull();
		// Once invoiced, the place may get a new open note (a re-pick after a cancel).
		await repo.insert(note('n4', { createdAt: '2026-12-23T00:00:00.000Z' }));
		expect((await repo.forOrder('ord_1')).map((n) => n.id)).toEqual(['n1', 'n4']);
		await expect(repo.insert({ ...note('n5', { orderId: 'ord_9' }), id: 'n1' })).rejects.toMatchObject({
			code: 11000,
		});
	});

	it('counts the pieces still being checked on started notes, per variant and place', async () => {
		await repo.insert(note('n6', { orderId: 'ord_2', locationId: 'loc_mad' }));
		// Not started: never printed and nothing marked.
		await repo.insert(
			note('n7', {
				orderId: 'ord_3',
				locationId: 'loc_gar',
				rows: note('x').rows.map((row) => ({ ...row, check: 'unchecked' as const })),
			}),
		);
		await repo.insert(
			note('n8', {
				orderId: 'ord_4',
				locationId: 'loc_sea',
				printedAt: '2026-12-22T01:00:00.000Z',
				rows: note('x').rows.map((row) => ({ ...row, check: 'unchecked' as const })),
			}),
		);
		expect(await repo.openPieces('loc_bar')).toEqual([{ variantId: 'v_tant', locationId: 'loc_bar', quantity: 3 }]);
		const everywhere = await repo.openPieces(null);
		expect(everywhere).toHaveLength(4);
		expect(everywhere).toContainEqual({ variantId: 'v_tant', locationId: 'loc_sea', quantity: 3 });
		expect(everywhere.some((row) => row.locationId === 'loc_gar')).toBe(false);
		expect(everywhere).toContainEqual({ variantId: 'v_tant', locationId: 'loc_mad', quantity: 3 });
	});
});
