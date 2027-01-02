import ExcelJS from 'exceljs';
import { describe, expect, it } from 'vitest';

import { cellValue, csvRows, readReport } from '../src/payroll/biometric-report';
import { madeCell, madeWorkbook } from './made-workbook';

/**
 * Brief 26 B1: a biometric machine's report read on the server as rows of cells: a CSV (or .txt) as text, an Excel
 * workbook's first sheet with each cell as the report shows it, and anything else refused.
 */

const base64 = (text: string) => Buffer.from(text, 'utf8').toString('base64');

/** 2 November 2026 as Excel keeps a date, and 09:58 as Excel keeps a time of day. */
const NOV_2 = new Date(Date.UTC(2026, 10, 2));
const AT_0958 = new Date(Date.UTC(1899, 11, 30, 9, 58));

async function workbook(build: (book: ExcelJS.Workbook) => void): Promise<string> {
	const book = new ExcelJS.Workbook();
	build(book);
	return Buffer.from(await book.xlsx.writeBuffer()).toString('base64');
}

describe('reading a machine’s report (B1)', () => {
	it('reads a CSV or a .txt as CSV, whatever the case of its extension', async () => {
		const text = 'Emp No,Date,First Punch\r\n101,02/11/2026,09:58\r\n';
		expect(await readReport('November.CSV', base64(text))).toEqual([
			['Emp No', 'Date', 'First Punch'],
			['101', '02/11/2026', '09:58'],
		]);
		expect(await readReport('punches.txt', base64('101,02/11/2026'))).toEqual([['101', '02/11/2026']]);
	});

	it('refuses a file that is not an .xlsx, and an .xlsx it cannot open', async () => {
		expect(await readReport('November.xls', base64('Emp No,Date'))).toBe('biometric_file_kind');
		expect(await readReport('November.pdf', base64('%PDF-1.7'))).toBe('biometric_file_kind');
		expect(await readReport('November.xlsx', base64('not a workbook'))).toBe('biometric_file_kind');
	});

	it('reads the first sheet’s rows of a workbook, skipping empty rows, each cell as the report shows it', async () => {
		const file = await workbook((book) => {
			const sheet = book.addWorksheet('Punches');
			sheet.addRow(['Emp No', 'Name', 'Date', 'First Punch', 'Last Punch', 'Hours', 'Note', 'Status']);
			sheet.addRow([]);
			sheet.addRow([
				101,
				{ richText: [{ text: 'Priya ' }, { text: 'Sen' }] },
				NOV_2,
				AT_0958,
				{ formula: 'D3+TIME(9,7,0)', result: '19:05' },
				{ formula: '9', result: 9.1 },
				{ text: 'Rota', hyperlink: 'https://example.com/rota' },
				{ error: '#N/A' },
			]);
			// The second sheet is never read.
			book.addWorksheet('Summary').addRow(['Total', 1]);
		});
		expect(await readReport('November.xlsx', file)).toEqual([
			['Emp No', 'Name', 'Date', 'First Punch', 'Last Punch', 'Hours', 'Note', 'Status'],
			[101, 'Priya Sen', NOV_2, AT_0958, '19:05', 9.1, 'Rota', ''],
		]);
	});

	it('reads a workbook with no sheet as no rows', async () => {
		expect(await readReport('Empty.xlsx', await workbook(() => undefined))).toEqual([]);
	});
});

describe('an Excel cell as the report shows it (B1)', () => {
	it('keeps a date, a number, words and a yes/no, and shows nothing for an empty cell', () => {
		expect([cellValue(NOV_2), cellValue(7), cellValue('09:58'), cellValue(true)]).toEqual([
			NOV_2,
			7,
			'09:58',
			true,
		]);
		expect([cellValue(null), cellValue(undefined)]).toEqual(['', '']);
	});

	it('gives a formula’s result, rich text’s words, a link’s text, and nothing for anything else', () => {
		expect(cellValue({ formula: 'A1', result: { richText: [{ text: '10' }, { text: ':05' }] } })).toBe('10:05');
		expect(cellValue({ formula: 'A1', result: null })).toBe('');
		expect(cellValue({ richText: undefined })).toBe('');
		expect(cellValue({ text: 'Rota', hyperlink: 'https://example.com/rota' })).toBe('Rota');
		expect(cellValue({ formula: 'A1' })).toBe('');
		expect(cellValue({ error: '#REF!' })).toBe('');
	});
});

describe('a CSV’s rows (B1)', () => {
	it('splits on commas, keeps commas and doubled quotes inside quotes, and ends lines at \\n or \\r\\n', () => {
		expect(csvRows('Name,Note\r\n"Sen, Priya","Said ""late"" twice"\nAmit,"two\r\nlines"\n')).toEqual([
			['Name', 'Note'],
			['Sen, Priya', 'Said "late" twice'],
			['Amit', 'two\r\nlines'],
		]);
	});

	it('keeps a last line with no newline, with or without its last cell, and drops blank rows', () => {
		expect(csvRows('101,09:58\n\n , \r\n102,10:00\r')).toEqual([
			['101', '09:58'],
			['102', '10:00'],
		]);
		expect(csvRows('101,09:58\n103,')).toEqual([
			['101', '09:58'],
			['103', ''],
		]);
		expect(csvRows('')).toEqual([]);
		expect(csvRows('\r\n\r\n')).toEqual([]);
	});
});

describe('a blank cell in a workbook row (B1)', () => {
	it('reads as empty in its place, never a gap, up to the row’s last cell', async () => {
		const file = await workbook((book) => {
			const sheet = book.addWorksheet('Punches');
			sheet.addRow(['Emp No', null, 'Date']);
			sheet.addRow([null, null, '02/11/2026', null]);
		});
		const rows = await readReport('November.xlsx', file);
		expect(rows).toEqual([
			['Emp No', '', 'Date'],
			['', '', '02/11/2026'],
		]);
		expect((rows as unknown[][]).every((row) => row.every((_, i) => i in row))).toBe(true);
	});
});

describe('a cell left out of a workbook’s row (B1)', () => {
	const HEADING = `<row r="1">${madeCell('A1', 'Emp No')}${madeCell('B1', 'Name')}${madeCell('C1', 'Hours')}</row>`;
	const read = (rows: string) => readReport('November.xlsx', madeWorkbook(rows).toString('base64'));

	it('leaves every other cell under its own heading, since each says where it stands', async () => {
		const heading = ['Emp No', 'Name', 'Hours'];
		// The name was left out of the file's second row: 9 is still the hours, and never the name.
		const left = `<row r="2">${madeCell('A2', 101)}${madeCell('C2', 9)}</row>`;
		expect(await read(HEADING + left)).toEqual([heading, [101, '', 9]]);
		// Also the first one, and in whatever order the cells come.
		const first = `<row r="2">${madeCell('C2', 9)}${madeCell('B2', 'Priya')}</row>`;
		expect(await read(HEADING + first)).toEqual([heading, ['', 'Priya', 9]]);
	});

	it('refuses a workbook that says of none of its cells, or of a row, where it stands', async () => {
		const row = (number: string, ...cells: (string | number)[]) =>
			`<row${number}>${cells.map((value) => madeCell(null, value)).join('')}</row>`;
		const none = `${row(' r="1"', 'Emp No', 'Name', 'Hours')}${row(' r="2"', 101, 9)}`;
		expect(await read(none)).toBe('biometric_file_kind');
		expect(await read(`${HEADING}<row>${madeCell('A2', 101)}</row>`)).toBe('biometric_file_kind');
	});
});
