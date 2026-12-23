import { CashMoveRequest } from '@saha-textile/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { COLLECTION_NAMES } from '../src/collection-names';
import { connectMongo, disconnectMongo } from '../src/connection';
import { CashMoveRequestModel } from '../src/models/cash.model';
import { MongoCashMoveRepository } from '../src/repositories/cash-move.repository';
import { MongoTransactionManager } from '../src/transaction-manager';

import { hasMongoEnv, runPrefix } from './mongo-test-env';

/**
 * Deposits and cash moves made by one person and waiting for a second (brief 26 B5):
 *   MONGODB_DB_NAME=saha_textile_test node scripts/secrets/test-login.mjs run saha_textile_test -- pnpm --filter @saha-textile/adapters-db-mongo exec vitest run test/cash-move-requests.persistence.test.ts
 */
describe.skipIf(!hasMongoEnv())('cash move requests (integration, rs0)', () => {
	const P = runPrefix('cash_move');
	const id = (name: string) => `${P}${name}`;
	const repo = new MongoCashMoveRepository();
	const tx = new MongoTransactionManager();
	const request = (name: string, over: Partial<CashMoveRequest> = {}): CashMoveRequest =>
		CashMoveRequest.parse({
			id: id(name),
			kind: 'bank_deposit',
			boxId: id('box_till'),
			boxName: 'Gariahat till',
			locationId: id('loc_gariahat'),
			toId: id('led_hdfc'),
			toName: 'HDFC current',
			amountPaise: 50_000_00,
			status: 'waiting',
			madeBy: 'adm_clerk',
			madeByName: 'Clerk',
			makerRank: 0,
			madeAt: '2098-11-28T05:00:00.000Z',
			...over,
		});
	const ours = (rows: readonly CashMoveRequest[]) => rows.filter((r) => r.id.startsWith(P)).map((r) => r.id);

	beforeAll(async () => {
		await connectMongo();
		await repo.insert(request('deposit'));
		await tx.withTransaction((context) =>
			repo.insert(
				request('move_out', {
					kind: 'box_move',
					toId: id('box_safe'),
					toName: 'Safe',
					toLocationId: id('loc_gariahat'),
					madeAt: '2098-11-28T07:00:00.000Z',
				}),
				context,
			),
		);
		await repo.insert(
			request('move_in', {
				kind: 'box_move',
				boxId: id('box_other'),
				toId: id('box_till'),
				status: 'approved',
				madeAt: '2098-11-28T06:00:00.000Z',
			}),
		);
		await repo.insert(
			request('elsewhere', { boxId: id('box_far'), status: 'waiting', madeAt: '2098-11-28T08:00:00.000Z' }),
		);
		await repo.insert(request('rejected', { status: 'rejected', madeAt: '2098-11-28T09:00:00.000Z' }));
	});
	afterAll(async () => {
		await CashMoveRequestModel.deleteMany({ _id: { $regex: `^${P}` } }).exec();
		await disconnectMongo();
	});

	it('keeps requests in their own collection and reads one back as made, in a transaction or not', async () => {
		expect(COLLECTION_NAMES.CashMoveRequest).toBe('cashMoveRequests');
		expect(await repo.get(id('deposit'))).toEqual(request('deposit'));
		const inTx = await tx.withTransaction((context) => repo.get(id('move_out'), context));
		expect(inTx).toMatchObject({ kind: 'box_move', toLocationId: id('loc_gariahat') });
		expect(await repo.get(id('missing'))).toBeNull();
	});

	it('lists by status, newest made first, for every box or the boxes named as from or to', async () => {
		expect(ours(await repo.list({ statuses: ['waiting'] }))).toEqual([
			id('elsewhere'),
			id('move_out'),
			id('deposit'),
		]);
		expect(ours(await repo.list({ statuses: ['waiting', 'approved'], boxIds: [id('box_till')] }))).toEqual([
			id('move_out'),
			id('move_in'),
			id('deposit'),
		]);
		expect(ours(await repo.list({ statuses: ['waiting'], boxIds: null }))).toHaveLength(3);
		expect(ours(await repo.list({ statuses: ['received'] }))).toEqual([]);
		expect(await repo.list({ statuses: ['waiting'], boxIds: [] })).toEqual([]);
	});

	it('saves a decision over the version read, a step on, and refuses one someone else made first', async () => {
		const approved = {
			...request('deposit'),
			status: 'approved' as const,
			decidedBy: 'adm_manager',
			decidedAt: '2098-11-28T10:00:00.000Z',
		};
		expect(await repo.save(approved, 0)).toEqual({ ...approved, version: 1 });
		expect(await repo.get(id('deposit'))).toMatchObject({
			status: 'approved',
			decidedBy: 'adm_manager',
			version: 1,
		});
		await expect(repo.save({ ...approved, status: 'rejected' }, 0)).rejects.toThrow('cash_move_changed');
		await expect(repo.save(request('never_made'), 0)).rejects.toThrow('cash_move_changed');
		const received = await tx.withTransaction((context) =>
			repo.save({ ...approved, status: 'received', receivedPaise: 50_000_00, version: 1 }, 1, context),
		);
		expect(received.version).toBe(2);
		expect(await repo.get(id('deposit'))).toMatchObject({
			status: 'received',
			receivedPaise: 50_000_00,
			version: 2,
		});
	});
});
