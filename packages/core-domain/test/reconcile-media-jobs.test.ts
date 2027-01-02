import { describe, expect, it, vi } from 'vitest';

import {
	LOST_JOB_GRACE_MS,
	LOST_JOB_MAX_TAKES,
	LOST_REPLACE_RETRY_MS,
	WORKER_STOPPED,
	ZIP_KEEP_HOURS,
	reconcileMediaJobs,
	settleFailedPhoto,
	type MediaAssetRepository,
	type MediaJob,
	type MediaJobPresencePort,
	type MediaWaitingWorkPort,
	type QueuedJobState,
	type WaitingMediaAsset,
	type WaitingMediaReplace,
} from '../src/index';

const NOW = new Date('2026-12-16T10:00:00.000Z');
const ago = (ms: number) => new Date(NOW.getTime() - ms).toISOString();
const keyOf = (job: MediaJob): string =>
	job.type === 'reprocess'
		? `reprocess-${job.assetId}-${job.reason}`
		: job.type === 'zip'
			? `zip-${job.zipId}`
			: `${job.type}-${'assetId' in job ? job.assetId : ''}`;

const asset = (over: Partial<WaitingMediaAsset> = {}): WaitingMediaAsset => ({
	assetId: 'a1',
	cut: false,
	changedAt: ago(10 * 60_000),
	attempts: 1,
	...over,
});

function setup(input: {
	queued?: WaitingMediaAsset[];
	processing?: WaitingMediaAsset[];
	versions?: WaitingMediaAsset[];
	replacing?: WaitingMediaReplace[];
	zips?: string[];
	jobs?: Record<string, QueuedJobState>;
	moved?: boolean;
}) {
	const waiting = {
		queuedAssets: vi.fn(async () => input.queued ?? []),
		processingAssets: vi.fn(async () => input.processing ?? []),
		versionsWaiting: vi.fn(async () => input.versions ?? []),
		requeueProcessing: vi.fn(async () => input.moved ?? true),
		failProcessing: vi.fn(async () => input.moved ?? true),
		replacingAssets: vi.fn(async () => input.replacing ?? []),
		requeueReplace: vi.fn(async () => input.moved ?? true),
		failReplace: vi.fn(async () => input.moved ?? true),
		zipsBeingMade: vi.fn(async () => input.zips ?? []),
	} satisfies MediaWaitingWorkPort;
	const asked: string[] = [];
	const jobs = {
		jobState: vi.fn(async (job: MediaJob): Promise<QueuedJobState> => {
			asked.push(keyOf(job));
			return input.jobs?.[keyOf(job)] ?? { state: 'missing' };
		}),
		remake: vi.fn(async () => undefined),
	} satisfies MediaJobPresencePort;
	return {
		waiting,
		jobs,
		asked,
		run: (limit?: number) => reconcileMediaJobs({ waiting, jobs, now: () => NOW }, limit),
	};
}

describe('reconcileMediaJobs', () => {
	it('reads each kind of waiting work in batches, only records unchanged for the grace period', async () => {
		const t = setup({});
		expect(await t.run()).toEqual({ remade: 0, requeued: 0, failed: 0 });
		const before = ago(LOST_JOB_GRACE_MS);
		expect(t.waiting.queuedAssets).toHaveBeenCalledWith(before, 100);
		expect(t.waiting.processingAssets).toHaveBeenCalledWith(before, 100);
		expect(t.waiting.versionsWaiting).toHaveBeenCalledWith(before, 100);
		expect(t.waiting.replacingAssets).toHaveBeenCalledWith(before, 100);
		expect(t.waiting.zipsBeingMade).toHaveBeenCalledWith(ago(ZIP_KEEP_HOURS * 3_600_000), before, 100);
		await t.run(7);
		expect(t.waiting.queuedAssets).toHaveBeenLastCalledWith(before, 7);
	});

	describe('photos and cuts no worker took', () => {
		it('queues the job again when the queue holds nothing, a photo by `process` and a cut by `cut`', async () => {
			const t = setup({ queued: [asset(), asset({ assetId: 'c1', cut: true })] });
			expect(await t.run()).toEqual({ remade: 2, requeued: 0, failed: 0 });
			expect(t.jobs.remake.mock.calls).toEqual([
				[{ type: 'process', assetId: 'a1' }],
				[{ type: 'cut', assetId: 'c1' }],
			]);
		});

		it('leaves a job waiting or running alone', async () => {
			const t = setup({ queued: [asset()], jobs: { 'process-a1': { state: 'live' } } });
			expect(await t.run()).toEqual({ remade: 0, requeued: 0, failed: 0 });
			expect(t.jobs.remake).not.toHaveBeenCalled();
		});

		it('queues again after a run that ended before the photo was queued (that run was an earlier request)', async () => {
			const t = setup({
				queued: [asset({ changedAt: ago(5 * 60_000) })],
				jobs: { 'process-a1': { state: 'finished', finishedAt: ago(60 * 60_000) } },
			});
			expect((await t.run()).remade).toBe(1);
		});

		it('leaves it after a run that ended once it was queued (that run saw it and left it)', async () => {
			const t = setup({
				queued: [asset({ changedAt: ago(10 * 60_000) })],
				jobs: { 'process-a1': { state: 'finished', finishedAt: ago(9 * 60_000) } },
			});
			expect((await t.run()).remade).toBe(0);
		});
	});

	describe('photos and cuts a worker took and never finished', () => {
		it('asks about every job that may hold the photo, and leaves it while one is live', async () => {
			const t = setup({ processing: [asset()], jobs: { 'reprocess-a1-versions': { state: 'live' } } });
			expect(await t.run()).toEqual({ remade: 0, requeued: 0, failed: 0 });
			expect(t.asked).toEqual([
				'process-a1',
				'reprocess-a1-ladder',
				'reprocess-a1-slug',
				'reprocess-a1-primary',
				'reprocess-a1-manual',
				'reprocess-a1-versions',
			]);
			expect(t.waiting.requeueProcessing).not.toHaveBeenCalled();
		});

		it('puts it back to queued and queues its job again when no job holds it', async () => {
			const changedAt = ago(20 * 60_000);
			const t = setup({
				processing: [asset({ changedAt }), asset({ assetId: 'c1', cut: true, changedAt })],
				jobs: { 'process-a1': { state: 'finished', finishedAt: ago(19 * 60_000) } },
			});
			expect(await t.run()).toEqual({ remade: 0, requeued: 2, failed: 0 });
			expect(t.waiting.requeueProcessing.mock.calls).toEqual([
				['a1', changedAt],
				['c1', changedAt],
			]);
			expect(t.jobs.remake.mock.calls).toEqual([
				[{ type: 'process', assetId: 'a1' }],
				[{ type: 'cut', assetId: 'c1' }],
			]);
		});

		it('queues nothing when a worker moved the photo meanwhile', async () => {
			const t = setup({ processing: [asset()], moved: false });
			expect(await t.run()).toEqual({ remade: 0, requeued: 0, failed: 0 });
			expect(t.jobs.remake).not.toHaveBeenCalled();
		});

		it('ends a photo taken too many times as failed, so a photo that stops the worker is not tried for ever', async () => {
			const t = setup({ processing: [asset({ attempts: LOST_JOB_MAX_TAKES })] });
			expect(await t.run()).toEqual({ remade: 0, requeued: 0, failed: 1 });
			expect(t.waiting.failProcessing).toHaveBeenCalledWith('a1', asset().changedAt, WORKER_STOPPED);
			expect(t.waiting.requeueProcessing).not.toHaveBeenCalled();
			const moved = setup({ processing: [asset({ attempts: LOST_JOB_MAX_TAKES + 1 })], moved: false });
			expect((await moved.run()).failed).toBe(0);
		});
	});

	describe('versions waiting on a photo that is ready', () => {
		it('queues the job that makes them again, and the cut of a photo that was replaced', async () => {
			const t = setup({ versions: [asset(), asset({ assetId: 'c1', cut: true })] });
			expect(await t.run()).toEqual({ remade: 2, requeued: 0, failed: 0 });
			expect(t.jobs.remake.mock.calls).toEqual([
				[{ type: 'reprocess', assetId: 'a1', reason: 'versions' }],
				[{ type: 'cut', assetId: 'c1' }],
			]);
		});

		it('leaves them to any job that holds the photo, and after a run that saw them and left them', async () => {
			const t = setup({
				versions: [asset(), asset({ assetId: 'a2' })],
				jobs: {
					'reprocess-a1-slug': { state: 'live' },
					'reprocess-a2-versions': { state: 'finished', finishedAt: ago(9 * 60_000) },
				},
			});
			expect(await t.run()).toEqual({ remade: 0, requeued: 0, failed: 0 });
			expect(t.jobs.remake).not.toHaveBeenCalled();
		});
	});

	describe('Replaces', () => {
		const replace = (over: Partial<WaitingMediaReplace> = {}): WaitingMediaReplace => ({
			assetId: 'a1',
			phase: 'queued',
			changedAt: ago(10 * 60_000),
			startedAt: ago(10 * 60_000),
			stops: 0,
			...over,
		});

		it('queues a waiting Replace again when its job is gone or belonged to an earlier one', async () => {
			const t = setup({
				replacing: [
					replace(),
					replace({ assetId: 'a2' }),
					replace({ assetId: 'a3' }),
					replace({ assetId: 'a4' }),
				],
				jobs: {
					'replace-a2': { state: 'live' },
					'replace-a3': { state: 'finished', finishedAt: ago(60 * 60_000) },
					'replace-a4': { state: 'finished', finishedAt: ago(60_000) },
				},
			});
			expect(await t.run()).toEqual({ remade: 2, requeued: 0, failed: 0 });
			expect(t.jobs.remake.mock.calls).toEqual([
				[{ type: 'replace', assetId: 'a1' }],
				[{ type: 'replace', assetId: 'a3' }],
			]);
		});

		it('queues a Replace being made again when its job is gone, within the hour', async () => {
			const t = setup({
				replacing: [replace({ phase: 'making' }), replace({ assetId: 'a2', phase: 'making' })],
				jobs: { 'replace-a2': { state: 'live' } },
			});
			expect(await t.run()).toEqual({ remade: 0, requeued: 1, failed: 0 });
			expect(t.waiting.requeueReplace).toHaveBeenCalledWith('a1', replace().changedAt);
			expect(t.jobs.remake).toHaveBeenCalledWith({ type: 'replace', assetId: 'a1' });
		});

		it('ends a Replace whose worker stopped as often as a photo’s may, also within the hour', async () => {
			const last = replace({ phase: 'making', stops: LOST_JOB_MAX_TAKES - 1 });
			const t = setup({ replacing: [replace({ phase: 'making', stops: LOST_JOB_MAX_TAKES - 2 }), last] });
			expect(await t.run()).toEqual({ remade: 0, requeued: 1, failed: 1 });
			expect(t.waiting.failReplace).toHaveBeenCalledWith('a1', last.changedAt, WORKER_STOPPED);
		});

		it('queues nothing when the Replace moved meanwhile', async () => {
			const t = setup({ replacing: [replace({ phase: 'making' })], moved: false });
			expect(await t.run()).toEqual({ remade: 0, requeued: 0, failed: 0 });
		});

		it('ends a Replace asked for over an hour ago as failed instead', async () => {
			const old = replace({ phase: 'making', startedAt: ago(LOST_REPLACE_RETRY_MS + 1) });
			const t = setup({ replacing: [old] });
			expect(await t.run()).toEqual({ remade: 0, requeued: 0, failed: 1 });
			expect(t.waiting.failReplace).toHaveBeenCalledWith('a1', old.changedAt, WORKER_STOPPED);
			expect(t.waiting.requeueReplace).not.toHaveBeenCalled();
			expect((await setup({ replacing: [old], moved: false }).run()).failed).toBe(0);
		});
	});

	describe('.zip downloads', () => {
		it('queues a .zip still being made again only when the queue holds nothing for it', async () => {
			const t = setup({
				zips: ['z1', 'z2', 'z3'],
				jobs: { 'zip-z2': { state: 'live' }, 'zip-z3': { state: 'finished', finishedAt: ago(60_000) } },
			});
			expect(await t.run()).toEqual({ remade: 1, requeued: 0, failed: 0 });
			expect(t.jobs.remake).toHaveBeenCalledWith({ type: 'zip', zipId: 'z1' });
		});
	});
});

describe('settleFailedPhoto: a photo whose job failed for good', () => {
	const settle = async (photo: Record<string, unknown> | null, moved = true) => {
		const failProcessing = vi.fn(async () => moved);
		const assets = { findById: async () => photo } as unknown as Pick<MediaAssetRepository, 'findById'>;
		const settled = await settleFailedPhoto({ assets, waiting: { failProcessing } }, 'a1', 'storage away');
		return { settled, asked: failProcessing.mock.calls };
	};
	const failed = { updatedAt: ago(1), derivatives: [], processing: { state: 'failed', processedAt: null } };
	const making = [{ state: 'making' }];
	const cut = {
		...failed,
		processing: { ...failed.processing, state: 'queued' },
		cutFrom: { assetId: 'a0' },
		versions: making,
	};

	it.each([
		['with a version being made', { ...failed, versions: making }],
		['that had its pictures', { ...failed, derivatives: [{ role: 'card' }] }],
		['that is a cut still waiting for its square', cut],
	])('ends one %s, unless something moved it', async (_which, photo) => {
		expect(await settle(photo)).toEqual({ settled: true, asked: [['a1', ago(1), 'storage away']] });
		expect((await settle(photo, false)).settled).toBe(false);
	});

	it.each([
		['is gone', null],
		['has no time of its last change', { ...failed, versions: making, updatedAt: undefined }],
		['is ready', { ...failed, processing: { state: 'ready', processedAt: ago(1) }, versions: making }],
		[
			'a worker still holds',
			{ ...failed, processing: { state: 'processing', processedAt: null }, versions: making },
		],
		['waits for its first turn', { ...cut, cutFrom: null }],
		['failed at once, with nothing being made', { ...failed, versions: [{ state: 'failed' }] }],
		['failed at once and never had versions', failed],
	])('leaves one alone that %s', async (_which, photo) => {
		expect(await settle(photo)).toEqual({ settled: false, asked: [] });
	});
});
