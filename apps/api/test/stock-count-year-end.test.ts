import { ConflictException } from '@nestjs/common';
import type { StockCount } from '@saha-textile/contracts';
import { describe, expect, it, vi } from 'vitest';

import { StockCountsService } from '../src/purchasing/stock-counts.service';
import { StockCountsController } from '../src/purchasing/stock.controller';
import { refusalsInWords } from './refusals-in-words';

refusalsInWords('pur_problem_');

/**
 * A count at the year's end (FY 2025-26 V-17, audit 2 A-27; owner-approved 12 Dec 2026, second-pass review): the
 * empty lines confirmed in one logged step, a reason for blank lines on a year-end count, and a count after a year's
 * end booking its differences to the closing year (default) or the new year, the input tax into the first open GST month.
 */

const poster = { userId: 'adm_1', permissions: ['stock_count.post', 'stock.cost', 'stock.approve'] } as never;
const closer = {
	userId: 'adm_1',
	permissions: ['stock_count.post', 'stock.cost', 'stock.approve', 'accounts.lock'],
} as never;
const counter = { userId: 'adm_2', permissions: [] } as never;
const outsider = { userId: 'adm_9', permissions: [] } as never;

const line = (variantId: string, atStart: number, over: Record<string, unknown> = {}) => ({
	variantId,
	productId: `p_${variantId}`,
	sku: `SKU-${variantId}`,
	title: `Item ${variantId}`,
	optionsLabel: '',
	imageUrl: null,
	soldBy: 'piece',
	atStart,
	soldDuring: 0,
	expected: atStart,
	counted: null,
	difference: null,
	valueINR: null,
	note: null,
	countedBy: null,
	countedAt: null,
	recount: false,
	...over,
});
const count = (over: Record<string, unknown> = {}) => ({
	id: 'sc_1',
	number: 'SC/27-28/000001',
	label: 'Whole shop',
	scope: { kind: 'all', categoryIds: [], variantIds: [] },
	locationId: 'loc_bar',
	blind: true,
	counterIds: ['adm_2'],
	counterNames: ['Raju'],
	status: 'counting',
	startedAt: '2027-04-20T04:00:00.000Z',
	startedBy: 'adm_1',
	// Five in the books, nothing, and one below nought.
	lines: [line('v1', 5), line('v2', 0), line('v3', -1)],
	totals: {},
	postedAt: null,
	postedBy: null,
	approvalRequestId: null,
	updatedBy: null,
	zeroLinesConfirmed: null,
	uncountedReason: null,
	yearEnd: null,
	version: 2,
	...over,
});

type Near = {
	year: string;
	yearEnd: string;
	newYear: string;
	days: number;
	within: boolean;
	closed: boolean;
} | null;
const NEAR: Near = {
	year: '2026-27',
	yearEnd: '2027-03-31',
	newYear: '2027-28',
	days: 20,
	within: true,
	closed: false,
};

function build(parts: { found?: Record<string, unknown>; near?: Near; noYearEnd?: boolean } = {}) {
	let current = count(parts.found);
	const counts = {
		findById: vi.fn(async () => current),
		save: vi.fn(async (next: typeof current, version: number | null) => {
			current = { ...next, version: (version ?? 0) + 1 };
			return (version ?? 0) + 1;
		}),
	};
	const stock = {
		movedSince: vi.fn(async () => new Map()),
		openLayers: vi.fn(async () => [
			{ id: 'l1', variantId: 'v1', receivedAt: '2027-01-01', quantityRemaining: 5, unitCostINR: 100 },
		]),
		items: vi.fn(async () => new Map([['v1', { hsnCode: '5407' }]])),
	};
	const support = {
		record: vi.fn(async () => undefined),
		nameOf: async (id: string | null) => (id ? `Name ${id}` : 'Someone'),
		guardStale: async <T>(work: () => Promise<T>) => work(),
		staleConflict: async () => new ConflictException('stale_version'),
		inTransaction: async <T>(work: (context: unknown) => Promise<T>) => work({ session: 'tx' }),
	};
	const writer = {
		layersAt: async <T>(layers: readonly T[]) => [...layers],
		placeOf: async (id: string | null | undefined) => id ?? 'loc_home',
		apply: vi.fn(async () => ({
			layers: [{ layerId: 'l1', quantity: 1, unitCostINR: 100 }],
			touched: [{ layerId: 'l1', quantity: 1 }],
			valueINR: 100,
		})),
	};
	const books = {
		number: vi.fn(async (_context: unknown, at: Date) => `SA/${at.toISOString().slice(0, 10)}`),
		posted: vi.fn(async (..._args: unknown[]) => ({ journalNumber: 'JV/1', itcReversedINR: 5 })),
		inputTaxDay: vi.fn(async () => '2027-04-20'),
	};
	const yearEnd = { nearestYearEnd: vi.fn(async () => (parts.near === undefined ? NEAR : parts.near)) };
	const entries = { settleCountAgain: vi.fn(async () => undefined) };
	const service = new StockCountsService(
		counts as never,
		stock as never,
		{ save: vi.fn(async () => undefined) } as never,
		{} as never,
		writer as never,
		support as never,
		books as never,
		parts.noYearEnd ? null : (yearEnd as never),
		null,
		entries,
	);
	return {
		service,
		counts,
		support,
		books,
		writer,
		yearEnd,
		entries,
		current: () => current as unknown as StockCount,
	};
}

describe('none found for the rest (V-17)', () => {
	it('counts every blank line with nothing in the books as nought in one logged step, never a stocked line', async () => {
		const { service, current, support } = build();
		const done = await service.confirmZeroLines('sc_1', counter);
		expect(current().lines.map((l) => [l.variantId, l.counted, l.countedBy])).toEqual([
			['v1', null, null],
			['v2', 0, 'adm_2'],
			['v3', null, null],
		]);
		expect(current().zeroLinesConfirmed).toMatchObject({ by: 'adm_2', byName: 'Name adm_2', lines: 1 });
		expect(done.version).toBe(3);
		expect(support.record).toHaveBeenCalledWith(
			expect.objectContaining({
				action: 'stock.count.none_found',
				text: 'Name adm_2 confirmed none found for the rest of SC/27-28/000001: 1 line with nothing in the books counted as nought.',
			}),
			// Saved and logged in one step.
			{ session: 'tx' },
		);
		// Done again with nothing left, it says so.
		await expect(service.confirmZeroLines('sc_1', counter)).rejects.toMatchObject({
			response: { message: 'no_empty_lines' },
		});
	});

	it('adds to an earlier confirmation, and refuses a count not being counted or someone not on it', async () => {
		const again = build({
			found: {
				counterIds: [],
				lines: [line('v1', 0), line('v2', 0)],
				zeroLinesConfirmed: { by: 'adm_2', byName: 'Raju', at: '2027-04-20T05:00:00.000Z', lines: 3 },
			},
		});
		await again.service.confirmZeroLines('sc_1', undefined);
		expect(again.current().zeroLinesConfirmed).toMatchObject({ by: null, byName: 'Someone', lines: 5 });
		expect(again.support.record).toHaveBeenCalledWith(
			expect.objectContaining({ text: expect.stringContaining('2 lines') }),
			{ session: 'tx' },
		);
		await expect(
			build({ found: { status: 'review' } }).service.confirmZeroLines('sc_1', counter),
		).rejects.toMatchObject({ response: { message: 'count_not_open' } });
		await expect(build().service.confirmZeroLines('sc_1', outsider)).rejects.toMatchObject({
			response: { message: 'not_a_counter' },
		});
		await build().service.confirmZeroLines('sc_1', poster);
	});
});

describe('what an open count says before Finish and Post (SB-04, SB-05)', () => {
	it('gives the number of empty lines while counting, to a counter on a blind count too, and nothing by line', async () => {
		const { service } = build();
		const seen = await service.get('sc_1', counter);
		expect(seen.emptyLines).toBe(1);
		expect(seen.lines.map((l) => l.expected)).toEqual([null, null, null]);
		const after = await service.confirmZeroLines('sc_1', counter);
		expect(after.emptyLines).toBe(0);
		expect((await build({ found: { status: 'review' } }).service.get('sc_1', poster)).emptyLines).toBeUndefined();
	});

	it('names the open year’s end it was taken near, and whether lines left uncounted need a reason', async () => {
		const { closed: _closed, ...near } = NEAR!;
		expect((await build().service.get('sc_1', counter)).nearYearEnd).toEqual({ ...near, reasonForUncounted: true });
		const some = build({ found: { scope: { kind: 'skus', categoryIds: [], variantIds: [] } } });
		expect((await some.service.get('sc_1', poster)).nearYearEnd?.reasonForUncounted).toBe(false);
		const far = build({ near: { ...NEAR!, days: 76, within: false } });
		expect((await far.service.get('sc_1', poster)).nearYearEnd).toMatchObject({
			within: false,
			reasonForUncounted: false,
		});
		for (const parts of [{ near: null }, { near: { ...NEAR!, closed: true } }, { noYearEnd: true }])
			expect((await build(parts).service.get('sc_1', poster)).nearYearEnd).toBeNull();
		for (const status of ['posted', 'cancelled'])
			expect(await build({ found: { status } }).service.get('sc_1', poster)).not.toHaveProperty('nearYearEnd');
	});

	it('is never kept on the count', async () => {
		const { service, current } = build();
		await service.finish('sc_1', 'adm_1', poster, { reason: 'Top shelf sealed' });
		await service.recount('sc_1', ['v1'], 'adm_1', poster);
		expect(current()).not.toHaveProperty('emptyLines');
		expect(current()).not.toHaveProperty('nearYearEnd');
	});
});

describe('blank lines at Finish and Post (V-17)', () => {
	it('wants a reason on a year-end count, keeps it and warns with the number not counted', async () => {
		const { service, current } = build();
		await expect(service.finish('sc_1', 'adm_1', poster)).rejects.toMatchObject({
			response: { message: 'count_uncounted_reason' },
		});
		const done = await service.finish('sc_1', 'adm_1', poster, { reason: 'Top shelf sealed by the landlord' });
		expect(done).toMatchObject({
			status: 'review',
			uncountedReason: 'Top shelf sealed by the landlord',
			warning: { code: 'lines_uncounted', uncounted: 3 },
		});
		expect(current().uncountedReason).toBe('Top shelf sealed by the landlord');
		// Who gave it, when, and how many lines it is about, for the review page (SB-04).
		expect(current().uncountedGiven).toEqual({
			by: 'adm_1',
			byName: 'Name adm_1',
			at: expect.any(String),
			lines: 3,
		});
		const one = build({ found: { lines: [line('v1', 5, { counted: 5 }), line('v2', 3)] } });
		await expect(one.service.finish('sc_1', 'adm_1', poster)).rejects.toMatchObject({
			response: { issues: [{ message: expect.stringContaining('1 line is not counted') }] },
		});
	});

	it('only warns on a count that is no year-end count, and says nothing once every line is counted', async () => {
		for (const parts of [
			{ found: { scope: { kind: 'skus', categoryIds: [], variantIds: [] } } },
			{ near: { ...NEAR!, within: false } },
			{ near: { ...NEAR!, closed: true } },
			{ near: null },
			{ noYearEnd: true },
		]) {
			const done = await build(parts).service.finish('sc_1', 'adm_1');
			expect(done.warning).toEqual({ code: 'lines_uncounted', uncounted: 3 });
		}
		const counted = [line('v1', 5, { counted: 5 }), line('v2', 0, { counted: 0 }), line('v3', -1, { counted: -1 })];
		const whole = await build({ found: { lines: counted } }).service.finish('sc_1', 'adm_1');
		expect(whole.warning).toBeUndefined();
		expect([whole.uncountedReason, whole.uncountedGiven]).toEqual([null, null]);
		expect(whole.status).toBe('review');
	});

	it('takes the reason given at Finish at Post, or a new one, and warns again', async () => {
		const kept = build({ found: { status: 'review', uncountedReason: 'Top shelf sealed', counterIds: [] } });
		expect((await kept.service.post('sc_1', poster)).warning).toEqual({ code: 'lines_uncounted', uncounted: 3 });
		const none = build({ found: { status: 'review' } });
		await expect(none.service.post('sc_1', poster)).rejects.toMatchObject({
			response: { message: 'count_uncounted_reason' },
		});
		const fresh = build({ found: { status: 'review' } });
		await fresh.service.post('sc_1', poster, { reason: 'Top shelf sealed' });
		expect(fresh.current().uncountedReason).toBe('Top shelf sealed');
		expect(fresh.current().uncountedGiven).toMatchObject({ byName: 'Name adm_1', lines: 3 });
		// The reason given at Finish stays its giver's when somebody else posts.
		const uncountedGiven = { by: 'adm_2', byName: 'Raju', at: '2027-04-20T06:00:00.000Z', lines: 3 };
		const theirs = build({ found: { status: 'review', uncountedReason: 'Top shelf sealed', uncountedGiven } });
		await theirs.service.post('sc_1', poster);
		expect(theirs.current().uncountedGiven).toEqual(uncountedGiven);
	});
});

describe('the items waiting to be counted again', () => {
	it('leave the list once a count has them: a blank line does not, and a count of every location is for all', async () => {
		const lines = [line('v1', 5, { counted: 5 }), line('v2', 0)];
		const found = { status: 'review', uncountedReason: 'Top shelf sealed', lines };
		for (const locationId of ['loc_bar', null]) {
			const { service, entries } = build({ found: { ...found, locationId } });
			await service.post('sc_1', poster);
			expect(entries.settleCountAgain).toHaveBeenCalledExactlyOnceWith(
				{ countedIn: 'sc_1', variantIds: ['v1'], locationId },
				{ session: 'tx' },
			);
		}
	});
});

describe('a count after a year’s end (A-27)', () => {
	const counted = (over: Record<string, unknown> = {}) => ({
		status: 'review',
		lines: [line('v1', 5, { counted: 4, countedAt: '2027-04-20T05:00:00.000Z' })],
		...over,
	});

	it('books its differences to the closing year by default, dated its last day, the input tax in the first open GST month', async () => {
		const { service, books, current, writer } = build({ found: counted() });
		const posted = await service.post('sc_1', poster);
		expect(posted.status).toBe('posted');
		expect(current().yearEnd).toMatchObject({
			year: '2026-27',
			yearEnd: '2027-03-31',
			newYear: '2027-28',
			differencesTo: 'closing_year',
			reason: '',
			by: 'adm_1',
			byName: 'Name adm_1',
			mayPostLocked: false,
		});
		expect(books.number.mock.calls[0]?.[1]).toEqual(new Date('2027-03-31T06:30:00.000Z'));
		expect(books.inputTaxDay).toHaveBeenCalledWith('2027-03-31', expect.any(String), 'loc_bar');
		const [, number, , , at, yearEnd] = books.posted.mock.calls[0] as unknown[];
		expect([number, at, yearEnd]).toEqual([
			'SA/2027-03-31',
			new Date('2027-03-31T06:30:00.000Z'),
			{ yearEndAdjustment: false, inputTaxOn: '2027-04-20', inputTaxNote: 'count SC/27-28/000001' },
		]);
		// The stock moves now, dated by the books' day: the year's end (audit V-11), so stock value by date ties.
		expect(writer.apply).toHaveBeenCalledTimes(1);
		expect(writer.apply).toHaveBeenCalledWith(expect.objectContaining({ on: '2027-03-31' }), expect.anything());
	});

	it('lets a holder of the year-close permission book into a locked month, and the new year with a reason', async () => {
		const locked = build({ found: counted() });
		await locked.service.post('sc_1', closer);
		expect(locked.current().yearEnd?.mayPostLocked).toBe(true);
		expect((locked.books.posted.mock.calls[0] as unknown[])[5]).toMatchObject({ yearEndAdjustment: true });
		const fresh = build({ found: counted() });
		await expect(fresh.service.post('sc_1', poster, { differencesTo: 'new_year' })).rejects.toMatchObject({
			response: { message: 'count_year_end_reason' },
		});
		await fresh.service.post('sc_1', poster, { differencesTo: 'new_year', yearEndReason: 'March return filed' });
		expect(fresh.current().yearEnd).toMatchObject({ differencesTo: 'new_year', reason: 'March return filed' });
		// Booked to the new year: the stock move keeps its own day.
		expect(fresh.writer.apply).toHaveBeenCalledWith(expect.objectContaining({ on: undefined }), expect.anything());
		expect((fresh.books.posted.mock.calls[0] as unknown[])[5]).toBeUndefined();
		expect(fresh.books.inputTaxDay).not.toHaveBeenCalled();
	});

	it('beyond the distance books to the new year by default, the closing year only with a reason', async () => {
		const far = { ...NEAR!, days: 76, within: false };
		const late = build({ found: counted(), near: far });
		await late.service.post('sc_1', poster);
		expect(late.current().yearEnd?.differencesTo).toBe('new_year');
		await expect(
			build({ found: counted(), near: far }).service.post('sc_1', poster, { differencesTo: 'closing_year' }),
		).rejects.toMatchObject({ response: { message: 'count_year_end_reason' } });
	});

	it('offers no choice for a count before a year end, of a closed year, or with no year end at hand', async () => {
		for (const near of [{ ...NEAR!, days: -5 }, { ...NEAR!, closed: true }, null]) {
			const { service, current } = build({ found: counted(), near });
			await service.post('sc_1', poster);
			expect(current().yearEnd).toBeNull();
			await expect(
				build({ found: counted(), near }).service.post('sc_1', poster, { differencesTo: 'closing_year' }),
			).rejects.toMatchObject({ response: { message: 'count_not_after_year_end' } });
		}
		const plain = build({ found: counted(), noYearEnd: true });
		await plain.service.post('sc_1', poster);
		expect(plain.current().yearEnd).toBeNull();
	});
});

describe('the count routes (V-17)', () => {
	it('hands the reason and the choice to the service, and the empty lines to their own step', async () => {
		const counts = {
			finish: vi.fn(async (...args: unknown[]) => ['finish', ...args]),
			post: vi.fn(async (...args: unknown[]) => ['post', ...args]),
			confirmZeroLines: vi.fn(async (...args: unknown[]) => ['zero', ...args]),
		};
		const controller = new StockCountsController(counts as never, {} as never);
		const body = { reason: 'Top shelf sealed' };
		expect(await controller.finish('sc_1', body, poster)).toEqual(['finish', 'sc_1', 'adm_1', poster, body]);
		expect(await controller.post('sc_1', { differencesTo: 'new_year' }, poster)).toEqual([
			'post',
			'sc_1',
			poster,
			{ differencesTo: 'new_year' },
		]);
		expect(await controller.confirmZeroLines('sc_1', counter)).toEqual(['zero', 'sc_1', counter]);
	});
});
