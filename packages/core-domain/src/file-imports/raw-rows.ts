import type { FileImportHead, FileLetters } from '@saha-textile/contracts';

import { fitsItsColumns, lacksAFilledOne } from './cell-sorts';

/** The longest one row of a file may be. It bounds what is held in the memory, not how many rows there are. */
export const LONGEST_ROW_BYTES = 1024 * 1024;

/** Bytes as text in one of the alphabets; what isn't a letter becomes U+FFFD. Given by who runs it: core has none. */
export type ReadLetters = (bytes: Uint8Array, letters: FileLetters) => string;

/** Where a row begins. */
export interface RowStart {
	readonly byte: number;
	readonly line: number;
	/** Its number as a spreadsheet shows it, where a cell over two lines is still one row. */
	readonly number: number;
}

/** One row as the file holds it, or one that couldn't be taken apart. */
export interface RawRow {
	readonly line: number;
	readonly lines: number;
	readonly number: number;
	/** Its bytes: from the first, up to the one after its line end. */
	readonly from: number;
	readonly to: number;
	/** Its cells; none when it couldn't be taken apart. */
	readonly cells: readonly string[];
	/**
	 * `quote_open`: a quote begins in it that nobody closes, so its cells can't be told from the rows after it. It is one
	 * line then, and the next row begins right after it. `too_long`: longer than a row can be. `cells_differ`: it has more
	 * cells than the heading names, or fewer and a quote where none may stand or a cell of another sort than its column holds,
	 * so nobody can tell which cell belongs under which heading: "1,250.00" without its quotes is a 1 and a 250.00, and where
	 * a name was left out the amount stands under "Name".
	 */
	readonly fault: 'quote_open' | 'too_long' | 'cells_differ' | null;
	/**
	 * It has its cells, but may have been meant otherwise. `perhaps_several`: it goes over several lines and each of them
	 * alone has as many cells, so two stray quotes may have joined several rows. `stray_quote`: a quote stands where none may,
	 * within a cell without quotes or with something behind it; that cell is taken as it is written. `cells_fewer`: it has too
	 * few cells and nothing in a column that nearly every row fills, so one may be missing in its middle.
	 */
	readonly doubt: 'perhaps_several' | 'stray_quote' | 'cells_fewer' | null;
	/** The start of what the file says, for the list, where there is a fault or a doubt. */
	readonly said: string;
	/** The file ends in it, without a line end. */
	readonly cutOff: boolean;
}

/** What to read: the alphabet, what parts the cells, the heading (null while it isn't known) and what its columns hold. */
export type RowShape = Pick<FileImportHead, 'letters' | 'separator' | 'sorts' | 'filled'> & {
	readonly heading: readonly string[] | null;
};

/** How much of a row that can't be taken apart is shown. */
const SAID_BYTES = 400;

const QUOTE = 0x22;
const LF = 0x0a;
const CR = 0x0d;
const SPACE = 0x20;

/**
 * Where the scan stands within a cell. `start`: nothing but spaces yet. `afterQuote` is right after a quote inside a quoted
 * cell: the cell's end, or the first half of a doubled one that is meant. `closed`: only spaces came after the closing quote.
 */
type At = 'start' | 'plain' | 'quoted' | 'afterQuote' | 'closed';

/** What stands between the quotes of a cell, each doubled one once; only spaces stand before and after them. */
const unquoted = (cell: string) => cell.slice(cell.indexOf('"') + 1, cell.lastIndexOf('"')).replaceAll('""', '"');

/** Up to which cell there is something in them: 0 for a blank row. */
export const lastFilled = (cells: readonly string[]) => cells.findLastIndex((cell) => cell.trim()) + 1;

/**
 * Whether a row has more cells than its heading names: one too many, even an empty one, as in `T1,1,250.00,` under three
 * names; or something under the nameless end of the heading.
 */
export function isWider(cells: readonly string[], heading: readonly string[]): boolean {
	const filled = lastFilled(cells);
	return filled > 0 && (cells.length > heading.length || filled > lastFilled(heading));
}

/**
 * The rows of a CSV file, from the pieces in which it arrives (RFC 4180, with the liberties real files take).
 *
 * It holds one piece and one unfinished row, never more, and knows at which byte each row ended, so reading goes on from
 * any row's end as if it had never stopped. How the file is cut into pieces never changes its rows.
 *
 * A quote nobody closes would swallow every row after it. It shows in three ways: the row becomes longer than a row can be,
 * or the file ends, inside the quotes; something else than the next cell follows the closing quote; a row over several lines
 * has more cells than the heading, or fewer although one of its lines alone has enough, or another quote where none may
 * stand. Then the row's first line alone is given up, and the next row begins after it. Where none of the three shows,
 * `doubt` says what a person should look at.
 *
 * A row may have fewer cells than the heading and no fault: Excel leaves the separators of empty last cells out. But a cell
 * may as well be missing in its middle, and then each one after it stands under the wrong heading. So such a row is measured
 * by what its columns hold: one cell that is of another sort, and the row isn't taken apart.
 */
export class RowReader {
	private held: Uint8Array = new Uint8Array(0);
	/** The byte of the file at which `held` begins. */
	private byte: number;
	private line: number;
	private number: number;
	private ended = false;
	/** The start of a row that is too long: everything up to its line end is passed over. */
	private passing: { from: number; said: string } | null = null;
	private readonly unit: 1 | 2;
	private readonly separator: number;
	// The scan of the row at hand, kept between two pieces.
	private pos = 0;
	private at: At = 'start';
	private cellFrom = 0;
	private cellHasBreak = false;
	private cells: string[] = [];
	private breaks = 0;
	/** The row's first line end, inside a quoted cell: what is given up when that quote is a stray one. */
	private firstBreak = 0;
	/** A quote stands in one of its cells where none may. */
	private stray = false;

	constructor(
		private readonly shape: RowShape,
		private readonly read: ReadLetters,
		start: RowStart,
		private readonly longest = LONGEST_ROW_BYTES,
	) {
		this.byte = start.byte;
		this.line = start.line;
		this.number = start.number;
		this.unit = shape.letters === 'utf-8' ? 1 : 2;
		this.separator = shape.separator.charCodeAt(0);
	}

	/** How many bytes it holds between two pieces: one unfinished row at most, whatever the file's size. */
	get holds(): number {
		return this.held.byteLength;
	}

	/** The rows that are whole with this piece of the file. */
	push(piece: Uint8Array): RawRow[] {
		const joined = new Uint8Array(this.held.byteLength + piece.byteLength);
		joined.set(this.held);
		joined.set(piece, this.held.byteLength);
		this.held = joined;
		return this.take();
	}

	/** The file has ended: its last row, when no line end closed it. */
	end(): RawRow[] {
		this.ended = true;
		return this.take();
	}

	private take(): RawRow[] {
		const rows: RawRow[] = [];
		let used = 0;
		for (let row = this.next(used); row; row = this.next(used)) {
			rows.push(row);
			used = row.to - this.byte;
		}
		// Nothing is kept of a row that is passed over.
		if (this.passing) used = this.pos;
		// A copy, so the whole piece isn't kept for its last row.
		this.held = this.held.slice(used);
		this.byte += used;
		this.pos -= used;
		this.cellFrom -= used;
		this.firstBreak -= used;
		return rows;
	}

	/** The letter at a place, as a number; null when it isn't here yet. */
	private letter(at: number): number | null {
		if (at + this.unit > this.held.byteLength) return null;
		const first = this.held[at] as number;
		if (this.unit === 1) return first;
		const second = this.held[at + 1] as number;
		return this.shape.letters === 'utf-16le' ? first + second * 256 : first * 256 + second;
	}

	/** The place after a line end that begins here; null for a CR as long as it isn't known whether an LF follows. */
	private afterBreak(at: number, letter: number): number | null {
		const after = at + this.unit;
		if (letter === LF) return after;
		const next = this.letter(after);
		if (next === null && !this.ended) return null;
		return next === LF ? after + this.unit : after;
	}

	/** The next whole row, scanned on from where the last piece ended; `from` is where it begins in `held`. */
	private next(from: number): RawRow | null {
		while (!this.passing) {
			const letter = this.letter(this.pos);
			if (letter === null) return this.ended ? this.last(from) : null;
			const isBreak = letter === LF || letter === CR;
			const after = isBreak ? this.afterBreak(this.pos, letter) : this.pos + this.unit;
			if (after === null) return null;
			const quoted = this.at === 'quoted';
			if (isBreak && !quoted) return this.whole(from, after, false);
			if (isBreak) this.breakInside(after);
			else if (letter === this.separator && !quoted) this.nextCell(after);
			else if (!this.goOn(letter)) return this.giveUp(from);
			this.pos = after;
			if (this.pos - from > this.longest) {
				if (this.breaks) return this.giveUp(from);
				this.passing = { from: this.byte + from, said: this.said(from, this.pos) };
			}
		}
		return this.pass(this.passing);
	}

	private breakInside(after: number): void {
		if (!this.breaks) this.firstBreak = after;
		this.breaks += 1;
		this.cellHasBreak = true;
	}

	/** One letter further within a cell. False: its closing quote wasn't one, and the cell has swallowed a line end. */
	private goOn(letter: number): boolean {
		if (this.at === 'quoted') {
			if (letter === QUOTE) this.at = 'afterQuote';
		} else if (this.at === 'start') {
			if (letter !== SPACE) this.at = letter === QUOTE ? 'quoted' : 'plain';
		} else if (this.at === 'plain') this.stray ||= letter === QUOTE;
		else if (this.at === 'afterQuote' && letter === QUOTE) this.at = 'quoted';
		else if (letter === SPACE) this.at = 'closed';
		else if (this.cellHasBreak) return false;
		else {
			this.at = 'plain';
			this.stray = true;
		}
		return true;
	}

	private nextCell(after: number): void {
		this.endCell();
		this.startCell(after);
	}

	private startCell(at: number): void {
		this.cellFrom = at;
		this.at = 'start';
		this.cellHasBreak = false;
	}

	private endCell(): void {
		const text = this.read(this.held.subarray(this.cellFrom, this.pos), this.shape.letters);
		this.cells.push(this.at === 'afterQuote' || this.at === 'closed' ? unquoted(text) : text);
	}

	/** The row up to `to` is done; the next one begins there. */
	private done(
		from: number,
		to: number,
		lines: number,
		row: Pick<RawRow, 'cells' | 'fault' | 'said' | 'cutOff'>,
		doubt: RawRow['doubt'] = null,
	): RawRow {
		const place = { line: this.line, lines, number: this.number, from, to: this.byte + to };
		this.line += lines;
		this.number += 1;
		this.pos = to;
		this.cells = [];
		this.breaks = 0;
		this.stray = false;
		this.startCell(to);
		return { ...place, ...row, doubt };
	}

	/** How many cells each line of a row over several has by itself, whatever its quotes say; blank ones have none. */
	private linesAlone(from: number, to: number): number[] {
		const text = this.read(this.held.subarray(from, to), this.shape.letters);
		const lines = text.split(/\r\n|\r|\n/).filter((line) => line.trim());
		return lines.map((line) => line.split(this.shape.separator).length);
	}

	private whole(from: number, to: number, cutOff: boolean): RawRow {
		this.endCell();
		const { cells, stray, breaks } = this;
		const first = this.byte + from;
		const { heading } = this.shape;
		if (!heading) return this.done(first, to, breaks + 1, { cells, fault: null, said: '', cutOff });
		const alone = breaks ? this.linesAlone(from, to) : [];
		const width = heading.length;
		const short = cells.length < width;
		// One line the file breaks off in is another matter: whoever reads the whole file sees that.
		const joined = breaks > 0 && (stray || (short && alone.some((own) => own >= width)));
		const shifted = short && !cutOff && (stray || !fitsItsColumns(cells, this.shape));
		if (joined || shifted || isWider(cells, heading)) {
			if (breaks) return this.giveUp(from);
			const said = this.said(from, to);
			return this.done(first, to, 1, { cells: [], fault: 'cells_differ', said, cutOff });
		}
		// In a list of one column each line is a whole row, which says nothing there.
		const several = breaks > 0 && width > 1 && alone.every((own) => own >= Math.max(2, cells.length));
		const fewer = short && lacksAFilledOne(cells, this.shape) ? 'cells_fewer' : null;
		const doubt = several ? 'perhaps_several' : stray ? 'stray_quote' : fewer;
		const said = doubt ? this.said(from, to) : '';
		return this.done(first, to, breaks + 1, { cells, fault: null, said, cutOff }, doubt);
	}

	private said(from: number, to: number): string {
		const most = this.held.subarray(from, Math.min(to, from + SAID_BYTES));
		// Cut within a letter, its first half isn't one.
		return this.read(most, this.shape.letters)
			.replace(/\uFFFD+$/, '')
			.trim();
	}

	private giveUp(from: number): RawRow {
		const to = this.firstBreak;
		const said = this.said(from, to);
		return this.done(this.byte + from, to, 1, { cells: [], fault: 'quote_open', said, cutOff: false });
	}

	/** What stands at the end of the file without a line end. */
	private last(from: number): RawRow | null {
		const to = this.held.byteLength;
		if (from >= to) return null;
		if (this.at !== 'quoted') return this.whole(from, to, true);
		if (this.breaks) return this.giveUp(from);
		const said = this.said(from, to);
		return this.done(this.byte + from, to, 1, { cells: [], fault: 'quote_open', said, cutOff: true });
	}

	/** Goes to the line end of a row that is too long. */
	private pass({ from, said }: { from: number; said: string }): RawRow | null {
		for (;;) {
			const letter = this.letter(this.pos);
			const isBreak = letter === LF || letter === CR;
			const after = isBreak ? this.afterBreak(this.pos, letter) : null;
			if (after !== null || (letter === null && this.ended)) {
				this.passing = null;
				const to = after ?? this.held.byteLength;
				return this.done(from, to, 1, { cells: [], fault: 'too_long', said, cutOff: after === null });
			}
			if (letter === null || isBreak) return null;
			this.pos += this.unit;
		}
	}
}
