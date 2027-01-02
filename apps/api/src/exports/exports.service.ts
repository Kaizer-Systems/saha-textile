import { randomUUID } from 'node:crypto';

import { PassThrough } from 'node:stream';
import { buffer } from 'node:stream/consumers';

import { Body, Controller, Inject, Injectable, Module, PayloadTooLargeException, Post, Res } from '@nestjs/common';
import { RouteConfig } from '@nestjs/platform-fastify';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import {
	EXPORT_BODY_MAX_BYTES,
	ExportRequest,
	exportParts,
	exportRoom,
	type ExportColumn,
} from '@saha-textile/contracts';
import { csvText, cutBetweenRows, type AdminUserRepository, type AuditLogRepository } from '@saha-textile/core-domain';
import ExcelJS from 'exceljs';
import type { FastifyReply } from 'fastify';

import { Principal } from '../auth/ownership';
import { Audience, type AuthenticatedPrincipal } from '../auth/session.guard';
import { codedRefusal } from '../common/coded-refusal';
import { whenGone } from '../common/when-gone';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { DOCUMENT_FONT } from '../documents/document-fonts';
import { DocumentFormatsService } from '../documents/document-formats.service';
import { DocumentsModule } from '../documents/documents.module';
import { ADMIN_USER_REPOSITORY, AUDIT_LOG_REPOSITORY } from '../infra/tokens';
import { API_TAGS } from '../openapi-tags';
import { escapeHtml as e } from '../purchasing/purchase-order-document';
import { NotPlaceBound } from '../locations/place.decorator';

type Cell = string | number | null;
/** A byte-order mark: Excel reads a UTF-8 CSV's Bengali names only with it. */
const BOM = String.fromCharCode(0xfeff);

// Made once: one made for each cell took nearly all the time of a long Excel file, and nobody else was answered meanwhile.
const AMOUNT = new Intl.NumberFormat('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const COUNT = new Intl.NumberFormat('en-IN');
const DAY = new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });

/** A date as people read it; what is no date stays as it is written. */
const day = (iso: string) => {
	const at = Date.parse(`${iso.slice(0, 10)}T00:00:00Z`);
	return /^\d{4}-\d{2}-\d{2}/.test(iso) && !Number.isNaN(at) ? DAY.format(at) : iso;
};

/** A cell as it prints (PDF): money with ₹ and Indian grouping, dates as "24 Nov 2026", nothing as blank. */
export function shownCell(value: Cell, column: ExportColumn): string {
	if (value === null || value === '') return '';
	if (column.kind === 'money' && typeof value === 'number') return `₹${AMOUNT.format(value)}`;
	if (column.kind === 'date' && typeof value === 'string') return day(value);
	if (column.kind === 'number' && typeof value === 'number') return COUNT.format(value);
	return String(value);
}

/** The table's rows from top to bottom: the balance a part begins with, the entries, and the totals. */
const tableRows = ({ opening, rows, totals }: ExportRequest): Record<string, Cell>[] => [
	...(opening ? [opening] : []),
	...rows,
	...(totals ? [totals] : []),
];

/** CSV keeps amounts as plain numbers and dates as written (ISO), UTF-8 with a byte-order mark so Excel reads Bengali. */
export function exportCsv(request: ExportRequest): string {
	const row = (r: Record<string, Cell>) => request.columns.map((c) => r[c.key] ?? '');
	const lines = tableRows(request).map(row);
	return `${BOM}${csvText(
		request.columns.map((c) => c.label),
		lines,
	)}`;
}

/** Rows read or written between two pauses, so a long file leaves the server free to answer others. */
const ROWS_AT_ONCE = 500;

/** The rows one by one, with those pauses. */
async function* unhurried<Row>(rows: readonly Row[]): AsyncGenerator<Row> {
	for (const [at, row] of rows.entries()) {
		yield row;
		if (at % ROWS_AT_ONCE === ROWS_AT_ONCE - 1) await new Promise(setImmediate);
	}
}

/**
 * Excel: the title and filters above, the header frozen, numbers as numbers in ₹ format, dates as dates, totals bold. It
 * is written row by row: 20,000 rows held as a whole workbook take more memory than the API's container has.
 */
export async function exportXlsx(request: ExportRequest, company: string): Promise<Uint8Array> {
	const out = new PassThrough();
	const file = buffer(out);
	const book = new ExcelJS.stream.xlsx.WorkbookWriter({
		stream: out,
		useStyles: true,
		useSharedStrings: true,
	});
	book.creator = company;
	const above = [
		...request.filters.map((f) => `${f.label}: ${f.value}`),
		// One of several files says which it is, and what it holds.
		...(request.part ? [request.part.line] : []),
	];
	// The company, the title, those lines and an empty row stand above the header.
	const headerAt = above.length + 4;
	const sheet = book.addWorksheet(request.title.slice(0, 31).replace(/[\\/?*[\]:]/g, ' '), {
		views: [{ state: 'frozen', ySplit: headerAt }],
	});
	sheet.autoFilter = {
		from: { row: headerAt, column: 1 },
		to: { row: headerAt, column: request.columns.length },
	};
	// Wide enough for the heading and the longest value as it shows (browser check, 2 Dec: "RC/26-27/000001" was cut).
	const measured = request.columns.map((column) => ({ column, longest: column.label.length }));
	for await (const row of unhurried(tableRows(request)))
		for (const one of measured)
			one.longest = Math.max(one.longest, shownCell(row[one.column.key] ?? null, one.column).length);
	// A column's width and format are written before its first row.
	measured.forEach(({ column, longest }, i) => {
		const col = sheet.getColumn(i + 1);
		col.width = Math.min(40, Math.max(10, longest + 4));
		if (column.kind === 'money') col.numFmt = '"₹"#,##,##0.00';
		if (column.kind === 'date') col.numFmt = 'dd mmm yyyy';
	});
	const write = (cells: (Cell | Date)[], font?: Partial<ExcelJS.Font>) => {
		const row = sheet.addRow(cells);
		if (font) row.font = font;
		row.commit();
	};
	write([company], { bold: true });
	write([request.title], { bold: true, size: 13 });
	for (const line of above) write([line]);
	write([]);
	write(
		request.columns.map((c) => c.label),
		{ bold: true },
	);
	const cells = (r: Record<string, Cell>) =>
		request.columns.map((column) => {
			const cell = r[column.key] ?? null;
			return column.kind === 'date' && typeof cell === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(cell)
				? new Date(`${cell}T00:00:00Z`)
				: cell;
		});
	if (request.opening) write(cells(request.opening));
	for await (const row of unhurried(request.rows)) write(cells(row));
	if (request.totals) write(cells(request.totals), { bold: true });
	sheet.commit();
	await book.commit();
	return new Uint8Array(await file);
}

/** When it was printed, as people in the shop read the time: "25 Nov 2026, 18:54 IST". */
export function printedAt(at: Date): string {
	const stamp = at.toLocaleString('en-IN', {
		timeZone: 'Asia/Kolkata',
		day: 'numeric',
		month: 'short',
		year: 'numeric',
		hour: '2-digit',
		minute: '2-digit',
		hourCycle: 'h23',
	});
	return `${stamp} IST`;
}

/**
 * PDF: A4, landscape past six columns; the company, the report, its filters and (one of several files) what this part holds
 * on top, who printed it and when (in India's time) below the table, page x of y at the foot.
 */
export function exportHtml(
	request: ExportRequest,
	company: string,
	printedBy: string,
	at: Date,
	fontFaces = '',
): string {
	const numeric = (c: ExportColumn) => c.kind === 'money' || c.kind === 'number';
	const cells = (r: Record<string, Cell>) =>
		request.columns
			.map((c) => `<td class="${numeric(c) ? 'n' : ''}">${e(shownCell(r[c.key] ?? null, c))}</td>`)
			.join('');
	const filters = request.filters.map((f) => `<span>${e(f.label)}: <b>${e(f.value)}</b></span>`).join(' · ');
	const table = cutBetweenRows(
		`<table><thead><tr>${request.columns.map((c) => `<th class="${numeric(c) ? 'n' : ''}">${e(c.label)}</th>`).join('')}</tr></thead>\n<tbody>`,
		[
			...[...(request.opening ? [request.opening] : []), ...request.rows].map((r) => `<tr>${cells(r)}</tr>`),
			...(request.totals ? [`<tr class="t">${cells(request.totals)}</tr>`] : []),
		],
		'</tbody></table>',
	);
	return `<!doctype html><html><head><meta charset="utf-8"><title>${e(request.title)}</title><style>${fontFaces}
body{font-family:${DOCUMENT_FONT};font-size:9pt;color:#1b1f22;margin:0}h1{font-size:13pt;margin:0 0 2px}.co{font-weight:700}
.f{color:#5b6b72;margin:0 0 8px}table{width:100%;border-collapse:collapse}th,td{border-bottom:1px solid #d6e0de;padding:3px 5px;text-align:left;vertical-align:top}
th{font-size:8pt;color:#3d4a4f;background:#eef3f2}.n{text-align:right;white-space:nowrap}tr.t td{font-weight:700;border-top:2px solid #1b1f22}
.by{color:#5b6b72;font-size:8pt;margin-top:6px}thead{display:table-header-group}</style></head><body>
<div class="co">${e(company)}</div><h1>${e(request.title)}</h1><p class="f">${filters}</p>${request.part ? `<p class="f"><b>${e(request.part.line)}</b></p>` : ''}
${table}
<p class="by">Printed by ${e(printedBy)} at ${e(printedAt(at))}</p></body></html>`;
}

/**
 * How many of an export's rows, from its first, one PDF takes: the browser that draws it needs memory by the cell and by the
 * length of its text. It is the rule the screen cuts a long list by, so a part it sends always goes through.
 */
export function pdfRowsMax(request: Pick<ExportRequest, 'columns' | 'rows'>): number {
	const room = exportRoom('pdf', request.columns.length);
	return exportParts(request.rows, room)[0]?.to ?? room.rows;
}

const TYPES = {
	csv: 'text/csv; charset=utf-8',
	xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
	pdf: 'application/pdf',
} as const;

@Injectable()
export class ExportsService {
	constructor(
		@Inject(DocumentFormatsService) private readonly formats: Pick<DocumentFormatsService, 'seller' | 'renderPage'>,
		@Inject(AUDIT_LOG_REPOSITORY) private readonly audit: Pick<AuditLogRepository, 'append'>,
		@Inject(ADMIN_USER_REPOSITORY) private readonly admins: Pick<AdminUserRepository, 'findById'>,
	) {}

	/** The name the PDF prints: display name, else e-mail, else username, as the edit log names people. */
	private async printedBy(principal: AuthenticatedPrincipal | undefined): Promise<string> {
		if (!principal) return 'someone';
		const user = await this.admins.findById(principal.userId);
		return user?.displayName || user?.email || user?.username || principal.userId;
	}

	/** EX1: the screen's rows as a file; an accounts export goes to the edit log. */
	async file(
		request: ExportRequest,
		principal: AuthenticatedPrincipal | undefined,
		now = new Date(),
		/** Aborted once the person has gone. */
		gone?: AbortSignal,
	): Promise<{ fileName: string; contentType: string; data: Uint8Array }> {
		if (request.format === 'pdf') {
			const rows = pdfRowsMax(request);
			if (request.rows.length > rows)
				throw new PayloadTooLargeException(
					codedRefusal('export_pdf_too_large', 'Too many entries for one PDF', 'rows', { rows }),
				);
		}
		const company = (await this.formats.seller({ name: 'Saha Textile', lines: [] })).name;
		let data: Uint8Array;
		if (request.format === 'csv') data = new TextEncoder().encode(exportCsv(request));
		else if (request.format === 'xlsx') data = await exportXlsx(request, company);
		else {
			const printedBy = await this.printedBy(principal);
			data = await this.formats.renderPage({
				html: (fontFaces) => exportHtml(request, company, printedBy, now, fontFaces),
				kind: 'export',
				title: request.title,
				author: company,
				landscape: request.columns.length > 6,
				marginMm: { top: 12, right: 10, bottom: 14, left: 10 },
				footerHtml: `<div style="font:8px sans-serif;width:100%;text-align:right;padding-right:10mm">Page <span class="pageNumber"></span> of <span class="totalPages"></span></div>`,
				...(gone ? { gone } : {}),
			});
		}
		if (request.area === 'accounts')
			await this.audit.append({
				id: `aud_${randomUUID()}`,
				actorUserId: principal?.userId ?? null,
				targetUserId: null,
				audience: 'admin',
				action: 'accounts.export',
				entityType: 'export',
				entityId: request.fileName,
				severity: 'info',
				retentionTier: 'financial_security',
				diffs: [],
				metadata: {
					title: request.title,
					format: request.format,
					rows: request.rows.length,
					filters: request.filters.map((f) => `${f.label}: ${f.value}`).join(' · '),
					// One of several files: which one, and the days or rows in it.
					...(request.part ? { part: request.part.line } : {}),
				},
				requestId: null,
				ipHash: null,
				createdAt: now.toISOString(),
			} as never);
		return { fileName: `${request.fileName}.${request.format}`, contentType: TYPES[request.format], data };
	}
}

@ApiTags(API_TAGS.staff)
@Audience('admin')
@NotPlaceBound('turns the rows the screen already shows into a file; it reads nothing itself')
@Controller('admin/exports')
export class ExportsController {
	constructor(private readonly exports: ExportsService) {}

	/**
	 * Any signed-in admin: the rows come from a screen they already see. The whole list is in the request, so this route
	 * alone takes a larger one than the API's ordinary limit (`bodyLimitFromRouteConfig` reads this off the route).
	 */
	@Post()
	@RouteConfig({ bodyLimit: EXPORT_BODY_MAX_BYTES })
	@ApiOperation({ operationId: 'exportFile', summary: 'A list or report as CSV, Excel or PDF (brief 25 EX1)' })
	async file(
		@Body(new ZodValidationPipe(ExportRequest)) body: ExportRequest,
		@Res() reply: FastifyReply,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		const file = await this.exports.file(body, principal, new Date(), whenGone(reply.raw));
		void reply
			.header('Content-Type', file.contentType)
			.header('Content-Disposition', `attachment; filename="${file.fileName}"`)
			.header('Cache-Control', 'no-store')
			.send(Buffer.from(file.data));
	}
}

/** Exports (brief 25 EX). */
@Module({
	imports: [DocumentsModule],
	controllers: [ExportsController],
	providers: [ExportsService],
})
export class ExportsModule {}
