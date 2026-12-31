import { describe, expect, it } from 'vitest';

import {
	DRAWN_IN_ONE_GO,
	cutBetweenRows,
	cutInside,
	elementsIn,
	isLongDocument,
	isLongPaper,
	longPaper,
	onItsOwnPage,
	pageHeadRule,
	pageNumberRule,
} from '../src/documents/long-paper';

const TABLE = '<table><thead><tr><th>Item</th></tr></thead><tbody>';
const row = (text: string) => `<tr><td>${text}</td></tr>`;
const table = (...rows: string[]) => cutBetweenRows(TABLE, rows.map(row), '</tbody></table>');
const paper = (body: string, style = '') =>
	`<html><head><style>${style}</style></head><body class="a4">${body}</body></html>`;
/** What a reader sees of it: a browser leaves the marks out. */
const seen = (html: string) => html.replace(/\/\*<!--.*?-->\*\/|<!--.*?-->/g, '');

describe('a paper that says where it may be cut', () => {
	it('looks the same with its marks as without', () => {
		const html = paper(
			`<h1>Stock count</h1>${table('Tant', 'Jamdani')}<p>Counted by</p>${onItsOwnPage(cutInside('<div>', table('Baluchari'), '</div>'))}`,
			`@page{${pageNumberRule('@bottom-right{content:"Page " counter(page)}')}${pageHeadRule('@top-left{content:"Stock count"}')}}`,
		);
		expect(seen(html)).toBe(
			`<html><head><style>@page{@bottom-right{content:"Page " counter(page)}@top-left{content:"Stock count"}}</style></head><body class="a4"><h1>Stock count</h1>${TABLE}${row('Tant')}${row('Jamdani')}</tbody></table><p>Counted by</p><div>${TABLE}${row('Baluchari')}</tbody></table></div></body></html>`,
		);
	});

	it('is read as pieces, each with what stands around it, and may be cut before a row and before a new page', () => {
		const read = longPaper(
			paper(
				`<h1>Invoices</h1>${table('Tant', 'Jamdani')}<p>Signed</p>${onItsOwnPage(cutInside('<div>', `<h1>Second</h1>${table('Baluchari')}`, '</div>'))}`,
			),
		);
		const [heading, first, second, signed, next, third] = read?.pieces ?? [];
		expect(read?.pieces).toHaveLength(6);
		expect(heading).toEqual({ html: '<h1>Invoices</h1>', around: null, begins: null, elements: 1 });
		expect(first).toMatchObject({ html: row('Tant'), begins: 'row', elements: 2 });
		expect(first?.around).toEqual({ open: TABLE, close: '</tbody></table>', outer: null });
		expect(second?.around).toBe(first?.around);
		expect(signed).toMatchObject({ html: '<p>Signed</p>', around: null, begins: null });
		expect(next).toMatchObject({ html: '<h1>Second</h1>', begins: 'page' });
		expect(next?.around).toEqual({ open: '<div>', close: '</div>', outer: null });
		// The second paper's table stands inside its own frame.
		expect(third).toMatchObject({ html: row('Baluchari'), begins: 'row' });
		expect(third?.around?.outer).toBe(next?.around);
	});

	it('begins with a page of its own where that is what comes first in it, though a row does as well', () => {
		const read = longPaper(paper(`${onItsOwnPage(table('Tant'))}${onItsOwnPage(table('Jamdani'))}`));
		expect(read?.pieces.map(({ begins }) => begins)).toEqual(['page', 'page']);
	});

	it('is drawn in one go when there is no place to cut it at', () => {
		expect(longPaper(paper('<h1>Receipt</h1>'))).toBeNull();
		expect(longPaper(paper(table('Tant')))).toBeNull();
	});

	it('has a style sheet for its parts and one for the page numbers, which are written last', () => {
		const numbers = '@bottom-right{content:"Page " counter(page)}';
		const heads = '@top-left{content:"Stock count"}';
		const style = `@page{size:A4;${pageNumberRule(numbers)}${pageHeadRule(heads)}}td{padding:1px}`;
		const read = longPaper(paper(table('Tant', 'Jamdani'), style));
		expect(read?.head).toBe(
			`<html><head><style>@page{size:A4;${pageHeadRule(heads)}}td{padding:1px}</style></head><body class="a4">`,
		);
		expect(read?.numbersHead).toBe(
			`<html><head><style>@page{size:A4;${pageNumberRule(numbers)}}td{padding:1px}</style></head><body class="a4">`,
		);
		expect(read?.numbered).toBe(true);
		// A paper that numbers no pages has none to write.
		const plain = longPaper(paper(table('Tant', 'Jamdani'), `@page{${pageNumberRule('')}}`));
		expect(plain?.numbered).toBe(false);
		expect(plain?.head).toBe(plain?.numbersHead);
	});
});

describe('how long a paper is', () => {
	it('counts its elements, and a bar of a barcode for a fifth of one', () => {
		expect(elementsIn('<table><tr><td>a &lt; b</td></tr></table><!-- a note --><br>')).toBe(4);
		expect(elementsIn(`<svg>${'<rect width="1"/>'.repeat(50)}</svg>`)).toBe(11);
	});

	it('is long past one go, and only when it says where it may be cut', () => {
		const rows = (count: number) => Array.from({ length: count }, () => 'Tant');
		const fits = paper(table(...rows((DRAWN_IN_ONE_GO - 40) / 2)));
		const tooLong = paper(table(...rows(DRAWN_IN_ONE_GO / 2)));
		expect(isLongPaper(fits)).toBe(false);
		expect(isLongPaper(tooLong)).toBe(true);
		expect(isLongPaper(seen(tooLong))).toBe(false);
		expect(isLongPaper(paper(onItsOwnPage('<section></section>').repeat(DRAWN_IN_ONE_GO + 1)))).toBe(true);
	});

	it('takes a file for a long one when its paper is long, or when there are many papers in it', () => {
		const short = { html: paper(table('Tant')) };
		const long = { html: paper(table(...Array.from({ length: DRAWN_IN_ONE_GO / 2 }, () => 'Tant'))) };
		const file = (papers: number) => ({ ...short, more: Array.from({ length: papers - 1 }, () => short) });
		expect(isLongDocument(short)).toBe(false);
		expect(isLongDocument(long)).toBe(true);
		expect(isLongDocument({ ...short, more: [long] })).toBe(true);
		// Three copies of a bill go with the short papers; beginning a paper takes time of its own, so forty of them don't.
		expect(isLongDocument(file(3))).toBe(false);
		expect(isLongDocument(file(40))).toBe(true);
	});
});
