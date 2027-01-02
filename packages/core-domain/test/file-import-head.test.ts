import type { FileLetters } from '@saha-textile/contracts';
import { describe, expect, it } from 'vitest';

import { readHead } from '../src/index';
import { inBytes, readLetters } from './file-import-made-files';

const head = (text: string, letters: FileLetters = 'utf-8', mark: number[] = [], whole = true) =>
	readHead(new Uint8Array([...mark, ...inBytes(text, letters)]), whole, readLetters);
const LIST = 'AWB No,Weight,Freight\nSR1001,0.5,"1,080.00"\nSR1002,1,90\n';

describe('the start of a file', () => {
	it('names the alphabet, what parts the cells, the heading and where the rows begin', () => {
		const heading = ['AWB No', 'Weight', 'Freight'];
		const sorts = [['mixed'], ['amount', 'digits'], ['amount', 'digits']];
		const rows = { line: 2, number: 2, heading, sorts, filled: [0, 1, 2] };
		expect(head(LIST)).toEqual({ ...rows, letters: 'utf-8', separator: ',', byte: 22 });
		expect(head(LIST, 'utf-8', [0xef, 0xbb, 0xbf])).toEqual({
			...rows,
			letters: 'utf-8',
			separator: ',',
			byte: 25,
		});
		for (const [letters, mark] of [
			['utf-16le', [0xff, 0xfe]],
			['utf-16be', [0xfe, 0xff]],
		] as const) {
			expect(head(LIST, letters, [...mark])).toEqual({ ...rows, letters, separator: ',', byte: 46 });
			expect(head(LIST, letters)).toEqual({ ...rows, letters, separator: ',', byte: 44 });
		}
		expect(head(LIST.replaceAll(',', '\t'))).toMatchObject({ separator: '\t', heading });
		expect(head('a;b;c\n1,5;2;3\n')).toMatchObject({ separator: ';', heading: ['a', 'b', 'c'] });
	});

	it('passes over a title and an address, and counts them in the rows’ places', () => {
		const text = `Freight for November\n\n"12, Park Street\nKolkata",\n${LIST}`;
		expect(head(text)).toMatchObject({ heading: ['AWB No', 'Weight', 'Freight'], line: 6, number: 5 });
		// A heading may have a cell or two without words.
		expect(head('Bill,7\nAWB,,Freight,,Zone\nSR1,2,3,4,5\n')).toMatchObject({
			heading: ['AWB', '', 'Freight', '', 'Zone'],
		});
		// A list of one column has one cell at most.
		expect(head('AWB\nSR1\n')).toMatchObject({ heading: ['AWB'], byte: 4 });
	});

	it('takes the first part of a long file as it is, though its last row is cut', () => {
		expect(head(LIST.slice(0, 40), 'utf-8', [], false)).toMatchObject({ byte: 22 });
		expect(head('AWB No,Wei', 'utf-8', [], false)).toBe('file_without_heading');
		expect(head('AWB No,Weight')).toMatchObject({ heading: ['AWB No', 'Weight'], byte: 13 });
	});

	it('shows what each column holds, up to the last one with a name', () => {
		const text = `Freight for November\nAWB,Name,Freight,Day,Note,\n${[
			'SR1,Nila,90,02/01/2027,,',
			// More cells than names, and a blank row: neither says anything of a column.
			'SR2,Anu,1,250.00,02/01/2027,,late',
			',,,,,',
			'410020034005,Ram,"1,080.00",3 Jan 2027,,',
			'SR4,Gita,80',
		].join('\n')}\n`;
		expect(head(text)).toMatchObject({
			heading: ['AWB', 'Name', 'Freight', 'Day', 'Note', ''],
			sorts: [['long', 'mixed'], ['words'], ['amount', 'digits'], ['day'], []],
			filled: [0, 1, 2, 3],
		});
		expect(head('AWB,Freight\n')).toMatchObject({ sorts: [[], []], filled: [] });
	});

	it('refuses a file most of whose rows have more cells than its heading names', () => {
		const wide = 'file_rows_too_wide';
		// Amounts with a comma and no quotes, also where the last cells are empty.
		expect(head('AWB,Freight\nSR1,1,250.00\nSR2,90\nSR3,2,000.00\n')).toBe(wide);
		expect(head('AWB,Freight,Note\nSR1,1,250.00,\n')).toBe(wide);
		// A last column without a name, whether the heading has a cell for it or not; and a title taken for the heading.
		expect(head('AWB,Freight\nSR1,90,late\nSR2,80,\n')).toBe(wide);
		expect(head('AWB,Freight,\nSR1,90,late\n')).toBe(wide);
		expect(head('Freight,November\nAWB,Weight,Freight,Zone\nSR1,1,90,B\n')).toBe(wide);
		// One in two isn't most of them: each such row is asked about by itself.
		expect(head('AWB,Freight\nSR1,1,250.00\nSR2,90\n')).toMatchObject({ heading: ['AWB', 'Freight'] });
		// Every row ends with a separator, the heading too; and blank rows say nothing.
		expect(head('AWB,Freight,\nSR1,90,\nSR2,80,\n')).toMatchObject({ heading: ['AWB', 'Freight', ''] });
		expect(head('AWB,Freight\nSR1,90\n,,,,\n,,,,\n')).toMatchObject({ heading: ['AWB', 'Freight'] });
		expect(head('AWB,Freight\n')).toMatchObject({ heading: ['AWB', 'Freight'] });
	});

	it('says what a file is that it can’t read', () => {
		const first = (...bytes: number[]) => readHead(new Uint8Array(bytes), true, readLetters);
		expect(first()).toBe('file_empty');
		expect(head(' \n\n')).toBe('file_empty');
		expect(head('\n'.repeat(50), 'utf-8', [], false)).toBe('file_without_heading');
		expect(head(`${'\n'.repeat(40)}AWB,Freight\n`)).toBe('file_without_heading');
		expect(first(0x50, 0x4b, 0x03, 0x04, 0x14)).toBe('file_is_excel');
		expect(first(0xd0, 0xcf, 0x11, 0xe0)).toBe('file_is_old_excel');
		expect(first(0x25, 0x50, 0x44, 0x46)).toBe('file_is_pdf');
		// Nil bytes at both places, or too few of them for letters of two bytes.
		expect(first(0, 1, 2, 0, 0, 7)).toBe('file_not_text');
		expect(first(...Array.from({ length: 30 }, () => 0x41), 0)).toBe('file_not_text');
		expect(first(...Array.from({ length: 31 }, () => 0x41), 0)).toBe('file_not_text');
	});
});
