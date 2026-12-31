import type {
	DocumentNumberingSettings,
	PaperBook,
	PaperBookCounts,
	PaperBookProblem,
	PaperBookWrite,
	PaperLeaf,
	PaperLeafTab,
} from '@saha-textile/contracts';

import { GST_MAX, prefixClash } from './numbering';

/**
 * Paper invoice books (date rules, version 2, approved 26 Dec 2026): the numbers a book may have, and which of its
 * leaves are entered, cancelled, missing or not used yet. Pure: the books and their leaves live behind
 * `PaperBookRepository`.
 */

/** What decides how a leaf's number prints. */
export type LeafNumbers = Pick<PaperBook, 'prefix' | 'firstLeaf' | 'lastLeaf' | 'digits'>;

/** A leaf's digits as printed, with the book's zeros (`0041`). */
export const leafDigits = (book: Pick<LeafNumbers, 'digits'>, leaf: number): string =>
	String(leaf).padStart(book.digits, '0');

/** A leaf's invoice number as printed on the paper (`HB/0041`). */
export const leafNumber = (book: Pick<LeafNumbers, 'prefix' | 'digits'>, leaf: number): string =>
	`${book.prefix}${leafDigits(book, leaf)}`;

/** The numbers of a book as typed: the first leaf's own text says how many digits a leaf is printed with. */
export const leafNumbersOf = (write: Pick<PaperBookWrite, 'prefix' | 'first' | 'last'>): LeafNumbers => ({
	prefix: write.prefix,
	firstLeaf: Number(write.first),
	lastLeaf: Number(write.last),
	digits: write.first.length,
});

/** Whether a leaf number is one of a book's own. */
export const inBook = (book: Pick<LeafNumbers, 'firstLeaf' | 'lastLeaf'>, leaf: number): boolean =>
	Number.isInteger(leaf) && leaf >= book.firstLeaf && leaf <= book.lastLeaf;

/** Every prefix the system's own numbers begin with: each document's series, and the order number. */
export const numberPrefixes = (settings: Pick<DocumentNumberingSettings, 'series' | 'order'>): string[] => [
	...Object.values(settings.series).map((format) => format.prefix),
	settings.order.prefix,
];

export interface PaperBookRefusal {
	problem: PaperBookProblem;
	params: Record<string, string | number>;
}

/**
 * Why a book can't be set up as typed, or null: a last leaf before the first, a first leaf 0, a last leaf without the
 * first one's zeros, a number longer than GST allows (rule 46(b): 16 characters with the prefix), or a prefix another
 * document already uses (`others`: the system's series and the other books).
 */
export function paperBookProblem(
	write: Pick<PaperBookWrite, 'prefix' | 'first' | 'last'>,
	others: readonly string[],
): PaperBookRefusal | null {
	const book = leafNumbersOf(write);
	if (book.lastLeaf < book.firstLeaf) return { problem: 'last_before_first', params: {} };
	if (book.firstLeaf < 1) return { problem: 'starts_at_zero', params: {} };
	const last = leafDigits(book, book.lastLeaf);
	if (last !== write.last) return { problem: 'last_leaf_zeros', params: { last } };
	const longest = leafNumber(book, book.lastLeaf);
	if (longest.length > GST_MAX)
		return { problem: 'too_long_for_gst', params: { number: longest, length: longest.length, max: GST_MAX } };
	const clash = prefixClash(book.prefix, others);
	if (!clash) return null;
	return {
		problem: clash.same ? 'prefix_used' : 'prefix_too_close',
		params: { prefix: clash.other },
	};
}

/** A book's leaves already written down, counted by the store; `highest` is the last leaf among them, null for none. */
export interface LeafTally {
	used: number;
	cancelled: number;
	highest: number | null;
}

/**
 * How many leaves are used, cancelled, missing and not used yet. A leaf is missing when a later one is already entered
 * or cancelled; the leaves after the last one written down are not used yet.
 */
export function paperBookCounts(book: LeafNumbers, { used, cancelled, highest }: LeafTally): PaperBookCounts {
	const reached = highest === null ? 0 : highest - book.firstLeaf + 1;
	return {
		used,
		cancelled,
		missing: reached - used - cancelled,
		unused: book.lastLeaf - book.firstLeaf + 1 - reached,
	};
}

/** The leaves after the last one written down, as one line; null once the book is full. */
export function restOfBook(book: LeafNumbers, tally: LeafTally): { count: number; first: string; last: string } | null {
	const { unused } = paperBookCounts(book, tally);
	return unused
		? {
				count: unused,
				first: leafNumber(book, book.lastLeaf - unused + 1),
				last: leafNumber(book, book.lastLeaf),
			}
		: null;
}

/** One leaf of the leaves page: its own line, or a missing leaf with the next line written after it. */
export type LeafEntry = { line: PaperLeaf } | { missing: number; later: PaperLeaf };

/** Leaves that follow one another, newest first: `at(0)` is the newest. */
interface Run {
	size: number;
	at(index: number): LeafEntry;
}

/** A book's leaves from the last one written down back to the first, newest first, with the missing ones between them. */
function runsOf(book: Pick<LeafNumbers, 'firstLeaf'>, lines: readonly PaperLeaf[], tab: PaperLeafTab): Run[] {
	const newestFirst = [...lines].sort((a, b) => b.leaf - a.leaf);
	return newestFirst.flatMap((line, index) => {
		const own: Run = { size: 1, at: () => ({ line }) };
		if (tab === 'cancelled') return line.state === 'cancelled' ? [own] : [];
		if (tab === 'later') return line.state === 'used' && line.reportedLater ? [own] : [];
		const before = newestFirst[index + 1]?.leaf ?? book.firstLeaf - 1;
		const missing: Run = {
			size: line.leaf - before - 1,
			at: (position) => ({ missing: line.leaf - 1 - position, later: line }),
		};
		return tab === 'missing' ? [missing] : [own, missing];
	});
}

/**
 * One page of a tab, newest leaf first, and how many leaves the tab has. A page after the last one answers with the last:
 * the tab got shorter since (the last missing leaf of a page was cancelled).
 */
export function leavesPage(
	book: Pick<LeafNumbers, 'firstLeaf'>,
	lines: readonly PaperLeaf[],
	{ tab, page, pageSize }: { tab: PaperLeafTab; page: number; pageSize: number },
): { total: number; page: number; entries: LeafEntry[] } {
	const runs = runsOf(book, lines, tab);
	const total = runs.reduce((sum, run) => sum + run.size, 0);
	const shown = Math.min(page, Math.max(1, Math.ceil(total / pageSize)));
	const from = (shown - 1) * pageSize;
	const entries: LeafEntry[] = [];
	let passed = 0;
	for (const run of runs) {
		for (let index = Math.max(0, from - passed); index < run.size && entries.length < pageSize; index += 1)
			entries.push(run.at(index));
		passed += run.size;
	}
	return { total, page: shown, entries };
}

/** How many leaves each tab of the leaves page has. */
export function leafTabs(
	book: Pick<LeafNumbers, 'firstLeaf'>,
	lines: readonly PaperLeaf[],
): Record<PaperLeafTab, number> {
	const count = (tab: PaperLeafTab) => runsOf(book, lines, tab).reduce((sum, run) => sum + run.size, 0);
	return { all: count('all'), missing: count('missing'), cancelled: count('cancelled'), later: count('later') };
}

/** The tally of lines already read, for the page that has them all. */
export const tallyOf = (lines: readonly PaperLeaf[]): LeafTally => ({
	used: lines.filter((line) => line.state === 'used').length,
	cancelled: lines.filter((line) => line.state === 'cancelled').length,
	highest: lines.length ? Math.max(...lines.map((line) => line.leaf)) : null,
});

/** What a book misses: how many leaves, the first one as printed, and since when: the first later leaf written down. */
export interface MissingLeaves {
	count: number;
	first: string;
	since: string;
}

/** The leaves a book is missing, from its lines already read; null when every leaf before the last one is written down. */
export function missingLeaves(book: LeafNumbers, lines: readonly PaperLeaf[]): MissingLeaves | null {
	const { missing: count } = paperBookCounts(book, tallyOf(lines));
	if (!count) return null;
	const written = new Set(lines.map((line) => line.leaf));
	let first = book.firstLeaf;
	while (written.has(first)) first += 1;
	const since = lines
		.filter((line) => line.leaf > first)
		.map((line) => line.at)
		.reduce((earliest, at) => (at < earliest ? at : earliest));
	return { count, first: leafNumber(book, first), since };
}
