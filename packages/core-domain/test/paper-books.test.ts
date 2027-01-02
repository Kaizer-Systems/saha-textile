import type { DocumentNumberingSettings, PaperLeaf, PaperLeafTab } from '@saha-textile/contracts';
import { describe, expect, it } from 'vitest';

import {
	inBook,
	leafNumber,
	leafNumbersOf,
	leafTabs,
	leavesPage,
	missingLeaves,
	numberPrefixes,
	paperBookCounts,
	paperBookProblem,
	restOfBook,
	tallyOf,
} from '../src/orders/paper-books';
import { prefixProblem } from '../src/orders/numbering';

/** The approved example: Hatibagan's book HB/0001 to HB/0100 on 14 December 2026. */
const HB = leafNumbersOf({ prefix: 'HB/', first: '0001', last: '0100' });
const used = (leaf: number, reportedLater = false): PaperLeaf => ({
	state: 'used',
	bookId: 'pb_hb',
	leaf,
	number: leafNumber(HB, leaf),
	orderId: `ord_${leaf}`,
	invoiceId: `inv_${leaf}`,
	reportedLater,
	at: '2026-12-14T06:00:00.000Z',
	by: 'adm_1',
});
const cancelled = (leaf: number): PaperLeaf => ({
	state: 'cancelled',
	bookId: 'pb_hb',
	leaf,
	number: leafNumber(HB, leaf),
	reason: 'Wrong amount written',
	at: '2026-11-12T06:00:00.000Z',
	by: 'adm_1',
});
/** Leaves 1 to 43: 39 spoilt, 41 reported later, 42 not entered; 44 to 100 not used. */
const lines = Array.from({ length: 43 }, (_, index) => index + 1)
	.filter((leaf) => leaf !== 42)
	.map((leaf) => (leaf === 39 ? cancelled(leaf) : used(leaf, leaf === 41)));
/** A page as "43 42? 41": a question mark for a missing leaf. */
const page = (tab: PaperLeafTab, number: number, pageSize: number, of = lines) => {
	const { total, entries } = leavesPage(HB, of, { tab, page: number, pageSize });
	return {
		total,
		leaves: entries.map((entry) => ('line' in entry ? `${entry.line.leaf}` : `${entry.missing}?`)).join(' '),
	};
};

describe('the numbers of a paper book', () => {
	it('print as typed: the first leaf says how many digits a leaf has', () => {
		expect(HB).toEqual({ prefix: 'HB/', firstLeaf: 1, lastLeaf: 100, digits: 4 });
		expect(leafNumber(HB, 41)).toBe('HB/0041');
		// A book printed without zeros.
		expect(leafNumber(leafNumbersOf({ prefix: 'HC-', first: '1', last: '100' }), 41)).toBe('HC-41');
	});

	it('a leaf is in the book from the first to the last', () => {
		expect([0, 1, 100, 101, 1.5].map((leaf) => inBook(HB, leaf))).toEqual([false, true, true, false, false]);
	});

	it('are refused with a last leaf before the first', () => {
		expect(paperBookProblem({ prefix: 'HB/', first: '0100', last: '0001' }, [])).toEqual({
			problem: 'last_before_first',
			params: {},
		});
	});

	it('are refused when they start at 0: a leaf counts from 1, as every issued number does', () => {
		expect(paperBookProblem({ prefix: 'HB/', first: '0000', last: '0100' }, [])).toEqual({
			problem: 'starts_at_zero',
			params: {},
		});
	});

	it('are refused with a last leaf typed without its zeros, naming it as printed', () => {
		expect(paperBookProblem({ prefix: 'HB/', first: '0001', last: '100' }, [])).toEqual({
			problem: 'last_leaf_zeros',
			params: { last: '0100' },
		});
		// 1 to 100 without zeros, and 9998 to 10001, print as typed.
		expect(paperBookProblem({ prefix: 'HB/', first: '1', last: '100' }, [])).toBeNull();
		expect(paperBookProblem({ prefix: 'HB/', first: '9998', last: '10001' }, [])).toBeNull();
	});

	it('have at most 16 characters with the prefix (rule 46(b))', () => {
		// `HB/26-27/000/` is 13 characters: with three digits 16, with four 17.
		expect(paperBookProblem({ prefix: 'HB/26-27/000/', first: '001', last: '100' }, [])).toBeNull();
		expect(paperBookProblem({ prefix: 'HB/26-27/000/', first: '0001', last: '0100' }, [])).toEqual({
			problem: 'too_long_for_gst',
			params: { number: 'HB/26-27/000/0100', length: 17, max: 16 },
		});
	});

	it('take no prefix another document uses, nor one that could be read as its number', () => {
		const book = (prefix: string) => paperBookProblem({ prefix, first: '0001', last: '0100' }, ['TI', 'ST', 'HB/']);
		expect(book('TI/')).toEqual({ problem: 'prefix_used', params: { prefix: 'TI' } });
		expect(book('HB-')).toEqual({ problem: 'prefix_used', params: { prefix: 'HB/' } });
		expect(book('TI26/')).toEqual({ problem: 'prefix_too_close', params: { prefix: 'TI' } });
		expect(book('S/')).toEqual({ problem: 'prefix_too_close', params: { prefix: 'ST' } });
		expect(book('HC/')).toBeNull();
	});

	it('keep a series and the order number away from the books in the same way', () => {
		const books = ['HB/', 'HC/'];
		expect(prefixProblem('HB', books)).toBe('prefix_clash');
		expect(prefixProblem('H', books)).toBe('not_unique_without_separators');
		expect(prefixProblem('TI', books)).toBeNull();
	});

	it('the system’s own prefixes are every series’ and the order number’s', () => {
		const settings = {
			series: { taxInvoice: { prefix: 'TI' }, creditNote: { prefix: 'CN' } },
			order: { prefix: 'ST' },
		};
		expect(numberPrefixes(settings as unknown as DocumentNumberingSettings)).toEqual(['TI', 'CN', 'ST']);
	});
});

describe('which leaves are used, cancelled, missing and not used yet', () => {
	it('add up to the whole book, as the approved picture has them: 41, 1, 1 and 57', () => {
		expect(tallyOf(lines)).toEqual({ used: 41, cancelled: 1, highest: 43 });
		expect(paperBookCounts(HB, tallyOf(lines))).toEqual({ used: 41, cancelled: 1, missing: 1, unused: 57 });
		expect(restOfBook(HB, tallyOf(lines))).toEqual({ count: 57, first: 'HB/0044', last: 'HB/0100' });
	});

	it('a new book is not used yet, and nothing in it is missing', () => {
		expect(tallyOf([])).toEqual({ used: 0, cancelled: 0, highest: null });
		expect(paperBookCounts(HB, tallyOf([]))).toEqual({ used: 0, cancelled: 0, missing: 0, unused: 100 });
		expect(restOfBook(HB, tallyOf([]))).toEqual({ count: 100, first: 'HB/0001', last: 'HB/0100' });
	});

	it('a book whose last leaf is entered has none left, and every leaf before it without a line is missing', () => {
		expect(paperBookCounts(HB, tallyOf([used(100)]))).toEqual({ used: 1, cancelled: 0, missing: 99, unused: 0 });
		expect(restOfBook(HB, tallyOf([used(100)]))).toBeNull();
	});
});

describe('the leaves page', () => {
	it('shows the newest leaf first, the missing ones in their place, page by page', () => {
		expect(page('all', 1, 6)).toEqual({ total: 43, leaves: '43 42? 41 40 39 38' });
		expect(page('all', 2, 6)).toEqual({ total: 43, leaves: '37 36 35 34 33 32' });
		expect(page('all', 8, 6)).toEqual({ total: 43, leaves: '1' });
		expect(page('all', 9, 6)).toEqual({ total: 43, leaves: '1' });
	});

	it('has a tab for the missing, the cancelled and the later reported ones', () => {
		expect(leafTabs(HB, lines)).toEqual({ all: 43, missing: 1, cancelled: 1, later: 1 });
		expect(page('missing', 1, 6)).toEqual({ total: 1, leaves: '42?' });
		expect(page('cancelled', 1, 6)).toEqual({ total: 1, leaves: '39' });
		expect(page('later', 1, 6)).toEqual({ total: 1, leaves: '41' });
	});

	it('answers a page after the last one with the last: the tab got shorter since it was opened', () => {
		const few = [used(3), used(6)];
		const at = (page: number) => leavesPage(HB, few, { tab: 'missing', page, pageSize: 2 });
		expect([at(1), at(2), at(3), at(9)].map(({ page, total }) => ({ page, total }))).toEqual([
			{ page: 1, total: 4 },
			{ page: 2, total: 4 },
			{ page: 2, total: 4 },
			{ page: 2, total: 4 },
		]);
		expect(at(9).entries).toEqual(at(2).entries);
		expect(leavesPage(HB, [], { tab: 'all', page: 3, pageSize: 2 })).toEqual({ total: 0, page: 1, entries: [] });
	});

	it('cuts a long run of missing leaves across pages, and names the next leaf written down', () => {
		const few = [used(3), used(12), cancelled(9)];
		// 12, then 11 and 10 missing, 9, then 8 to 4 missing, 3, then 2 and 1 missing.
		expect(page('all', 1, 5, few)).toEqual({ total: 12, leaves: '12 11? 10? 9 8?' });
		expect(page('all', 2, 5, few)).toEqual({ total: 12, leaves: '7? 6? 5? 4? 3' });
		expect(page('all', 3, 5, few)).toEqual({ total: 12, leaves: '2? 1?' });
		expect(page('missing', 2, 5, few)).toEqual({ total: 9, leaves: '5? 4? 2? 1?' });
		const { entries } = leavesPage(HB, few, { tab: 'missing', page: 1, pageSize: 3 });
		expect(entries.map((entry) => ('later' in entry ? entry.later.number : null))).toEqual([
			'HB/0012',
			'HB/0012',
			'HB/0009',
		]);
	});

	it('is empty for a new book', () => {
		expect(page('all', 1, 6, [])).toEqual({ total: 0, leaves: '' });
		expect(leafTabs(HB, [])).toEqual({ all: 0, missing: 0, cancelled: 0, later: 0 });
	});
});

describe('the leaves a book misses', () => {
	const at = (leaf: PaperLeaf, day: string): PaperLeaf => ({ ...leaf, at: `${day}T06:00:00.000Z` });

	it('counts them, names the first and says since when: the first later leaf written down', () => {
		// 2 and 5 are missing: 2 since 4 December, when leaf 4 was entered, a day before leaf 3.
		const lines = [
			at(used(1), '2026-12-01'),
			at(cancelled(6), '2026-12-09'),
			at(used(4), '2026-12-04'),
			at(used(3), '2026-12-05'),
		];
		expect(missingLeaves(HB, lines)).toEqual({ count: 2, first: 'HB/0002', since: '2026-12-04T06:00:00.000Z' });
		// Once 2 is written down, 5 is the first, missing since leaf 6 was marked cancelled.
		expect(missingLeaves(HB, [...lines, at(cancelled(2), '2026-12-10')])).toEqual({
			count: 1,
			first: 'HB/0005',
			since: '2026-12-09T06:00:00.000Z',
		});
	});

	it('finds none while every leaf before the last one is written down, in a new book and in a full one', () => {
		const three = leafNumbersOf({ prefix: 'KB/', first: '101', last: '103' });
		const all = [101, 102, 103].map((leaf) => used(leaf));
		expect(missingLeaves(HB, [])).toBeNull();
		expect(missingLeaves(three, all.slice(0, 2))).toBeNull();
		expect(missingLeaves(three, all)).toBeNull();
		expect(missingLeaves(three, all.slice(2))).toMatchObject({ count: 2, first: 'KB/101' });
	});
});
