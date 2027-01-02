import type { MediaAsset } from '@saha-textile/contracts';
import type { StuckWork } from '@saha-textile/core-domain';
import { describe, expect, it, vi } from 'vitest';

import { StuckPhotoWork } from '../src/media/stuck-photo-work';

/** Work on photos that failed as often as it is tried, as rows of the Worklist. */

const at = (day: number) => `2027-01-0${day}T06:00:00.000Z`;
const work = (over: Partial<StuckWork>): StuckWork => ({
	type: 'reprocess',
	reason: 'primary',
	records: 1,
	since: at(1),
	first: [{ recordId: 'med_1', since: at(1) }],
	...over,
});
const PHOTOS: Record<string, Partial<MediaAsset>> = {
	med_1: { displayName: 'Red silk saree', slug: 'red-silk' },
	med_2: { slug: 'green-border' },
	med_trash: { displayName: 'Old border', slug: 'old', trashedAt: at(1) },
	med_going: { displayName: 'Going', slug: 'going', deletedAt: at(1) },
};
const rowsOf = (...stuck: StuckWork[]) => {
	const stuckWork = vi.fn(async () => stuck);
	const photos = { findById: async (id: string) => (PHOTOS[id] as MediaAsset | undefined) ?? null };
	return { stuckWork, rows: new StuckPhotoWork({ stuckWork }, photos).worklistRows() };
};

describe('stuck work on photos', () => {
	it('has a row for each of a few photos, which opens the photo while it exists', async () => {
		const first = ['med_1', 'med_2', 'med_trash', 'med_going', 'med_gone'].map((recordId, day) => ({
			recordId,
			since: at(day + 1),
		}));
		const { stuckWork, rows } = rowsOf(work({ records: 5, first }));
		const found = await rows;
		expect(stuckWork).toHaveBeenCalledWith('media_job', 5);
		expect(found[0]).toEqual({
			id: 'photo_work_stuck:sharing:med_1',
			kind: 'photo_work_stuck',
			needs: 'check',
			area: 'content',
			params: { what: 'sharing', name: 'Red silk saree' },
			askedBy: null,
			since: at(1),
			open: { path: ['/media'], query: { q: 'Red silk saree' } },
			answerable: false,
		});
		expect(found.slice(1).map(({ params, since, open }) => [params['name'], since, open.query])).toEqual([
			['green-border', at(2), { q: 'green-border' }],
			['Old border', at(3), { view: 'trash', q: 'Old border' }],
			['', at(4), {}],
			['', at(5), {}],
		]);
	});

	it('is one row with the number when it is more than a few, and for files that belong to nothing any more', async () => {
		const { rows } = rowsOf(
			work({ reason: 'slug', records: 100 }),
			work({ type: 'delete-objects', reason: null, records: 1, since: at(2) }),
		);
		expect((await rows).map(({ id, params, since, open }) => [id, params, since, open.query])).toEqual([
			['photo_work_stuck:name', { what: 'name', count: 100 }, at(1), {}],
			['photo_work_stuck:files', { what: 'files', count: 1 }, at(2), {}],
		]);
	});

	it('names a swatch and a private file, and nothing for a page that is only asked for', async () => {
		const { rows } = rowsOf(
			work({ type: 'drop-cut', reason: null }),
			work({ type: 'purge', reason: null }),
			work({ type: 'page-warm', reason: null }),
		);
		expect((await rows).map(({ id }) => id)).toEqual([
			'photo_work_stuck:swatch:med_1',
			'photo_work_stuck:private:med_1',
		]);
	});
});
