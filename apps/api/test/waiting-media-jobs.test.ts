import { Logger } from '@nestjs/common';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { type FollowingMediaJob, WaitingMediaJobs, askWorker } from '../src/infra/waiting-media-jobs';
import { WaitingMessages } from '../src/infra/waiting-messages';
import { rowsGoWithTheirJobs } from '../src/worker/waiting-rows';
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
const HOUR = 3_600_000;
type Taken = { type: string; waits?: { id: string; request: string } };

/** Jobs for the image worker that follow a save: kept with it, handed over after it, and waiting while Redis is away. */
describe('the image worker’s jobs that follow a save', () => {
	let photo: { slug: string; derivatives: object[]; deletedAt?: string } | null;
	let away: boolean;
	let taken: Taken[];
	let made: ReturnType<typeof mediaJobsInMemory>;
	const queue = {
		enqueue: vi.fn(async (job: unknown, _options?: { delayMs?: number }) => {
			if (away) throw AWAY;
			taken.push(job as Taken);
		}),
	};
	/** The jobs as they name their work, without their rows. */
	const work = () => taken.map(({ waits: _row, ...job }) => job);
	/** The worker does what it was given, as far as it can: `did` answers what became of each. */
	const worker = async (did: (job: Taken) => Promise<unknown> = async () => 'done') => {
		const types = ['reprocess', 'drop-cut', 'delete-objects', 'purge', 'page-warm'];
		const handlers = Object.fromEntries(types.map((type) => [type, did]));
		const wrapped = rowsGoWithTheirJobs(handlers as never, made.waiting.repository, () => undefined);
		for (const job of taken.splice(0)) await (wrapped as never as Record<string, typeof did>)[job.type]?.(job);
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
		[photo, away, taken] = [{ slug: 'blue', derivatives: [RED] }, false, []];
		queue.enqueue.mockClear();
		made = mediaJobsInMemory(queue, { findById: async () => photo });
	});

	it('writes each down in the step without an end, hands it over after it, and keeps its row until the work is done', async () => {
		const add = vi.spyOn(made.waiting.repository, 'add');
		const kept = await made.service.keep(EVERY, STEP);
		expect(add.mock.calls.map(([, times, context]) => [times.sendWithinMs, context])).toEqual(
			EVERY.map(() => [null, STEP]),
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
		expect(work()).toEqual(expect.arrayContaining(handed));
		// Each job names its row, by which the worker takes it off.
		const names = rows().map(({ id, request }) => ({ id, request }));
		expect(taken.map(({ waits }) => waits)).toEqual(expect.arrayContaining(names));
		// Redis has them: a round before the hour is over asks for none of them again.
		await made.waiting.service.round(wholeRound);
		expect([taken.length, rows().length]).toEqual([EVERY.length, EVERY.length]);
		await worker();
		expect(rows()).toEqual([]);
	});

	it('asks again for what Redis lost, an hour after it was handed over, and then no more', async () => {
		vi.useFakeTimers({ now: new Date('2026-11-17T12:00:00.000Z'), toFake: ['Date'] });
		await made.service.send(await made.service.keep(EVERY, STEP));
		const first = [...taken];
		// Redis comes back empty: what it had been given is gone, and no worker ever saw it.
		taken = [];
		vi.setSystemTime(Date.now() + HOUR - 1);
		await made.waiting.service.round(wholeRound);
		expect(taken).toEqual([]);
		vi.setSystemTime(Date.now() + 3_001);
		await made.waiting.service.round(wholeRound);
		expect(taken).toHaveLength(EVERY.length);
		// The same requests as before, so a queue that still has one of them keeps one job.
		expect(taken).toEqual(expect.arrayContaining(first));
		await worker();
		vi.setSystemTime(Date.now() + 2 * HOUR);
		await made.waiting.service.round(wholeRound);
		vi.useRealTimers();
		expect([taken, rows()]).toEqual([[], []]);
	});

	it('takes nothing off for a later request when the work of an earlier one is done', async () => {
		photo = { slug: 'blue', derivatives: [RED] };
		await made.service.send(await made.service.keep([NEW_NAME], STEP));
		// The name is changed once more, in a step of its own, while the worker has the first job.
		const second = await made.service.keep([NEW_NAME], STEP);
		await worker();
		expect(rows()).toMatchObject([{ request: second[0]?.request }]);
		await made.service.send(second);
		await worker();
		expect(rows()).toEqual([]);
	});

	it('keeps one page and moment one request, however often its schedule is saved', async () => {
		const [first, again] = [await made.service.keep([SWITCH], STEP), await made.service.keep([SWITCH], STEP)];
		expect(first[0]?.request).toBe(again[0]?.request);
		expect(rows()).toHaveLength(1);
	});

	describe('while two releases run beside each other', () => {
		it('finds the work done by an older worker, which leaves the row: the repeat does nothing and takes it off', async () => {
			await made.service.send(await made.service.keep([NEW_NAME, GONE], STEP));
			// The older worker knows nothing of rows: the photo has its new name, the files are gone, both rows stand.
			taken = [];
			photo = { slug: 'red', derivatives: [RED] };
			expect(rows()).toHaveLength(2);
			await nextRound();
			// The name needs no job any more; the files are asked about once more, and have gone.
			expect(work()).toEqual([GONE]);
			await worker(async () => ({ deleted: 0, waiting: 0 }));
			expect(rows()).toEqual([]);
		});

		it('does the work of a row an older copy has already taken off', async () => {
			const kept = await made.service.keep([GONE], STEP);
			await made.service.send(kept);
			await made.waiting.repository.remove(kept[0]?.id ?? '');
			const did = vi.fn(async () => ({ deleted: 1, waiting: 0 }));
			await worker(did);
			expect(did).toHaveBeenCalledOnce();
			expect(rows()).toEqual([]);
		});

		it('hands over the row an older copy wrote, and takes it off as that copy would', async () => {
			const old = {
				id: 'media_job:drop-cut:med_cut',
				kind: 'media_job',
				recordId: 'med_cut',
				about: { type: 'drop-cut' },
			};
			made.waiting.rows.set(old.id, { ...old, heldUntil: 0, stops: 0 } as never);
			await nextRound();
			expect(taken).toEqual([OLD_CUT]);
			expect(rows()).toEqual([]);
		});
	});

	it('waits with a photo that is deleted and may be put back, and asks for nothing of one that has gone', async () => {
		photo = { slug: 'blue', derivatives: [RED], deletedAt: '2026-11-17T10:00:00.000Z' };
		await made.service.send(await made.service.keep([SIZES, NEW_NAME], STEP));
		expect([taken, rows().length]).toEqual([[], 2]);
		photo = { slug: 'blue', derivatives: [RED] };
		await nextRound();
		expect(taken).toHaveLength(2);
	});

	it('keeps work that can’t even be handed over, says why, and tries it again a day later', async () => {
		const error = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
		const broken = mediaJobsInMemory(queue, { findById: async () => Promise.reject(new Error('no such index')) });
		await broken.service.send(await broken.service.keep([SIZES], STEP));
		const [row] = broken.waiting.rows.values();
		for (let round = 0; round < 4 && row; round += 1) {
			row.heldUntil = 0;
			await broken.waiting.service.round(wholeRound);
		}
		error.mockRestore();
		expect(row).toMatchObject({ stops: 5, seen: true, stuck: 'no such index' });
		expect(((row?.heldUntil ?? 0) - Date.now()) / HOUR).toBeCloseTo(24, 1);
	});

	it('sends a message and a later save’s work before it looks again at the thousands an import left', async () => {
		const order: string[] = [];
		const list = new WaitingMessages(made.waiting.repository);
		new WaitingMediaJobs(
			list,
			{ enqueue: async (job) => void order.push(job.waits?.id ?? '') },
			{
				findById: async () => photo as never,
			},
		);
		list.onSend('order', async ({ id }) => {
			order.push(id);
			return 'done';
		});
		const row = (id: string, heldUntil: number, more: object) =>
			made.waiting.rows.set(id, {
				id,
				recordId: id,
				about: { type: 'drop-cut' },
				heldUntil,
				stops: 0,
				...more,
			} as never);
		for (let i = 0; i < 500; i += 1)
			row(`media_job:import:${i}`, i, { kind: 'media_job', request: `r${i}`, seen: true });
		row('media_job:saved-later', 1_000, { kind: 'media_job', request: 'late' });
		row('order:1:confirmed', 2_000, { kind: 'order' });
		await list.round(wholeRound);
		expect(order.slice(0, 3)).toEqual(['order:1:confirmed', 'media_job:saved-later', 'media_job:import:0']);
		// So many a round, oldest first; the others follow twenty seconds later.
		expect(order).toHaveLength(202);
		await list.round(wholeRound);
		expect(order).toHaveLength(402);
	});

	it('asks the queue once a round while it is away, and not for every photo of an import', async () => {
		away = true;
		await made.service.keep(
			Array.from({ length: 50 }, (_one, i) => ({ ...OLD_CUT, assetId: `med_${i}` })),
			STEP,
		);
		await nextRound();
		expect(queue.enqueue).toHaveBeenCalledTimes(1);
		away = false;
		await nextRound();
		expect(taken).toHaveLength(50);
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
		await made.waiting.service.round(wholeRound);
		expect(work()).toEqual(handed);
		await worker();
		expect(rows()).toEqual([]);
	});

	it.each([
		['has the name by then', [NEW_NAME], { slug: 'red', derivatives: [RED] }],
		['has gone', [SIZES, NEW_NAME], null],
	])('asks for no files of a photo that %s', async (_why, jobs, now) => {
		const kept = await made.service.keep(jobs, STEP);
		photo = now;
		await made.service.send(kept);
		expect([taken, rows()]).toEqual([[], []]);
	});

	it('asks for the files under a new name also when the photo got a version in between', async () => {
		photo = { slug: 'blue', derivatives: [RED], versions: [{}] } as never;
		await made.service.send(await made.service.keep([NEW_NAME], STEP));
		expect(work()).toEqual([NEW_NAME]);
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
		await made.waiting.service.round(wholeRound);
		// The first is planned for 09:05, so until an hour after that it is waiting and not lost.
		const [first] = rows();
		expect(new Date(first?.heldUntil ?? 0).toISOString()).toBe('2026-11-17T10:05:00.000Z');
		vi.useRealTimers();
		const delays = queue.enqueue.mock.calls.map(([, options]) => options?.delayMs);
		expect(delays).toEqual([300_000, 300_000, undefined]);
		// The worker gets the files alone.
		expect(work()).toEqual([GONE, GONE]);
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
		expect(queue.enqueue).toHaveBeenCalledOnce();
		expect(work()).toEqual([GONE]);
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
