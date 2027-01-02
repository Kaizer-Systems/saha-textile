import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { connectMongo, disconnectMongo } from '../src/connection';
import { DocumentLockModel } from '../src/models/ledger.model';
import { MongoDocumentLockRepository } from '../src/repositories/ledger.repository';
import { MongoTransactionManager } from '../src/transaction-manager';

import { hasMongoEnv, runPrefix } from './mongo-test-env';

/**
 * Brief 26 N2: the documents a person holds open for editing, for the worklist's "release it" rows, with any ask to
 * release one:
 *   MONGODB_DB_NAME=saha_textile_test node scripts/secrets/test-login.mjs run saha_textile_test -- pnpm --filter @saha-textile/adapters-db-mongo exec vitest run test/document-locks-held-by.persistence.test.ts
 */
describe.skipIf(!hasMongoEnv())('document locks held by a person (integration, rs0)', () => {
	const P = runPrefix('locks_held');
	const locks = new MongoDocumentLockRepository();
	const priya = `${P}usr_priya`;
	const rahul = `${P}usr_rahul`;
	const type = `${P}taxInvoice`;
	const claim = (documentId: string, holderId: string, holderName: string, since: string) => ({
		documentType: type,
		documentId,
		holderId,
		holderName,
		since,
		lastActiveAt: since,
	});

	beforeAll(async () => {
		await connectMongo();
		await locks.acquire(claim('ti_1', priya, 'Priya', '2098-11-28T05:00:00.000Z'), '2098-11-28T00:00:00.000Z');
		await locks.acquire(claim('ti_2', priya, 'Priya', '2098-11-28T06:00:00.000Z'), '2098-11-28T00:00:00.000Z');
		await locks.acquire(claim('ti_3', rahul, 'Rahul', '2098-11-28T07:00:00.000Z'), '2098-11-28T00:00:00.000Z');
	});
	afterAll(async () => {
		await DocumentLockModel.deleteMany({ _id: { $regex: `^${P}` } }).exec();
		await disconnectMongo();
	});

	it('lists every document a person holds, and none of anyone else’s', async () => {
		const held = await locks.heldBy(priya);
		expect(held.map((l) => l.documentId).sort()).toEqual(['ti_1', 'ti_2']);
		expect(held.every((l) => l.holderId === priya && l.holderName === 'Priya')).toBe(true);
		expect(held[0]).toMatchObject({ documentType: type, releaseAskedBy: null, releaseAskedAt: null });
		expect((await locks.heldBy(rahul)).map((l) => l.documentId)).toEqual(['ti_3']);
	});

	it('lists nothing for someone who holds nothing', async () => {
		expect(await locks.heldBy(`${P}usr_nobody`)).toEqual([]);
	});

	it('shows who asked the holder to release a document, and when', async () => {
		expect(await locks.askRelease(type, 'ti_2', 'Rahul', '2098-11-28T08:00:00.000Z')).toBe(true);
		const asked = (await locks.heldBy(priya)).find((l) => l.documentId === 'ti_2');
		expect(asked).toMatchObject({ releaseAskedBy: 'Rahul', releaseAskedAt: '2098-11-28T08:00:00.000Z' });
		expect((await locks.heldBy(priya)).find((l) => l.documentId === 'ti_1')?.releaseAskedBy).toBeNull();
	});

	it('asks for a release, and takes a document over, with the step they are part of, or not at all', async () => {
		const inStep = (after: () => void) =>
			new MongoTransactionManager().withTransaction(async (context) => {
				await locks.askRelease(type, 'ti_1', 'Rahul', '2098-11-28T08:30:00.000Z', context);
				await locks.takeOver(claim('ti_4', rahul, 'Rahul', '2098-11-28T08:30:00.000Z'), context);
				after();
			});
		const stands = async () => [
			(await locks.get(type, 'ti_1'))?.releaseAskedBy ?? null,
			(await locks.get(type, 'ti_4'))?.holderId ?? null,
		];
		await expect(
			inStep(() => {
				throw new Error('no line in the edit log');
			}),
		).rejects.toThrow('no line in the edit log');
		expect(await stands()).toEqual([null, null]);
		await inStep(() => undefined);
		expect(await stands()).toEqual(['Rahul', rahul]);
		await locks.release(type, 'ti_4', rahul);
	});

	it('stops listing a document once it is released or taken over by someone else', async () => {
		await locks.release(type, 'ti_1', priya);
		await locks.takeOver(claim('ti_2', rahul, 'Rahul', '2098-11-28T09:00:00.000Z'));
		expect(await locks.heldBy(priya)).toEqual([]);
		const taken = (await locks.heldBy(rahul)).map((l) => [l.documentId, l.releaseAskedBy]).sort();
		// Taking a document over starts afresh: the ask made of the old holder goes with them.
		expect(taken).toEqual([
			['ti_2', null],
			['ti_3', null],
		]);
	});
});
