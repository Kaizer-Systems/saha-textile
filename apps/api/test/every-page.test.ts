import { describe, expect, it, vi } from 'vitest';

import { everyPage } from '../src/common/every-page';

const rows = (count: number, from = 0) => Array.from({ length: count }, (_, at) => ({ id: `r${from + at}` }));
const listOf = (all: { id: string }[]) =>
	vi.fn(async ({ page, pageSize }: { page: number; pageSize: number }) => ({
		items: all.slice((page - 1) * pageSize, page * pageSize),
		total: all.length,
	}));

describe('every page of a list', () => {
	it('brings all of them in the list’s order, and asks no more than it needs', async () => {
		const all = rows(450);
		const read = listOf(all);
		expect(await everyPage(read)).toEqual(all);
		expect(read).toHaveBeenCalledTimes(3);
	});

	it('reads one page of a short list and of an empty one', async () => {
		for (const all of [rows(200), rows(3), []]) {
			const read = listOf(all);
			expect(await everyPage(read)).toEqual(all);
			expect(read).toHaveBeenCalledTimes(1);
		}
	});

	it('keeps a row once when a new one pushed it on to the next page', async () => {
		const all = rows(250);
		const found = await everyPage(async ({ page }) => {
			const now = page === 1 ? all : [{ id: 'new' }, ...all];
			return { items: now.slice((page - 1) * 200, page * 200), total: now.length };
		});
		expect(found).toEqual(all);
	});

	it('ends when a page brings nothing new, whatever the count says', async () => {
		const read = vi.fn(async () => ({ items: rows(2), total: 1_000 }));
		expect(await everyPage(read)).toEqual(rows(2));
		expect(read).toHaveBeenCalledTimes(2);
	});
});
