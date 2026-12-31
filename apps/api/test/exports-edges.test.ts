import { EventEmitter } from 'node:events';

import {
	EXPORT_BODY_MAX_BYTES,
	EXPORT_PDF_CELLS_MAX,
	EXPORT_PDF_ROWS_MAX_BYTES,
	EXPORT_ROWS_MAX,
	ExportRequest,
} from '@saha-textile/contracts';
import ExcelJS from 'exceljs';
import Fastify from 'fastify';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { bodyLimitFromRouteConfig } from '../src/common/route-body-limit';
import { ZodValidationPipe } from '../src/common/zod-validation.pipe';
import { DocumentsModule } from '../src/documents/documents.module';
import {
	ExportsController,
	ExportsModule,
	ExportsService,
	exportCsv,
	exportHtml,
	exportXlsx,
	pdfRowsMax,
	shownCell,
} from '../src/exports/exports.service';
import { BooksExportService } from '../src/reports/books-export';
import { exportPages } from './export-pages';

/**
 * Exports at their edges (brief 25 EX1, EX2): no filters and no totals, a date that isn't one, a title Excel can't take
 * as a sheet name, cells whose kind doesn't match their column, an export with no one signed in, and the route's file.
 */

const request = (over: Partial<ExportRequest> = {}) =>
	ExportRequest.parse({
		format: 'xlsx',
		title: 'Stock: in/out? [March] * every location \\ all',
		fileName: 'stock-2027-03',
		columns: [
			{ key: 'sku', label: 'SKU' },
			{ key: 'day', label: 'Day', kind: 'date' },
			{ key: 'qty', label: 'Quantity', kind: 'number' },
		],
		rows: [
			{ sku: 'SAR-1', day: '2027-03-31', qty: 4 },
			// No day, and one written as words.
			{ sku: 'SAR-2', qty: 1 },
			{ sku: 'SAR-3', day: 'end of March', qty: 2 },
		],
		...over,
	});

describe('a list too long for one file', () => {
	it('is refused with a code the screen has words for; the last row that fits still goes through', () => {
		const asked = (rows: number) => ({
			format: 'csv',
			title: 'Stock',
			fileName: 'stock',
			columns: [{ key: 'sku', label: 'SKU' }],
			rows: Array.from({ length: rows }, () => ({ sku: 'SAR-1' })),
		});
		const checked = new ZodValidationPipe(ExportRequest);
		expect(checked.transform(asked(EXPORT_ROWS_MAX)).rows).toHaveLength(EXPORT_ROWS_MAX);
		let refused: unknown;
		try {
			checked.transform(asked(EXPORT_ROWS_MAX + 1));
		} catch (error) {
			refused = error;
		}
		expect(refused).toMatchObject({
			status: 400,
			response: { issues: [{ path: 'rows', message: 'export_too_large' }] },
		});
	});
});

describe('Excel without filters or totals', () => {
	it('names the sheet without the characters Excel forbids, cut to 31, and keeps a date it can’t read as written', async () => {
		const book = new ExcelJS.Workbook();
		await book.xlsx.load(new Uint8Array(await exportXlsx(request(), 'K.R. Marketing')).buffer);
		const sheet = book.worksheets[0] as ExcelJS.Worksheet;
		expect(sheet.name).toBe('Stock  in out   March    every ');
		expect(sheet.name).toHaveLength(31);
		// The company and title, a blank row, then the header straight away.
		expect(sheet.getRow(4).values).toEqual([undefined, 'SKU', 'Day', 'Quantity']);
		expect(sheet.getCell('B5').value).toBeInstanceOf(Date);
		expect(sheet.getCell('B6').value).toBeNull();
		expect(sheet.getCell('B7').value).toBe('end of March');
		// No totals row after the last.
		expect(sheet.rowCount).toBe(7);
		expect(sheet.views[0]).toMatchObject({ state: 'frozen', ySplit: 4 });
	});
});

describe('a list as long as one file takes', () => {
	/** A row of the day book, the widest list: twelve columns, long names, the words of the Bengali admin. */
	const dayBook = (i: number): Record<string, string> => {
		const number = `PV/26-27/${String(i).padStart(6, '0')}`;
		const cells = [
			'কেনার পেমেন্ট ভাউচার',
			number,
			'2026-11-25',
			'Maa Tara Handloom Weavers Co-operative Society Ltd.',
			`${number}, ${number}, ${number}`,
			`HDFCR520261125${number.slice(-6)}`,
			'1234567.89',
			'1234567.89',
			'1234567.89',
			'12.5',
			'Ananya Chatterjee',
			'উল্টো এন্ট্রি হয়েছে',
		];
		return Object.fromEntries(cells.map((cell, c) => [`c${c}`, cell]));
	};
	const columns = Array.from({ length: 12 }, (_, i) => ({
		key: `c${i}`,
		label: `Heading ${i}`,
		kind: 'text' as const,
	}));
	const long = (rows: number, format: 'xlsx' | 'pdf' = 'xlsx') =>
		request({ format, columns, rows: Array.from({ length: rows }, (_, i) => dayBook(i)) } as never);

	it('is let in by the export route alone, with room to spare', async () => {
		const server = Fastify();
		server.addHook('onRoute', bodyLimitFromRouteConfig);
		const config = Reflect.getMetadata('__fastify_route_config__', ExportsController.prototype.file) as object;
		server.post('/admin/exports', { config }, async () => 'taken');
		server.post('/admin/other', async () => 'taken');
		const list = JSON.stringify(long(EXPORT_ROWS_MAX));
		const sent = async (url: string, payload: string) =>
			(await server.inject({ method: 'POST', url, payload, headers: { 'content-type': 'application/json' } }))
				.statusCode;
		expect(Buffer.byteLength(list)).toBeLessThan(EXPORT_BODY_MAX_BYTES * 0.75);
		expect(await sent('/admin/exports', list)).toBe(200);
		expect(await sent('/admin/other', list)).toBe(413);
		expect(await sent('/admin/exports', JSON.stringify('x'.repeat(EXPORT_BODY_MAX_BYTES)))).toBe(413);
		await server.close();
	});

	it('is written to Excel in full, in its order, past the pauses it is written in', async () => {
		const book = new ExcelJS.Workbook();
		await book.xlsx.load(new Uint8Array(await exportXlsx(long(1_200), 'K.R. Marketing')).buffer);
		const sheet = book.worksheets[0] as ExcelJS.Worksheet;
		expect(sheet.rowCount).toBe(4 + 1_200);
		expect(sheet.getColumn(2).values.slice(5)).toEqual(Array.from({ length: 1_200 }, (_, i) => dayBook(i)['c1']));
	});

	it('leaves the server free to answer others while the widths are measured and while the rows are written', async () => {
		let turns = 0;
		const turn = () => {
			turns += 1;
			next = setImmediate(turn);
		};
		let next = setImmediate(turn);
		await exportXlsx(long(2_000), 'K.R. Marketing');
		clearImmediate(next);
		// Four pauses in each: one after every 500 rows.
		expect(turns).toBeGreaterThanOrEqual(8);
	});

	it('makes a column as wide as its longest value shows, wherever it stands, the balance before and the totals too', async () => {
		const amounts = (over: Partial<ExportRequest>) =>
			request({
				columns: [
					{ key: 'sku', label: 'SKU', kind: 'text' },
					{ key: 'day', label: 'Day', kind: 'date' },
					{ key: 'paid', label: 'Paid', kind: 'money' },
				],
				rows: Array.from({ length: 501 }, () => ({ sku: 'SAR-1', day: '2027-03-01', paid: 5 })),
				...over,
			});
		const widths = async (over: Partial<ExportRequest>) => {
			const book = new ExcelJS.Workbook();
			await book.xlsx.load(new Uint8Array(await exportXlsx(amounts(over), 'K.R. Marketing')).buffer);
			return [1, 2, 3].map((n) => book.worksheets[0]?.getColumn(n).width);
		};
		const long = { sku: 'A saree', day: '2027-03-31', paid: 1_23_45_678.9 };
		const wide = ['A saree'.length + 4, '31 Mar 2027'.length + 4, '₹1,23,45,678.90'.length + 4];
		expect(await widths({})).toEqual([10, '1 Mar 2027'.length + 4, 10]);
		expect(await widths({ opening: long })).toEqual(wide);
		expect(await widths({ totals: long })).toEqual(wide);
	});

	it('is refused as a PDF, which is laid out whole, with the rows one takes; one that fits is drawn', async () => {
		const renderer = { renderPdf: vi.fn(async () => new Uint8Array([1])) };
		const audit = { append: vi.fn(async () => undefined) };
		const service = new ExportsService(
			exportPages(renderer) as never,
			audit as never,
			{ findById: async () => null } as never,
		);
		const takes = Math.floor(EXPORT_PDF_CELLS_MAX / columns.length);
		await expect(service.file({ ...long(takes + 1, 'pdf'), area: 'accounts' }, undefined)).rejects.toMatchObject({
			status: 413,
			response: {
				issues: [
					{
						code: 'export_pdf_too_large',
						path: 'rows',
						params: { rows: takes },
						message: expect.any(String),
					},
				],
			},
		});
		expect(renderer.renderPdf).not.toHaveBeenCalled();
		expect(audit.append).not.toHaveBeenCalled();
		await service.file(long(takes, 'pdf'), undefined);
		expect(renderer.renderPdf).toHaveBeenCalledOnce();
	});

	it('takes fewer rows in a PDF when they hold long texts, and always says a number that then goes through', () => {
		const words = 'উল্টো এন্ট্রি হয়েছে '.repeat(40);
		const texts = (rows: number) => ({
			columns: columns.slice(0, 2),
			rows: Array.from({ length: rows }, () => ({ c0: 'PV/26-27/000001', c1: words })),
		});
		const takes = pdfRowsMax(texts(1_000));
		expect(takes).toBeLessThan(EXPORT_PDF_CELLS_MAX / 2);
		expect(takes * Buffer.byteLength(JSON.stringify(texts(1).rows))).toBeLessThanOrEqual(
			EXPORT_PDF_ROWS_MAX_BYTES * 1.01,
		);
		expect(pdfRowsMax(texts(takes))).toBeGreaterThanOrEqual(takes);
		// Nothing in it yet: the columns alone say how many it would take.
		expect(pdfRowsMax({ columns: columns.slice(0, 2), rows: [] })).toBe(EXPORT_PDF_CELLS_MAX / 2);
	});
});

describe('a day and a moment in a spreadsheet, wherever the server and the reader are', () => {
	afterEach(() => vi.unstubAllEnvs());

	it.each(['UTC', 'Asia/Kolkata', 'America/Los_Angeles', 'Pacific/Kiritimati', 'Australia/Lord_Howe'])(
		'keeps each day, a leap day and a year’s last one among them, with the clock of %s',
		async (zone) => {
			vi.stubEnv('TZ', zone);
			const days = ['2027-03-31', '2027-04-01', '2028-02-29', '2026-12-31', '2027-01-01', '2026-12-26'];
			const book = new ExcelJS.Workbook();
			const rows = days.map((day, i) => ({ sku: `S${i}`, day, qty: 1 }));
			await book.xlsx.load(new Uint8Array(await exportXlsx(request({ rows }), 'K.R. Marketing')).buffer);
			const sheet = book.worksheets[0] as ExcelJS.Worksheet;
			// Excel keeps a day as a whole number of days with no zone; read back, each is a midnight in UTC.
			expect(days.map((_, i) => (sheet.getCell(`B${5 + i}`).value as Date).toISOString())).toEqual(
				days.map((day) => `${day}T00:00:00.000Z`),
			);
		},
	);

	it('gives the edit log’s moments as India’s day and clock, to the second', async () => {
		const change = { entityType: null, entityId: null, detail: '' };
		const rows = [
			{ ...change, at: '2027-03-31T18:29:59.999Z', who: 'Asha', action: 'a' },
			{ ...change, at: '2027-03-31T18:30:00.000Z', who: 'Rina', action: 'b' },
		];
		const service = new BooksExportService(
			{} as never,
			{ chart: async () => ({ groups: [], ledgers: [] }) } as never,
			{ auditRows: async () => ({ rows, complete: true }) } as never,
			{ append: async () => undefined } as never,
		);
		const query = { format: 'edit_log_csv', from: '2027-03-31', to: '2027-04-01' };
		expect((await service.export(query as never, undefined)).text.split('\n')).toEqual([
			'When (India time),Who,What,Record,Change',
			'2027-04-01 00:00:00,Rina,b,,',
			'2027-03-31 23:59:59,Asha,a,,',
		]);
	});
});

describe('CSV and PDF without totals', () => {
	it('ends with the last row', () => {
		const text = exportCsv(request({ format: 'csv' }));
		expect(text.trim().split('\n').at(-1)).toBe('SAR-3,end of March,2');
		const html = exportHtml(
			request({ format: 'pdf' }),
			'K.R. Marketing',
			'someone',
			new Date('2027-04-01T05:30:00Z'),
		);
		expect(html).not.toContain('class="t"');
		expect(html).toContain('<td class="">end of March</td>');
		expect(html).toContain('<p class="f"></p>');
		expect(html).toContain('Printed by someone at 1 Apr 2027, 11:00 IST');
	});
});

describe('a cell whose kind doesn’t match its column', () => {
	it('prints as written', () => {
		const column = (kind: 'text' | 'number' | 'money' | 'date') => ({ key: 'k', label: 'K', kind });
		expect(shownCell('nil', column('money'))).toBe('nil');
		expect(shownCell(20270331, column('date'))).toBe('20270331');
		expect(shownCell('a dozen', column('number'))).toBe('a dozen');
		expect(shownCell(7, column('text'))).toBe('7');
		expect(shownCell('', column('money'))).toBe('');
		expect(shownCell('31/03/2027', column('date'))).toBe('31/03/2027');
		// No such month: it stays as it is written.
		expect(shownCell('2027-13-01', column('date'))).toBe('2027-13-01');
	});
});

describe('the exports service and its route', () => {
	it('writes Excel, and logs an accounts export with no one signed in as no one', async () => {
		const audit = { append: vi.fn(async () => undefined) };
		const seller = vi.fn(async () => ({ name: 'K.R. Marketing', lines: [] }));
		const service = new ExportsService({ seller } as never, audit as never, { findById: vi.fn() } as never);
		const file = await service.file(request({ area: 'accounts' }), undefined, new Date('2027-04-01T05:30:00Z'));
		expect(seller).toHaveBeenCalledWith({ name: 'Saha Textile', lines: [] });
		expect(file).toMatchObject({
			fileName: 'stock-2027-03.xlsx',
			contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
		});
		const book = new ExcelJS.Workbook();
		await book.xlsx.load(new Uint8Array(file.data).buffer);
		expect(book.worksheets[0]?.getCell('A1').value).toBe('K.R. Marketing');
		expect(audit.append).toHaveBeenCalledWith(
			expect.objectContaining({
				actorUserId: null,
				entityId: 'stock-2027-03',
				createdAt: '2027-04-01T05:30:00.000Z',
				metadata: { title: request().title, format: 'xlsx', rows: 3, filters: '' },
			}),
		);
	});

	it('sends the file as an attachment that is never cached', async () => {
		const file = {
			fileName: 'stock-2027-03.csv',
			contentType: 'text/csv; charset=utf-8',
			data: new Uint8Array([65]),
		};
		const exports = { file: vi.fn(async () => file) };
		const sent: { headers: Record<string, string>; body?: unknown } = { headers: {} };
		const reply = {
			raw: Object.assign(new EventEmitter(), { writableFinished: false }),
			header(name: string, value: string) {
				sent.headers[name] = value;
				return reply;
			},
			send(body: unknown) {
				sent.body = body;
				return reply;
			},
		};
		const body = request({ format: 'csv' });
		const principal = { userId: 'adm_1' } as never;
		await new ExportsController(exports as never).file(body, reply as never, principal);
		expect(exports.file).toHaveBeenCalledWith(body, principal, expect.any(Date), expect.any(AbortSignal));
		expect(sent).toEqual({
			headers: {
				'Content-Type': 'text/csv; charset=utf-8',
				'Content-Disposition': 'attachment; filename="stock-2027-03.csv"',
				'Cache-Control': 'no-store',
			},
			body: Buffer.from([65]),
		});
		expect(Reflect.getMetadata('path', ExportsController)).toBe('admin/exports');
	});

	it('is wired as its own module on the documents module', () => {
		expect(Reflect.getMetadata('imports', ExportsModule)).toEqual([DocumentsModule]);
		expect(Reflect.getMetadata('controllers', ExportsModule)).toEqual([ExportsController]);
		expect(Reflect.getMetadata('providers', ExportsModule)).toEqual([ExportsService]);
	});
});

describe('who printed an export PDF', () => {
	it('is named by display name, else e-mail, else username, else the user id', async () => {
		const cases: Array<[Record<string, string> | null, string]> = [
			[{ displayName: 'Mou Ghosh', email: 'mou@saha-textile.test' }, 'Mou Ghosh'],
			[{ displayName: '', email: 'mou@saha-textile.test' }, 'mou@saha-textile.test'],
			[{ displayName: '', email: '', username: 'mou' }, 'mou'],
			[null, 'adm_9'],
		];
		for (const [user, name] of cases) {
			const renderer = { renderPdf: vi.fn(async () => new Uint8Array([1])) };
			const service = new ExportsService(
				exportPages(renderer) as never,
				{ append: vi.fn() } as never,
				{ findById: async () => user } as never,
			);
			await service.file(request({ format: 'pdf' }), { userId: 'adm_9' } as never);
			const html = (renderer.renderPdf.mock.calls[0] as unknown as [{ html: string }])[0].html;
			expect(html).toContain(`Printed by ${name} at `);
		}
	});

	it('is "someone" when no one is signed in, without asking for a name', async () => {
		const renderer = { renderPdf: vi.fn(async () => new Uint8Array([1])) };
		const findById = vi.fn();
		const service = new ExportsService(
			exportPages(renderer) as never,
			{ append: vi.fn() } as never,
			{ findById } as never,
		);
		await service.file(request({ format: 'pdf' }), undefined);
		const html = (renderer.renderPdf.mock.calls[0] as unknown as [{ html: string }])[0].html;
		expect(html).toContain('Printed by someone at ');
		expect(findById).not.toHaveBeenCalled();
	});
});
