import {
	OnceKeyBusyError,
	type OnceKeyOf,
	OnceKeyTakenError,
	type TransactionContext,
} from '@saha-textile/core-domain';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { connectMongo, disconnectMongo } from '../src/connection';
import { ONCE_KEY_KEEP_SECONDS, OnceKeyModel } from '../src/models/once-key.model';
import { MongoOnceKeyRepository } from '../src/repositories/once-key.repository';
import { MongoTransactionManager } from '../src/transaction-manager';

import { hasMongoEnv, runPrefix } from './mongo-test-env';

/**
 * The once-only keys on the real replica set, with any number of copies: a key is saved with the record it guards or not
 * at all, one key guards one save however many try it, and a key another step has written and not saved yet is told apart
 * from one that is done, at once and without the driver's own repeats.
 *
 *   node scripts/secrets/test-login.mjs run saha_textile_once_key_it -- pnpm --filter @saha-textile/adapters-db-mongo exec vitest run test/once-key.persistence.test.ts
 */
describe.skipIf(!hasMongoEnv())('the once-only keys (integration, rs0)', () => {
	const run = runPrefix('once');
	/** Two copies of the API: a repository and a transaction manager each. */
	const [here, there] = [0, 1].map(() => ({
		keys: new MongoOnceKeyRepository(),
		transactions: new MongoTransactionManager(),
	})) as [Copy, Copy];
	interface Copy {
		keys: MongoOnceKeyRepository;
		transactions: MongoTransactionManager;
	}
	const of = (key: string, over: Partial<OnceKeyOf> = {}): OnceKeyOf => ({
		person: `${run}adm`,
		route: 'POST /suppliers',
		key,
		...over,
	});
	const savedAt = '2026-12-31T06:00:00.000Z';
	const row = (key: string, over: Partial<OnceKeyOf> = {}) => ({ ...of(key, over), contents: 'a1b2', savedAt });

	/** Two steps at work at once, each held where the test says. */
	function gate() {
		let open = () => {};
		const opened = new Promise<void>((resolve) => (open = resolve));
		return { open: () => open(), opened };
	}

	beforeAll(async () => {
		await connectMongo({ autoIndex: false });
		await OnceKeyModel.syncIndexes();
	});
	afterAll(async () => {
		await OnceKeyModel.deleteMany({ person: { $regex: `^${run}` } });
		await disconnectMongo();
	});

	it('keeps a key with what its save added, and gives it back', async () => {
		expect(await here.keys.find(of('one'))).toBeNull();
		await here.transactions.withTransaction(async (context) => {
			await here.keys.keep(row('one'), context);
			await here.keys.made(
				of('one'),
				[
					{ id: 'po_1', number: 'PO-0012' },
					{ id: 'po_2', number: null },
				],
				context,
			);
		});
		expect(await there.keys.find(of('one'))).toEqual({
			...row('one'),
			added: [
				{ id: 'po_1', number: 'PO-0012' },
				{ id: 'po_2', number: null },
			],
		});
	});

	it('is another key for another person or another route', async () => {
		await here.transactions.withTransaction((context) => here.keys.keep(row('two'), context));
		const others = [of('two', { person: `${run}other` }), of('two', { route: 'POST /customers' })];
		for (const other of others) {
			expect(await here.keys.find(other)).toBeNull();
			await here.transactions.withTransaction((context) =>
				here.keys.keep({ ...other, contents: 'a1b2', savedAt }, context),
			);
		}
	});

	it('leaves no key behind when the save fails after it', async () => {
		const failed = here.transactions.withTransaction(async (context) => {
			await here.keys.keep(row('failed'), context);
			throw new Error('gstin_taken');
		});
		await expect(failed).rejects.toThrow('gstin_taken');
		expect(await here.keys.find(of('failed'))).toBeNull();
		await there.transactions.withTransaction((context) => there.keys.keep(row('failed'), context));
		expect(await here.keys.find(of('failed'))).not.toBeNull();
	});

	it('takes a key off with what its save added, or not at all', async () => {
		await here.transactions.withTransaction((context) => here.keys.keep(row('undone'), context));
		const failed = here.transactions.withTransaction(async (context) => {
			await here.keys.forget(of('undone'), context);
			throw new Error('not taken back');
		});
		await expect(failed).rejects.toThrow('not taken back');
		expect(await there.keys.find(of('undone'))).not.toBeNull();
		await here.transactions.withTransaction((context) => here.keys.forget(of('undone'), context));
		expect(await there.keys.find(of('undone'))).toBeNull();
		await there.transactions.withTransaction((context) => there.keys.keep(row('undone'), context));
	});

	it('refuses the key of a done save in words of its own', async () => {
		await here.transactions.withTransaction((context) => here.keys.keep(row('done'), context));
		await expect(
			there.transactions.withTransaction((context) => there.keys.keep(row('done'), context)),
		).rejects.toBeInstanceOf(OnceKeyTakenError);
	});

	it('says a key is busy at once while another copy is still saving it, and takes it once that save failed', async () => {
		const [written, end] = [gate(), gate()];
		const first = here.transactions.withTransaction(async (context) => {
			await here.keys.keep(row('busy'), context);
			written.open();
			await end.opened;
			throw new Error('stopped');
		});
		first.catch(() => undefined);
		await written.opened;
		const steps = vi.fn((context: TransactionContext) => there.keys.keep(row('busy'), context));
		await expect(there.transactions.withTransaction(steps)).rejects.toBeInstanceOf(OnceKeyBusyError);
		// The driver has not run the step again by itself: how long to wait is the caller's to say.
		expect(steps).toHaveBeenCalledOnce();
		end.open();
		await expect(first).rejects.toThrow('stopped');
		await there.transactions.withTransaction((context) => there.keys.keep(row('busy'), context));
	});

	it('passes on any other fault as it is', async () => {
		const nameless = { ...row('faulty'), contents: undefined as never };
		await expect(here.transactions.withTransaction((context) => here.keys.keep(nameless, context))).rejects.toThrow(
			/contents/,
		);
	});

	it('has one key per person, route and form, and removes each a week after its save', async () => {
		const indexes = await OnceKeyModel.collection.indexes();
		expect(indexes.find(({ unique }) => unique)?.key).toEqual({ person: 1, route: 1, key: 1 });
		expect(indexes.find(({ expireAfterSeconds }) => expireAfterSeconds !== undefined)).toMatchObject({
			key: { savedAt: 1 },
			expireAfterSeconds: ONCE_KEY_KEEP_SECONDS,
		});
		expect(ONCE_KEY_KEEP_SECONDS).toBe(604_800);
		const kept = await OnceKeyModel.findOne(of('one')).lean().exec();
		expect(kept?.savedAt).toEqual(new Date(savedAt));
	});
});
