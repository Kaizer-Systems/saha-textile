import { BELL_LINES_KEPT } from '@saha-textile/contracts';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { connectMongo, disconnectMongo } from '../src/connection';
import { AdminUserModel } from '../src/models/index';
import { MongoAdminUserRepository } from '../src/repositories/admin-user.repository';
import { MongoBellReadRepository } from '../src/repositories/bell-read.repository';
import { hasMongoEnv, insertRaw, runPrefix } from './mongo-test-env';

/**
 * What a person read in the admin's bell, on their own account, against the replica set: marked twice at the same
 * moment, beside another save of the same account, and by an account kept before the field was there.
 */
describe.skipIf(!hasMongoEnv())('what was read in the bell (integration, rs0)', () => {
	const prefix = runPrefix('bell');
	const reads = new MongoBellReadRepository();
	const id = `${prefix}adm`;
	const account = { _id: id, role: 'staff', displayName: 'Rina', updatedAt: new Date('2026-12-01T00:00:00.000Z') };

	beforeAll(async () => {
		await connectMongo();
	});
	beforeEach(() => insertRaw(AdminUserModel, account));
	afterEach(async () => {
		await AdminUserModel.deleteMany({ _id: { $regex: `^${prefix}` } });
	});
	afterAll(async () => {
		await disconnectMongo();
	});

	it('knows nothing for an account from before, or for none', async () => {
		expect(await reads.find(id)).toEqual([]);
		expect(await reads.find(`${prefix}gone`)).toEqual([]);
		expect(await reads.keep(`${prefix}gone`, [{ line: 'worklist', count: 1 }])).toEqual([]);
	});

	it('keeps each line once at its latest number, the last read at the end, and answers them all', async () => {
		await reads.keep(id, [
			{ line: 'worklist', count: 15 },
			{ line: 'storage', count: 91 },
		]);
		const lines = [
			{ line: 'storage', count: 91 },
			{ line: 'worklist', count: 3 },
		];
		expect(await reads.keep(id, [{ line: 'worklist', count: 3 }])).toEqual(lines);
		// The same press again changes nothing.
		expect(await reads.keep(id, [{ line: 'worklist', count: 3 }])).toEqual(lines);
		expect(await reads.find(id)).toEqual(lines);
		// It is no change of the account itself.
		const doc = await AdminUserModel.findById(id).lean().exec();
		expect(doc?.updatedAt).toEqual(account.updatedAt);
	});

	it('loses nothing when two tabs mark at the same moment, beside a save of the person’s name', async () => {
		const lines = Array.from({ length: 12 }, (_, n) => ({ line: `stock-late-po_${n}`, count: 1 }));
		await Promise.all([
			...lines.map((line) => reads.keep(id, [line])),
			new MongoAdminUserRepository().setProfile(id, { displayName: 'Rina Das' }),
		]);
		expect((await reads.find(id)).map(({ line }) => line).sort()).toEqual(lines.map(({ line }) => line).sort());
		expect((await AdminUserModel.findById(id).lean().exec())?.displayName).toBe('Rina Das');
	});

	it('forgets the lines read longest ago past the number it keeps', async () => {
		const line = (n: number) => ({ line: `note-${n}`, count: 1 });
		await reads.keep(
			id,
			Array.from({ length: BELL_LINES_KEPT }, (_, n) => line(n)),
		);
		const kept = await reads.keep(id, [line(0), line(BELL_LINES_KEPT)]);
		expect(kept).toHaveLength(BELL_LINES_KEPT);
		expect(kept.some(({ line: name }) => name === 'note-1')).toBe(false);
		expect(kept.slice(-2)).toEqual([line(0), line(BELL_LINES_KEPT)]);
	});
});
