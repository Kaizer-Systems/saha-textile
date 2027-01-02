import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';

import { istDay, todayInIndia } from '@saha-textile/core-domain/days';
import { provideTanStackQuery, QueryClient } from '@tanstack/angular-query-experimental';
import { describe, expect, it, vi } from 'vitest';

import { runtimeConfig } from '@core/config/runtime-config';

import { bellLine, BellReads } from './bell-reads';

/** What the signed-in person read in the bell, as the server keeps it ("Mark all as read", approved 22 Dec 2026). */

const url = `${runtimeConfig.apiUrl}/admin/bell/read`;
const turn = () => new Promise((resolve) => setTimeout(resolve, 0));

async function open() {
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		providers: [
			provideHttpClient(),
			provideHttpClientTesting(),
			provideTanStackQuery(new QueryClient({ defaultOptions: { queries: { retry: false } } })),
		],
	});
	const reads = TestBed.inject(BellReads);
	const http = TestBed.inject(HttpTestingController);
	TestBed.tick();
	await turn();
	const asked = http.expectOne({ method: 'GET', url });
	return { reads, http, asked };
}

describe('what was read in the bell', () => {
	it('says nothing until the server answered, then knows each line by the number it said', async () => {
		const { reads, asked } = await open();
		expect([reads.ready(), reads.counts().size]).toEqual([false, 0]);
		asked.flush({ lines: [{ line: 'worklist', count: 15 }] });
		await vi.waitFor(() => expect(reads.ready()).toBe(true));
		expect([14, 15, 16].map((count) => reads.isRead({ line: 'worklist', count }))).toEqual([true, true, false]);
		expect(reads.isRead({ line: 'storage', count: 90 })).toBe(false);
	});

	it('treats every line as unread when the server could not say', async () => {
		const { reads, asked } = await open();
		asked.flush(null, { status: 500, statusText: 'Down' });
		await vi.waitFor(() => expect(reads.ready()).toBe(true));
		expect(reads.isRead({ line: 'worklist', count: 1 })).toBe(false);
	});

	it('marks lines and keeps what the server answers, asks nothing for no line, and stays as it was when refused', async () => {
		const { reads, http, asked } = await open();
		asked.flush({ lines: [] });
		await vi.waitFor(() => expect(reads.ready()).toBe(true));
		await reads.mark([]);
		http.expectNone({ method: 'POST', url });
		const line = { line: 'stock-late-po_1', count: 1 };
		const marking = reads.mark([line]);
		const sent = http.expectOne({ method: 'POST', url });
		expect(sent.request.body).toEqual({ lines: [line] });
		sent.flush({ lines: [line] });
		await marking;
		await vi.waitFor(() => expect(reads.isRead(line)).toBe(true));

		const other = { line: 'worklist', count: 2 };
		const refused = reads.mark([other]);
		http.expectOne({ method: 'POST', url }).flush(null, { status: 503, statusText: 'Busy' });
		await refused;
		expect([reads.isRead(line), reads.isRead(other)]).toEqual([true, false]);

		const many = Array.from({ length: 230 }, (_, n) => ({ line: `stock-late-${n}`, count: 1 }));
		void reads.mark(many);
		expect(http.expectOne({ method: 'POST', url }).request.body.lines).toHaveLength(200);
	});

	it('names each line by what it is about, with the number it says', () => {
		expect(bellLine.stock({ id: 'approvals', count: 3 })).toEqual({ line: 'stock-approvals', count: 3 });
		expect(bellLine.stock({ id: 'late-po_1', count: null })).toEqual({ line: 'stock-late-po_1', count: 1 });
		// The same draft sent for review again is another line.
		const review = (at: string) => bellLine.review({ layoutId: 'lay_1', at }).line;
		expect(review('2026-12-22T00:00:00.000Z')).not.toBe(review('2026-12-23T00:00:00.000Z'));
		expect(bellLine.check({ layoutId: 'lay_2', problems: 6 })).toEqual({ line: 'page-check-lay_2', count: 6 });
		expect(bellLine.note({ id: '7' })).toEqual({ line: 'note-7', count: 1 });
		// A file that is brought in: each state it comes to is news, and fewer rows to answer are not.
		const file = (over: Partial<Parameters<typeof bellLine.import>[0]> = {}) =>
			bellLine.import({ id: 'imp_1', run: 5, open: 3, waiting: null, ...over });
		expect(file()).toEqual({ line: 'import-imp_1-5-open', count: 1 });
		expect(file({ open: 1 })).toEqual(file());
		expect(file({ open: 0 })).toEqual({ line: 'import-imp_1-5', count: 1 });
		expect(file({ open: 0, run: 6 })).toEqual({ line: 'import-imp_1-6', count: 1 });
		const waiting = { since: '', missingBytes: 900, again: '', times: 1 };
		expect(file({ open: 0, waiting: { ...waiting, for: 'room' } }).line).toBe('import-imp_1-5-room');
		expect(file({ open: 0, waiting: { ...waiting, for: 'again' } }).line).toBe('import-imp_1-5');
		// A deleted language's reminder is news again after every 30 days.
		const ago = (days: number) => new Date(Date.parse(`${todayInIndia()}T06:00:00.000Z`) - days * 86_400_000);
		const count = (days: number) =>
			bellLine.language({ code: 'hi', deletedAt: `${istDay(ago(days))}T06:00:00.000Z` }).count;
		expect([30, 59, 60].map(count)).toEqual([1, 1, 2]);
	});
});
