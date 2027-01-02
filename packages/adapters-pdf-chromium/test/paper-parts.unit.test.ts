import { type LongPaper, cutBetweenRows, cutInside, longPaper, onItsOwnPage } from '@saha-textile/core-domain';
import { describe, expect, it } from 'vitest';

import { widthOf } from '../src/letter-widths';
import { PaperParts, numberPages, widestRows } from '../src/paper-parts';
import { layOut } from './drawn-pdf';

const TABLE = '<table><thead><tr><th>Item</th></tr></thead><tbody>';
const row = (text: string | number) => `<tr><td>${text}</td></tr>`;
const table = (texts: ReadonlyArray<string | number>, open = TABLE) =>
	cutBetweenRows(open, texts.map(row), '</tbody></table>');
const count = (from: number, to: number) => Array.from({ length: to - from }, (_, at) => from + at);
const read = (body: string) => longPaper(`<html><head><style></style></head><body>${body}</body></html>`) as LongPaper;

/** Draws every part of a paper, each up to so many elements, and gives the pages that stay. */
function pagesOf(paper: LongPaper, elements: number, linesOnAPage = 10): string[] {
	const parts = new PaperParts(paper);
	const stay: string[] = [];
	for (let from = 0; from < parts.pieces;) {
		const to = parts.reach(from, elements);
		const drawn = layOut(parts.page(from, to), linesOnAPage);
		const places = new Map(
			drawn.flatMap((page, at) => Object.entries(page.places ?? {}).map(([name, y]) => [name, { page: at, y }])),
		);
		const cut = parts.cut(from, to, drawn.length, places);
		if (!cut) throw new Error('no place to cut');
		stay.push(...drawn.slice(cut.first, cut.last).map(({ says }) => says));
		from = cut.next;
	}
	return stay;
}
const inOneGo = (body: string, linesOnAPage = 10) => layOut(body, linesOnAPage).map(({ says }) => says);

describe('a paper divided', () => {
	it.each([40, 61, 90, 150])('says the same on every page, whatever the size of a part (%i)', (elements) => {
		const body = `<h1>Ledger</h1>${table(count(0, 200))}<p>Total</p>${table(count(200, 260))}<p>Printed by Rina</p>`;
		expect(pagesOf(read(body), elements)).toEqual(inOneGo(body));
	});

	it.each([60, 100, 170])('is cut inside one of several papers as well, whose frame goes on (%i)', (elements) => {
		const body = [0, 1, 2]
			.map((paper) =>
				onItsOwnPage(
					cutInside(
						'<div style="break-before:page">',
						`<h1>Invoice ${paper}</h1>${table(count(paper * 100, paper * 100 + 70))}<p>Signed</p>`,
						'</div>',
					),
				),
			)
			.join('\n');
		expect(pagesOf(read(body), elements)).toEqual(inOneGo(body));
	});

	it('is cut before a new paper rather than a few rows into it', () => {
		const parts = new PaperParts(
			read(`${table(count(0, 40))}${onItsOwnPage('<section class="sheet"></section>')}${table(count(40, 80))}`),
		);
		// 80 elements of rows, and then the page that begins anyway.
		expect(parts.reach(0, 90)).toBe(40);
		// It would leave the part half empty: the rows go on.
		expect(parts.reach(0, 140)).toBeGreaterThan(41);
	});

	it('holds at least one place to cut at, however large a piece is', () => {
		const parts = new PaperParts(read(`<p>${'<b>x</b>'.repeat(50)}</p>${table([1, 2])}`));
		expect(parts.reach(0, 10)).toBe(1);
	});
});

describe('something wider than the page', () => {
	const wide = '<svg width="900"></svg>';
	const unseen = (page: string) =>
		/<div class="part-beside"><div>(.*?)<\/div><\/div><div class="part-margins">/s.exec(page)?.[1];

	it('is in every part, unseen, within what stands around it: a browser prints the whole paper smaller for it', () => {
		const inside = `<h1>Invoice</h1>${wide}${table(count(0, 200))}<p>Signed</p>`;
		const parts = new PaperParts(read(cutInside('<div class="paper">', inside, '</div>')));
		for (const [from, to] of [
			[0, 60],
			[59, 140],
			[139, parts.pieces],
		] as const)
			expect(unseen(parts.page(from, to))).toBe(`<div class="paper"><h1>Invoice</h1>${wide}<p>Signed</p></div>`);
	});

	it('is not looked for in a paper of rows alone, whose widest cells are in each part', () => {
		expect(new PaperParts(read(table(count(0, 200)))).page(50, 100)).not.toContain('<div class="part-beside">');
	});
});

describe('a printed part', () => {
	const parts = new PaperParts(read(`<h1>Count</h1>${table(count(0, 30))}`));
	const heading = { 'part-heading-0': { page: 0, y: 780 } };

	it('is cut at its last page that begins with a new row, under the table’s heading', () => {
		const places = new Map(
			Object.entries({
				...heading,
				'part-piece-1': { page: 0, y: 760 },
				'part-piece-2': { page: 0, y: 740 },
				// Pages two and three begin with a row right under the heading; the last one with what is left of a tall row.
				'part-piece-3': { page: 1, y: 780 },
				'part-piece-4': { page: 2, y: 780 },
				'part-piece-5': { page: 3, y: 500 },
			}),
		);
		expect(parts.cut(0, 20, 4, places)).toEqual({ first: 0, last: 2, next: 4 });
	});

	it('leaves out as many pages at its beginning as the row before it takes', () => {
		const places = new Map(
			Object.entries({
				'part-heading-0': { page: 0, y: 800 },
				'part-piece-9': { page: 0, y: 780 },
				'part-piece-10': { page: 3, y: 780 },
				'part-piece-11': { page: 4, y: 780 },
			}),
		);
		expect(parts.cut(10, 20, 6, places)).toEqual({ first: 3, last: 4, next: 11 });
	});

	it('has no place to cut at when all its rows stand on one page', () => {
		const places = new Map(Object.entries({ ...heading, 'part-piece-1': { page: 0, y: 760 } }));
		expect(parts.cut(0, 20, 1, places)).toBeNull();
	});

	it('is cut in a table without a heading as well', () => {
		const plain = new PaperParts(read(table(count(0, 30), '<table><tbody>')));
		const places = new Map(
			Object.entries({ 'part-piece-0': { page: 0, y: 800 }, 'part-piece-1': { page: 1, y: 800 } }),
		);
		expect(plain.cut(0, 20, 2, places)).toEqual({ first: 0, last: 1, next: 1 });
	});
});

describe('the widest cells of a table', () => {
	it('are found by their longest line and by their longest word, in each column', () => {
		const names = count(0, 100).map((at) => `Tant ${at}`);
		const rows = [
			...names.map((name) => `<tr><td>${name}</td><td>₹11,111.11</td></tr>`),
			'<tr><td>a very long name of many short words</td><td>₹10,888.00</td></tr>',
			'<tr><td>Kanjivaramkanchipuram</td><td>-</td></tr>',
			'<tr><td>Tant<div>with a line below that is longer than any</div></td><td>-</td></tr>',
		];
		const widest = widestRows(rows).join('');
		expect(widest).toContain('a very long name of many short words');
		expect(widest).toContain('Kanjivaramkanchipuram');
		expect(widest).toContain('with a line below that is longer than any');
		// Eights are wider than ones, though both amounts have as many digits.
		expect(widest).toContain('₹10,888.00');
		// Not the whole table again.
		expect(widestRows(rows).length).toBeLessThanOrEqual(24);
	});

	it('are looked for among rows of the same look: a bold total is wider than the rows above it', () => {
		const rows = ['<tr><td>1,111</td></tr>', '<tr class="t"><td>1,111</td></tr>'];
		expect(widestRows(rows)).toContain('<tr class="t"><td>1,111</td></tr>');
		expect(widestRows(rows)).toContain('<tr><td>1,111</td></tr>');
	});

	it('fill a row where one column has fewer of them', () => {
		expect(widestRows(['<tr><td>a</td><td>b</td></tr>', '<tr><td>c</td></tr>'])).toContain(
			'<tr><td>c</td><td></td></tr>',
		);
	});

	it('are measured in the paper’s own letters, two Bengali ones joined into one as less than both', () => {
		expect(widthOf('MW')).toBeGreaterThan(widthOf('il') * 2);
		expect(widthOf('ক্ত')).toBeLessThan(widthOf('কত'));
		// A letter nobody measured counts as an ordinary one.
		expect(widthOf('你')).toBe(62);
	});
});

describe('the pages that hold only a number', () => {
	it('have the size of the page each is laid over, in whole millimetres', () => {
		const html = numberPages('<html><head><style></style></head><body>', [
			{ width: 594.96, height: 841.92 },
			{ width: 420, height: 594.96 },
			{ width: 594.96, height: 841.92 },
		]);
		expect(html).toContain('@page size-210-297{size:210mm 297mm}.size-210-297{page:size-210-297}');
		expect(html).toContain('@page size-148-210{size:148mm 210mm}.size-148-210{page:size-148-210}');
		expect(html).toContain(
			'<p class="size-210-297"></p><p class="size-148-210"></p><p class="size-210-297"></p></body>',
		);
	});
});
