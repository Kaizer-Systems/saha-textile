import { of } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { refusalCode } from '@core/accounts/books-refusal';

import { ExportRefusal, LIST_READS, TURNS_WAITED, everyItem, everyRow } from './every-row';
import { refusedOnce, tooManyCalls } from './too-many-calls.testing';

/** The reader behind every export of a list the server hands over a page at a time. */

const id = (row: { id: string }) => row.id;
const rowsOf = (...ids: string[]) => ids.map((key) => ({ id: key }));

/** A list of `size` a page, as it stands at each read: `at` gives the list for the n-th read. */
const list = (at: (read: number) => string[], size = 2) => {
	let read = 0;
	return vi.fn(async (page: number) => {
		read += 1;
		const now = at(read);
		return { rows: rowsOf(...now.slice((page - 1) * size, page * size)), total: now.length };
	});
};

describe('every row of a list, page after page', () => {
	it('reads until the total is reached, in the list’s own order, and one page only when that holds it all', async () => {
		const read = list(() => ['e', 'd', 'c', 'b', 'a']);
		expect((await everyRow(read, id)).map(id)).toEqual(['e', 'd', 'c', 'b', 'a']);
		expect(read.mock.calls.map(([page]) => page)).toEqual([1, 2, 3]);
		const short = list(() => ['a', 'b']);
		expect(await everyRow(short, id)).toHaveLength(2);
		expect(short).toHaveBeenCalledTimes(1);
		const none = list(() => []);
		expect(await everyRow(none, id)).toEqual([]);
		expect(none).toHaveBeenCalledTimes(1);
	});

	it('keeps each row once when rows are added at the top while it reads, and loses none', async () => {
		// Before the second page is read, "f" and "g" come in above: "d" moves down and is met again.
		const read = list((n) => (n === 1 ? ['e', 'd', 'c', 'b', 'a'] : ['g', 'f', 'e', 'd', 'c', 'b', 'a']));
		expect((await everyRow(read, id)).map(id)).toEqual(['e', 'd', 'c', 'b', 'a']);
		expect(read.mock.calls.map(([page]) => page)).toEqual([1, 2, 3, 4]);
	});

	it('takes a row added below its place, where the list has it', async () => {
		const read = list((n) => (n === 1 ? ['a', 'b', 'c'] : ['a', 'b', 'c', 'd']));
		expect((await everyRow(read, id)).map(id)).toEqual(['a', 'b', 'c', 'd']);
	});

	it('reads the list again from its start when a row left it, since another may have slipped past', async () => {
		// "e" is taken away after the first page: "c" moves up on to the page already read.
		const read = list((n) => (n === 1 ? ['e', 'd', 'c', 'b', 'a'] : ['d', 'c', 'b', 'a']));
		expect((await everyRow(read, id)).map(id)).toEqual(['d', 'c', 'b', 'a']);
		expect(read.mock.calls.map(([page]) => page)).toEqual([1, 2, 1, 2]);
	});

	it('gives up, with no rows at all, on a list that never holds what it says it holds', async () => {
		const read = vi.fn(async (page: number) => ({ rows: page === 1 ? rowsOf('a') : [], total: 9 }));
		await expect(everyRow(read, id)).rejects.toThrow(ExportRefusal);
		expect(read).toHaveBeenCalledTimes(LIST_READS * 2);
	});

	it('fails with the server’s own reason when a page can’t be read', async () => {
		const down = new Error('down');
		const read = vi.fn(async (page: number) => {
			if (page === 2) throw down;
			return { rows: rowsOf('a', 'b'), total: 4 };
		});
		await expect(everyRow(read, id)).rejects.toBe(down);
		expect(read).toHaveBeenCalledTimes(2);
	});

	it('ends on a server that gives the same page again and again, instead of asking for ever', async () => {
		const read = vi.fn(async () => ({ rows: rowsOf('a', 'b'), total: 4 }));
		await expect(everyRow(read, id)).rejects.toThrow('list_changed');
		expect(read).toHaveBeenCalledTimes(2 * LIST_READS);
	});

	it('refuses in the shape the API refuses in, so the same words are found', () => {
		expect(refusalCode(new ExportRefusal('export_too_large'))).toBe('export_too_large');
	});

	it('reads a list that answers with items and a total, its rows told apart by their id', async () => {
		const read = vi.fn((page: number) => of({ items: rowsOf(page === 1 ? 'b' : 'a'), total: 2 }));
		expect((await everyItem(read)).map(id)).toEqual(['b', 'a']);
		expect(read.mock.calls).toEqual([[1], [2]]);
	});
});

describe('a list read for an export, when the API takes no more calls for now', () => {
	beforeEach(() => void vi.useFakeTimers());
	afterEach(() => void vi.useRealTimers());

	/** What came of a reading and how long it took, in seconds; no reading here waits longer than an hour. */
	const outcome = async (reading: Promise<unknown>) => {
		const from = Date.now();
		const done = reading.then(
			(rows) => ({ rows, seconds: (Date.now() - from) / 1000 }),
			(error: unknown) => ({ error, seconds: (Date.now() - from) / 1000 }),
		);
		await vi.advanceTimersByTimeAsync(3_600_000);
		return done;
	};
	/** Three pages of two; a page is refused as often as `refusals` says, asking for 20 seconds each time. */
	const refusing = (refusals: Record<number, number>) => {
		const asked = new Map<number, number>();
		return vi.fn(async (page: number) => {
			asked.set(page, (asked.get(page) ?? 0) + 1);
			if ((asked.get(page) ?? 0) <= (refusals[page] ?? 0)) throw tooManyCalls(20);
			return { rows: rowsOf(...['a', 'b', 'c', 'd', 'e'].slice((page - 1) * 2, page * 2)), total: 5 };
		});
	};
	const whole = rowsOf('a', 'b', 'c', 'd', 'e');

	it('waits as long as the answer says and asks for the same page again: no row is lost and none comes twice', async () => {
		const read = refusing({ 2: 1 });
		expect(await outcome(everyRow(read, id, { waits: true }))).toEqual({ rows: whole, seconds: 20 });
		expect(read.mock.calls).toEqual([[1], [2], [2], [3]]);
	});

	it('waits a few times in a row, counted anew for each page', async () => {
		const read = refusing({ 1: TURNS_WAITED, 2: TURNS_WAITED, 3: TURNS_WAITED });
		const seconds = 3 * TURNS_WAITED * 20;
		expect(await outcome(everyRow(read, id, { waits: true }))).toEqual({ rows: whole, seconds });
	});

	it('fails with the API’s own refusal when a page is refused after the last wait too', async () => {
		const read = refusing({ 2: TURNS_WAITED + 1 });
		const { seconds, ...rest } = await outcome(everyRow(read, id, { waits: true }));
		expect([seconds, rest]).toEqual([TURNS_WAITED * 20, { error: expect.objectContaining({ status: 429 }) }]);
		expect(read).toHaveBeenCalledTimes(1 + TURNS_WAITED + 1);
	});

	it('waits for nothing but too many calls', async () => {
		const down = new Error('down');
		const read = vi.fn(async () => Promise.reject(down));
		expect(await outcome(everyRow(read, id, { waits: true }))).toEqual({ error: down, seconds: 0 });
		expect(read).toHaveBeenCalledOnce();
	});

	it('leaves a screen that needs the list to say so at once', async () => {
		const read = refusing({ 2: 1 });
		const { seconds, ...rest } = await outcome(everyRow(read, id));
		expect([seconds, rest]).toEqual([0, { error: expect.objectContaining({ status: 429 }) }]);
		expect(read).toHaveBeenCalledTimes(2);
	});

	it('does the same for a list that answers with items and a total', async () => {
		const part = (page: number) => of({ items: rowsOf(page === 1 ? 'b' : 'a'), total: 2 });
		const isSecond = (page: number) => page === 2;
		const waiting = everyItem(refusedOnce(isSecond, part), { waits: true });
		expect(await outcome(waiting)).toEqual({ rows: rowsOf('b', 'a'), seconds: 0 });
		expect(await outcome(everyItem(refusedOnce(isSecond, part)))).toMatchObject({ error: { status: 429 } });
	});
});
