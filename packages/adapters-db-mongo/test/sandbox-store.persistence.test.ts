import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { connectMongo, disconnectMongo, getMongoose } from '../src/connection';
import { MongoSandboxStore, SANDBOX_DATABASE_NAME, SANDBOX_OUTBOX_COLLECTION } from '../src/repositories/sandbox-store';
import { hasMongoEnv } from './mongo-test-env';

/**
 * The API sandbox's store (portal brief A5): the "Would have sent" outbox, and taking and putting
 * back the saved demo copy. Runs on a database of its own whose name ends in `_sandbox` (a restore
 * empties every collection), dropped afterwards.
 */
describe('the sandbox store without a database', () => {
	it('needs a connection before it reads or writes anything', () => {
		expect(() => new MongoSandboxStore().databaseName()).toThrow('needs a MongoDB connection');
		expect(SANDBOX_DATABASE_NAME.test('saha_textile_sandbox')).toBe(true);
		expect(SANDBOX_DATABASE_NAME.test('saha_textile_local')).toBe(false);
	});
});

describe.skipIf(!hasMongoEnv())('the sandbox store (integration)', () => {
	const own = 'saha_textile_it_sandbox';
	const store = new MongoSandboxStore();

	beforeAll(async () => {
		await connectMongo({ dbName: own, autoIndex: false });
		await getMongoose().connection.db?.dropDatabase();
	});

	afterAll(async () => {
		await getMongoose().connection.db?.dropDatabase();
		await disconnectMongo();
	});

	it('records what would have been sent and lists it newest first', async () => {
		expect(store.databaseName()).toBe(own);
		const first = await store.recordOutbox({
			kind: 'sms',
			to: '+91•••••3210',
			subject: 'otp',
			details: { code: '1' },
		});
		await new Promise((done) => setTimeout(done, 5));
		const second = await store.recordOutbox({
			kind: 'email',
			to: 'ra•••@example.test',
			subject: 'password_reset',
			details: {},
		});
		expect(first.id).toMatch(/^sbx_/);
		const { entries, total } = await store.listOutbox(10);
		expect(total).toBe(2);
		expect(entries.map((entry) => entry.id)).toEqual([second.id, first.id]);
		expect(entries[1]).toMatchObject({ kind: 'sms', subject: 'otp', details: { code: '1' } });
		expect((await store.listOutbox(1)).entries).toHaveLength(1);
	});

	it('exports every collection, a few documents of each, readable or exact, and leaves some out', async () => {
		const db = getMongoose().connection.db;
		const at = new Date('2026-12-02T10:00:00.000Z');
		await db?.collection('customers').insertMany([
			{ _id: 'cus_1' as never, createdAt: at },
			{ _id: 'cus_2' as never, createdAt: at },
		]);
		const exact = await store.exportCollections({ exclude: [SANDBOX_OUTBOX_COLLECTION] });
		expect(exact.database).toBe(own);
		expect(Object.keys(exact.collections)).toEqual(['customers']);
		expect(exact.collections.customers?.[0]).toEqual({
			_id: 'cus_1',
			createdAt: { $date: { $numberLong: String(at.getTime()) } },
		});
		const readable = await store.exportCollections({ perCollection: 1, relaxed: true });
		expect(readable.collections.customers).toEqual([
			{ _id: 'cus_1', createdAt: { $date: expect.stringMatching(/^2026-12-02T10:00:00/) } },
		]);
		expect(readable.collections[SANDBOX_OUTBOX_COLLECTION]).toHaveLength(1);
		expect((await store.exportCollections()).collections[SANDBOX_OUTBOX_COLLECTION]).toHaveLength(2);
	});

	it('puts a saved copy back: everything else emptied, dates and ids keeping their types', async () => {
		const saved = await store.exportCollections({ exclude: [SANDBOX_OUTBOX_COLLECTION] });
		const many = Array.from({ length: 501 }, (_, index) => ({ _id: `ord_${index}` }));
		const db = getMongoose().connection.db;
		await db?.collection('customers').deleteOne({ _id: 'cus_2' as never });
		await db?.collection('orders').insertOne({ _id: 'ord_new' as never });
		const result = await store.restore({ ...saved, collections: { ...saved.collections, orders: many } });
		expect(result).toEqual({ collections: 2, documents: 503 });
		expect(await db?.collection(SANDBOX_OUTBOX_COLLECTION).countDocuments()).toBe(0);
		expect(await db?.collection('customers').countDocuments()).toBe(2);
		expect((await db?.collection('customers').findOne({ _id: 'cus_1' as never }))?.createdAt).toBeInstanceOf(Date);
		expect(await db?.collection('orders').countDocuments()).toBe(501);
	});

	it('keeps timed-job leases and runs through a reset, empties change records, and copies none of them', async () => {
		const db = getMongoose().connection.db;
		await db?.collection('jobLeases').insertOne({ _id: 'sandbox-nightly-reset' as never, holder: 'copy-a' });
		await db?.collection('jobRuns').insertOne({ _id: 'sandbox-nightly-reset:t1' as never });
		await db?.collection('changeSignals').insertOne({ _id: 'brand' as never, v: 3 });
		const saved = await store.exportCollections({ exclude: [SANDBOX_OUTBOX_COLLECTION] });
		expect(Object.keys(saved.collections)).not.toEqual(expect.arrayContaining(['jobLeases']));
		expect(saved.collections).not.toHaveProperty('jobRuns');
		expect(saved.collections).not.toHaveProperty('changeSignals');
		const stale = {
			jobLeases: [{ _id: 'stale' }],
			jobRuns: [{ _id: 'stale' }],
			changeSignals: [{ _id: 'stale', v: 1 }],
		};
		const result = await store.restore({ ...saved, collections: { ...saved.collections, ...stale } });
		expect(result.collections).toBe(Object.keys(saved.collections).length);
		expect(await db?.collection('jobLeases').find({}).toArray()).toEqual([
			{ _id: 'sandbox-nightly-reset', holder: 'copy-a' },
		]);
		expect(await db?.collection('jobRuns').countDocuments()).toBe(1);
		expect(await db?.collection('changeSignals').countDocuments()).toBe(0);
	});

	it('refuses a database whose name does not end in _sandbox', async () => {
		await disconnectMongo();
		await connectMongo({ dbName: 'saha_textile_it_sandbox_guard_it', autoIndex: false });
		try {
			expect(() => store.databaseName()).toThrow('is not a sandbox database');
			await expect(store.listOutbox(1)).rejects.toThrow('is not a sandbox database');
		} finally {
			await disconnectMongo();
			await connectMongo({ dbName: own, autoIndex: false });
		}
	});
});
