import { describe, expect, it, vi } from 'vitest';

import { browseParts, MEDIA_PART } from './browse-parts';

import type { MediaBrowseQuery, MediaBrowseResponse } from './media-library.gateway';

/** A view of the media library that grows as it is scrolled: none left out, none twice, whatever others do meanwhile. */
const names = (count: number, from = 0) =>
	Array.from({ length: count }, (_, i) => `med_${String(i + from).padStart(4, '0')}`);

/** A library as the server hands it over; `after(n)` runs once the n-th request has been answered. */
function library(ids: string[], after: (asked: number) => void = () => undefined) {
	const asked: Array<[number, number]> = [];
	const read = vi.fn(async (query: Partial<MediaBrowseQuery>) => {
		const { page = 1, pageSize = 60 } = query;
		asked.push([page, pageSize]);
		const answer = {
			folder: null,
			breadcrumb: [],
			folders: [{ id: 'fld_w' }],
			files: ids.slice((page - 1) * pageSize, page * pageSize).map((id) => ({ id })),
			total: ids.length,
			page,
			pageSize,
			starredBy: {},
		} as unknown as MediaBrowseResponse;
		after(asked.length);
		return answer;
	});
	return { ids, read, asked };
}
const idsOf = (view: MediaBrowseResponse) => view.files.map((file) => file.id);

describe('a view read as far as it is scrolled', () => {
	it('is its first part alone, with how many files the view holds', async () => {
		const { read, asked } = library(names(450));
		const view = await browseParts(read, { view: 'folder', search: 'red' }, 1);
		expect(idsOf(view)).toEqual(names(MEDIA_PART));
		expect(view.total).toBe(450);
		expect(asked).toEqual([[1, MEDIA_PART]]);
		expect(read).toHaveBeenCalledWith({ view: 'folder', search: 'red', page: 1, pageSize: MEDIA_PART });
	});

	it('gets its next part and the file before it, and nothing it already holds', async () => {
		const { read, asked } = library(names(450));
		const first = await browseParts(read, {}, 1);
		asked.length = 0;
		const second = await browseParts(read, {}, 2, first);
		expect(idsOf(second)).toEqual(names(400));
		expect(second.folders).toHaveLength(1);
		expect(asked).toEqual([
			[2, MEDIA_PART],
			[MEDIA_PART, 1],
		]);
		expect(idsOf(await browseParts(read, {}, 3, second))).toEqual(names(450));
	});

	it('is read whole, every part of it, when nothing of it is held, and stops at its end', async () => {
		const { read, asked } = library(names(250));
		expect(idsOf(await browseParts(read, {}, 9))).toEqual(names(250));
		expect(asked).toHaveLength(3);
	});

	it('leaves none out when a file on the screen was deleted before the next part', async () => {
		const { ids, read } = library(names(450));
		const first = await browseParts(read, {}, 1);
		ids.splice(7, 1);
		const view = await browseParts(read, {}, 2, first);
		expect(idsOf(view)).toEqual(
			names(450)
				.filter((id) => id !== 'med_0007')
				.slice(0, 400),
		);
	});

	it('brings none twice when a file was added before the next part', async () => {
		const { ids, read } = library(names(450, 1));
		const first = await browseParts(read, {}, 1);
		ids.unshift('med_0000');
		expect(idsOf(await browseParts(read, {}, 2, first))).toEqual(names(400));
	});

	it('leaves none out when one file was deleted and another added, so that the count is the same', async () => {
		const { ids, read } = library(names(450));
		const first = await browseParts(read, {}, 1);
		ids.splice(3, 1);
		ids.push('med_9999');
		const view = await browseParts(read, {}, 2, first);
		expect(idsOf(view)).toEqual(ids.slice(0, 400));
	});

	it('sees a file that goes while the parts are being read', async () => {
		const held = names(450);
		const { ids, read } = library(held, (asked) => {
			// Between the first part and the second.
			if (asked === 1) held.splice(0, 1);
		});
		expect(idsOf(await browseParts(read, {}, 2))).toEqual(ids.slice(0, 400));
	});

	it('is read again when a file on the screen comes a second time from further down', async () => {
		const { ids, read } = library(names(450));
		const first = await browseParts(read, {}, 1);
		// Renamed by someone else, one goes down past the end of the first part and one comes up: the edge looks the same.
		[ids[5], ids[300]] = [ids[300] as string, ids[5] as string];
		const view = await browseParts(read, {}, 2, first);
		expect(idsOf(view)).toEqual(ids.slice(0, 400));
		expect(new Set(idsOf(view)).size).toBe(400);
	});

	it('is read again when a part came short of its count, because a file went at that very moment', async () => {
		const { ids, read } = library(names(450));
		const whole = await browseParts(read, {}, 3);
		const short = { ...whole, files: whole.files.slice(0, 449) };
		expect(idsOf(await browseParts(read, {}, 4, short))).toEqual(ids);
	});

	it('is read from its start after a change to the library, as long as it was', async () => {
		const { ids, read, asked } = library(names(650));
		const two = await browseParts(read, {}, 2);
		ids.splice(10, 5);
		asked.length = 0;
		expect(idsOf(await browseParts(read, {}, 3, two, true))).toEqual(ids.slice(0, 600));
		expect(asked[0]).toEqual([1, MEDIA_PART]);
	});

	it('stays as it is on the screen when its next part cannot be read, or the library never holds still', async () => {
		const { read } = library(names(450));
		const first = await browseParts(read, {}, 1);
		const down = vi.fn(() => Promise.reject(new Error('down')));
		await expect(browseParts(down, {}, 2, first)).resolves.toEqual(first);
		const held = names(450);
		const moving = library(held, () => void held.shift());
		expect(idsOf(await browseParts(moving.read, {}, 2, first))).toEqual(names(MEDIA_PART));
	});

	it('fails with the server’s own reason when there is nothing on the screen yet, and never reads without end', async () => {
		const down = vi.fn(() => Promise.reject(new Error('down')));
		await expect(browseParts(down, {}, 1)).rejects.toThrow('down');
		const held = names(450);
		const moving = library(held, () => void held.shift());
		await expect(browseParts(moving.read, {}, 2)).rejects.toThrow('list_changed');
		expect(moving.asked).toHaveLength(9);
	});
});
