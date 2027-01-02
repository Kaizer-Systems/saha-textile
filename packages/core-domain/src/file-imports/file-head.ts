import type { FileImportHead, FileLetters } from '@saha-textile/contracts';

import { columnHabits } from './cell-sorts';
import { isWider, lastFilled, RowReader, type RawRow, type ReadLetters } from './raw-rows';

/** How much of a file is read to see what it is: its alphabet, what parts its cells, and its heading. */
export const HEAD_BYTES = 256 * 1024;
/** Among how many rows its heading is looked for. */
const ROWS_LOOKED_AT = 30;
/** In how many bytes the alphabet is looked for where the file doesn't name it. */
const LETTERS_LOOKED_AT = 1024;

export type HeadRefusal =
	| 'file_empty'
	| 'file_is_excel'
	| 'file_is_old_excel'
	| 'file_is_pdf'
	| 'file_not_text'
	| 'file_without_heading'
	| 'file_rows_too_wide';

/** Files that are something else, by their first bytes. */
const SOMETHING_ELSE: readonly (readonly [HeadRefusal, readonly number[]])[] = [
	// An .xlsx is a zip.
	['file_is_excel', [0x50, 0x4b, 0x03, 0x04]],
	['file_is_old_excel', [0xd0, 0xcf, 0x11, 0xe0]],
	['file_is_pdf', [0x25, 0x50, 0x44, 0x46]],
];
/** The marks a file may begin with, which name its alphabet and aren't part of its text. */
const NAMED: readonly (readonly [FileLetters, readonly number[]])[] = [
	['utf-8', [0xef, 0xbb, 0xbf]],
	['utf-16le', [0xff, 0xfe]],
	['utf-16be', [0xfe, 0xff]],
];

const beginsWith = (bytes: Uint8Array, mark: readonly number[]) => mark.every((byte, at) => bytes[at] === byte);

/** The alphabet, and at which byte the text begins; null for a file that is no text. */
function alphabet(bytes: Uint8Array): { letters: FileLetters; begins: number } | null {
	const named = NAMED.find(([, mark]) => beginsWith(bytes, mark));
	if (named) return { letters: named[0], begins: named[1].length };
	// Two bytes a letter: in a table, full of digits and separators, one of the two is mostly nil, and always the same one.
	const nil = [0, 0];
	const looked = bytes.subarray(0, LETTERS_LOOKED_AT);
	for (const [at, byte] of looked.entries()) if (byte === 0) nil[at % 2] = (nil[at % 2] as number) + 1;
	const [first, second] = nil as [number, number];
	if (!first && !second) return { letters: 'utf-8', begins: 0 };
	const many = looked.byteLength / 6;
	if (second > many && !first) return { letters: 'utf-16le', begins: 0 };
	if (first > many && !second) return { letters: 'utf-16be', begins: 0 };
	return null;
}

const filled = (row: RawRow) => row.cells.filter((cell) => cell.trim()).length;

/**
 * What the start of a file says about the rest: `bytes` is the whole file when it is `whole`, or its first `HEAD_BYTES`.
 *
 * The heading is the first row with at least half as many filled cells as the fullest of the first rows, and two at least
 * where any has two: a title or an address over a table has fewer. What parts the cells is whatever gives the heading the
 * most of them.
 *
 * Where most of the rows under it have more cells than it names, the file is refused: a column has no name, or its amounts
 * have a comma and no quotes, and which of the two can't be told. Where only some have, each of those is a row nobody can
 * take apart (`cells_differ`).
 *
 * The rows under the heading also show what each column holds, which a row with too few cells is measured by.
 */
export function readHead(bytes: Uint8Array, whole: boolean, read: ReadLetters): FileImportHead | HeadRefusal {
	const other = SOMETHING_ELSE.find(([, mark]) => beginsWith(bytes, mark));
	if (other) return other[0];
	const text = alphabet(bytes);
	if (!text) return 'file_not_text';
	const { letters, begins } = text;
	let best: { row: RawRow; separator: FileImportHead['separator']; under: RawRow[] } | null = null;
	for (const separator of [',', ';', '\t'] as const) {
		const shape = { letters, separator, heading: null, sorts: [], filled: [] };
		const reader = new RowReader(shape, read, { byte: begins, line: 1, number: 1 });
		const rows = reader.push(bytes.subarray(begins));
		if (whole) rows.push(...reader.end());
		const first = rows.slice(0, ROWS_LOOKED_AT);
		const fullest = Math.max(0, ...first.map(filled));
		const row = first.find((one) => filled(one) >= Math.max(Math.min(2, fullest), fullest / 2) && filled(one) > 0);
		if (row && (!best || filled(row) > filled(best.row)))
			best = { row, separator, under: rows.slice(rows.indexOf(row) + 1).filter(filled) };
	}
	if (!best) return whole && !read(bytes.subarray(begins), letters).trim() ? 'file_empty' : 'file_without_heading';
	const { row, separator, under } = best;
	const heading = row.cells.map((cell) => cell.trim());
	const fitting = under.map(({ cells }) => cells).filter((cells) => !isWider(cells, heading));
	if (fitting.length * 2 < under.length) return 'file_rows_too_wide';
	return {
		letters,
		separator,
		heading,
		...columnHabits(fitting, lastFilled(heading), heading.length),
		byte: row.to,
		line: row.line + row.lines,
		number: row.number + 1,
	};
}
