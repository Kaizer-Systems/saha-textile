import { randomUUID } from 'node:crypto';

import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { connectMongo, disconnectMongo } from '../src/connection';
import { SearchCheckModel, SearchOutboxModel, SearchRequestListModel } from '../src/models/index';
import { MongoSearchOutboxRepository } from '../src/repositories/search-outbox.repository';
import { MongoTransactionManager } from '../src/transaction-manager';
import { hasMongoEnv } from './mongo-test-env';

describe.skipIf(!hasMongoEnv())('search change queue (integration)', () => {
	const prefix = `prd_queue_${randomUUID().slice(0, 8)}_`;
	const id = (name: string) => `${prefix}${name}`;
	const outbox = new MongoSearchOutboxRepository();
	const checkIds: string[] = [];

	beforeAll(async () => {
		await connectMongo();
		await SearchOutboxModel.init();
	});

	afterAll(async () => {
		await SearchOutboxModel.deleteMany({ _id: { $regex: `^${prefix}` } });
		await SearchRequestListModel.deleteMany({});
		await SearchCheckModel.deleteMany({ _id: { $in: checkIds } });
		await disconnectMongo();
	});

	it('keeps one row per product, and a newer change replaces the older request', async () => {
		await outbox.request([id('a'), id('b')], new Date(1_000));
		await outbox.request([id('a')], new Date(2_000));
		await outbox.request([], new Date(3_000));
		const due = (await outbox.due(new Date(5_000), 100)).filter((row) => row.productId.startsWith(prefix));
		expect(due.map((row) => [row.productId, row.changedAt.getTime()])).toEqual([
			[id('b'), 1_000],
			[id('a'), 2_000],
		]);
	});

	it('marks done only an unchanged row, and counts failures with a later retry', async () => {
		await outbox.request([id('c')], new Date(10_000));
		await outbox.markDone([{ productId: id('c'), changedAt: new Date(9_000) }], new Date(11_000));
		await outbox.markDone([], new Date(11_000));
		expect((await SearchOutboxModel.findById(id('c')).lean())?.doneAt).toBeNull();

		await outbox.markFailed(
			[{ productId: id('c'), changedAt: new Date(10_000) }],
			'x'.repeat(600),
			new Date(20_000),
		);
		await outbox.markFailed([{ productId: id('c'), changedAt: new Date(10_000) }], 'down again', new Date(20_000));
		await outbox.markFailed([{ productId: id('c'), changedAt: new Date(1) }], 'stale', new Date(20_000));
		const row = await SearchOutboxModel.findById(id('c')).lean();
		expect(row).toMatchObject({ attempts: 2, lastError: 'down again' });
		expect(row?.nextAttemptAt.getTime()).toBe(20_000 + 60_000);
		expect((await outbox.due(new Date(21_000), 1_000)).some((entry) => entry.productId === id('c'))).toBe(false);

		const stats = await outbox.stats();
		expect(stats.waiting).toBeGreaterThanOrEqual(3);
		expect(stats.failing).toBeGreaterThanOrEqual(1);
		expect(stats.oldestWaitingAt).toBeInstanceOf(Date);

		await outbox.markDone([{ productId: id('c'), changedAt: new Date(10_000) }], new Date(30_000));
		expect((await SearchOutboxModel.findById(id('c')).lean())?.doneAt?.getTime()).toBe(30_000);
	});

	it('records which search copies took a change, and marks it done once every copy has (R2-D a)', async () => {
		const a = `${prefix}copy-a`;
		const b = `${prefix}copy-b`;
		const all = [a, b];
		const key = (name: string, at: number) => ({ productId: id(name), changedAt: new Date(at) });
		await outbox.request([id('m'), id('n')], new Date(40_000));
		const before = await outbox.copyLag(all);
		await outbox.markDone([key('m', 40_000), key('n', 40_000)], new Date(41_000), { took: [a], all });
		// A stale key records nothing.
		await outbox.markDone([key('m', 1)], new Date(41_000), { took: [b], all });
		expect(await SearchOutboxModel.findById(id('m')).lean()).toMatchObject({ copiesDone: [a], doneAt: null });
		const lag = await outbox.copyLag(all);
		expect(lag[a]?.waiting).toBe((before[a]?.waiting ?? 0) - 2);
		expect(lag[b]?.waiting).toBe(before[b]?.waiting);
		const dueForA = (await outbox.due(new Date(50_000), 1_000, a)).map((row) => row.productId);
		const dueForB = (await outbox.due(new Date(50_000), 1_000, b)).map((row) => row.productId);
		expect(dueForA).not.toContain(id('m'));
		expect(dueForB).toContain(id('m'));
		expect(
			(await outbox.due(new Date(50_000), 1_000)).find((row) => row.productId === id('m'))?.copiesDone,
		).toEqual([a]);
		// Copy B takes one of them: that row is done; the other still waits for B.
		await outbox.markDone([key('m', 40_000)], new Date(42_000), { took: [b], all });
		expect((await SearchOutboxModel.findById(id('m')).lean())?.doneAt?.getTime()).toBe(42_000);
		// A pass that no copy took records nothing.
		await outbox.markDone([key('n', 40_000)], new Date(42_000), { took: [], all });
		expect(await SearchOutboxModel.findById(id('n')).lean()).toMatchObject({ copiesDone: [a], doneAt: null });
		// Copy B rebuilt from the database as of a later moment has every earlier change.
		await outbox.markCopyRebuilt(b, new Date(45_000), all, new Date(46_000));
		expect(await SearchOutboxModel.findById(id('n')).lean()).toMatchObject({ doneAt: new Date(46_000) });
		// A copy taken out of the list no longer holds a row back.
		await outbox.request([id('o')], new Date(47_000));
		await outbox.markDone([key('o', 47_000)], new Date(48_000), { took: [a], all });
		expect(await outbox.settleCopies([a], new Date(49_000))).toBeGreaterThanOrEqual(1);
		expect((await SearchOutboxModel.findById(id('o')).lean())?.doneAt?.getTime()).toBe(49_000);
		// A new request starts the copies' count again.
		await outbox.request([id('o')], new Date(60_000));
		expect(await SearchOutboxModel.findById(id('o')).lean()).toMatchObject({ copiesDone: [], doneAt: null });
	});

	it('reads a row from before copies were counted as taken by none', async () => {
		await SearchOutboxModel.collection.insertOne({
			_id: id('old'),
			changedAt: new Date(70_000),
			attempts: 0,
			nextAttemptAt: new Date(70_000),
			lastError: null,
			doneAt: null,
		} as never);
		const row = (await outbox.due(new Date(80_000), 1_000, `${prefix}copy-a`)).find(
			(entry) => entry.productId === id('old'),
		);
		expect(row?.copiesDone).toEqual([]);
		const lag = await outbox.copyLag([`${prefix}copy-z`]);
		expect(lag[`${prefix}copy-z`]?.oldestWaitingAt).toBeInstanceOf(Date);
		expect(await outbox.copyLag([])).toEqual({});
		// A copy with nothing waiting is in step.
		vi.spyOn(SearchOutboxModel, 'countDocuments').mockReturnValueOnce({ exec: async () => 0 } as never);
		vi.spyOn(SearchOutboxModel, 'findOne').mockReturnValueOnce({
			sort: () => ({ lean: () => ({ exec: async () => null }) }),
		} as never);
		expect(await outbox.copyLag([`${prefix}copy-y`])).toEqual({
			[`${prefix}copy-y`]: { waiting: 0, oldestWaitingAt: null },
		});
		vi.restoreAllMocks();
	});

	it('lists changes since a moment, done or not, in product-id pages', async () => {
		const at = new Date(Date.UTC(2099, 0, 1));
		await outbox.request([id('p1'), id('p2'), id('p3')], at);
		await outbox.markDone([{ productId: id('p2'), changedAt: at }], at);
		const first = await outbox.changedSince(at, 2);
		expect(first.map((row) => row.productId)).toEqual([id('p1'), id('p2')]);
		const next = await outbox.changedSince(at, 2, id('p2'));
		expect(next.map((row) => row.productId)).toEqual([id('p3')]);
	});

	it('joins a save transaction, so a rolled-back save leaves no request', async () => {
		const transactions = new MongoTransactionManager();
		await expect(
			transactions.withTransaction(async () => {
				await outbox.request([id('rolled-back')], new Date(1));
				throw new Error('save failed');
			}),
		).rejects.toThrow('save failed');
		expect(await SearchOutboxModel.findById(id('rolled-back')).lean()).toBeNull();
	});

	describe('a large ask', () => {
		const many = (name: string, count: number) =>
			Array.from({ length: count }, (_, at) => id(`${name}_${String(at).padStart(5, '0')}`));
		const rowsOf = (name: string) => SearchOutboxModel.find({ _id: { $regex: `^${id(name)}_` } }).lean();
		const lists = () => SearchRequestListModel.find().sort({ askedAt: 1 }).lean();

		afterEach(async () => {
			vi.restoreAllMocks();
			await SearchRequestListModel.deleteMany({});
		});

		it('is saved as lists of its products in the step of the change, a small one as their rows', async () => {
			const transactions = new MongoTransactionManager();
			const ask = (ids: string[], stop = false) =>
				transactions.withTransaction(async () => {
					await outbox.request(ids, new Date(5_000));
					if (stop) throw new Error('save failed');
				});
			await ask(many('small', 500));
			expect([(await rowsOf('small')).length, (await lists()).length]).toEqual([500, 0]);
			await expect(ask(many('big', 5_001), true)).rejects.toThrow('save failed');
			expect(await lists()).toEqual([]);
			await ask(many('big', 5_001));
			expect(await rowsOf('big')).toEqual([]);
			expect((await lists()).map((list) => [list.productIds.length, list.askedAt])).toEqual(
				expect.arrayContaining([
					[5_000, new Date(5_000)],
					[1, new Date(5_000)],
				]),
			);
			expect((await lists()).flatMap((list) => list.productIds).sort()).toEqual(many('big', 5_001));
		});

		it('becomes rows of the moment they are written, and its lists go', async () => {
			await outbox.request(many('rows', 1_200), new Date(5_000));
			let clock = 100_000;
			await expect(outbox.writeLists(() => new Date((clock += 1_000)))).resolves.toBe(1_200);
			const rows = await rowsOf('rows');
			expect(rows).toHaveLength(1_200);
			// 500 at a time, each time by the clock.
			expect([...new Set(rows.map((row) => row.changedAt.getTime()))].sort()).toEqual([
				101_000, 102_000, 103_000,
			]);
			expect(rows.every((row) => row.doneAt === null && row.attempts === 0)).toBe(true);
			expect(await lists()).toEqual([]);
			await expect(outbox.writeLists(() => new Date())).resolves.toBe(0);
		});

		it('is written again from its list after a stop part-way, and loses nothing', async () => {
			await outbox.request(many('stop', 1_200), new Date(5_000));
			const write = SearchOutboxModel.bulkWrite.bind(SearchOutboxModel);
			const stopped = vi.spyOn(SearchOutboxModel, 'bulkWrite');
			stopped.mockImplementationOnce(write as never).mockRejectedValueOnce(new Error('the server stops'));
			await expect(outbox.writeLists(() => new Date(6_000))).rejects.toThrow('the server stops');
			expect([(await rowsOf('stop')).length, (await lists()).length]).toEqual([500, 1]);
			// One of those already written went to search meanwhile: it is sent once more, nothing else.
			const [first] = many('stop', 1);
			await outbox.markDone([{ productId: first as string, changedAt: new Date(6_000) }], new Date(6_500));
			await expect(outbox.writeLists(() => new Date(7_000))).resolves.toBe(1_200);
			const rows = await rowsOf('stop');
			expect(rows).toHaveLength(1_200);
			expect(rows.every((row) => row.changedAt.getTime() === 7_000 && row.doneAt === null)).toBe(true);
			expect(await lists()).toEqual([]);
		});

		it('is taken by two workers at once without an error, and each product waits once', async () => {
			for (const round of [1, 2, 3]) {
				await outbox.request(many(`two${round}`, 1_200), new Date(5_000));
				await Promise.all([outbox.writeLists(() => new Date()), outbox.writeLists(() => new Date())]);
				const rows = await rowsOf(`two${round}`);
				expect(rows).toHaveLength(1_200);
				expect(rows.every((row) => row.doneAt === null)).toBe(true);
				expect(await lists()).toEqual([]);
			}
		});

		it('counts as waiting from the moment of the ask, for every copy', async () => {
			const [stats, lag] = [await outbox.stats(), await outbox.copyLag([`${prefix}copy-q`])];
			const copy = lag[`${prefix}copy-q`];
			await outbox.request(many('lag', 700), new Date(Date.UTC(2099, 0, 1)));
			expect(await outbox.stats()).toEqual({ ...stats, waiting: stats.waiting + 700 });
			// Older than any row that waits.
			await outbox.request(many('lag', 600), new Date(1));
			expect(await outbox.stats()).toEqual({
				waiting: stats.waiting + 1_300,
				failing: stats.failing,
				oldestWaitingAt: new Date(1),
			});
			expect(await outbox.copyLag([`${prefix}copy-q`])).toEqual({
				[`${prefix}copy-q`]: { waiting: (copy?.waiting ?? 0) + 1_300, oldestWaitingAt: new Date(1) },
			});
			// Nothing else waits: the figure is the list's own.
			vi.spyOn(SearchOutboxModel, 'countDocuments').mockReturnValue({ exec: async () => 0 } as never);
			vi.spyOn(SearchOutboxModel, 'findOne').mockReturnValue({
				sort: () => ({ lean: () => ({ exec: async () => null }) }),
			} as never);
			expect(await outbox.stats()).toEqual({ waiting: 1_300, failing: 0, oldestWaitingAt: new Date(1) });
		});
	});

	it('records each nightly check and returns the latest', async () => {
		const later = new Date(Date.UTC(2099, 5, 1));
		const result = { checkedAt: later, live: 3, indexed: 3, missing: 0, extra: 0, recent: 1, requested: 1 };
		await outbox.recordCheck({ ...result, checkedAt: new Date(Date.UTC(2099, 4, 1)) });
		await outbox.recordCheck(result);
		const rows = await SearchCheckModel.find({ checkedAt: { $gte: new Date(Date.UTC(2099, 0, 1)) } }).lean();
		checkIds.push(...rows.map((row) => row._id));
		await expect(outbox.lastCheck()).resolves.toEqual(result);
	});
});

describe.skipIf(!hasMongoEnv())('search change queue with no checks yet', () => {
	it('returns null when no check ever ran', async () => {
		await connectMongo();
		const held = await SearchCheckModel.find().lean();
		await SearchCheckModel.deleteMany({});
		try {
			await expect(new MongoSearchOutboxRepository().lastCheck()).resolves.toBeNull();
		} finally {
			if (held.length) await SearchCheckModel.insertMany(held);
			await disconnectMongo();
		}
	});
});
