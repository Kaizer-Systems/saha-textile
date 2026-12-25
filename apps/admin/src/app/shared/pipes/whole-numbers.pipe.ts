import { Pipe, type PipeTransform } from '@angular/core';

import { escapeHtml } from '@core/purchasing/purchasing-format';

/**
 * What a browser would break in two and a reader wants whole. A document number, a reference or an SKU: capitals, then
 * parts joined by hyphens and slashes, with a digit in it ("TI/26-27/000006", "GSTR-3B", "COT-HL-201-901-base"), and the
 * Bengali ending a sentence gives it ("ST-2612-057416-এর"). A time with its am or pm ("9:57 pm"), and a day with its
 * month in either language ("26 Dec 2026", "26 ডিসেঃ 2026", "26 Dec, 9:57 pm"): the time may go under its day.
 */
export const WHOLE_PIECE =
	/(?<![\w/-])(?=[\w/-]*\d)(?=[\w/]*-)[A-Z][A-Z0-9]*(?:[/-][A-Za-z0-9]+)+(?:-[\p{L}\p{M}]+)?(?![\w/-])|\b\d{1,2}:\d{2}\s[AaPp][Mm]\b|(?<![\w/-])\d{1,2}\s\p{L}[\p{L}\p{M}.]{1,11}(?:\s\d{4}(?!\d)|(?=,\s\d{1,2}:\d{2}\s))/u;
const PIECES = new RegExp(`<[^>]*>|${WHOLE_PIECE.source}`, 'gu');
/** One longer than this has no line of a narrow column to stand on, so it may break. */
const LONGEST = 32;

/**
 * Words for a table's cell in which each such piece stays on one line; the words between them break as they like. Bind it
 * with `innerHTML`. Plain words are escaped here; a cell of the shared list is markup already (`markup` true) and keeps
 * its tags as they are. `d-inline`: the theme makes a cell's spans boxes of their own.
 */
@Pipe({ name: 'wholeNumbers', standalone: true })
export class WholeNumbersPipe implements PipeTransform {
	transform<T>(words: T, markup = false): T | string {
		if (typeof words !== 'string') return words;
		return (markup ? words : escapeHtml(words)).replace(PIECES, (piece) =>
			piece.startsWith('<') || piece.length > LONGEST
				? piece
				: `<span class="d-inline text-nowrap">${piece}</span>`,
		);
	}
}
