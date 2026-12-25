import type { SearchTerm } from '@saha-textile/contracts';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { connectMongo, disconnectMongo } from '../src/connection';
import { fillSearchWordNameKeys } from '../src/migrations/search-word-name-keys';
import { SearchTermModel } from '../src/models/index';
import { MongoSearchTermRepository } from '../src/repositories/search-term.repository';
import { hasMongoEnv, runPrefix } from './mongo-test-env';
import { meanwhile } from './own-database';

/**
 * Search words against the replica set: the list search over names and spellings in any
 * language, live-only reads, and the round trip of every field.
 *
 *   RUN_DB_IT=1 pnpm --filter @saha-textile/adapters-db-mongo test
 */
describe.runIf(hasMongoEnv())('search word persistence (rs0)', () => {
	const repo = new MongoSearchTermRepository();
	const prefix = runPrefix('sterm');
	const id = (name: string) => `${prefix}${name}`;
	const added = async (term: Omit<SearchTerm, 'revision'>) => {
		const written = await repo.save({ ...term, revision: 0 }, null);
		if (!written.saved) throw new Error(written.reason);
		return written.term;
	};

	beforeAll(async () => {
		await connectMongo();
		await SearchTermModel.syncIndexes();
	});

	afterAll(async () => {
		await SearchTermModel.deleteMany({ _id: new RegExp(`^${prefix}`) }).exec();
		await disconnectMongo();
	});

	it('round-trips a word, and finds it by any spelling in any script', async () => {
		const saved = await added({
			id: id('puja'),
			name: { en: `${prefix}Puja`, bn: 'পুজো' },
			spellings: { en: ['pujo', 'durga puja'], bn: ['পূজা'] },
			categoryIds: ['cat_1'],
			productIds: ['prd_1'],
			status: 'live',
		});
		expect(saved).toMatchObject({ id: id('puja'), spellings: { en: ['pujo', 'durga puja'] }, status: 'live' });
		expect(saved.createdAt).toBeTruthy();
		await added({
			id: id('draft'),
			name: { en: `${prefix}Draft` },
			spellings: {},
			categoryIds: [],
			productIds: [],
			status: 'draft',
		});

		const byBengali = await repo.list({ search: 'পূজা', page: 1, pageSize: 50 });
		expect(byBengali.items.map((row) => row.id)).toEqual([id('puja')]);
		const byTwoWords = await repo.list({ search: 'DURGA pu', page: 1, pageSize: 50 });
		expect(byTwoWords.items.map((row) => row.id)).toEqual([id('puja')]);
		const drafts = await repo.list({ status: 'draft', search: 'draft', page: 1, pageSize: 50 });
		expect(drafts.items.map((row) => row.id)).toEqual([id('draft')]);
		expect((await repo.list({ search: '(', page: 1, pageSize: 50 })).total).toBe(0);

		expect((await repo.listLive()).map((row) => row.id)).toContain(id('puja'));
		expect((await repo.listLive()).map((row) => row.id)).not.toContain(id('draft'));
		expect((await repo.findManyByIds([id('puja'), id('draft'), 'nope'])).length).toBe(2);
		expect(await repo.findManyByIds([])).toEqual([]);

		await repo.remove(id('draft'));
		expect(await repo.findById(id('draft'))).toBeNull();
	});

	it('reads an old row that lacks its lists and dates, and lists everything with no filter', async () => {
		await SearchTermModel.collection.insertOne({ _id: id('old'), status: 'draft' } as never);
		expect(await repo.findById(id('old'))).toEqual({
			id: id('old'),
			name: {},
			spellings: {},
			categoryIds: [],
			productIds: [],
			status: 'draft',
			revision: 0,
		});
		const all = await repo.list({ page: 1, pageSize: 500 });
		expect(all.items.map((row) => row.id)).toContain(id('old'));
	});

	const word = (name: string, over: Partial<SearchTerm> = {}): SearchTerm => ({
		id: id(name),
		name: { en: `${prefix}${name}` },
		spellings: {},
		categoryIds: [],
		productIds: [],
		status: 'draft',
		revision: 0,
		...over,
	});

	it('lets one of two saves on the same version through, thirty times over (B-26)', async () => {
		await repo.save(word('race'), null);
		for (let round = 0; round < 30; round += 1) {
			const at = (await repo.findById(id('race')))!.revision;
			const [a, b, c] = await Promise.all([
				repo.save(word('race', { spellings: { en: ['a'] } }), at),
				repo.save(word('race', { spellings: { en: ['b'] } }), at),
				repo.setStatus(id('race'), round % 2 ? 'draft' : 'live', at),
			]);
			expect([a.saved, b.saved, c].filter(Boolean)).toHaveLength(1);
			expect((await repo.findById(id('race')))?.revision).toBe(at + 1);
		}
	});

	it('keeps one word of each English name, and a deleted word stays deleted', async () => {
		const twice = await Promise.all([
			repo.save(word('one', { id: id('one-a'), name: { en: `${prefix}Eid  Sale` } }), null),
			repo.save(word('one', { id: id('one-b'), name: { en: `${prefix}eid sale` } }), null),
		]);
		expect(twice.filter((row) => row.saved)).toHaveLength(1);
		expect(twice.find((row) => !row.saved)).toEqual({ saved: false, reason: 'name_taken' });
		await repo.save(word('left'), null);
		await repo.remove(id('left'));
		expect(await repo.save(word('left'), 1)).toEqual({ saved: false, reason: 'stale' });
		expect(await repo.findById(id('left'))).toBeNull();
	});

	it('finds the other words that share a whole name or spelling, not a part of one', async () => {
		await repo.save(word('share-a', { spellings: { en: [`${prefix}zari`] } }), null);
		await repo.save(word('share-b', { spellings: { en: [`${prefix}zariwork`] } }), null);
		expect((await repo.listSharing([`${prefix}zari`], id('x'))).map((row) => row.id)).toEqual([id('share-a')]);
		expect(await repo.listSharing([`${prefix}zari`], id('share-a'))).toEqual([]);
		expect(await repo.listSharing([], id('x'))).toEqual([]);
	});

	it('gives each word saved before its name key once, the older of two that share one', async () => {
		const raw = (name: string, en: string, day: string) => ({
			_id: id(name),
			name: { en },
			status: 'draft',
			createdAt: new Date(day),
		});
		await SearchTermModel.collection.insertMany([
			raw('new', `${prefix}Rakhi`, '2026-12-02'),
			raw('older', `${prefix}rakhi`, '2026-12-01'),
			raw('nameless', '', '2026-12-01'),
		] as never);
		expect(await fillSearchWordNameKeys()).toContain(`${prefix.toLowerCase()}rakhi (${id('new')})`);
		const keys = async () =>
			(await SearchTermModel.find({ _id: { $in: [id('new'), id('older')] } }).sort({ _id: 1 })).map(
				(r) => r.nameKey,
			);
		expect(await keys()).toEqual([undefined, `${prefix.toLowerCase()}rakhi`]);
		await fillSearchWordNameKeys();
		expect(await keys()).toEqual([undefined, `${prefix.toLowerCase()}rakhi`]);
		// Its key was written by a save in the same moment: counted neither as filled here nor as sharing a name.
		await SearchTermModel.collection.insertOne(raw('beside', `${prefix}Pujo`, '2026-12-03') as never);
		meanwhile(SearchTermModel, 'exists', {
			everyTime: true,
			after: () =>
				SearchTermModel.collection.updateOne({ _id: id('beside') as never }, {
					$set: { nameKey: `${prefix.toLowerCase()}pujo` },
				} as never),
		});
		const said = await fillSearchWordNameKeys();
		vi.restoreAllMocks();
		expect(said).toMatch(/^gave 0 search words its name key/);
		expect(said).not.toContain(id('beside'));
		// A word from before, saved on version 0, takes its key with the save.
		expect(await repo.save(word('older', { name: { en: `${prefix}Rakhi gifts` } }), 0)).toMatchObject({
			saved: true,
		});
		expect(await repo.save(word('new', { name: { en: `${prefix}Rakhi` } }), 0)).toMatchObject({
			saved: true,
			term: { revision: 1 },
		});
	});
});
