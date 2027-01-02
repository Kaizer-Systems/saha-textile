import { Logger } from '@nestjs/common';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { type FollowingMediaJob, askWorker } from '../src/infra/waiting-media-jobs';
import { mediaJobsInMemory, wholeRound } from './waiting-messages-copy';

const SIZES: FollowingMediaJob = { type: 'reprocess', assetId: 'med_first', reason: 'primary' };
const NEW_NAME: FollowingMediaJob = { type: 'reprocess', assetId: 'med_named', reason: 'slug' };
const OLD_CUT: FollowingMediaJob = { type: 'drop-cut', assetId: 'med_cut' };
const FILES = { keys: ['media/med_gone/a.webp'], urls: ['https://cdn.test/media/med_gone/a.webp'] };
const GONE: FollowingMediaJob = { type: 'delete-objects', ...FILES };
const PRIVATE: FollowingMediaJob = { type: 'purge', assetId: 'med_list', urls: ['https://cdn.test/list.pdf'] };
const SWITCH: FollowingMediaJob = { type: 'page-warm', pageType: 'home', at: '2026-11-17T10:00:00.000Z' };
const EVERY = [SIZES, NEW_NAME, OLD_CUT, GONE, PRIVATE, SWITCH];
const STEP = { step: 'of the save' };
/** A file under the name a photo had before. */
const RED = { role: 'card', storageKey: 'media/med_named/red-card-400w-abcdef01.webp' };
const AWAY = new Error('Redis did not answer within 2000 ms');

/** Jobs for the image worker that follow a save: kept with it, handed over after it, and waiting while Redis is away. */
describe('the image worker’s jobs that follow a save', () => {
	let photo: { servesAsPrimary: boolean; slug: string; derivatives: object[] } | null;
	let away: boolean;
	let taken: unknown[];
	let made: ReturnType<typeof mediaJobsInMemory>;
	const queue = {
		enqueue: vi.fn(async (job: unknown, _options?: { delayMs?: number }) => {
			if (away) throw AWAY;
			taken.push(job);
		}),
	};
	/** What the worker is given: for an address, the address alone. */
	const handed = EVERY.map((job) => (job.type === 'purge' ? { type: job.type, urls: job.urls } : job));
	const rows = () => [...made.waiting.rows.values()];
	/** Later than every hold; the round of any copy. */
	const nextRound = () => {
		for (const row of rows()) row.heldUntil = 0;
		return made.waiting.service.round(wholeRound);
	};

	beforeEach(() => {
		[photo, away, taken] = [{ servesAsPrimary: false, slug: 'blue', derivatives: [RED] }, false, []];
		queue.enqueue.mockClear();
		made = mediaJobsInMemory(queue, { findById: async () => photo });
	});

	it('writes each down in the step, and hands it over after it', async () => {
		const add = vi.spyOn(made.waiting.repository, 'add');
		const kept = await made.service.keep(EVERY, STEP);
		const month = 30 * 24 * 3_600_000;
		expect(add.mock.calls.map(([, times, context]) => [times.sendWithinMs, context])).toEqual(
			EVERY.map(() => [month, STEP]),
		);
		expect(rows()).toMatchObject([
			{ id: 'media_job:primary:med_first', recordId: 'med_first' },
			{ id: 'media_job:slug:med_named', recordId: 'med_named' },
			{ id: 'media_job:drop-cut:med_cut', recordId: 'med_cut' },
			{ recordId: 'media/med_gone/a.webp', files: FILES },
			{ recordId: 'med_list', files: { keys: [], urls: ['https://cdn.test/list.pdf'] } },
			{ id: 'media_job:page-warm:home:2026-11-17T10:00:00.000Z', recordId: 'home' },
		]);
		expect(new Set(rows().map(({ kind }) => kind))).toEqual(new Set(['media_job']));
		expect(taken).toEqual([]);
		await made.service.send(kept);
		expect(taken).toHaveLength(EVERY.length);
		expect(taken).toEqual(expect.arrayContaining(handed));
		expect(rows()).toEqual([]);
	});

	it('leaves them waiting while Redis is away, and hands each over once when it is back', async () => {
		away = true;
		const kept = await made.service.keep(EVERY, undefined);
		await made.service.send(kept);
		await nextRound();
		// Not counted as a fault of its own, so it is never given up however long Redis is away.
		expect(rows().map(({ stops }) => stops)).toEqual(EVERY.map(() => 0));
		away = false;
		await nextRound();
		await nextRound();
		expect(taken).toEqual(handed);
		expect(rows()).toEqual([]);
	});

	it.each([
		['has them by then', { servesAsPrimary: true, slug: 'red', derivatives: [RED] }],
		['has gone', null],
	])('asks for no files of a photo that %s', async (_why, now) => {
		const kept = await made.service.keep([SIZES, NEW_NAME], STEP);
		photo = now;
		await made.service.send(kept);
		expect([taken, rows()]).toEqual([[], []]);
	});

	it('asks for the files under a new name also when the photo got a version in between', async () => {
		photo = { servesAsPrimary: true, slug: 'blue', derivatives: [RED], versions: [{}] } as never;
		await made.service.send(await made.service.keep([NEW_NAME], STEP));
		expect(taken).toEqual([NEW_NAME]);
	});

	it('forgets an address again when the file was public in between', async () => {
		await made.service.keep([PRIVATE], STEP);
		await made.service.keep([PRIVATE], STEP);
		expect(rows()).toHaveLength(2);
	});

	it('asks the shop for a page just after the switch, also when that is still to come', async () => {
		vi.useFakeTimers({ now: new Date('2026-11-17T09:00:00.000Z'), toFake: ['Date'] });
		const ended: FollowingMediaJob = { type: 'page-warm', pageType: 'home', at: '2026-11-17T08:00:00.000Z' };
		await made.service.send(await made.service.keep([SWITCH, ended], STEP));
		vi.useRealTimers();
		const delays = queue.enqueue.mock.calls.map(([, options]) => options?.delayMs);
		expect(delays).toEqual([3_602_000, 2_000]);
	});

	it('lets a file wait that somebody may still be sending, also when Redis took the job late', async () => {
		vi.useFakeTimers({ now: new Date('2026-11-17T09:00:00.000Z'), toFake: ['Date'] });
		const notBefore = '2026-11-17T09:05:00.000Z';
		const later: FollowingMediaJob = { type: 'delete-objects', ...FILES, notBefore };
		await made.service.send(await made.service.keep([later], STEP));
		away = true;
		await made.service.send(await made.service.keep([later], STEP));
		away = false;
		vi.setSystemTime(new Date('2026-11-17T09:07:00.000Z'));
		await nextRound();
		vi.useRealTimers();
		const delays = queue.enqueue.mock.calls.map(([, options]) => options?.delayMs);
		expect(delays).toEqual([300_000, 300_000, 0]);
		// The worker gets the files alone.
		expect(taken).toEqual([GONE, GONE]);
	});

	it('takes the requests of what removes records in a step', async () => {
		const add = vi.spyOn(made.waiting.repository, 'add');
		const asked = made.service.deletionsIn(STEP);
		await asked.queue.enqueue({ type: 'delete-objects', ...FILES }, { delayMs: 300_000 });
		expect(add.mock.calls.map(([, , context]) => context)).toEqual([STEP]);
		expect(asked.rows).toMatchObject([{ files: FILES }]);
		expect(taken).toEqual([]);
		await made.service.send(asked.rows);
		// The record went in that step, so the worker has nothing to wait for.
		expect(queue.enqueue).toHaveBeenCalledExactlyOnceWith({ type: 'delete-objects', ...FILES });
	});

	it.each([
		['a photo', { type: 'process', assetId: 'med_1' } as const, 'process med_1 waits'],
		['a .zip', { type: 'zip', zipId: 'zip_1' } as const, 'zip zip_1 waits'],
	])('says that %s waits whose own record tells of it, and refuses nobody', async (_what, job, said) => {
		const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
		await askWorker(queue, job);
		expect(warn).not.toHaveBeenCalled();
		away = true;
		await askWorker(queue, job);
		expect(warn).toHaveBeenCalledExactlyOnceWith(`${said}: ${AWAY.message}`);
		warn.mockRestore();
	});
});
