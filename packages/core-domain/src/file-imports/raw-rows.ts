import type { FileImportHead, FileLetters } from '@saha-textile/contracts';

/** The longest one row of a file may be. It bounds what is held in the memory, not how many rows there are. */
export const LONGEST_ROW_BYTES = 1024 * 1024;

/** Bytes as text in one of the alphabets; a letter that isn't one becomes U+FFFD. Given by who runs it: core has none. */
export type ReadLetters = (bytes: Uint8Array, letters: FileLetters) => string;

/** One row as the file holds it, or one that couldn't be taken apart. */
export interface RawRow {
	/** Its first line in the file, and how many lines it takes. */
	readonly line: number;
	readonly lines: number;
	/** Its bytes: from the first, up to the one after its line end. */
	readonly from: number;
	readonly to: number;
	/** Its cells; none when it couldn't be taken apart. */
	readonly cells: readonly string[];
	/**
	 * `quote_open`: a quote begins in it that nobody closes, so its cells can't be told from the rows after it. It is its
	 * first lines up to the one with that quote; the next row begins right after them. `too_long`: longer than a row can be.
	 */
	readonly fault: 'quote_open' | 'too_long' | null;
	/** What the file says where there are no cells: its start, for the list. */
	readonly said: string;
	/** The file ends in it, without a line end. */
	readonly cutOff: boolean;
}

/** How much of a row that can't be taken apart is shown. */
const SAID_BYTES = 400;

const QUOTE = 0x22;
const LF = 0x0a;
const CR = 0x0d;
const SPACE = 0x20;

/** Where the scan stands within a cell. */
const enum At {
	Start,
	Plain,
	Quoted,
	/** Right after a quote inside a quoted cell: the cell's end, or the first half of a quote that is meant. */
	AfterQuote,
}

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
 * It holds one piece and one unfinished row, never more, and knows at which byte each row ended, so reading goes on from any
 * row's end as if it had never stopped. How the file is cut into pieces never changes its rows.
 *
 * A quote nobody closes would swallow every row after it. It shows in three ways: the row passes 1 MB or the file ends
 * inside the quotes; something else than the next cell follows the closing quote; or the cells of a row over several lines
 * aren't as many as the heading's. Then only the lines up to that quote's own are given up, and the next row begins after
 * them (rule C5).
 */
export class RowReader {
	private held: Uint8Array = new Uint8Array(0);
	/** The byte of the file at which `held` begins; the next row begins there too. */
	private byte: number;
	private line: number;
	private ended = false;
	/** Inside a row that is too long: everything up to its line end is passed over. */
	private passing: { from: number; line: number; said: string } | null = null;
	private readonly unit: 1 | 2;
	private readonly separator: number;
	// The scan of the row at hand, kept between two pieces.
	private pos = 0;
	private at: At = At.Start;
	private cellFrom = 0;
	private quotedCell = false;
	private cells: string[] = [];
	private breaks = 0;
	/** The first line end inside a quoted cell: where the row ends if that quote is a stray one. */
	private firstBreak: number | null = null;
	private breakHere = false;

	constructor(
		private readonly head: Pick<FileImportHead, 'letters' | 'separator'> & { width: number | null },
		private readonly read: ReadLetters,
		start: { byte: number; line: number },
	) {
		this.byte = start.byte;
		this.line = start.line;
		this.unit = head.letters === 'utf-8' ? 1 : 2;
		this.separator = head.separator.charCodeAt(0);
	}

	/** How many bytes it holds: one unfinished row at most, whatever the file's size (rule R14). */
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
		// What is done with is let go of: a copy, so the whole piece isn't kept for its last row.
		this.held = this.held.slice(used);
		this.byte += used;
		this.pos -= used;
		this.cellFrom -= used;
		if (this.firstBreak !== null) this.firstBreak -= used;
		return rows;
	}

	/** The letter at a place as a number; null when its bytes aren't here yet. */
	private letter(at: number): number | null {
		if (at + this.unit > this.held.byteLength) return null;
		const [first, second] = [this.held[at] as number, this.held[at + 1] as number];
		if (this.unit === 1) return first;
		return this.head.letters === 'utf-16le' ? first | (second << 8) : (first << 8) | second;
	}

	/** The place after a line end that begins here; 0 when the letter after a CR isn't here yet. */
	private afterBreak(at: number, letter: number): number {
		if (letter === LF) return at + this.unit;
		const next = this.letter(at + this.unit);
		if (next === null && !this.ended) return 0;
		return at + this.unit * (next === LF ? 2 : 1);
	}

	/** The next row that is whole, scanned on from where the last piece ended; `from` is where it begins in `held`. */
	private next(from: number): RawRow | null {
		if (this.passing) return this.pass(from);
		for (;;) {
			const letter = this.letter(this.pos);
			if (letter === null) return this.ended ? this.atTheEnd(from) : this.tooLong(from);
			const isBreak = letter === LF || letter === CR;
			const after = isBreak ? this.afterBreak(this.pos, letter) : this.pos + this.unit;
			if (after === 0) return this.tooLong(from);
			if (this.at === At.Quoted) {
				if (isBreak) {
					this.breaks += 1;
					this.breakHere = true;
					this.firstBreak ??= after;
				} else if (letter === QUOTE) this.at = At.AfterQuote;
			} else if (isBreak) {
				this.endCell();
				return this.whole(from, after, false);
			} else if (letter === this.separator) {
				this.endCell();
				this.startCell(after);
			} else if (letter === QUOTE && this.at !== At.Plain) {
				if (this.at === At.Start) this.quotedCell = true;
				this.at = At.Quoted;
			} else if (this.at === At.AfterQuote) {
				// Something else after the closing quote: over several lines it wasn't the closing one.
				if (letter !== SPACE) {
					if (this.breakHere) return this.giveUp(from);
					this.at = At.Plain;
				}
			} else this.at = At.Plain;
			this.pos = after;
			if (this.pos - from > LONGEST_ROW_BYTES) return this.tooLong(from);
		}
	}

	private startCell(at: number): void {
		this.cellFrom = at;
		this.at = At.Start;
		this.quotedCell = false;
		this.breakHere = false;
	}

	private endCell(): void {
		const text = this.read(this.held.subarray(this.cellFrom, this.pos), this.head.letters);
		this.cells.push(this.quotedCell ? unquoted(text) : text);
	}

	/** The row from here to there is done; the next one begins after it. */
	private done(
		from: number,
		to: number,
		lines: number,
		row: Pick<RawRow, 'cells' | 'fault' | 'said' | 'cutOff'>,
	): RawRow {
		const line = this.line;
		this.line += lines;
		this.pos = to;
		this.cells = [];
		this.breaks = 0;
		this.firstBreak = null;
		this.startCell(to);
		return { line, lines, from: this.byte + from, to: this.byte + to, ...row };
	}

	private whole(from: number, to: number, cutOff: boolean): RawRow {
		const { width } = this.head;
		if (this.breaks && width !== null && this.cells.length !== width) return this.giveUp(from);
		return this.done(from, to, this.breaks + 1, { cells: this.cells, fault: null, said: '', cutOff });
	}

	private said(from: number, to: number): string {
		const most = Math.min(to, from + SAID_BYTES);
		return this.read(this.held.subarray(from, most), this.head.letters).trim();
	}

	/** The quote that swallowed a line end is a stray one: the lines up to it are given up, the next row begins after them. */
	private giveUp(from: number): RawRow {
		const to = this.firstBreak as number;
		// A line end inside an earlier, whole cell can't be before it: the first one of the row is where its lines part.
		return this.done(from, to, 1, { cells: [], fault: 'quote_open', said: this.said(from, to), cutOff: false });
	}

	private atTheEnd(from: number): RawRow | null {
		const to = this.held.byteLength;
		if (from >= to) return null;
		if (this.at === At.Quoted) {
			if (this.firstBreak !== null) return this.giveUp(from);
			return this.done(from, to, 1, { cells: [], fault: 'quote_open', said: this.said(from, to), cutOff: true });
		}
		this.endCell();
		return this.whole(from, to, true);
	}

	/** Nothing yet, unless the row at hand has become longer than one can be. */
	private tooLong(from: number): RawRow | null {
		if (this.pos - from <= LONGEST_ROW_BYTES) return null;
		if (this.firstBreak !== null) return this.giveUp(from);
		this.passing = { from: this.byte + from, line: this.line, said: this.said(from, this.pos) };
		return this.pass(from);
	}

	/** Goes to the line end of a row that is too long, and keeps nothing of it. */
	private pass(from: number): RawRow | null {
		const passing = this.passing as NonNullable<typeof this.passing>;
		for (;;) {
			const letter = this.letter(this.pos);
			const isBreak = letter === LF || letter === CR;
			const after = letter !== null && isBreak ? this.afterBreak(this.pos, letter) : 0;
			if (after || (letter === null && this.ended)) {
				const to = after || this.held.byteLength;
				this.passing = null;
				const row = this.done(from, to, 1, {
					cells: [],
					fault: 'too_long',
					said: passing.said,
					cutOff: !after,
				});
				return { ...row, from: passing.from };
			}
			if (letter === null || isBreak) {
				this.letGo(from);
				return null;
			}
			this.pos += this.unit;
		}
	}

	/** Lets go of what was passed over, up to where the scan stands. */
	private letGo(from: number): void {
		this.held = this.held.slice(this.pos);
		this.byte += this.pos;
		this.pos = 0;
		this.cellFrom = 0;
		void from;
	}
}
