import type { FileImportHead, FileLetters } from '@saha-textile/contracts';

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
	 * line then, and the next row begins right after it. `too_long`: longer than a row can be.
	 */
	readonly fault: 'quote_open' | 'too_long' | null;
	/** The start of what the file says where there are no cells, for the list. */
	readonly said: string;
	/** It goes over several lines, and one of them alone would make a whole row: perhaps a stray quote joined several. */
	readonly perhapsSeveral: boolean;
	/** The file ends in it, without a line end. */
	readonly cutOff: boolean;
}

/** What to read: the alphabet, what parts the cells, and how many the heading has (null while that isn't known). */
export type RowShape = Pick<FileImportHead, 'letters' | 'separator'> & { readonly width: number | null };

/** How much of a row that can't be taken apart is shown. */
const SAID_BYTES = 400;

const QUOTE = 0x22;
const LF = 0x0a;
const CR = 0x0d;
const SPACE = 0x20;

/**
 * Where the scan stands within a cell. `afterQuote` is right after a quote inside a quoted cell: the cell's end, or the
 * first half of a doubled one that is meant. `closed`: only spaces came after the closing quote.
 */
type At = 'start' | 'plain' | 'quoted' | 'afterQuote' | 'closed';

/** A cell that began with a quote: what stands between its quotes, each doubled one once, and what follows them. */
function unquoted(cell: string): string {
	let text = '';
	for (let from = 1; ;) {
		const quote = cell.indexOf('"', from);
		text += cell.slice(from, quote);
		if (cell[quote + 1] !== '"') return text + cell.slice(quote + 1).trimEnd();
		text += '"';
		from = quote + 2;
	}
}

/**
 * The rows of a CSV file, from the pieces in which it arrives (RFC 4180, with the liberties real files take).
 *
 * It holds one piece and one unfinished row, never more, and knows at which byte each row ended, so reading goes on from
 * any row's end as if it had never stopped. How the file is cut into pieces never changes its rows.
 *
 * A quote nobody closes would swallow every row after it. It shows in three ways: the row becomes longer than a row can be,
 * or the file ends, inside the quotes; something else than the next cell follows the closing quote; the cells of a row over
 * several lines aren't as many as the heading's. Then the row's first line alone is given up, and the next row begins after
 * it. Where none of the three shows, `perhapsSeveral` says what a person should look at.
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
		if (letter === QUOTE && this.at !== 'plain' && this.at !== 'closed')
			this.at = this.at === 'quoted' ? 'afterQuote' : 'quoted';
		else if (this.at === 'start') this.at = 'plain';
		else if (this.at === 'afterQuote' || this.at === 'closed') {
			if (letter === SPACE) this.at = 'closed';
			else if (this.cellHasBreak) return false;
			else this.at = 'plain';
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
		this.cells.push(this.letter(this.cellFrom) === QUOTE ? unquoted(text) : text);
	}

	/** The row up to `to` is done; the next one begins there. */
	private done(
		from: number,
		to: number,
		lines: number,
		row: Pick<RawRow, 'cells' | 'fault' | 'said' | 'cutOff'>,
	): RawRow {
		const place = { line: this.line, lines, number: this.number, from, to: this.byte + to };
		this.line += lines;
		this.number += 1;
		this.pos = to;
		this.cells = [];
		this.breaks = 0;
		this.startCell(to);
		return { ...place, ...row, perhapsSeveral: lines > 1 && this.hidesRows(row.cells) };
	}

	/** A line inside one of the cells has as many cells of its own as the heading. */
	private hidesRows(cells: readonly string[]): boolean {
		const { separator, width } = this.shape;
		if (width === null || width < 2) return false;
		return cells.some((cell) => cell.split(/\r\n|\r|\n/).some((line) => line.split(separator).length >= width));
	}

	private whole(from: number, to: number, cutOff: boolean): RawRow {
		this.endCell();
		const { width } = this.shape;
		if (this.breaks && width !== null && this.cells.length !== width) return this.giveUp(from);
		return this.done(this.byte + from, to, this.breaks + 1, { cells: this.cells, fault: null, said: '', cutOff });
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
