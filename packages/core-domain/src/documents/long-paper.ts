/**
 * A paper that is too long to be drawn in one go is drawn in parts, one after another, and the parts are joined into one PDF.
 * The HTML of a paper says where it may be cut and what every part needs, in comments that nobody sees: a paper that is drawn
 * in one go looks the same with them as without.
 *
 * A mark holds a "<", which every value on a paper has escaped (`&lt;` in HTML, `\3c` in a style sheet), so no name or note
 * can bring one of its own.
 */
const MARK = {
	/** From here: what stands around the pieces, such as a table's tag and its heading. Every part that is cut inside repeats it. */
	around: '<!--around-->',
	pieces: '<!--pieces-->',
	/** The pieces have ended; from here to `done`: what closes them. */
	close: '<!--close-->',
	done: '<!--done-->',
	/** A row of a table begins. */
	row: '<!--row-->',
	/** Something begins that always has a page of its own: a paper, or a sheet of labels. */
	page: '<!--page-->',
	/** In a style sheet, around the rule that writes the page numbers. */
	numbers: '/*<!--numbers-->*/',
	numbersEnd: '/*<!--/numbers-->*/',
	/** In a style sheet, around the rule for the words above the later pages. */
	heads: '/*<!--heads-->*/',
	headsEnd: '/*<!--/heads-->*/',
} as const;

/** Something with an opening and a closing tag that may be cut inside, such as the `<div>` around one of several papers. */
export const cutInside = (open: string, inside: string, close: string): string =>
	`${MARK.around}${open}${MARK.pieces}${inside}${MARK.close}${close}${MARK.done}`;

/** A table that may be cut between any two rows. `open` ends with `<tbody>`, `close` begins with `</tbody>`; a row is one `<tr>`. */
export const cutBetweenRows = (open: string, rows: readonly string[], close: string): string =>
	cutInside(open, rows.map((row) => `${MARK.row}${row}`).join(''), close);

/** Something that begins a page of its own by its style sheet, so that a paper may be cut before it. */
export const onItsOwnPage = (html: string): string => `${MARK.page}${html}`;

/** The rule that writes the page numbers: they are written when all parts are drawn, as only then is the last one known. */
export const pageNumberRule = (css: string): string => (css ? `${MARK.numbers}${css}${MARK.numbersEnd}` : '');

/** The rule for the words above the pages after the first. */
export const pageHeadRule = (css: string): string => `${MARK.heads}${css}${MARK.headsEnd}`;

/**
 * The most that is drawn in one go, in elements (`elementsIn`). A longer paper, and a part of one, is cut to this.
 */
export const DRAWN_IN_ONE_GO = 4_000;

/** What stands around a piece: its own tags, and what they stand in. */
export interface Around {
	open: string;
	close: string;
	outer: Around | null;
}

/** A stretch of a paper that is never cut. */
export interface Piece {
	html: string;
	around: Around | null;
	/** The paper may be cut before it: a row, or something with a page of its own. Null: it stays with the piece before. */
	begins: 'row' | 'page' | null;
	/** `elementsIn` it. */
	elements: number;
}

/** A paper that may be cut: its pieces in their order, and what stands before and after all of them in every part. */
export interface LongPaper {
	/** Up to and with the `<body>` tag, as it stands in the parts: without page numbers. */
	head: string;
	/** The same for pages that hold a page number and nothing else. */
	numbersHead: string;
	/** Whether the style sheet writes page numbers. */
	numbered: boolean;
	pieces: readonly Piece[];
}

/** How much there is to draw: the elements, which is what a browser's memory goes to. The bars of a barcode take little each. */
export function elementsIn(html: string): number {
	let elements = 0;
	for (let at = html.indexOf('<'); at >= 0; at = html.indexOf('<', at + 1)) {
		const letter = html.charCodeAt(at + 1);
		if (letter >= 97 && letter <= 122) elements += html.startsWith('rect', at + 1) ? 0.2 : 1;
	}
	return Math.round(elements);
}

/** Whether a paper is drawn in parts: it is longer than one go, and says where it may be cut. */
export const isLongPaper = (html: string): boolean =>
	(html.includes(MARK.row) || html.includes(MARK.page)) && elementsIn(html) > DRAWN_IN_ONE_GO;

/** What it takes to begin a paper, before any of it is drawn, in elements that are drawn in the same time. */
const A_PAPER_BEGINS = 300;

/** The work of drawing a paper, in elements. */
export const workOf = (html: string): number => A_PAPER_BEGINS + elementsIn(html);

/** Whether a file takes more than one go: its paper is a long one, or there are many papers in it. */
export const isLongDocument = ({
	html,
	more = [],
}: {
	html: string;
	more?: ReadonlyArray<{ html: string }>;
}): boolean =>
	isLongPaper(html) ||
	(more.length > 0 && [{ html }, ...more].reduce((sum, one) => sum + workOf(one.html), 0) > DRAWN_IN_ONE_GO);

const without = (html: string, from: string, to: string): string => {
	const start = html.indexOf(from);
	return start < 0 ? html : html.slice(0, start) + html.slice(html.indexOf(to, start) + to.length);
};

const MARKS = /<!--(around|pieces|close|done|row|page)-->/;

/** Reads a paper's marks; null for one that can't be cut anywhere. */
export function longPaper(html: string): LongPaper | null {
	const bodyEnd = html.indexOf('>', html.indexOf('<body')) + 1;
	const pieces: Piece[] = [];
	let around: Around | null = null;
	let begins: Piece['begins'] = null;
	/** What the text up to the next mark is. */
	let reading: 'open' | 'piece' | 'close' = 'piece';
	const read = (text: string) => {
		if (reading === 'open') around = { open: text, close: '', outer: around };
		else if (reading === 'close') {
			(around as Around).close = text;
			around = (around as Around).outer;
		} else if (text) {
			pieces.push({ html: text, around, begins, elements: elementsIn(text) });
			begins = null;
		}
	};
	// The marks stand at the odd places of what the split gives.
	const texts = html.slice(bodyEnd, html.lastIndexOf('</body>')).split(MARKS);
	for (const [at, text] of texts.entries()) {
		if (at % 2 === 0) {
			read(text);
			continue;
		}
		reading = text === 'around' ? 'open' : text === 'close' ? 'close' : 'piece';
		// A paper that begins with a row still begins with a page of its own.
		if (text === 'row' || text === 'page') begins ??= text;
	}
	if (!pieces.some((piece, at) => at > 0 && piece.begins)) return null;
	const head = html.slice(0, bodyEnd);
	return {
		head: without(head, MARK.numbers, MARK.numbersEnd),
		numbersHead: without(head, MARK.heads, MARK.headsEnd),
		numbered: head.includes(MARK.numbers),
		pieces,
	};
}
