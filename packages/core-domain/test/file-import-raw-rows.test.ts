import { describe, expect, it } from 'vitest';

import { LONGEST_ROW_BYTES, RowReader, type RawRow, type RowShape } from '../src/index';
import { chance, inBytes, readLetters } from './file-import-made-files';

const START = { byte: 0, line: 1, number: 1 };
const shape = (over: Partial<RowShape> = {}): RowShape => ({ letters: 'utf-8', separator: ',', width: null, ...over });

/** Every row of a file, given in pieces; the most the reader held between two of them is told as well. */
function readAll(pieces: readonly Uint8Array[], over: Partial<RowShape> = {}, start = START, longest?: number) {
	const reader = new RowReader(shape(over), readLetters, start, longest);
	const rows: RawRow[] = [];
	let held = 0;
	for (const piece of pieces) {
		rows.push(...reader.push(piece));
		held = Math.max(held, reader.holds);
	}
	rows.push(...reader.end());
	return { rows, held };
}
const rowsOf = (text: string, over: Partial<RowShape> = {}, longest?: number) =>
	readAll([inBytes(text, over.letters ?? 'utf-8')], over, START, longest).rows;
const cellsOf = (text: string, over: Partial<RowShape> = {}) => rowsOf(text, over).map(({ cells }) => cells);

/** The bytes cut at places taken by chance. */
function pieces(bytes: Uint8Array, next: (below: number) => number): Uint8Array[] {
	const cut: Uint8Array[] = [];
	for (let from = 0; from < bytes.byteLength;) {
		const to = from + 1 + next(1 + next(bytes.byteLength));
		cut.push(bytes.slice(from, to));
		from = to;
	}
	return cut;
}

/**
 * The second reader: it holds the whole text and its lines, and tries for each row how many lines it takes. It shares no
 * code with the first and was written from the rules alone (INVARIANTS: C4, C5).
 */
function secondReading(text: string, separator: string, width: number | null, longest: number) {
	const lines = text.match(/[^\r\n]*(?:\r\n|\r|\n)|[^\r\n]+$/g) ?? [];
	const size = (from: number, to: number) => new TextEncoder().encode(lines.slice(from, to).join('')).byteLength;
	const bare = (line: string) => line.replace(/[\r\n]+$/, '');

	/** The cells of some lines taken as one row; why not, when they can't be. */
	const asOneRow = (row: string): string[] | 'open' | 'stray' => {
		const cells: string[] = [];
		for (let rest = row; ;) {
			if (!rest.startsWith('"')) {
				const end = rest.indexOf(separator);
				cells.push(end < 0 ? rest : rest.slice(0, end));
				if (end < 0) return cells;
				rest = rest.slice(end + 1);
				continue;
			}
			// One character at a time: in an open quote a `+` in here tries every way to divide the text, without end.
			const inside = /^"((?:[^"]|"")*)"(?!")( *)/.exec(rest);
			if (!inside) return 'open';
			const value = (inside[1] as string).replaceAll('""', '"');
			rest = rest.slice(inside[0].length);
			if (rest === '' || rest.startsWith(separator)) {
				cells.push(value);
				if (rest === '') return cells;
				rest = rest.slice(1);
				continue;
			}
			if (/[\r\n]/.test(inside[1] as string)) return 'stray';
			const end = rest.indexOf(separator);
			cells.push(value + inside[2] + (end < 0 ? rest : rest.slice(0, end)).trimEnd());
			if (end < 0) return cells;
			rest = rest.slice(end + 1);
		}
	};

	const rows: { line: number; lines: number; fault: string | null; cells: string[] }[] = [];
	for (let at = 0; at < lines.length;) {
		let found: { lines: number; fault: string | null; cells: string[] } | null = null;
		for (let to = at + 1; !found; to += 1) {
			const given = { lines: 1, cells: [], fault: 'quote_open' };
			// The line end that closes a row isn't counted to its length.
			const before = size(at, to - 1) + new TextEncoder().encode(bare(lines[to - 1] as string)).byteLength;
			const cells = asOneRow(lines.slice(at, to - 1).join('') + bare(lines[to - 1] as string));
			if (cells !== 'open' && cells !== 'stray') {
				const long = before > longest;
				if (long) found = to > at + 1 ? given : { lines: 1, cells: [], fault: 'too_long' };
				else if (to > at + 1 && width !== null && cells.length !== width) found = given;
				else found = { lines: to - at, cells, fault: null };
			} else if (cells === 'stray' || to === lines.length)
				found = before > longest && to === at + 1 ? { ...given, fault: 'too_long' } : given;
			else if (before > longest) found = to === at + 1 ? { ...given, fault: 'too_long' } : given;
		}
		rows.push({ line: at + 1, ...found });
		at += found.lines;
	}
	return rows;
}

describe('the rows of a file as it arrives', () => {
	it('takes cells apart as spreadsheets write them', () => {
		expect(cellsOf('Name,Amount\nSaree,100\r\nDupatta,"1,234.50"\rBlouse,')).toEqual([
			['Name', 'Amount'],
			['Saree', '100'],
			['Dupatta', '1,234.50'],
			['Blouse', ''],
		]);
		expect(cellsOf('a\tb\n"x;y";z', { separator: '\t' })).toEqual([['a', 'b'], ['x;y;z']]);
		expect(cellsOf('"say ""nila""",b\n"two\nlines","","c" ,d\n')).toEqual([
			['say "nila"', 'b'],
			['two\nlines', '', 'c', 'd'],
		]);
		expect(cellsOf('')).toEqual([]);
		expect(cellsOf('\n\n')).toEqual([[''], ['']]);
	});

	it('says where each row stands: its line, its number in a spreadsheet, its bytes and whether the file ends in it', () => {
		const rows = rowsOf('a,b\n"x\ny",1\r\n₹,2');
		expect(
			rows.map(({ line, lines, number, from, to, cutOff }) => [line, lines, number, from, to, cutOff]),
		).toEqual([
			[1, 1, 1, 0, 4, false],
			[2, 2, 2, 4, 13, false],
			[4, 1, 3, 13, 18, true],
		]);
	});

	it('takes a quote within a cell, or after one on the same line, as it is written', () => {
		expect(cellsOf('12" wide,5\n"Nila" Saree,6\n"a" "b",7')).toEqual([
			['12" wide', '5'],
			['Nila Saree', '6'],
			['a "b"', '7'],
		]);
	});

	it('gives up the first line alone where a quote is never closed, and reads the next row', () => {
		// The file ends inside it.
		const open = rowsOf('a,1\n"b,2\nc,3\nd,4\n');
		expect(open.map(({ cells, fault, said }) => [cells, fault, said])).toEqual([
			[['a', '1'], null, ''],
			[[], 'quote_open', '"b,2'],
			[['c', '3'], null, ''],
			[['d', '4'], null, ''],
		]);
		// Something else follows the next quote, with a space before it or not.
		for (const line of ['"d",4', '" d,4'])
			expect(rowsOf(`"b,2\n${line}\n`).map(({ fault }) => fault)).toEqual([
				'quote_open',
				line === '"d",4' ? null : 'quote_open',
			]);
		// It is closed by chance, but the cells aren't as many as the heading's.
		expect(rowsOf('"b,2,3\nc 12",5\n', { width: 3 }).map(({ fault }) => fault)).toEqual(['quote_open', null]);
		// On the last line there is no other line to lose.
		expect(rowsOf('a,1\n"b,2').at(-1)).toMatchObject({ fault: 'quote_open', said: '"b,2', cutOff: true, line: 2 });
	});

	it('says when a row over several lines may be several rows', () => {
		const look = (text: string, width: number | null) => rowsOf(text, { width }).map((row) => row.perhapsSeveral);
		expect(look('"Nila,100\nGita,200\nRam 12",300\n', 2)).toEqual([true]);
		expect(look('"Park Street\nKolkata",300\n', 2)).toEqual([false]);
		expect(look('"Nila\nGita"\n', 1)).toEqual([false]);
		expect(look('"Nila,100\nGita",300\n', null)).toEqual([false]);
		expect(look('"Nila,100",300\n', 2)).toEqual([false]);
	});

	it('passes over a row that is longer than one can be, without keeping it', () => {
		const long = `${'x'.repeat(50)}₹,1\r\n`;
		expect(rowsOf(`a,1\n${long}b,2`, {}, 20)).toMatchObject([
			{ cells: ['a', '1'] },
			{ cells: [], fault: 'too_long', line: 2, from: 4, to: 4 + 57, cutOff: false },
			{ cells: ['b', '2'], line: 3, from: 61 },
		]);
		expect(rowsOf(`"${'x'.repeat(50)}`, {}, 20)).toMatchObject([{ fault: 'too_long', cutOff: true, to: 51 }]);
		// What is shown of it is its start, never half a letter.
		const shown = rowsOf(`${'ক'.repeat(500)}\n`, {}, 1400)[0] as RawRow;
		expect([shown.said.length, new Set(shown.said)]).toEqual([133, new Set(['ক'])]);
	});

	it('holds one unfinished row and no more, however large the file', () => {
		const row = inBytes(`${'Cotton saree, '.repeat(20)}1\n`, 'utf-8');
		const many = Array.from({ length: 20_000 }, () => row);
		const few = readAll(many.slice(0, 200));
		const all = readAll(many);
		expect([few.rows.length, all.rows.length]).toEqual([200, 20_000]);
		expect([few.held, all.held]).toEqual([0, 0]);
		// A row that never ends: no more than the longest one and the piece at hand.
		const piece = new Uint8Array(64 * 1024).fill(0x78);
		const endless = readAll(Array.from({ length: 100 }, () => piece));
		expect(endless.held).toBeLessThanOrEqual(LONGEST_ROW_BYTES + piece.byteLength);
		expect(endless.rows).toMatchObject([{ fault: 'too_long', to: 100 * piece.byteLength }]);
	});

	describe('over files made from a number', () => {
		const WORDS = [
			'a',
			'Nila',
			'₹',
			'শাড়ি',
			'😀',
			' ',
			'12',
			'"',
			'""',
			'"',
			',',
			',',
			'\n',
			'\n',
			'\r\n',
			'\r',
			'-5.00',
		];
		const LONGEST = [24, 60, LONGEST_ROW_BYTES];
		const made = (start: number) => {
			const next = chance(start);
			const text = Array.from({ length: next(45) }, () => WORDS[next(WORDS.length)]).join('');
			const width = [null, 1, 2, 3][next(4)] as number | null;
			return { next, text, width, longest: LONGEST[next(3)] as number };
		};
		const FILES = 6_000;

		it('reads what a second reader reads that holds the whole file', () => {
			const faults = new Set<string | null>();
			for (let start = 1; start <= FILES; start += 1) {
				const { text, width, longest } = made(start);
				const rows = rowsOf(text, { width }, longest);
				for (const { fault } of rows) faults.add(fault);
				expect({
					start,
					rows: rows.map(({ line, lines, fault, cells }) => ({ line, lines, fault, cells })),
				}).toEqual({
					start,
					rows: secondReading(text, ',', width, longest),
				});
			}
			// Every fault it knows came up.
			expect([...faults].sort()).toEqual(['quote_open', 'too_long', null].sort());
		});

		it('reads the same rows however the file is cut into pieces, in each alphabet', () => {
			for (let start = 1; start <= FILES; start += 1) {
				const { next, text, width } = made(start);
				const letters = (['utf-8', 'utf-16le', 'utf-16be'] as const)[next(3)] as RowShape['letters'];
				const bytes = inBytes(text, letters);
				const whole = readAll([bytes], { letters, width }, START, 60).rows;
				expect({ start, rows: readAll(pieces(bytes, next), { letters, width }, START, 60).rows }).toEqual({
					start,
					rows: whole,
				});
			}
		});

		it('goes on from the end of any row as if it had never stopped, and misses no byte and no line', () => {
			for (let start = 1; start <= FILES / 4; start += 1) {
				const { next, text, width, longest } = made(start);
				const bytes = inBytes(text, 'utf-8');
				const { rows } = readAll([bytes], { width }, START, longest);
				let place = START;
				for (const [at, row] of rows.entries()) {
					expect([row.from, row.line, row.number]).toEqual([place.byte, place.line, place.number]);
					place = { byte: row.to, line: row.line + row.lines, number: row.number + 1 };
					const rest = readAll(pieces(bytes.slice(row.to), next), { width }, place, longest).rows;
					expect({ start, at, rest }).toEqual({ start, at, rest: rows.slice(at + 1) });
				}
				expect(place.byte).toBe(bytes.byteLength);
				expect(place.line - 1).toBe((text.match(/[^\r\n]*(?:\r\n|\r|\n)|[^\r\n]+$/g) ?? []).length);
			}
		});
	});
});
