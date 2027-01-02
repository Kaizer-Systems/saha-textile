import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { expectOneWinner } from '../../../scripts/test-support/race.mjs';

import { connectMongo, disconnectMongo } from '../src/connection';
import { MediaAssetModel, MediaZipModel } from '../src/models/index';
import { MongoMediaWaitingWorkRepository } from '../src/repositories/media-waiting-work.repository';

import { hasMongoEnv, insertRaw, runPrefix } from './mongo-test-env';

/**
 * The Redis safety net's reads and resets against a real replica set. Rows are dated in January 2000, so the reads
 * (everything changed before 2 January 2000) meet only this file's rows.
 *   node scripts/secrets/test-login.mjs run saha_textile_test -- pnpm --filter @saha-textile/adapters-db-mongo exec vitest run test/media-waiting-work.persistence.test.ts
 */
const P = runPrefix('waiting');
const day = (n: number, hour = 0) => new Date(Date.UTC(2000, 0, n, hour));
const BEFORE = day(2).toISOString();
const raw = (filter: Record<string, unknown>) => filter as never;

const asset = (id: string, over: Record<string, unknown>) =>
	insertRaw(MediaAssetModel, {
		_id: `${P}${id}`,
		processing: { state: 'ready', attempts: 1, error: null, processedAt: null },
		replacing: null,
		deletedAt: null,
		updatedAt: day(1),
		createdAt: day(1),
		...over,
	});
interface StoredAsset {
	processing: { state: string; error: string | null };
	replacing: { phase: string; made: number; stops?: number; error: string | null } | null;
	versions?: Array<{ id: string; state: string; error?: string | null }>;
	updatedAt: Date;
}
const stateOf = async (id: string) =>
	(await MediaAssetModel.collection.findOne(raw({ _id: `${P}${id}` }))) as unknown as StoredAsset;

describe.runIf(hasMongoEnv())('MongoMediaWaitingWorkRepository (integration, rs0)', () => {
	const repo = new MongoMediaWaitingWorkRepository();

	beforeAll(async () => {
		await connectMongo();
		await MediaAssetModel.init();
		await Promise.all([
			asset('queued-old', { processing: { state: 'queued', attempts: 0, error: null, processedAt: null } }),
			asset('queued-cut', {
				processing: { state: 'queued', attempts: 0, error: null, processedAt: null },
				cutFrom: { assetId: `${P}photo`, region: { x: 0, y: 0, size: 0.5 } },
				updatedAt: day(1, 1),
			}),
			asset('queued-new', {
				processing: { state: 'queued', attempts: 0, error: null, processedAt: null },
				updatedAt: day(3),
			}),
			asset('queued-deleted', {
				processing: { state: 'queued', attempts: 0, error: null, processedAt: null },
				deletedAt: day(1),
			}),
			asset('processing', { processing: { state: 'processing', attempts: 3, error: null, processedAt: null } }),
			asset('processing-bare', { processing: { state: 'processing' }, updatedAt: day(1, 2) }),
			asset('replace-queued', {
				replacing: { phase: 'queued', made: 0, startedAt: '2000-01-01T00:00:00.000Z', error: null },
			}),
			asset('replace-making', { replacing: { phase: 'making', made: 3, error: null }, updatedAt: day(1, 3) }),
			asset('replace-failed', { replacing: { phase: 'failed', made: 0, error: 'not_an_image' } }),
			asset('making', {
				processing: { state: 'failed', attempts: 1, error: 'x', processedAt: null },
				versions: [
					{ id: 'square', state: 'making', error: null },
					{ id: 'wide', state: 'queued', error: null },
				],
				updatedAt: day(3),
			}),
			...[
				['versions-waiting', {}],
				['cut-waiting', { cutFrom: { assetId: `${P}photo`, region: { x: 0, y: 0, size: 0.5 } } }],
				['versions-deleted', { deletedAt: day(1) }],
				['versions-not-ready', { processing: { state: 'failed', attempts: 2, error: 'x', processedAt: null } }],
				['versions-new', { updatedAt: day(3) }],
				['versions-replaced', { replacing: { phase: 'failed', made: 0, error: 'not_an_image' } }],
			].map(([id, over], index) =>
				asset(String(id), {
					versions: [
						{ id: 'square', state: 'ready', error: null },
						{ id: 'wide', state: 'making', error: null },
					],
					updatedAt: day(1, 8 + index),
					...(over as object),
				}),
			),
			...[
				['was-ready', { processedAt: '1999-12-31T00:00:00.000Z' }, []],
				['had-pictures', { processedAt: null }, [{ role: 'card' }]],
			].map(([id, over, derivatives]) =>
				asset(String(id), {
					processing: { state: 'processing', attempts: 1, error: 'x', ...(over as object) },
					derivatives,
					versions: [
						{ id: 'square', state: 'ready', error: null },
						{ id: 'wide', state: 'making', error: null },
					],
					updatedAt: day(3),
				}),
			),
		]);
		await Promise.all(
			[
				['zip-adding', 'adding', day(1, 5), false],
				['zip-too-old', 'adding', day(1, 1), false],
				['zip-ready', 'ready', day(1, 6), false],
				['zip-swept', 'adding', day(1, 7), true],
				['zip-new', 'adding', day(3), false],
			].map(([id, state, createdAt, swept]) =>
				insertRaw(MediaZipModel, {
					_id: `${P}${String(id)}`,
					userId: 'u1',
					name: 'Folder.zip',
					state,
					fileIds: [],
					folderIds: [],
					storageKey: `zips/${String(id)}.zip`,
					createdAt,
					swept,
				}),
			),
		);
	});

	afterAll(async () => {
		await MediaAssetModel.collection.deleteMany(raw({ _id: { $regex: `^${P}` } }));
		await MediaZipModel.collection.deleteMany(raw({ _id: { $regex: `^${P}` } }));
		await disconnectMongo();
	});

	it('lists photos and cuts no worker took, unchanged before the cut-off, oldest first, up to the limit', async () => {
		const queued = await repo.queuedAssets(BEFORE, 10);
		expect(queued).toEqual([
			{ assetId: `${P}queued-old`, cut: false, changedAt: '2000-01-01T00:00:00.000Z', attempts: 0 },
			{ assetId: `${P}queued-cut`, cut: true, changedAt: '2000-01-01T01:00:00.000Z', attempts: 0 },
		]);
		expect(await repo.queuedAssets(BEFORE, 1)).toHaveLength(1);
	});

	it('lists ready photos and cuts whose versions wait to be made, through their own partial index', async () => {
		const row = (id: string, hour: string, cut = false) => ({
			assetId: `${P}${id}`,
			cut,
			changedAt: `2000-01-01T${hour}:00:00.000Z`,
			attempts: 1,
		});
		expect(await repo.versionsWaiting(BEFORE, 10)).toEqual([
			row('versions-waiting', '08'),
			row('cut-waiting', '09', true),
			row('versions-replaced', '13'),
		]);
		expect(await repo.versionsWaiting(BEFORE, 1)).toHaveLength(1);
		const plan = await MediaAssetModel.find({ 'versions.state': 'making', updatedAt: { $lt: new Date(BEFORE) } })
			.explain('queryPlanner')
			.exec();
		expect(JSON.stringify(plan)).toContain('versions.state_1_updatedAt_1');
	});

	it('reads them through the partial index', async () => {
		const plan = await MediaAssetModel.find({ 'processing.state': 'queued', updatedAt: { $lt: new Date(BEFORE) } })
			.explain('queryPlanner')
			.exec();
		expect(JSON.stringify(plan)).toContain('processing.state_1_updatedAt_1');
	});

	it('lists photos a worker took and never finished, with how often it took them', async () => {
		expect(await repo.processingAssets(BEFORE, 10)).toEqual([
			{ assetId: `${P}processing`, cut: false, changedAt: '2000-01-01T00:00:00.000Z', attempts: 3 },
			{ assetId: `${P}processing-bare`, cut: false, changedAt: '2000-01-01T02:00:00.000Z', attempts: 0 },
		]);
	});

	it('puts a taken photo back to queued only while it is unchanged', async () => {
		expect(await repo.requeueProcessing(`${P}processing`, '2000-01-01T00:00:01.000Z')).toBe(false);
		expect(await repo.requeueProcessing(`${P}processing`, '2000-01-01T00:00:00.000Z')).toBe(true);
		const moved = await stateOf('processing');
		expect(moved.processing.state).toBe('queued');
		expect(moved.updatedAt.getTime()).toBeGreaterThan(day(2).getTime());
		expect(await repo.requeueProcessing(`${P}processing`, '2000-01-01T00:00:00.000Z')).toBe(false);
	});

	it('ends a taken photo as failed with the reason, only while it is unchanged', async () => {
		expect(await repo.failProcessing(`${P}processing-bare`, '2000-01-01T00:00:00.000Z', 'worker_stopped')).toBe(
			false,
		);
		expect(await repo.failProcessing(`${P}processing-bare`, '2000-01-01T02:00:00.000Z', 'worker_stopped')).toBe(
			true,
		);
		const ended = await stateOf('processing-bare');
		expect(ended.processing).toMatchObject({ state: 'failed', error: 'worker_stopped' });
		expect(ended.updatedAt.getTime()).toBeGreaterThan(day(3).getTime());
		// An old record without versions gets none.
		expect(ended).not.toHaveProperty('versions');
	});

	it('leaves no version being made: the photo that failed keeps its failure, with its versions', async () => {
		expect(await repo.failProcessing(`${P}making`, day(3).toISOString(), '$reason')).toBe(true);
		expect(await stateOf('making')).toMatchObject({
			processing: { state: 'failed', error: '$reason' },
			versions: [
				{ id: 'square', state: 'failed', error: '$reason' },
				{ id: 'wide', state: 'queued', error: null },
			],
		});
	});

	it.each(['was-ready', 'had-pictures'])('makes a photo that had its pictures ready again (%s)', async (id) => {
		expect(await repo.failProcessing(`${P}${id}`, day(3).toISOString(), 'worker_stopped')).toBe(true);
		expect(await stateOf(id)).toMatchObject({
			processing: { state: 'ready', error: null },
			versions: [
				{ id: 'square', state: 'ready', error: null },
				{ id: 'wide', state: 'failed', error: 'worker_stopped' },
			],
		});
		// Ready is ready: nothing ends it a second time.
		const { updatedAt } = await stateOf(id);
		expect(await repo.failProcessing(`${P}${id}`, updatedAt.toISOString(), 'worker_stopped')).toBe(false);
	});

	it('lists Replaces waiting or being made, with when they were asked for', async () => {
		expect(await repo.replacingAssets(BEFORE, 10)).toEqual([
			{
				assetId: `${P}replace-queued`,
				phase: 'queued',
				changedAt: '2000-01-01T00:00:00.000Z',
				startedAt: '2000-01-01T00:00:00.000Z',
				stops: 0,
			},
			{
				assetId: `${P}replace-making`,
				phase: 'making',
				changedAt: '2000-01-01T03:00:00.000Z',
				startedAt: '2000-01-01T03:00:00.000Z',
				stops: 0,
			},
		]);
	});

	it('puts a Replace being made back to queued from the start, only while it is unchanged', async () => {
		expect(await repo.requeueReplace(`${P}replace-queued`, '2000-01-01T00:00:00.000Z')).toBe(false);
		expect(await repo.requeueReplace(`${P}replace-making`, '2000-01-01T03:00:00.000Z')).toBe(true);
		expect((await stateOf('replace-making')).replacing).toMatchObject({ phase: 'queued', made: 0, stops: 1 });
		const waiting = await repo.replacingAssets(new Date(Date.now() + 60_000).toISOString(), 100);
		expect(waiting.find((row) => row.assetId === `${P}replace-making`)?.stops).toBe(1);
	});

	it('ends a Replace being made as failed with the reason, only while it is unchanged', async () => {
		await MediaAssetModel.collection.updateOne(
			raw({ _id: `${P}replace-making` }),
			raw({ $set: { 'replacing.phase': 'making', updatedAt: day(1, 4) } }),
		);
		expect(await repo.failReplace(`${P}replace-making`, '2000-01-01T03:00:00.000Z', 'worker_stopped')).toBe(false);
		expect(await repo.failReplace(`${P}replace-making`, '2000-01-01T04:00:00.000Z', 'worker_stopped')).toBe(true);
		expect((await stateOf('replace-making')).replacing).toMatchObject({ phase: 'failed', error: 'worker_stopped' });
	});

	it('lists .zip downloads still being made in the window, not swept, oldest first', async () => {
		expect(await repo.zipsBeingMade(day(1, 4).toISOString(), BEFORE, 10)).toEqual([`${P}zip-adding`]);
		expect(await repo.zipsBeingMade(day(1).toISOString(), BEFORE, 1)).toEqual([`${P}zip-too-old`]);
	});

	it('lets exactly one of several safety nets at once put a lost photo or Replace back (NCOPY §3.3)', async () => {
		await Promise.all([
			asset('race-photo', {
				processing: { state: 'processing', attempts: 1, error: null, processedAt: null },
				updatedAt: day(1, 8),
			}),
			asset('race-replace', { replacing: { phase: 'making', made: 1, error: null }, updatedAt: day(1, 8) }),
		]);
		const changedAt = day(1, 8).toISOString();
		await expectOneWinner(5, () => repo.requeueProcessing(`${P}race-photo`, changedAt));
		await expectOneWinner(5, () => repo.requeueReplace(`${P}race-replace`, changedAt));
		expect((await stateOf('race-photo')).processing.state).toBe('queued');
		expect((await stateOf('race-replace')).replacing?.phase).toBe('queued');
	});
});
