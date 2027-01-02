import { describe, expect, it } from 'vitest';

import { ExportRequest } from '../src/exports';
import {
	EXPORT_BODY_MAX_BYTES,
	EXPORT_PDF_CELLS_MAX,
	EXPORT_PDF_ROWS_MAX_BYTES,
	EXPORT_ROWS_MAX,
	exportParts,
	exportRoom,
	type ExportPart,
} from '../src/values';

/** A made-up list: so many entries on each day. */
type Days = readonly (readonly [day: string, entries: number])[];
const listOf = (days: Days) => {
	const rows = days.flatMap(([day, n]) => Array.from({ length: n }, (_, entry) => ({ day, entry })));
	return { rows, days: rows.map((row) => row.day) };
};
/** Ten rows to a file, whatever their length. */
const TEN = { rows: 10, bytes: 1_000_000 };
const cut = (days: Days, room = TEN) => {
	const list = listOf(days);
	return exportParts(list.rows, room, { days: list.days });
};
/** "a–b 1-10" for the days and rows of a file, with "3-7 of 25" for the entries of a day that fills several. */
const said = (parts: readonly ExportPart[]) =>
	parts.map(
		(p) =>
			`${p.first}${p.first === p.last ? '' : `–${p.last}`} ${p.from + 1}-${p.to}${p.split ? `, ${p.split.from}-${p.split.to} of ${p.split.of}` : ''}`,
	);

describe('the room in one file', () => {
	/** The rest of a request beside its rows, as long as it can be: a title, twenty filters and forty headings. */
	const rest = Buffer.byteLength(
		JSON.stringify({
			title: 'ব'.repeat(120),
			filters: Array(20).fill('ব'.repeat(280)),
			columns: Array(40).fill('ব'.repeat(180)),
		}),
	);

	it('is 20,000 cells and 768 KB for a PDF, and 20,000 rows of a 12 MB request for CSV and Excel', () => {
		expect(exportRoom('pdf', 12)).toEqual({ rows: 1_666, bytes: EXPORT_PDF_ROWS_MAX_BYTES });
		expect(exportRoom('pdf', 4)).toEqual({ rows: EXPORT_PDF_CELLS_MAX / 4, bytes: 768 * 1024 });
		for (const format of ['csv', 'xlsx'] as const) {
			const room = exportRoom(format, 40);
			expect(room.rows).toBe(EXPORT_ROWS_MAX);
			expect(room.bytes + rest).toBeLessThan(EXPORT_BODY_MAX_BYTES);
		}
	});

	it('keeps the request for a PDF within the 1 MB of an ordinary one, so it never takes the turn of a large request', () => {
		expect(exportRoom('pdf', 1).bytes + rest).toBeLessThan(1024 * 1024);
	});
});

describe('a list cut at whole days', () => {
	it.each<[string, Days, string[]]>([
		[
			'one file when it all fits',
			[
				['01', 4],
				['02', 6],
			],
			['01–02 1-10'],
		],
		[
			'whole days until the next doesn’t fit',
			[
				['01', 4],
				['02', 5],
				['03', 2],
				['04', 8],
			],
			['01–02 1-9', '03–04 10-19'],
		],
		[
			'a file for each day that leaves no room for the next',
			[
				['01', 10],
				['02', 10],
				['03', 1],
			],
			['01 1-10', '02 11-20', '03 21-21'],
		],
		[
			'a long day first: alone in as many files as it takes, and the day after it in a new one',
			[
				['01', 25],
				['02', 1],
				['03', 2],
			],
			['01 1-10, 1-10 of 25', '01 11-20, 11-20 of 25', '01 21-25, 21-25 of 25', '02–03 26-28'],
		],
		[
			'a long day in the middle: a new file for it, although the one before has room',
			[
				['01', 3],
				['02', 21],
				['03', 9],
			],
			['01 1-3', '02 4-13, 1-10 of 21', '02 14-23, 11-20 of 21', '02 24-24, 21-21 of 21', '03 25-33'],
		],
		[
			'a long day last',
			[
				['01', 3],
				['02', 4],
				['03', 11],
			],
			['01–02 1-7', '03 8-17, 1-10 of 11', '03 18-18, 11-11 of 11'],
		],
		[
			'two long days in a row, never in one file',
			[
				['01', 11],
				['02', 12],
				['03', 1],
			],
			[
				'01 1-10, 1-10 of 11',
				'01 11-11, 11-11 of 11',
				'02 12-21, 1-10 of 12',
				'02 22-23, 11-12 of 12',
				'03 24-24',
			],
		],
		[
			'the newest day first, the same way',
			[
				['31', 4],
				['30', 5],
				['29', 2],
				['28', 13],
				['27', 1],
			],
			['31–30 1-9', '29 10-11', '28 12-21, 1-10 of 13', '28 22-24, 11-13 of 13', '27 25-25'],
		],
		['nothing for an empty list', [], []],
	])('%s', (_, days, files) => {
		expect(said(cut(days))).toEqual(files);
	});

	it('goes by the length of the rows too, and a row over the room by itself gets its own file', () => {
		const rows = ['a', 'b', 'x'.repeat(200), 'c'].map((text) => ({ text }));
		// {"text":"a"} and its comma: 13 bytes.
		expect(exportParts(rows, { rows: 10, bytes: 26 }).map((p) => [p.from, p.to])).toEqual([
			[0, 2],
			[2, 3],
			[3, 4],
		]);
		// Bengali letters are three bytes each in the request: 15 for one, 18 for two.
		const bengali = ['ক', 'খ', 'গ'].map((text) => ({ text }));
		expect(exportParts(bengali, { rows: 10, bytes: 30 }).map((p) => [p.from, p.to])).toEqual([
			[0, 2],
			[2, 3],
		]);
	});

	it('counts the bytes a request holds, whatever the letters', () => {
		const texts = ['Tant', '₹1,450.00', 'উল্টো এন্ট্রি', 'é', '🧵', 'a"b\\c\n'];
		for (const text of texts) {
			const rows = Array.from({ length: 3 }, () => ({ text }));
			// All three rows and their commas, without the list's own two brackets and one comma less.
			const bytes = Buffer.byteLength(JSON.stringify(rows)) - 1;
			expect(exportParts(rows, { rows: 10, bytes })).toHaveLength(1);
			expect(exportParts(rows, { rows: 10, bytes: bytes - 1 })).toHaveLength(2);
		}
	});

	it('loses no entry and gives none twice, on every mix of days, from either end', () => {
		let seed = 26;
		const next = (most: number) => {
			seed = (seed * 48_271) % 2_147_483_647;
			return seed % most;
		};
		for (let round = 0; round < 600; round += 1) {
			const oldest = Array.from({ length: 1 + next(12) }, (_, i): [string, number] => [
				String(i + 1).padStart(2, '0'),
				next(5) === 0 ? 11 + next(30) : 1 + next(10),
			]);
			const days = round % 2 ? oldest : oldest.reverse();
			const list = listOf(days);
			const parts = exportParts(list.rows, TEN, { days: list.days });
			expect(parts.flatMap((p) => list.rows.slice(p.from, p.to))).toEqual(list.rows);
			parts.forEach((p, i) => {
				const held = new Set(list.days.slice(p.from, p.to));
				expect(p.to - p.from).toBeLessThanOrEqual(10);
				expect([p.first, p.last]).toEqual([list.days[p.from], list.days[p.to - 1]]);
				const total = list.days.filter((day) => day === p.first).length;
				if (p.split) {
					expect([...held]).toEqual([p.first]);
					expect(total).toBeGreaterThan(10);
					expect([p.split.of, p.split.to - p.split.from]).toEqual([total, p.to - p.from - 1]);
				} else {
					// Whole days only, and not one that would still have fitted.
					for (const day of held)
						expect(list.days.filter((d) => d === day)).toHaveLength(
							list.days.slice(p.from, p.to).filter((d) => d === day).length,
						);
					const after = parts[i + 1];
					if (after && !after.split) {
						const nextDay = list.days.filter((d) => d === after.first).length;
						expect(p.to - p.from + nextDay).toBeGreaterThan(10);
					}
				}
			});
		}
	});
});

describe('a list that doesn’t run by day', () => {
	const rows = listOf([
		['01', 6],
		['03', 6],
		['02', 6],
	]);

	it('is cut between any two rows when a person sorted it by something else, or a row has no day', () => {
		const files = ['null 1-10', 'null 11-18'];
		expect(said(exportParts(rows.rows, TEN, { days: rows.days }))).toEqual(files);
		expect(said(exportParts(rows.rows, TEN))).toEqual(files);
		const without = rows.days.map((_, i) => (i === 7 ? null : '01'));
		expect(said(exportParts(rows.rows, TEN, { days: without }))).toEqual(files);
	});

	it('keeps a group whole, and splits only one that is too long for a file', () => {
		const groups = ['Asha', 'Bela', 'Chitra'].flatMap((name, i) =>
			Array<string>([6, 13, 4][i] as number).fill(name),
		);
		expect(
			said(
				exportParts(
					groups.map((name) => ({ name })),
					TEN,
					{ groups },
				),
			),
		).toEqual(['null 1-6', 'null 7-16, 1-10 of 13', 'null 17-19, 11-13 of 13', 'null 20-23']);
	});
});

describe('one file’s request', () => {
	const request = {
		format: 'pdf',
		title: 'Day book',
		fileName: 'day-book',
		columns: [{ key: 'c0', label: 'Date' }],
		rows: [],
	};
	const line = 'Part 2 of 3. Holds rows 1,001 to 2,000 of 2,400.';

	it('names the part it is, with a line that says what it holds; a whole list names none', () => {
		expect(ExportRequest.parse({ ...request, part: { number: 2, of: 3, line } }).part).toEqual({
			number: 2,
			of: 3,
			line,
		});
		expect(ExportRequest.parse(request)).toMatchObject({ part: null, opening: null, totals: null });
	});

	it.each([
		['a part after the last', { number: 4, of: 3, line }],
		['a part before the first', { number: 0, of: 3, line }],
		['a list of one part', { number: 1, of: 1, line }],
		['a part without words', { number: 1, of: 3, line: ' ' }],
	])('refuses %s', (_, part) => {
		expect(ExportRequest.safeParse({ ...request, part }).success).toBe(false);
	});
});
