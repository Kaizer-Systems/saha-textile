import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

import { beforeAll, describe, expect, it } from 'vitest';

import { DOCUMENT_FONT_FACES, DOCUMENT_FONT_FILES } from '../src/documents/document-fonts';
import { NAME, everyPrint } from './every-print';
import { blanksOn, charactersOf, wordsOn } from './print-glyphs';

/**
 * Every PDF is drawn on a server that has none of a laptop's fonts, so whatever a page's own fonts don't hold is blank on
 * paper there and looks right everywhere else. Each print is read against the fonts it carries.
 */

/** The files that hand a page to the renderer; a new one is given a page in `every-print.ts` and added here. */
const PRINTERS = [
	'documents/document-formats.service.ts',
	'exports/exports.service.ts',
	'gift-cards/gift-card-pictures.service.ts',
	'purchasing/purchase-orders.service.ts',
	'purchasing/purchasing-prints.ts',
	'reports/statement-files.service.ts',
];

describe('the fonts of every PDF', () => {
	let prints: Awaited<ReturnType<typeof everyPrint>>;
	beforeAll(async () => {
		prints = await everyPrint();
	});

	it('hold every character on the page, Bengali and ₹ among them', () => {
		const blank = Object.entries(prints).flatMap(([name, print]) => {
			const missing = blanksOn(print);
			return missing.length ? [`${name}: ${missing.join(' ')}`] : [];
		});
		expect(blank).toEqual([]);
	});

	it('are asked for what a page really shows: a name in Bengali on each', () => {
		const without = Object.entries(prints).filter(
			([, { html }]) => !wordsOn(html).includes(NAME.split(' ')[0] ?? ''),
		);
		expect(without.map(([name]) => name)).toEqual([]);
		for (const name of ['a statement', 'a gift card statement', 'a purchase order', 'barcode labels', 'an export'])
			expect(wordsOn(prints[name]?.html ?? ''), name).toContain('₹');
	});

	it('are missed when a page names none, names them without their files, or leaves the Bengali one out', () => {
		const { html, assets } = prints['an export'] as (typeof prints)[string];
		const bengali = [...NAME].filter((c) => c >= 'ঀ' && c <= '৿');
		expect(blanksOn({ html: html.replace(DOCUMENT_FONT_FACES, ''), assets })).toContain('₹');
		expect(blanksOn({ html, assets: [] })).toEqual(expect.arrayContaining(['₹', 'a', ...bengali]));
		const latinOnly = blanksOn({ html: html.replaceAll(",'Noto Sans Bengali'", ''), assets });
		expect(latinOnly).toEqual(expect.arrayContaining(bengali));
		expect(latinOnly).not.toContain('₹');
	});

	it('are asked of every place that prints', () => {
		const source = join(__dirname, '../src');
		const files = readdirSync(source, { recursive: true, encoding: 'utf8' }).filter((file) => file.endsWith('.ts'));
		const printing = files.filter((file) => /\.render(Pdf|Page)\(/.test(readFileSync(join(source, file), 'utf8')));
		expect(printing.sort()).toEqual(PRINTERS);
	});
});

describe('reading a font', () => {
	const font = (file: string) => readFileSync(join(__dirname, '../assets/documents', file));

	it('finds the letters each of the three files holds', () => {
		const [latin, more, bengali] = DOCUMENT_FONT_FILES.map((file) => charactersOf(font(file)));
		const holds = (set: Set<number> | undefined, c: string) => set?.has(c.codePointAt(0) as number);
		expect([holds(latin, 'A'), holds(latin, '₹'), holds(latin, 'ক')]).toEqual([true, false, false]);
		expect([holds(more, '₹'), holds(more, 'ক')]).toEqual([true, false]);
		expect([holds(bengali, 'ক'), holds(bengali, '৭'), holds(bengali, 'A')]).toEqual([true, true, false]);
	});

	it('refuses a file that is no font', () => {
		expect(() => charactersOf(new TextEncoder().encode('%PDF-1.4'))).toThrow('not a WOFF2 font');
	});
});
