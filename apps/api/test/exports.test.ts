import { ExportRequest } from '@saha-textile/contracts';
import ExcelJS from 'exceljs';
import { describe, expect, it, vi } from 'vitest';

import { ExportsService, exportCsv, exportHtml, exportXlsx, shownCell } from '../src/exports/exports.service';
import { exportPages } from './export-pages';

/** Export any list or report as CSV, Excel or PDF (brief 25 EX1, EX2). */

const request = (over: Partial<ExportRequest> = {}) =>
	ExportRequest.parse({
		format: 'csv',
		title: 'Credit notes',
		fileName: 'credit-notes-2026-11',
		filters: [{ label: 'Period', value: 'This month' }],
		columns: [
			{ key: 'number', label: 'Number' },
			{ key: 'date', label: 'Date', kind: 'date' },
			{ key: 'customer', label: 'Customer' },
			{ key: 'total', label: 'Total', kind: 'money' },
		],
		rows: [
			{ number: 'CN/26-27/000007', date: '2026-11-24', customer: 'মৌ ঘোষ', total: 4680 },
			{ number: 'CN/26-27/000006', date: '2026-11-21', customer: 'Anita Roy', total: 2340 },
		],
		totals: { number: 'Total', total: 7020 },
		...over,
	});

describe('exports', () => {
	it('writes CSV with plain numbers, ISO dates and a byte-order mark for Bengali', () => {
		const text = exportCsv(request());
		expect(text.startsWith('﻿Number,Date,Customer,Total')).toBe(true);
		expect(text).toContain('CN/26-27/000007,2026-11-24,মৌ ঘোষ,4680');
		expect(text.trim().split('\n').at(-1)).toBe('Total,,,7020');
	});

	it('writes Excel with the title, filters, a frozen header, ₹ numbers, dates and bold totals', async () => {
		const book = new ExcelJS.Workbook();
		const file = Buffer.from(await exportXlsx(request({ format: 'xlsx' }), 'K.R. Marketing'));
		// exceljs types its input as the older, non-generic Buffer.
		await book.xlsx.load(file as unknown as Parameters<typeof book.xlsx.load>[0]);
		const sheet = book.worksheets[0] as ExcelJS.Worksheet;
		expect(sheet.getCell('A1').value).toBe('K.R. Marketing');
		expect(sheet.getCell('A3').value).toBe('Period: This month');
		expect(sheet.getRow(5).values).toEqual([undefined, 'Number', 'Date', 'Customer', 'Total']);
		expect(sheet.getCell('D6').value).toBe(4680);
		expect(sheet.getColumn(4).numFmt).toBe('"₹"#,##,##0.00');
		expect(sheet.getCell('B6').value).toBeInstanceOf(Date);
		expect(sheet.getRow(8).font?.bold).toBe(true);
		expect(sheet.views[0]).toMatchObject({ state: 'frozen', ySplit: 5 });
		// Each column fits its heading and its longest value as shown, within 10 and 40 (browser check, 2 Dec).
		expect(sheet.getColumn(1).width).toBe('CN/26-27/000007'.length + 4);
		expect(sheet.columns.every((c) => (c.width ?? 0) >= 10 && (c.width ?? 0) <= 40)).toBe(true);
	});

	it('prints money, dates and blanks as a reader expects, and escapes everything', () => {
		const column = (kind: 'text' | 'number' | 'money' | 'date') => ({ key: 'k', label: 'K', kind });
		expect(shownCell(123456.5, column('money'))).toBe('₹1,23,456.50');
		expect(shownCell('2026-11-24', column('date'))).toBe('24 Nov 2026');
		expect(shownCell(12345, column('number'))).toBe('12,345');
		expect(shownCell(null, column('text'))).toBe('');
		const html = exportHtml(
			request({ title: '<b>x</b>' }),
			'K.R. Marketing',
			'adm_1',
			new Date('2026-11-25T10:00:00Z'),
		);
		expect(html).toContain('&lt;b&gt;x&lt;/b&gt;');
		expect(html).toContain('₹4,680.00');
		expect(html).toContain('class="t"');
	});

	describe('one of the several files a long list comes in', () => {
		const line = 'Part 2 of 3. Holds 15 September 2026 to 14 February 2027. Asked: 1 April 2026 to 31 March 2027.';
		const part = (format: 'csv' | 'xlsx' | 'pdf') =>
			request({
				format,
				area: 'accounts',
				opening: { customer: 'Balance brought forward from 14 September 2026', total: 9100 },
				totals: { customer: 'Balance at the end of 14 February 2027', total: 16120 },
				part: { number: 2, of: 3, line },
			});

		it('says so under the title of a PDF, and begins and ends with its balances', () => {
			const html = exportHtml(part('pdf'), 'K.R. Marketing', 'Mou Ghosh', new Date('2027-03-31T10:00:00Z'));
			expect(html).toContain(`</p><p class="f"><b>${line}</b></p>\n<!--around--><table>`);
			const rows = [...html.matchAll(/<tr[^>]*>(.*?)<\/tr>/g)].map(([, row]) =>
				(row as string).replace(/<[^>]+>/g, '|'),
			);
			expect(rows[1]).toContain('Balance brought forward from 14 September 2026||₹9,100.00');
			expect(rows.at(-1)).toContain('Balance at the end of 14 February 2027||₹16,120.00');
			expect(html.match(/<tr class="t">/g)).toHaveLength(1);
			const whole = exportHtml(request({ format: 'pdf' }), 'K.R. Marketing', 'Mou Ghosh', new Date());
			expect(whole.match(/<p class="f">/g)).toHaveLength(1);
		});

		it('says so above the table of an Excel file, whose heading stays frozen', async () => {
			const book = new ExcelJS.Workbook();
			await book.xlsx.load(new Uint8Array(await exportXlsx(part('xlsx'), 'K.R. Marketing')).buffer);
			const sheet = book.worksheets[0] as ExcelJS.Worksheet;
			expect([sheet.getCell('A3').value, sheet.getCell('A4').value]).toEqual(['Period: This month', line]);
			expect(sheet.getRow(6).values).toEqual([undefined, 'Number', 'Date', 'Customer', 'Total']);
			expect([sheet.getCell('C7').value, sheet.getCell('D7').value, sheet.getCell('D8').value]).toEqual([
				'Balance brought forward from 14 September 2026',
				9100,
				4680,
			]);
			expect(sheet.getCell('D10').value).toBe(16120);
			expect(sheet.views[0]).toMatchObject({ state: 'frozen', ySplit: 6 });
		});

		it('names itself in the edit log, and a whole list says nothing of the kind', async () => {
			const audit = { append: vi.fn(async (_entry: unknown) => undefined) };
			const service = new ExportsService(
				exportPages({ renderPdf: vi.fn(async () => new Uint8Array([1])) }) as never,
				audit as never,
				{ findById: async () => null } as never,
			);
			await service.file(part('csv'), undefined);
			await service.file(request({ area: 'accounts' }), undefined);
			const [first, second] = audit.append.mock.calls.map(([entry]) => (entry as { metadata: object }).metadata);
			expect(first).toMatchObject({ rows: 2, filters: 'Period: This month', part: line });
			expect(second).not.toHaveProperty('part');
		});
	});

	it('renders PDF landscape past six columns and logs accounts exports', async () => {
		const renderer = { renderPdf: vi.fn(async () => new Uint8Array([1])) };
		const audit = { append: vi.fn(async () => undefined) };
		const service = new ExportsService(
			exportPages(renderer) as never,
			audit as never,
			{ findById: async () => ({ displayName: 'Mou Ghosh' }) } as never,
		);
		const wide = request({
			format: 'pdf',
			area: 'accounts',
			columns: Array.from({ length: 7 }, (_, i) => ({ key: `c${i}`, label: `C${i}`, kind: 'text' as const })),
		});
		const file = await service.file(wide, { userId: 'adm_1' } as never);
		expect(file).toMatchObject({ fileName: 'credit-notes-2026-11.pdf', contentType: 'application/pdf' });
		expect(renderer.renderPdf).toHaveBeenCalledWith(
			expect.objectContaining({ page: expect.objectContaining({ landscape: true }) }),
		);
		expect(audit.append).toHaveBeenCalledWith(expect.objectContaining({ action: 'accounts.export' }));
		// The PDF names the person, not their user id.
		const printed = (renderer.renderPdf.mock.calls[0] as unknown as [{ html: string }])[0].html;
		expect(printed).toContain('Printed by Mou Ghosh at ');
		expect(printed).not.toContain('adm_1');
		const csv = await service.file(request(), undefined);
		expect(csv.contentType).toContain('text/csv');
		expect(audit.append).toHaveBeenCalledTimes(1);
	});
});
