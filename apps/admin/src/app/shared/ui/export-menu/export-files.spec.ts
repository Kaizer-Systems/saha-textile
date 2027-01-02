import { EXPORT_PDF_CELLS_MAX, EXPORT_ROWS_MAX, exportParts, exportRoom } from '@saha-textile/contracts/values';
import { addDays } from '@saha-textile/core-domain/days';
import { afterEach, describe, expect, it } from 'vitest';

import { shippedWords } from '@core/accounts/shipped-words.testing';
import { setDateLanguage } from '@core/i18n/date-language';

import { exportFiles, fileOf } from './export-files';

import type { Cell, ExportSource } from './export-source';
import type { Translate } from './export-words';

/** A list too long for one file: which files it comes in, and what each says of itself. */

const words = (lang: 'en' | 'bn'): Translate => {
	const shipped = shippedWords(lang, /^export_/);
	return (key, params = {}) =>
		(shipped[key] as string).replace(/{{(\w+)}}/g, (_, name: string) => String(params[name]));
};
const t = words('en');

/** So many columns beside the first four that a PDF takes 100 rows. */
const OTHERS = EXPORT_PDF_CELLS_MAX / 100 - 4;
const HEADER = ['Date', 'What', 'Amount', 'Balance', ...Array.from({ length: OTHERS }, (_, i) => `x${i}`)];
const PDF_ROWS = 100;

/** A statement with so many entries on each day, the balance after each; the oldest day first. */
function statement(perDay: Record<string, number>, more: Partial<ExportSource> = {}): ExportSource {
	let balance = 500;
	const days = Object.keys(perDay)
		.sort()
		.flatMap((day) => Array.from({ length: perDay[day] as number }, () => day));
	const rows = days.map((day, i) => [day, `Entry ${i + 1}`, i % 7, (balance += i % 7), ...Array(OTHERS).fill(null)]);
	return { fileName: 'statement', title: 'Statement', header: HEADER, rows, days, ...more };
}
const newestFirst = (source: ExportSource): ExportSource => ({
	...source,
	rows: [...source.rows].reverse(),
	days: [...(source.days as string[])].reverse(),
});
const YEAR = [{ label: 'Period', period: { from: '2026-04-01', to: '2027-03-31' } }];
const linesOf = (source: ExportSource) => exportFiles(source, 'pdf', t).files.map((f) => f.request.part?.line);
const namesOf = (source: ExportSource) => exportFiles(source, 'pdf', t).files.map((f) => f.request.fileName);

afterEach(() => setDateLanguage('en'));

describe('a list that fits', () => {
	it('is one file, as it always was, with nothing said about parts', () => {
		const { files, asked } = exportFiles(statement({ '2026-04-01': PDF_ROWS }, { filters: YEAR }), 'pdf', t);
		expect([files.length, files[0]?.request.rows.length, asked]).toEqual([1, PDF_ROWS, '']);
		expect(files[0]?.request).toMatchObject({
			fileName: 'statement',
			filters: [{ label: 'Period', value: '1 April 2026 to 31 March 2027' }],
		});
		expect(files[0]?.request).not.toHaveProperty('part');
		expect(files[0]?.request).not.toHaveProperty('opening');
	});

	it('that is only right as a whole is one file however long, for the API to refuse', () => {
		const { files } = exportFiles(statement({ '2026-04-01': 870 }, { whole: true }), 'pdf', t);
		expect([files.length, files[0]?.request.rows.length]).toEqual([1, 870]);
	});
});

describe('a list by day, too long for one PDF', () => {
	const source = statement(
		{ '2026-04-03': 60, '2026-06-30': 30, '2026-07-02': 50, '2027-02-01': 20 },
		{ filters: YEAR },
	);

	it('ends each file with a whole day; together they answer for the whole period, no day left between them', () => {
		const { files, asked, together } = exportFiles(source, 'pdf', t);
		expect(files.map((f) => [f.request.rows.length, f.range, f.holds])).toEqual([
			[
				90,
				'1 April to 30 June 2026',
				'It holds every entry from 1 April 2026 to 30 June 2026, and nothing after that day.',
			],
			[70, '1 July 2026 to 31 March 2027', 'It holds every entry from 1 July 2026 to 31 March 2027.'],
		]);
		expect([asked, together]).toEqual([
			'You asked for 1 April 2026 to 31 March 2027. That is too long for one PDF, so it comes in 2.',
			'Together the 2 files hold 1 April 2026 to 31 March 2027.',
		]);
	});

	it('says on the paper what it holds and what was asked, once, and carries its days in its name', () => {
		const [first, second] = exportFiles(source, 'pdf', t).files.map((f) => f.request);
		expect(first).toMatchObject({
			fileName: 'statement-2026-04-01-to-2026-06-30-part-1-of-2',
			filters: [],
			part: {
				number: 1,
				of: 2,
				line: 'Part 1 of 2. Holds 1 April to 30 June 2026. Asked: 1 April 2026 to 31 March 2027.',
			},
		});
		expect(second?.fileName).toBe('statement-2026-07-01-to-2027-03-31-part-2-of-2');
	});

	it('newest first goes back in time, and its name still runs forward', () => {
		const { files } = exportFiles(newestFirst(source), 'pdf', t);
		expect(files.map((f) => [f.request.rows.length, f.holds, f.request.fileName])).toEqual([
			[
				100,
				'It holds every entry from 31 March 2027 back to 30 June 2026, and nothing before that day.',
				'statement-2026-06-30-to-2027-03-31-part-1-of-2',
			],
			[
				60,
				'It holds every entry from 29 June 2026 back to 1 April 2026.',
				'statement-2026-04-01-to-2026-06-29-part-2-of-2',
			],
		]);
		expect(files[0]?.request.part?.line).toBe(
			'Part 1 of 2. Holds 31 March 2027 back to 30 June 2026. Asked: 1 April 2026 to 31 March 2027.',
		);
	});

	it('names only its own days where no period was asked for, and takes one asked for outside the filters', () => {
		const open = { ...source, filters: [{ label: 'Location', value: 'Barasat' }] };
		const files = exportFiles(open, 'pdf', t);
		expect(files.files.map((f) => f.request.part?.line)).toEqual([
			'Part 1 of 2. Holds 3 April to 30 June 2026.',
			'Part 2 of 2. Holds 1 July 2026 to 1 February 2027.',
		]);
		expect(files.files[1]?.request.filters).toEqual([{ label: 'Location', value: 'Barasat' }]);
		expect([files.asked, files.together]).toEqual([
			'You asked for 160 rows. That is too many for one PDF, so it comes in 2.',
			'Together the 2 files hold all 160 rows.',
		]);
		expect(linesOf({ ...open, asked: { from: '2026-04-01', to: '' } })).toEqual([
			'Part 1 of 2. Holds 1 April to 30 June 2026. Asked: from 1 April 2026.',
			'Part 2 of 2. Holds 1 July 2026 to 1 February 2027. Asked: from 1 April 2026.',
		]);
		expect(linesOf({ ...open, asked: { from: '', to: '2027-03-31' } })[1]).toBe(
			'Part 2 of 2. Holds 1 July 2026 to 31 March 2027. Asked: up to 31 March 2027.',
		);
	});

	it('gives up the period in its own name for the days it holds, and stays within 80 letters', () => {
		for (const fileName of ['day-book-all-2026-04-01-2027-03-31', 'day-book_all_today', 'Day book.csv'])
			expect(namesOf({ ...source, fileName })[0]).toBe('day-book-2026-04-01-to-2026-06-30-part-1-of-2');
		const [long] = namesOf({ ...source, fileName: 'every-entry-'.repeat(20) });
		expect(long).toHaveLength(80);
		expect(long).toMatch(/^every-entry-.*[a-z]-2026-04-01-to-2026-06-30-part-1-of-2$/);
	});
});

describe('a day too long for one PDF', () => {
	const source = statement(
		{ '2026-05-30': 40, '2026-06-01': 230, '2026-06-02': 1, '2026-06-05': 99 },
		{ filters: YEAR },
	);

	it('has files of its own, one numbering through the whole export, and its neighbours reach up to it', () => {
		const { files } = exportFiles(source, 'pdf', t);
		expect(files.map((f) => [f.request.rows.length, f.range, f.holds])).toEqual([
			[
				40,
				'1 April to 31 May 2026',
				'It holds every entry from 1 April 2026 to 31 May 2026, and nothing after that day.',
			],
			[100, '1 June 2026, part 2 of 5', 'It holds 1 June 2026, entries 1 to 100 of 230.'],
			[100, '1 June 2026, part 3 of 5', 'It holds 1 June 2026, entries 101 to 200 of 230.'],
			[30, '1 June 2026, part 4 of 5', 'It holds 1 June 2026, entries 201 to 230 of 230.'],
			[100, '2 June 2026 to 31 March 2027', 'It holds every entry from 2 June 2026 to 31 March 2027.'],
		]);
		expect(files.map((f) => f.request.fileName).slice(1, 4)).toEqual([
			'statement-2026-06-01-entries-1-to-100-part-2-of-5',
			'statement-2026-06-01-entries-101-to-200-part-3-of-5',
			'statement-2026-06-01-entries-201-to-230-part-4-of-5',
		]);
		expect(files[2]?.request.part?.line).toBe(
			'Part 3 of 5. Holds 1 June 2026, entries 101 to 200 of 230. Asked: 1 April 2026 to 31 March 2027.',
		);
	});

	it('newest first, the file before it reaches back to the day after it', () => {
		expect(exportFiles(newestFirst(source), 'pdf', t).files.map((f) => f.range)).toEqual([
			'31 March 2027 back to 2 June 2026',
			'1 June 2026, part 2 of 5',
			'1 June 2026, part 3 of 5',
			'1 June 2026, part 4 of 5',
			'31 May 2026 back to 1 April 2026',
		]);
	});

	it('that is all there is says so, and a file of a single day names that day alone', () => {
		const one = exportFiles(statement({ '2026-06-01': 230 }), 'pdf', t);
		expect([one.asked, one.together, one.files[0]?.holds]).toEqual([
			'1 June 2026 alone has 230 entries. That is too many for one PDF, so it comes in 3.',
			'Together the 3 files hold 1 June 2026.',
			'It holds entries 1 to 100 of that day.',
		]);
		const next = exportFiles(statement({ '2026-06-01': 60, '2026-06-02': 60 }), 'pdf', t).files[1];
		expect([next?.range, next?.holds, next?.request.fileName]).toEqual([
			'2 June 2026',
			'It holds every entry of 2 June 2026.',
			'statement-2026-06-02-part-2-of-2',
		]);
	});
});

describe('a statement in several files', () => {
	const perDay = { '2026-04-01': 90, '2026-04-02': 230, '2026-04-04': 60, '2026-04-05': 100, '2026-04-09': 7 };
	const forward = statement(perDay, { filters: YEAR, balance: { column: 3, words: 1 } });
	const back = newestFirst({ ...forward, balance: { column: 3, words: 1, newestFirst: true } });

	it('begins each with the balance brought forward, and ends it with its own', () => {
		const files = exportFiles(forward, 'pdf', t).files.map(({ request }) => [
			request.opening && [request.opening['c1'], request.opening['c3']],
			request.totals && [request.totals['c1'], request.totals['c3']],
		]);
		const after = (entry: number) => forward.rows[entry - 1]?.[3];
		expect(files).toEqual([
			[null, ['Balance at the end of 1 April 2026', after(90)]],
			[
				['Balance brought forward from 1 April 2026', after(90)],
				['Balance after entry 100 of 2 April 2026', after(190)],
			],
			[
				['Balance brought forward from entry 100 of 2 April 2026', after(190)],
				['Balance after entry 200 of 2 April 2026', after(290)],
			],
			[
				['Balance brought forward from entry 200 of 2 April 2026', after(290)],
				['Balance at the end of 2 April 2026', after(320)],
			],
			[
				['Balance brought forward from 2 April 2026', after(320)],
				['Balance at the end of 4 April 2026', after(380)],
			],
			[
				['Balance brought forward from 4 April 2026', after(380)],
				['Balance at the end of 5 April 2026', after(480)],
			],
			[
				['Balance brought forward from 5 April 2026', after(480)],
				['Balance at the end of 9 April 2026', after(487)],
			],
		]);
	});

	it('newest first has the two the other way round: its own balance above, the one brought forward below', () => {
		const files = exportFiles(back, 'pdf', t).files.map((f) => f.request);
		const spoken = (edge: 'opening' | 'totals') => files.map((f) => f[edge]?.['c1'] ?? null);
		expect([spoken('opening').slice(1, 5), spoken('totals').slice(1, 5)]).toEqual([
			[
				'Balance at the end of 5 April 2026',
				'Balance at the end of 4 April 2026',
				'Balance at the end of 2 April 2026',
				'Balance after entry 101 of 2 April 2026',
			],
			[
				'Balance brought forward from 4 April 2026',
				'Balance brought forward from 2 April 2026',
				'Balance brought forward from entry 101 of 2 April 2026',
				'Balance brought forward from entry 201 of 2 April 2026',
			],
		]);
		expect(spoken('totals').at(-1)).toBeNull();
	});

	it.each([
		['oldest first', forward],
		['newest first', back],
		['newest first, all on one day', newestFirst({ ...statement({ '2026-04-01': 230 }), balance: back.balance! })],
	])('adds up from file to file, %s', (_, source) => {
		const files = exportFiles(source, 'pdf', t).files.map((f) => f.request);
		const inOrder = source.balance?.newestFirst ? [...files].reverse() : files;
		let before = 500;
		for (const file of inOrder) {
			const [brought, carried] = source.balance?.newestFirst
				? [file.totals, file.opening]
				: [file.opening, file.totals];
			if (brought) expect(brought['c3']).toBe(before);
			before += file.rows.reduce((sum, row) => sum + Number(row['c2']), 0);
			expect(carried?.['c3']).toBe(before);
		}
		expect(files.flatMap((f) => f.rows.map((r) => r['c1']))).toEqual(source.rows.map((r) => r[1]));
	});
});

describe('a list without days', () => {
	const plain = (rows: number, more: Partial<ExportSource> = {}): ExportSource => ({
		fileName: 'stock-kol',
		title: 'Stock',
		header: HEADER,
		rows: Array.from({ length: rows }, (_, i) => [
			`Item ${i + 1}`,
			null,
			i + 0.25,
			1.1,
			...Array(OTHERS).fill(null),
		]),
		...more,
	});

	it('is cut between two rows and counts them', () => {
		const { files, asked, together } = exportFiles(plain(1_240), 'pdf', t);
		expect([files.length, asked, together]).toEqual([
			13,
			'You asked for 1,240 rows. That is too many for one PDF, so it comes in 13.',
			'Together the 13 files hold all 1,240 rows.',
		]);
		expect(files[12]).toMatchObject({
			range: 'rows 1,201 to 1,240',
			holds: 'It holds rows 1,201 to 1,240.',
			request: {
				fileName: 'stock-kol-rows-1201-to-1240-part-13-of-13',
				totals: null,
				part: { number: 13, of: 13, line: 'Part 13 of 13. Holds rows 1,201 to 1,240 of 1,240.' },
			},
		});
	});

	it('sorted by the person on another column than its day is one of them, though its rows have days', () => {
		const mixed = statement({ '2026-04-01': 80, '2026-05-01': 80 }, { filters: YEAR });
		const byAmount = { ...mixed, days: (mixed.days as string[]).map((day, i) => (i % 2 ? day : '2026-04-15')) };
		expect(linesOf(byAmount)).toEqual([
			'Part 1 of 2. Holds rows 1 to 100 of 160.',
			'Part 2 of 2. Holds rows 101 to 160 of 160.',
		]);
	});

	it('keeps a person’s or a group’s rows together', () => {
		const groups = Array.from({ length: 150 }, (_, i) => (i < 70 ? 'Ana' : i < 90 ? 'Bela' : 'Chitra'));
		expect(exportFiles(plain(150, { groups }), 'pdf', t).files.map((f) => f.request.rows.length)).toEqual([90, 60]);
	});

	it('shows a file’s own totals where the columns add up, never the whole list’s, which one whole file keeps', () => {
		const total = { sums: [2, 3] };
		const withTotal = (rows: number, sums = total) => {
			const list = plain(rows);
			return { ...list, rows: [...list.rows, ['Total', null, 1, 2, ...Array(OTHERS).fill(null)]], total: sums };
		};
		const one = exportFiles(withTotal(PDF_ROWS), 'pdf', t).files;
		expect([one.length, one[0]?.request.rows.length, one[0]?.request.totals]).toMatchObject([
			1,
			PDF_ROWS,
			{ c0: 'Total', c2: 1, c3: 2 },
		]);
		const parts = exportFiles(withTotal(150), 'pdf', t).files.map((f) => f.request);
		expect(parts.map((p) => [p.rows.length, p.totals])).toEqual([
			[100, { c0: 'Total of this part', c2: 4_975, c3: 110 }],
			[50, { c0: 'Total of this part', c2: 6_237.5, c3: 55 }],
		]);
		expect(exportFiles(withTotal(150, { sums: [] }), 'pdf', t).files[0]?.request.totals).toBeNull();
	});
});

describe('all files of a list in one zip', () => {
	const source = statement(
		{ '2026-05-30': 40, '2026-06-01': 230, '2026-06-02': 1, '2026-06-05': 99, '2026-06-06': 9 },
		{ filters: YEAR },
	);
	/** What is said of all, of the one being made, and of those that are ready from the second on, with their zip. */
	const zipOf = (list: ExportSource) => {
		const { files, zipped } = exportFiles(list, 'pdf', t);
		return { zipped, now: files.map((f) => f.now), ready: files.slice(1).map((f) => [f.ready, f.zip]) };
	};

	it('says which one is being made and what is ready so far, and names each zip by its days', () => {
		expect(zipOf(source)).toEqual({
			zipped: 'The 6 PDFs together hold 1 April 2026 to 31 March 2027.',
			now: [
				'Now part 1 of 6: 1 April to 31 May 2026.',
				'Now part 2 of 6: 1 June 2026, entries 1 to 100 of 230.',
				'Now part 3 of 6: 1 June 2026, entries 101 to 200 of 230.',
				'Now part 4 of 6: 1 June 2026, entries 201 to 230 of 230.',
				'Now part 5 of 6: 2 June to 5 June 2026.',
				'Now part 6 of 6: 6 June 2026 to 31 March 2027.',
			],
			// A day that goes on in the next file is never said to be whole.
			ready: [
				[
					'The 2 hold 1 April to 31 May 2026; 1 June 2026, entries 1 to 100 of 230.',
					'statement-2026-04-01-to-2026-06-01-parts-1-to-2-of-6.zip',
				],
				[
					'The 3 hold 1 April to 31 May 2026; 1 June 2026, entries 1 to 200 of 230.',
					'statement-2026-04-01-to-2026-06-01-parts-1-to-3-of-6.zip',
				],
				[
					'The 4 hold every entry from 1 April 2026 to 1 June 2026, and nothing after that day.',
					'statement-2026-04-01-to-2026-06-01-parts-1-to-4-of-6.zip',
				],
				[
					'The 5 hold every entry from 1 April 2026 to 5 June 2026, and nothing after that day.',
					'statement-2026-04-01-to-2026-06-05-parts-1-to-5-of-6.zip',
				],
				[expect.any(String), 'statement-2026-04-01-to-2027-03-31-6-parts.zip'],
			],
		});
	});

	it('newest first goes back in time, and its zip’s name still runs forward', () => {
		expect(zipOf(newestFirst(source)).ready).toEqual([
			[
				'The 2 hold every entry from 31 March 2027 back to 2 June 2026, and nothing before that day.',
				'statement-2026-06-02-to-2027-03-31-parts-1-to-2-of-6.zip',
			],
			[
				'The 3 hold 31 March 2027 back to 2 June 2026; 1 June 2026, entries 1 to 100 of 230.',
				'statement-2026-06-01-to-2027-03-31-parts-1-to-3-of-6.zip',
			],
			[
				'The 4 hold 31 March 2027 back to 2 June 2026; 1 June 2026, entries 1 to 200 of 230.',
				'statement-2026-06-01-to-2027-03-31-parts-1-to-4-of-6.zip',
			],
			[
				'The 5 hold every entry from 31 March 2027 back to 1 June 2026, and nothing before that day.',
				'statement-2026-06-01-to-2027-03-31-parts-1-to-5-of-6.zip',
			],
			[expect.any(String), 'statement-2026-04-01-to-2027-03-31-6-parts.zip'],
		]);
	});

	it('of a single day counts its entries, and names the day once', () => {
		const { ready, zipped } = zipOf(statement({ '2026-06-01': 230 }));
		expect([ready, zipped]).toEqual([
			[
				['The 2 hold 1 June 2026, entries 1 to 200 of 230.', 'statement-2026-06-01-parts-1-to-2-of-3.zip'],
				['The 3 hold 1 June 2026.', 'statement-2026-06-01-3-parts.zip'],
			],
			'The 3 PDFs together hold 1 June 2026.',
		]);
	});

	it('of a list without days, or without a period, counts its rows', () => {
		const rows = Array.from({ length: 250 }, (_, i) => [`Item ${i + 1}`, ...Array(OTHERS + 3).fill(null)]);
		expect(zipOf({ fileName: 'stock-kol', title: 'Stock', header: HEADER, rows })).toEqual({
			zipped: 'The 3 PDFs together hold all 250 rows.',
			now: [
				'Now part 1 of 3: rows 1 to 100.',
				'Now part 2 of 3: rows 101 to 200.',
				'Now part 3 of 3: rows 201 to 250.',
			],
			ready: [
				['The 2 hold rows 1 to 200.', 'stock-kol-parts-1-to-2-of-3.zip'],
				['The 3 hold rows 1 to 250.', 'stock-kol-3-parts.zip'],
			],
		});
		expect(zipOf({ ...source, filters: [] }).zipped).toBe('The 6 PDFs together hold all 379 rows.');
	});
});

describe('a list too long for one Excel or CSV file', () => {
	/** So many entries on each day. */
	const ledger = (perDay: Record<string, number>, more: Pick<ExportSource, 'filters' | 'whole'> = {}) => {
		const days = Object.entries(perDay).flatMap(([day, entries]) => Array<string>(entries).fill(day));
		return {
			fileName: 'ledger-cash',
			title: 'Cash',
			header: ['Date', 'Entry', 'Amount'],
			rows: days.map((day, i): Cell[] => [day, `Entry ${i + 1}`, 1]),
			days,
			...more,
		};
	};
	const YEAR_LONG = { '2026-04-01': 8_000, '2026-09-09': 7_000, '2026-09-10': 12_000, '2027-01-15': 8_000 };

	it.each([
		['xlsx', 'One Excel file takes 20,000', 'The 2 Excel files'],
		['csv', 'One CSV file takes 20,000', 'The 2 CSV files'],
	] as const)(
		'comes in several as %s, each ending with a whole day, and says how many rows one takes',
		(format, takes, all) => {
			const { files, asked, zipped } = exportFiles(ledger(YEAR_LONG, { filters: YEAR }), format, t);
			expect(files.map((f) => [f.request.rows.length, f.range, fileOf(f)])).toEqual([
				[15_000, '1 April to 9 September 2026', `ledger-cash-2026-04-01-to-2026-09-09-part-1-of-2.${format}`],
				[
					20_000,
					'10 September 2026 to 31 March 2027',
					`ledger-cash-2026-09-10-to-2027-03-31-part-2-of-2.${format}`,
				],
			]);
			expect([asked, zipped]).toEqual([
				`You asked for 1 April 2026 to 31 March 2027: 35,000 entries. ${takes}, so it comes in 2.`,
				`${all} together hold 1 April 2026 to 31 March 2027.`,
			]);
		},
	);

	it('says so of a list without days, and of one day alone, which both come in several', () => {
		const many = { '2026-04-01': EXPORT_ROWS_MAX + 1 };
		const { fileName, title, header, rows } = ledger(many);
		expect(exportFiles({ fileName, title, header, rows }, 'xlsx', t).asked).toBe(
			'You asked for 20,001 rows. One Excel file takes 20,000, so it comes in 2.',
		);
		expect(exportFiles(ledger(many), 'xlsx', t).asked).toBe(
			'1 April 2026 alone has 20,001 entries. One Excel file takes 20,000, so it comes in 2.',
		);
	});

	it('of fewer rows, too large by their long words, is cut too, and no number of rows is named', () => {
		const list = ledger({ '2026-04-01': 6_000, '2026-04-02': 6_000 });
		const rows = list.rows.map(([day]) => [day ?? null, 'শাড়ি '.repeat(100), 1]);
		const { files, asked } = exportFiles({ ...list, rows }, 'xlsx', t);
		expect([files.map((f) => f.request.rows.length), asked]).toEqual([
			[6_000, 6_000],
			'You asked for 12,000 rows. That is too many for one Excel file, so it comes in 2.',
		]);
	});

	it('is one file where it fits, and where it is only right as a whole', () => {
		expect(exportFiles(ledger({ '2026-04-01': EXPORT_ROWS_MAX }), 'csv', t).files).toHaveLength(1);
		const whole = ledger({ '2026-04-01': EXPORT_ROWS_MAX + 1 }, { whole: true });
		expect(exportFiles(whole, 'xlsx', t).files.map((f) => f.request.rows.length)).toEqual([20_001]);
	});

	it.each(['pdf', 'xlsx', 'csv'] as const)(
		'holds every row once and in order as %s, also when an entry is added to the list after it was cut',
		(format) => {
			const list = ledger({ ...YEAR_LONG, '2027-03-31': 21_000 }, { filters: YEAR });
			const before = list.rows.map((row) => row[1]);
			const { files } = exportFiles(list, format, t);
			list.rows.unshift(['2026-04-01', 'Added at the top', 1]);
			list.rows.push(['2027-03-31', 'Added at the end', 1]);
			list.days.unshift('2026-04-01');
			list.days.push('2027-03-31');
			expect(files.length).toBeGreaterThan(2);
			expect(files.flatMap((f) => f.request.rows.map((row) => row['c1']))).toEqual(before);
		},
	);
});

describe('every file of an export', () => {
	it('is one the API takes: by its own rule it needs no further cut', () => {
		const days: Record<string, number> = {};
		for (let i = 0; i < 40; i++) days[addDays('2028-02-20', i)] = (i * 37) % 210;
		const source = statement(days, { filters: YEAR, balance: { column: 3, words: 1 } });
		const { files } = exportFiles(source, 'pdf', t);
		for (const { request } of files) {
			expect(exportParts(request.rows, exportRoom('pdf', HEADER.length))).toHaveLength(1);
			expect(request.fileName.length).toBeLessThanOrEqual(80);
			expect(request.part?.line.length).toBeLessThanOrEqual(300);
		}
	});

	it('says it in Bengali too', () => {
		setDateLanguage('bn');
		const source = statement({ '2026-04-03': 60, '2026-07-02': 60 }, { filters: YEAR });
		const { files, asked } = exportFiles(newestFirst(source), 'pdf', words('bn'));
		expect([asked, files[0]?.range, files[0]?.request.part?.line, files[0]?.request.fileName]).toEqual([
			'আপনি চেয়েছিলেন 1 এপ্রিল 2026 থেকে 31 মার্চ 2027। একটি PDF-এ এত বড় তালিকা ধরে না, তাই এটি 2টি PDF-এ আসছে।',
			'31 মার্চ 2027 থেকে পিছিয়ে 2 জুলাই 2026',
			'2টি অংশের 1 নম্বর। আছে: 31 মার্চ 2027 থেকে পিছিয়ে 2 জুলাই 2026। চাওয়া হয়েছিল: 1 এপ্রিল 2026 থেকে 31 মার্চ 2027।',
			'statement-2026-07-02-to-2027-03-31-part-1-of-2',
		]);
	});
});
