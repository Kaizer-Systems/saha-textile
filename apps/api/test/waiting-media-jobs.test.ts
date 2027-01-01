import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { FollowingMediaJob } from '../src/infra/waiting-media-jobs';
import { mediaJobsInMemory, wholeRound } from './waiting-messages-copy';

const SIZES: FollowingMediaJob = { type: 'reprocess', assetId: 'med_first', reason: 'primary' };
const OLD_CUT: FollowingMediaJob = { type: 'drop-cut', assetId: 'med_cut' };
const STEP = { step: 'of the save' };

/** Jobs for the image worker that follow a save: kept with it, handed over after it, and waiting while Redis is away. */
describe('the image worker’s jobs that follow a save', () => {
	let photo: { servesAsPrimary: boolean } | null;
	let away: boolean;
	let taken: unknown[];
	let made: ReturnType<typeof mediaJobsInMemory>;
	const queue = {
		enqueue: async (job: unknown) => {
			if (away) throw new Error('Redis did not answer within 2000 ms');
			taken.push(job);
		},
	};
	const rows = () => [...made.waiting.rows.values()];
	/** Later than every hold; the round of any copy. */
	const nextRound = () => {
		for (const row of rows()) row.heldUntil = 0;
		return made.waiting.service.round(wholeRound);
	};

	beforeEach(() => {
		[photo, away, taken] = [{ servesAsPrimary: false }, false, []];
		made = mediaJobsInMemory(queue, { findById: async () => photo });
	});

	it('writes each down in the step, by id alone, and hands it over after it', async () => {
		const add = vi.spyOn(made.waiting.repository, 'add');
		const kept = await made.service.keep([SIZES, OLD_CUT], STEP);
		expect(add.mock.calls.map(([, , context]) => context)).toEqual([STEP, STEP]);
		expect(rows()).toMatchObject([
			{ id: 'media_job:reprocess:med_first', kind: 'media_job', recordId: 'med_first' },
			{ id: 'media_job:drop-cut:med_cut', kind: 'media_job', recordId: 'med_cut' },
		]);
		expect(taken).toEqual([]);
		await made.service.send(kept);
		expect(taken).toEqual(expect.arrayContaining([SIZES, OLD_CUT]));
		expect(rows()).toEqual([]);
	});

	it('leaves them waiting while Redis is away, and hands each over once when it is back', async () => {
		away = true;
		const kept = await made.service.keep([SIZES, OLD_CUT], undefined);
		await made.service.send(kept);
		await nextRound();
		// Not counted as a fault of its own, so it is never given up however long Redis is away.
		expect(rows()).toMatchObject([{ stops: 0 }, { stops: 0 }]);
		away = false;
		await nextRound();
		await nextRound();
		expect(taken).toEqual([SIZES, OLD_CUT]);
		expect(rows()).toEqual([]);
	});

	it.each([
		['has them by then', { servesAsPrimary: true }],
		['has gone', null],
	])('asks for no sizes of a photo that %s', async (_why, now) => {
		const kept = await made.service.keep([SIZES], STEP);
		photo = now;
		await made.service.send(kept);
		expect([taken, rows()]).toEqual([[], []]);
	});
});
