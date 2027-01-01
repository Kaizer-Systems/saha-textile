import type { Around, LongPaper, Piece } from '@saha-textile/core-domain';

import { widthOf } from './letter-widths';

/**
 * Every row keeps to one page, so that a paper is only cut between rows; and what a part needs beside the paper itself.
 * `part-widths` holds rows that only keep the columns as wide as in the whole paper: nothing of them shows, and they take no room.
 */
const PART_STYLE = `tr{break-inside:avoid}
.part-widths{visibility:collapse}
.part-widths *{vertical-align:top!important;height:0!important;min-height:0!important;line-height:0!important;margin-block:0!important;padding-block:0!important;border-block-width:0!important}
.part-before{height:1px;break-after:page}
.part-places{display:none}
.part-margins{position:absolute;visibility:hidden}
.part-beside{position:relative}
.part-beside>div{position:absolute;visibility:hidden;width:100%;height:1px;contain:size;overflow-x:visible;overflow-y:clip}`;

const IN_MARGINS = /content:"((?:[^"\\]|\\.)*)"/g;
const ESCAPED = /\\(?:[0-9a-f]+ ?|.)/g;

/**
 * The words a style sheet writes into the pages' margins, on the page itself but unseen: a browser fetches a font only for
 * letters that stand on the page, and would write those in the margins with whatever font the server has.
 */
function marginWords(head: string): string {
	const words = [...head.matchAll(IN_MARGINS)].map(([, text]) => (text as string).replace(ESCAPED, ' '));
	return `<div class="part-margins">${words.join(' ').replace(/[&<]/g, ' ')} 0123456789</div>`;
}

const surroundings = (around: Around | null): Around[] => (around ? [...surroundings(around.outer), around] : []);

/** A heading of a table with a name of its own: how high it is says where the first row of a page stands. */
const namedHeading = (open: string, name: string): string => open.replace('<thead><tr', `<thead><tr id="${name}"`);

const LINES = /<div|<br/;
const TAG = /<[^>]*>/g;
const widest = (texts: readonly string[]): number => Math.max(0, ...texts.map(widthOf));
/** Where a line may be broken: at a space, and after a hyphen. */
const BREAKS = /\s+|(?<=-)/;

/**
 * How wide a cell wants to be, and how narrow it can be made: its longest line, and its longest word. What stands under its first
 * line may be smaller print, so that is counted for itself.
 */
function widthsOf(cell: string): number[] {
	const [first = '', ...others] = cell.split(LINES).map((line) => `<${line}`.replace(TAG, ''));
	return [
		widthOf(first),
		widest(others),
		widest(first.split(BREAKS)),
		widest(others.flatMap((line) => line.split(BREAKS))),
	];
}

/** Of each column's widest cells as many: the estimate may take the second widest for the widest. */
const WIDEST = 6;

/**
 * Rows that make a table's columns as wide as they are: a browser gives a column the width its widest cell asks for, so a part
 * without that cell would have other columns than the part before it. Each of these rows holds one of the widest cells of
 * every column; rows of another look (a bold total) have their own.
 */
export function widestRows(rows: readonly string[]): string[] {
	/** For each look of a row, by its opening tag: for each column in each way of `widthsOf`, the widest cells, the widest first. */
	const looks = new Map<string, Array<Array<{ width: number; cell: string }>>>();
	for (const row of rows) {
		const [look, ...cells] = row.split(/(?=<td)/) as [string, ...string[]];
		let best = looks.get(look);
		if (!best) looks.set(look, (best = []));
		for (const [column, cell] of cells.entries()) {
			for (const [way, width] of widthsOf(cell).entries()) {
				const widestCells = (best[column * 4 + way] ??= []);
				const at = widestCells.findIndex((one) => one.width < width);
				if (at < 0 && widestCells.length === WIDEST) continue;
				widestCells.splice(at < 0 ? widestCells.length : at, 0, { width, cell: cell.replace('</tr>', '') });
				widestCells.length = Math.min(widestCells.length, WIDEST);
			}
		}
	}
	return [...looks].flatMap(([look, best]) =>
		Array.from({ length: WIDEST * 4 }, (_, at) => {
			const cells = best.filter((_cells, way) => way % 4 === at % 4).map((one) => one[Math.floor(at / 4)]);
			return cells.some(Boolean) ? `${look}${cells.map((one) => one?.cell ?? '<td></td>').join('')}</tr>` : '';
		}).filter(Boolean),
	);
}

/** Where something stands in a printed part: its page, from 0, and its height on it, in points from the page's lower edge. */
export interface Place {
	page: number;
	y: number;
}

/** What stays of a printed part, and what the next one begins with. */
export interface Cut {
	first: number;
	last: number;
	next: number;
}

const pieceName = (at: number): string => `part-piece-${at}`;

/** A paper that is drawn in parts. */
export class PaperParts {
	/** The rows of each table, from the first to, and without, the last. */
	private readonly tables = new Map<Around, { from: number; to: number; widest: string[] | null }>();
	/** A name for each table's heading. */
	private readonly headings = new Map<Around, string>();
	/** What stands above, between and below the tables. */
	private readonly beside: string;

	constructor(private readonly paper: LongPaper) {
		for (const [at, { around, begins }] of paper.pieces.entries()) {
			if (begins !== 'row' || !around) continue;
			const table = this.tables.get(around);
			if (table) table.to = at + 1;
			else {
				this.tables.set(around, { from: at, to: at + 1, widest: null });
				this.headings.set(around, `part-heading-${this.headings.size}`);
			}
		}
		this.beside = this.laid(
			paper.pieces.filter(({ begins }) => !begins),
			({ html }) => html,
			({ open }) => open,
			({ close }) => close,
		);
	}

	/** Pieces one after another, each within what stands around it. */
	private laid(
		pieces: readonly Piece[],
		written: (piece: Piece, at: number) => string,
		opened: (around: Around) => string,
		closed: (around: Around) => string,
	): string {
		const html: string[] = [];
		const open: Around[] = [];
		const leave = () => html.push(closed(open.pop() as Around));
		for (const [at, piece] of pieces.entries()) {
			const wanted = surroundings(piece.around);
			while (open.some((around, depth) => wanted[depth] !== around)) leave();
			for (const around of wanted.slice(open.length)) {
				html.push(opened(around));
				open.push(around);
			}
			html.push(written(piece, at));
		}
		while (open.length) leave();
		return html.join('');
	}

	get pieces(): number {
		return this.paper.pieces.length;
	}

	/** How much there is to draw from one piece up to, and without, another. */
	elements(from: number, to: number): number {
		return this.paper.pieces.slice(from, to).reduce((sum, piece) => sum + piece.elements, 0);
	}

	/** Up to where a part from `from` on goes that holds so many elements: at least to the first place the paper may be cut at. */
	reach(from: number, elements: number): number {
		const { pieces } = this.paper;
		let held = 0;
		let to = from;
		/** The last page-wide cut on the way, and what the part held there. */
		let page = { at: from, held: 0 };
		for (let at = from; at < pieces.length; at += 1) {
			const piece = pieces[at] as Piece;
			if (at > from && piece.begins) {
				to = at;
				if (piece.begins === 'page') page = { at, held };
			}
			held += piece.elements;
			// A cut where a page begins anyway costs nothing; one between two rows, a page that is drawn twice.
			if (held > elements && to > from) return page.held >= elements * 0.75 ? page.at : to;
		}
		return pieces.length;
	}

	/** Whether a part may end before this piece just as it is, with nothing of its last page dropped. */
	private endsWhole(to: number): boolean {
		return to === this.pieces || this.paper.pieces[to]?.begins === 'page';
	}

	/**
	 * The page of a part: the pieces from `from` up to, and without, `to`. Before a later part stands one page that is dropped: the
	 * words above the later pages, a table's heading and the line between two rows are all as they would be in the whole paper.
	 * Where something is wider than the paper, such as a long number that can't be broken, a browser prints every page smaller, so
	 * that it fits: each part therefore holds, unseen, what stands beside the rows.
	 */
	page(from: number, to: number): string {
		const { head, pieces } = this.paper;
		const row = pieces[from] as Piece;
		const before = pieces[from - 1];
		/** The row before the first one stands on the page that is dropped. */
		const afterRow = from > 0 && row.begins === 'row' && before?.begins === 'row' && before.around === row.around;
		const style = afterRow ? `${PART_STYLE}#${pieceName(from)}{break-before:page}` : PART_STYLE;
		const beside = this.beside && `<div class="part-beside"><div>${this.beside}</div></div>`;
		const html = [head.replace('</head>', `<style>${style}</style></head>`), beside, marginWords(head)];
		if (from > 0 && !afterRow) html.push('<div class="part-before"></div>');
		const names: string[] = [];
		const start = afterRow ? from - 1 : from;
		html.push(
			this.laid(
				pieces.slice(start, to),
				(piece, place) => {
					if (!piece.begins) return piece.html;
					const name = pieceName(start + place);
					names.push(name);
					return piece.html.replace(/^\s*<\w+/, `$& id="${name}"`);
				},
				(around) => {
					const name = this.headings.get(around);
					if (!name) return around.open;
					names.push(name);
					return namedHeading(around.open, name);
				},
				(around) => `${this.widths(around, from, to)}${around.close}`,
			),
		);
		// The browser says where something stands that a link leads to: where the part begins, and where it can be cut.
		const wanted = this.endsWhole(to) ? [pieceName(from)] : names;
		html.push(`<div class="part-places">${wanted.map((name) => `<a href="#${name}"></a>`).join('')}</div>`);
		html.push('</body></html>');
		return html.join('');
	}

	/** The rows that keep a table's columns as they are in the whole paper; none in a part that holds all its rows. */
	private widths(around: Around, from: number, to: number): string {
		const table = this.tables.get(around);
		if (!table || (from <= table.from && to >= table.to)) return '';
		table.widest ??= widestRows(this.paper.pieces.slice(table.from, table.to).map(({ html }) => html));
		return `</tbody><tbody class="part-widths">${table.widest.join('')}`;
	}

	/**
	 * Which pages of a printed part stay, from `first` up to, and without, `last`, and the piece the next part begins with. A part
	 * is cut at the last of its pages that begins with a new row, or with something that always has a page of its own. Null where
	 * there is no such page.
	 */
	cut(from: number, to: number, pages: number, places: ReadonlyMap<string, Place>): Cut | null {
		const { pieces } = this.paper;
		const first = from > 0 ? (places.get(pieceName(from)) as Place).page : 0;
		if (this.endsWhole(to)) return { first, last: pages, next: to };
		let best: Cut | null = null;
		/** Each page's first row, and how high the page's content begins if nothing stands above that row but its table's heading. */
		const rows: Array<{ at: number; page: number; top: number }> = [];
		let heading = 0;
		let table: Around | null = null;
		for (let at = from; at < to; at += 1) {
			const { begins, around } = pieces[at] as Piece;
			const place = places.get(pieceName(at));
			if (!begins || !place) continue;
			if (begins === 'page') {
				if (at > from) best = { first, last: place.page, next: at };
				continue;
			}
			if (around !== table) {
				table = around;
				// A table without a heading has its first row at the top.
				heading = (places.get(this.headings.get(around as Around) as string)?.y ?? place.y) - place.y;
			}
			if (rows.at(-1)?.page !== place.page) rows.push({ at, page: place.page, top: place.y + heading });
		}
		const top = Math.max(...rows.map((row) => row.top));
		for (const row of rows)
			if (row.top > top - 1 && row.page > (best?.last ?? first)) best = { first, last: row.page, next: row.at };
		return best;
	}
}

/** Pages that hold nothing but their number, as the paper writes it: one for each of a joined paper's pages, of its size in points. */
export function numberPages(head: string, sizes: ReadonlyArray<{ width: number; height: number }>): string {
	// Paper is a whole number of millimetres; a PDF has it in the browser's own steps.
	const inMm = (points: number) => Math.round((points / 72) * 25.4);
	const pages = sizes.map(({ width, height }) => `size-${inMm(width)}-${inMm(height)}`);
	const rules = [...new Set(pages)].map(
		(name) => `@page ${name}{size:${name.replace(/size-(\d+)-(\d+)/, '$1mm $2mm')}}.${name}{page:${name}}`,
	);
	return [
		head.replace(
			'</head>',
			`<style>${PART_STYLE}p{height:1px;margin:0}p+p{break-before:page}${rules.join('')}</style></head>`,
		),
		marginWords(head),
		...pages.map((name) => `<p class="${name}"></p>`),
		'</body></html>',
	].join('');
}
