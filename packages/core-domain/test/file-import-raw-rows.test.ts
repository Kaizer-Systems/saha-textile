import { describe, expect, it } from 'vitest';

import { LONGEST_ROW_BYTES, RowReader, type RawRow, type RowShape } from '../src/index';
import { chance, inBytes, readLetters } from './file-import-made-files';

const START = { byte: 0, line: 1, number: 1 };
/** What to read: how many cells the heading has (null while that isn't known), and how many of the first ones have a name. */
type Over = Partial<Pick<RowShape, 'letters' | 'separator'>> & { width?: number | null; named?: number };
const shape = ({ width = null, named = width ?? 0, ...over }: Over): RowShape => ({
	letters: 'utf-8',
	separator: ',',
	heading: width === null ? null : Array.from({ length: width }, (_, at) => (at < named ? `Heading ${at}` : ' ')),
	...over,
});

/** Every row of a file, given in pieces; the most the reader held between two of them is told as well. */
function readAll(pieces: readonly Uint8Array[], over: Over = {}, start = START, longest?: number) {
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
const rowsOf = (text: string, over: Over = {}, longest?: number) =>
	readAll([inBytes(text, over.letters ?? 'utf-8')], over, START, longest).rows;
const cellsOf = (text: string, over: Over = {}) => rowsOf(text, over).map(({ cells }) => cells);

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
 * code with the first and was written from the rules alone (INVARIANTS: C4, C5, C18, C19).
 */
function secondReading(text: string, separator: string, width: number | null, named: number, longest: number) {
	type Found = { lines: number; fault: string | null; doubt: string | null; cells: string[] };
	const lines = text.match(/[^\r\n]*(?:\r\n|\r|\n)|[^\r\n]+$/g) ?? [];
	const size = (from: number, to: number) => new TextEncoder().encode(lines.slice(from, to).join('')).byteLength;
	const bare = (line: string) => line.replace(/[\r\n]+$/, '');

	/** The cells of some lines taken as one row, and whether a quote stands loose in one; why not, when they can't be. */
	const asOneRow = (row: string): { cells: string[]; loose: boolean } | 'open' | 'stray' => {
		const cells: string[] = [];
		let loose = false;
		for (let rest = row; ;) {
			// One character at a time: in an open quote a `+` in here tries every way to divide the text, without end.
			const inside = /^ *"((?:[^"]|"")*)"(?!")( *)/.exec(rest);
			if (!inside && /^ *"/.test(rest)) return 'open';
			const behind = inside ? rest.slice(inside[0].length) : '';
			const closed = !!inside && (behind === '' || behind.startsWith(separator));
			if (inside && !closed && /[\r\n]/.test(inside[1] as string)) return 'stray';
			const end = rest.indexOf(separator, inside ? inside[0].length : 0);
			const written = end < 0 ? rest : rest.slice(0, end);
			cells.push(inside && closed ? (inside[1] as string).replaceAll('""', '"') : written);
			loose = loose || (!closed && written.includes('"'));
			if (end < 0) return { cells, loose };
			rest = rest.slice(end + 1);
		}
	};
	const upTo = (cells: string[]) => cells.map((cell) => cell.trim() !== '').lastIndexOf(true) + 1;
	/** What the lines from `at` to `to` are when they can be taken as one row. */
	const judged = (at: number, to: number, { cells, loose }: { cells: string[]; loose: boolean }): Found => {
		const taken = { lines: to - at, fault: null, doubt: null, cells };
		if (width === null) return taken;
		const several = to > at + 1;
		const own = lines.slice(at, to).map(bare);
		const alone = own.filter((line) => line.trim()).map((line) => line.split(separator).length);
		const ends = to < lines.length || /[\r\n]$/.test(lines[to - 1] as string);
		const tooMany = upTo(cells) > 0 && (cells.length > width || upTo(cells) > named);
		const tooFew = cells.length < width && ((loose && ends) || (several && Math.max(...alone) >= width));
		if (tooMany || tooFew || (loose && several))
			return { lines: 1, fault: several ? 'quote_open' : 'cells_differ', doubt: null, cells: [] };
		if (several && width > 1 && Math.min(...alone) >= Math.max(2, cells.length))
			return { ...taken, doubt: 'perhaps_several' };
		return loose ? { ...taken, doubt: 'stray_quote' } : taken;
	};

	const rows: (Found & { line: number })[] = [];
	for (let at = 0; at < lines.length;) {
		let found: Found | null = null;
		for (let to = at + 1; !found; to += 1) {
			const given = { lines: 1, cells: [], fault: 'quote_open', doubt: null };
			// The line end that closes a row isn't counted to its length.
			const before = size(at, to - 1) + new TextEncoder().encode(bare(lines[to - 1] as string)).byteLength;
			const cells = asOneRow(lines.slice(at, to - 1).join('') + bare(lines[to - 1] as string));
			if (cells !== 'open' && cells !== 'stray') {
				const long = before > longest;
				if (long) found = to > at + 1 ? given : { ...given, fault: 'too_long' };
				else found = judged(at, to, cells);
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
		expect(cellsOf('a\tb\n"x;y";z', { separator: '\t' })).toEqual([['a', 'b'], ['"x;y";z']]);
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

	it('takes a cell with a quote where none may stand as it is written, and says so', () => {
		const read = rowsOf('12" wide,5\n"Nila" Saree,6\n"a" "b",7\n"100"0,8\n"12"" wide",9\n', { width: 2 });
		expect(read.map(({ cells, doubt, said }) => [...cells, doubt, said])).toEqual([
			['12" wide', '5', 'stray_quote', '12" wide,5'],
			['"Nila" Saree', '6', 'stray_quote', '"Nila" Saree,6'],
			['"a" "b"', '7', 'stray_quote', '"a" "b",7'],
			// Never 1000.
			['"100"0', '8', 'stray_quote', '"100"0,8'],
			['12" wide', '9', null, ''],
		]);
	});

	it('takes spaces around a cell in quotes for none of it', () => {
		expect(cellsOf('T1, "Sari, red" ,"1,250.00"  \n  ,x, y \n')).toEqual([
			['T1', 'Sari, red', '1,250.00'],
			['  ', 'x', ' y '],
		]);
	});

	it('never guesses which cell belongs under which heading', () => {
		const read = (text: string, over: Over) =>
			rowsOf(text, over).map(({ cells, fault, said }) => [cells.length, fault, said]);
		// An amount with a comma and no quotes would be a 1.
		expect(read('T1,1,250.00\nT2,90\n', { width: 2 })).toEqual([
			[0, 'cells_differ', 'T1,1,250.00'],
			[2, null, ''],
		]);
		// So would it with an empty last cell, or where the heading's last cell has no name.
		expect(read('T1,1,250.00,\nT2,90,late\n', { width: 3 })).toEqual([
			[0, 'cells_differ', 'T1,1,250.00,'],
			[3, null, ''],
		]);
		expect(read('T1,1,250.00\nT2,90,\n', { width: 3, named: 2 })).toEqual([
			[0, 'cells_differ', 'T1,1,250.00'],
			[3, null, ''],
		]);
		// A cell less, and a quote that took a comma with it. Without that quote it may be an empty last cell left out.
		expect(read('T1,"Ram,"250,0.5\nT2,Ram,90\n', { width: 4 })).toEqual([
			[0, 'cells_differ', 'T1,"Ram,"250,0.5'],
			[3, null, ''],
		]);
		// At the end of the file it is a row that breaks off: that is for whoever reads the whole of it.
		expect(rowsOf('T1,"Ram,"25', { width: 4 })).toMatchObject([{ fault: null, cutOff: true }]);
		expect(rowsOf('T1,1,250.00', { width: 2 })).toMatchObject([{ fault: 'cells_differ', cutOff: true }]);
		// A blank row has nothing that could stand in the wrong place.
		expect(read(',, ,,\n', { width: 2 })).toEqual([[5, null, '']]);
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
		expect(rowsOf('"b,2,3\nc 12",5,6\n', { width: 3 })).toMatchObject([{ fault: null, doubt: 'perhaps_several' }]);
		expect(rowsOf('"b,2,3\nc 12",5\n', { width: 3 }).map(({ fault }) => fault)).toEqual([
			'quote_open',
			'cells_differ',
		]);
		// Or there is another quote where none may stand.
		expect(rowsOf('"b,2\nc,", x",5\n', { width: 3 })).toMatchObject([
			{ fault: 'quote_open', said: '"b,2' },
			{ cells: ['c', ', x', '5'], fault: null },
		]);
		expect(rowsOf('"two\nlines",5,6,7\nc,5,6\n', { width: 3 }).map(({ fault }) => fault)).toEqual([
			'quote_open',
			'cells_differ',
			null,
		]);
		// On the last line there is no other line to lose.
		expect(rowsOf('a,1\n"b,2').at(-1)).toMatchObject({ fault: 'quote_open', said: '"b,2', cutOff: true, line: 2 });
	});

	it('says when a row over several lines may be several rows', () => {
		const look = (text: string, width: number | null) =>
			rowsOf(text, { width }).map(({ doubt, said }) => [doubt, said]);
		const several = (said: string) => [['perhaps_several', said]];
		expect(look('"Nila,100\nGita,200\nRam 12",300\n', 2)).toEqual(several('"Nila,100\nGita,200\nRam 12",300'));
		// Two quotes in two rows, each in its middle; and two rows that are short themselves.
		expect(look('1,"Nila,100\n2,Gita",200\n', 3)).toEqual(several('1,"Nila,100\n2,Gita",200'));
		expect(look('"Nila,100\nGita 12",300\n', 3)).toEqual(several('"Nila,100\nGita 12",300'));
		expect(look('"Nila,100\nGita,300"\n', 3)).toEqual(several('"Nila,100\nGita,300"'));
		for (const [text, width] of [
			['"Park Street\n\nKolkata",300\n', 2],
			['"Park Street\nKolkata, WB",300\n', 4],
			['"Nila\nGita"\n', 1],
			['"Nila, x\nGita, y"\n', 1],
			['"Nila,100\nGita",300\n', null],
			['"Nila,100",300\n', 2],
		] as const)
			expect(look(text, width)).toEqual([[null, '']]);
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
			const named = Math.max(1, (width ?? 1) - next(2));
			return { next, text, width, named, longest: LONGEST[next(3)] as number };
		};
		const FILES = 6_000;

		it('reads what a second reader reads that holds the whole file', () => {
			const faults = new Set<string>();
			for (let start = 1; start <= FILES; start += 1) {
				const { text, width, named, longest } = made(start);
				const rows = rowsOf(text, { width, named }, longest);
				for (const { fault, doubt } of rows) faults.add(fault ?? doubt ?? 'none');
				expect({
					start,
					rows: rows.map(({ line, lines, fault, doubt, cells }) => ({ line, lines, fault, doubt, cells })),
				}).toEqual({
					start,
					rows: secondReading(text, ',', width, named, longest),
				});
			}
			// Every fault and every doubt it knows came up.
			expect([...faults].sort()).toEqual(
				['cells_differ', 'none', 'perhaps_several', 'quote_open', 'stray_quote', 'too_long'].sort(),
			);
		});

		it('reads the same rows however the file is cut into pieces, in each alphabet', () => {
			for (let start = 1; start <= FILES; start += 1) {
				const { next, text, width, named } = made(start);
				const letters = (['utf-8', 'utf-16le', 'utf-16be'] as const)[next(3)] as RowShape['letters'];
				const bytes = inBytes(text, letters);
				const over = { letters, width, named };
				const whole = readAll([bytes], over, START, 60).rows;
				expect({ start, rows: readAll(pieces(bytes, next), over, START, 60).rows }).toEqual({
					start,
					rows: whole,
				});
			}
		});

		it('goes on from the end of any row as if it had never stopped, and misses no byte and no line', () => {
			for (let start = 1; start <= FILES / 4; start += 1) {
				const { next, text, width, named, longest } = made(start);
				const bytes = inBytes(text, 'utf-8');
				const { rows } = readAll([bytes], { width, named }, START, longest);
				let place = START;
				for (const [at, row] of rows.entries()) {
					expect([row.from, row.line, row.number]).toEqual([place.byte, place.line, place.number]);
					place = { byte: row.to, line: row.line + row.lines, number: row.number + 1 };
					const rest = readAll(pieces(bytes.slice(row.to), next), { width, named }, place, longest).rows;
					expect({ start, at, rest }).toEqual({ start, at, rest: rows.slice(at + 1) });
				}
				expect(place.byte).toBe(bytes.byteLength);
				expect(place.line - 1).toBe((text.match(/[^\r\n]*(?:\r\n|\r|\n)|[^\r\n]+$/g) ?? []).length);
			}
		});
	});

	describe('over whole rows with one thing wrong in them', () => {
		const CELLS = [
			'Nila',
			'7',
			'250.00',
			'',
			'তাঁত',
			'Sari, red',
			'1,250.00',
			', x',
			'two\nlines',
			'say "yes"',
			'a\n\nb,c',
		];
		const WIDTH = 4;
		const quoted = (cell: string) => (/[",\n]/.test(cell) ? `"${cell.replaceAll('"', '""')}"` : cell);
		const WRONGS = [
			'nothing',
			'quotes left out',
			'a cell too many',
			'a quote too many',
			'a quote too few',
		] as const;
		const FILES = 12_000;

		/** A file whose maker knows each row, and what was done to one of them. */
		const made = (start: number) => {
			const next = chance(start);
			const rows = Array.from({ length: 2 + next(5) }, () =>
				Array.from({ length: WIDTH }, () => CELLS[next(CELLS.length)] as string),
			);
			// A wholly blank row is another matter.
			for (const row of rows) if (row.every((cell) => !cell)) row[0] = 'Anu';
			const bad = next(rows.length);
			const cells = rows[bad] as string[];
			const as = cells.map(quoted);
			let wrong: (typeof WRONGS)[number] = WRONGS[next(WRONGS.length)] as (typeof WRONGS)[number];
			const withComma = cells.findIndex((cell) => cell.includes(',') && !/["\n]/.test(cell));
			if (wrong === 'quotes left out' && withComma < 0) wrong = 'nothing';
			if (wrong === 'quotes left out') as[withComma] = cells[withComma] as string;
			if (wrong === 'a cell too many') as.splice(next(WIDTH + 1), 0, '');
			let text = as.join(',');
			if (wrong === 'a quote too many') {
				const place = next(text.length + 1);
				text = `${text.slice(0, place)}"${text.slice(place)}`;
			}
			const places = [...text.matchAll(/"/g)].map(({ index }) => index);
			if (wrong === 'a quote too few' && !places.length) wrong = 'nothing';
			if (wrong === 'a quote too few') {
				const place = places[next(places.length)] as number;
				text = text.slice(0, place) + text.slice(place + 1);
			}
			const texts = rows.map((row, at) => (at === bad ? text : row.map(quoted).join(',')));
			let line = 1;
			const truth = rows.map((own, at) => {
				const lines = (texts[at] as string).split('\n').length;
				line += lines;
				return { line: line - lines, lines, cells: own };
			});
			return { text: `${texts.join('\n')}\n`, truth, bad, wrong };
		};

		it('takes no row without a word that nobody wrote, and loses none', () => {
			const came = new Map<string, number>();
			for (let start = 1; start <= FILES; start += 1) {
				const { text, truth, bad, wrong } = made(start);
				const rows = rowsOf(text, { width: WIDTH });
				const wrote = new Map(truth.map(({ line, cells }) => [line, cells]));
				const at = `file ${start}, ${wrong} in row ${bad + 1}: ${JSON.stringify(text)}`;
				const isShort = ({ fault, cells }: RawRow) => !fault && cells.length < WIDTH;
				/** Whether a row that is stopped stands right before or after one, with nothing but the rest of a cell between. */
				const besideStopped = (row: number) =>
					[-1, 1].some((step) => {
						let other = row + step;
						while (rows[other] && isShort(rows[other] as RawRow)) other += step;
						return !!rows[other]?.fault;
					});
				for (const [row, one] of rows.entries()) {
					if (one.fault || one.doubt || isShort(one)) continue;
					if (besideStopped(row)) came.set('beside', (came.get('beside') ?? 0) + 1);
					else expect(one.cells, at).toEqual(wrote.get(one.line));
				}
				// Every other row is there as it was written, or within one that is perhaps several.
				for (const [row, { line, lines, cells }] of truth.entries()) {
					if (row === bad) continue;
					const as = rows.find((one) => one.line <= line && line < one.line + one.lines);
					if (as?.doubt === 'perhaps_several') came.set('within', (came.get('within') ?? 0) + 1);
					else expect(as, at).toMatchObject({ line, lines, cells, fault: null });
				}
				// What is wrong is said, where it changed what the row says at all.
				if (wrong === 'quotes left out' || wrong === 'a cell too many')
					expect(
						rows.some(({ fault, line }) => fault && line === truth[bad]?.line),
						at,
					).toBe(true);
				if (wrong === 'nothing')
					expect(
						rows.map(({ cells }) => cells),
						at,
					).toEqual(truth.map(({ cells }) => cells));
				came.set(wrong, (came.get(wrong) ?? 0) + 1);
			}
			for (const what of [...WRONGS, 'within', 'beside']) expect(came.get(what), what).toBeGreaterThan(100);
		});
	});
});
