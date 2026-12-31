import { describe, expect, it } from 'vitest';

import { JoinedPdf, printedPart } from '../src/joined-pdf';
import { drawnPdf, readPdf } from './drawn-pdf';

const pagesOf = (from: number, to: number) =>
	Array.from({ length: to - from }, (_, at) => ({ says: `page ${from + at}` }));

describe('a printed part', () => {
	it('knows on which page a thing stands that a link leads to, and how high', async () => {
		const part = await printedPart(
			await drawnPdf([
				{ says: 'one', places: { heading: 800 } },
				{ says: 'two', places: { 'row-1': 760.5, 'row-2': 12 } },
			]),
		);
		expect(part.pages).toBe(2);
		expect(Object.fromEntries(part.places)).toEqual({
			heading: { page: 0, y: 800 },
			'row-1': { page: 1, y: 760.5 },
			'row-2': { page: 1, y: 12 },
		});
	});

	it('has no places where nothing is named', async () => {
		expect((await printedPart(await drawnPdf([{ says: 'one' }]))).places.size).toBe(0);
	});
});

describe('parts joined into one PDF', () => {
	it('has the pages that stay of each part, in their order, and the details of the first', async () => {
		const joined = await JoinedPdf.begin();
		await joined.add(await printedPart(await drawnPdf(pagesOf(1, 5))), 0, 3);
		await joined.add(await printedPart(await drawnPdf([{ says: 'dropped' }, ...pagesOf(4, 6)])), 1, 3);
		const read = await readPdf(await joined.save());
		expect(read.pages).toEqual(['page 1', 'page 2', 'page 3', 'page 4', 'page 5']);
		expect(read).toMatchObject({ title: 'Stock count', creator: 'Chromium', showsTitle: true });
	});

	it('holds what is the same in all parts once', async () => {
		const joined = await JoinedPdf.begin();
		const sizes: number[] = [];
		for (let part = 0; part < 5; part += 1) {
			await joined.add(await printedPart(await drawnPdf(pagesOf(part, part + 1))), 0, 1);
			sizes.push((await joined.save()).length);
		}
		const read = await readPdf(await joined.save());
		expect(read.pages).toHaveLength(5);
		expect(read.shapes).toBe(1);
		// A further part takes the room of its page.
		expect((sizes[4] as number) - (sizes[0] as number)).toBeLessThan(2_000);
	});

	it('keeps what differs, however little', async () => {
		const joined = await JoinedPdf.begin();
		await joined.add(await printedPart(await drawnPdf(pagesOf(0, 1), 'a'.repeat(4_000))), 0, 1);
		await joined.add(await printedPart(await drawnPdf(pagesOf(1, 2), `${'a'.repeat(3_999)}b`)), 0, 1);
		expect((await readPdf(await joined.save())).shapes).toBe(2);
	});

	it('lays the page numbers over its pages, one over each', async () => {
		const joined = await JoinedPdf.begin();
		await joined.add(await printedPart(await drawnPdf([{ says: 'A4' }, { says: 'A5', size: [420, 595] }])), 0, 2);
		expect(joined.sizes()).toEqual([
			{ width: 595, height: 842 },
			{ width: 420, height: 595 },
		]);
		await joined.over(await drawnPdf([{ says: 'Page 1 of 2' }, { says: 'Page 2 of 2', size: [420, 595] }]));
		expect((await readPdf(await joined.save())).pages).toEqual(['A4 · Page 1 of 2', 'A5 · Page 2 of 2']);
		// Numbers that don't belong to the pages are worse than no paper.
		await expect(joined.over(await drawnPdf([{ says: 'Page 1 of 1' }]))).rejects.toThrow(
			'1 page numbers for 2 pages',
		);
	});
});
