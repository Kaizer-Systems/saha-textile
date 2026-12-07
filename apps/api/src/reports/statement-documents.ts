import type {
	CapitalAccountColumn,
	FinancialStatement,
	PlByLocation,
	StatementCompany,
	StatementNoteRow,
	StatementPerson,
	StatementWords,
} from '@saha-textile/contracts';
import ExcelJS from 'exceljs';

import { escapeHtml as e } from '../purchasing/purchase-order-document';

/**
 * Statements brief v2 (owner, 7 Dec 2026): a financial statement as a document. The PDF: A4, a centred header (the
 * trade name; the proprietor and PAN, a company's CIN or an LLP's LLPIN; the address; every GSTIN with its State),
 * the title with the period, the table, signature blocks for the CA and the business, the notes on the pages after,
 * and a footer with the statement and "Page x of y". The Excel file: the same header merged over the data's columns
 * in rows 1 to 7, the column headings and filters on row 9, frozen below it, real numbers from row 10, a notes sheet
 * with the note's number on every row, printed on A4 one page wide with row 9 repeated. Both in English.
 */

/** One figure column: its heading on one line (Excel) and on two (the PDF). */
export interface DocumentColumn {
	title: string;
	heading: [string, string];
}

export interface DocumentRow {
	label: string;
	note: number | null;
	values: (number | null)[];
	kind: 'heading' | 'line' | 'total' | 'grand';
	depth: number;
	/** A line in bold without a rule (P&L by location's top lines). */
	bold?: boolean;
}

export interface DocumentNote {
	number: number;
	title: string;
	rows: { label: string; paise: number }[];
	/** "Total", or a capital account's closing day ("As on 31 Mar 2026"). */
	totalLabel: string;
	paise: number;
}

/** A firm's or an LLP's capital and current accounts, a column per partner's account (revision 6, C3). */
export interface PartnersTable {
	columns: string[];
	rows: { label: string; values: number[]; bold: boolean }[];
}

/** A statement as the PDF and the workbook draw it. */
export interface StatementDocument {
	company: StatementCompany;
	sheet: string;
	title: string;
	unit: string;
	/** The unit line in Excel, shorter than the PDF's. */
	sheetUnit: string;
	columns: DocumentColumn[];
	/** Whether the table has a Note column. */
	noted: boolean;
	rows: DocumentRow[];
	/** Nothing in a cell reads as a dash (P&L by location), not 0.00. */
	dashForNothing: boolean;
	notesSheet: string;
	notesTitle: string;
	notesUnit: string;
	notesColumn: string;
	notes: DocumentNote[];
	/** With the notes: a firm's partners' accounts, after them. */
	partners: PartnersTable | null;
	footer: string;
	signed: boolean;
	landscape: boolean;
	fileName: string;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const LONG_MONTHS = [
	'January',
	'February',
	'March',
	'April',
	'May',
	'June',
	'July',
	'August',
	'September',
	'October',
	'November',
	'December',
];
const parts = (day: string) => day.split('-').map(Number) as [number, number, number];
/** "31 Mar 2026". */
export const shortDay = (day: string): string => {
	const [y, m, d] = parts(day);
	return `${d} ${MONTHS[m - 1]} ${y}`;
};
/** "31 March 2026". */
export const longDay = (day: string): string => {
	const [y, m, d] = parts(day);
	return `${d} ${LONG_MONTHS[m - 1]} ${y}`;
};
const dayBefore = (day: string): string =>
	new Date(Date.parse(`${day}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
const yearStart = (day: string): string => {
	const [y, m] = parts(day);
	return `${m >= 4 ? y : y - 1}-04-01`;
};
/** "FY 2025-26" when a period is one whole financial year, else null. */
export function financialYear(from: string, to: string): string | null {
	const start = yearStart(to);
	if (from !== start || to !== `${Number(start.slice(0, 4)) + 1}-03-31`) return null;
	return `FY ${start.slice(0, 4)}-${String(Number(start.slice(2, 4)) + 1).padStart(2, '0')}`;
}
/** Whether a period runs a whole year to its last day (1 Apr 2025 to 31 Mar 2026, or 1 Dec to 30 Nov). */
export function wholeYear(from: string, to: string): boolean {
	const [y, m, d] = parts(to);
	const back = new Date(Date.UTC(y - 1, m - 1, d));
	// 29 Feb a year back is 28 Feb.
	if (back.getUTCMonth() !== m - 1) back.setUTCDate(0);
	return dayBefore(from) === back.toISOString().slice(0, 10);
}

/** Indian grouping, two decimals, a loss in brackets; null as a dash; nothing as 0.00, or as a dash when asked. */
export function inr(paise: number | null, dash = false): string {
	if (paise === null || (dash && paise === 0)) return '—';
	const [whole, decimals] = (Math.abs(paise) / 100).toFixed(2).split('.') as [string, string];
	const last3 = whole.slice(-3);
	const rest = whole.slice(0, -3);
	const grouped = `${rest ? `${rest.replace(/\B(?=(\d{2})+(?!\d))/g, ',')},` : ''}${last3}.${decimals}`;
	return paise < 0 ? `(${grouped})` : grouped;
}

const ROLE: Record<StatementPerson['role'], string> = {
	proprietor: 'Proprietor',
	partner: 'Partner',
	designatedPartner: 'Designated partner',
	director: 'Director',
};

/** The header's lines under the trade name: who owns it and the PAN, the address, and every GSTIN with its State. */
export function headerLines(company: StatementCompany): string[] {
	const pan = company.pan ? `PAN ${company.pan}` : null;
	const owners = company.people.map((person) => person.name).join(', ');
	const who: Record<StatementCompany['kind'], string | null> = {
		proprietorship: owners ? `Proprietor: ${owners}` : null,
		partnership: owners ? `Partners: ${owners}` : null,
		llp: company.llpin ? `LLPIN ${company.llpin}` : null,
		private_limited_opc: company.cin ? `CIN ${company.cin}` : null,
		private_limited: company.cin ? `CIN ${company.cin}` : null,
	};
	const gstins = company.gstins.map((g) => `${g.gstin} (${g.state})`).join(' · ');
	return [[who[company.kind], pan].filter(Boolean).join(' · '), company.address, gstins ? `GSTIN ${gstins}` : ''];
}

const lowerFirst = (text: string) => `${text.charAt(0).toLowerCase()}${text.slice(1)}`;
const RESULT: Record<string, string> = {
	profitYear: 'Profit for the year',
	lossYear: 'Loss for the year',
	profitPeriod: 'Profit for the period',
	lossPeriod: 'Loss for the period',
};

/** A statement line's words: the layout's, a section's total, or the result by its sign. */
export function lineWords(label: string, words: StatementWords | null): string {
	if (words === null) return label;
	if (words === 'total') return 'Total';
	if (words === 'totalOf') return `Total ${lowerFirst(label)}`;
	const capital = words.endsWith('Capital');
	return `${RESULT[words.replace(/Capital$/, '')] as string}${capital ? ', taken to the capital account' : ''}`;
}

/** A note row's words. */
export function noteWords(row: StatementNoteRow, openingOn: string | null): string {
	const words: Record<NonNullable<StatementNoteRow['words']>, string> = {
		overdraft: `Bank overdraft: ${row.label} (overdrawn)`,
		yearProfit: 'Profit for the year',
		yearLoss: 'Loss for the year',
		capitalOpening: `As on ${shortDay(openingOn ?? '')}`,
		capitalBroughtIn: 'Add: capital brought in',
		capitalProfit: 'Add: profit for the year',
		capitalLoss: 'Less: loss for the year',
		capitalDrawings: 'Less: drawings',
		capitalOther: 'Other entries',
	};
	return row.words ? words[row.words] : row.label;
}

/** A company's or an LLP's statement of profit and loss; a proprietor's or a firm's profit and loss account. */
const profitName = (company: StatementCompany) =>
	company.kind === 'proprietorship' || company.kind === 'partnership'
		? 'Profit and loss account'
		: 'Statement of profit and loss';
const fileDay = (from: string, to: string) => (from === to ? to : `${from}-to-${to}`);

/** A firm's or an LLP's partners' accounts as the screen shows them, in English. */
export function partnersTable(s: FinancialStatement): PartnersTable | null {
	const ca = s.capitalAccount;
	if (!ca || ca.style !== 'columns') return null;
	const row = (label: string, pick: (c: CapitalAccountColumn) => number, bold = false) => ({
		label,
		values: ca.columns.map(pick),
		bold,
	});
	return {
		columns: ca.columns.map((c) => c.name),
		rows: [
			row(`Balance as on ${shortDay(ca.openingOn)}`, (c) => c.openingPaise),
			row('Add: capital brought in', (c) => c.broughtInPaise),
			row('Add: the year’s share, less TDS', (c) => c.profitPaise),
			row('Less: drawings', (c) => 0 - c.drawingsPaise),
			...(ca.columns.some((c) => c.otherPaise) ? [row('Other entries', (c) => c.otherPaise)] : []),
			row(`Balance as on ${shortDay(s.to)}`, (c) => c.closingPaise, true),
		],
	};
}

/** A balance sheet or a profit and loss account as the documents draw it, with or without its notes. */
export function statementDocument(s: FinancialStatement, withNotes: boolean): StatementDocument {
	const sheet = s.kind === 'balanceSheet';
	const fy = financialYear(s.from, s.to);
	const year = wholeYear(s.from, s.to);
	const name = sheet ? 'Balance sheet' : profitName(s.company);
	const span = year
		? `for the year ended ${longDay(s.to)}`
		: `for the period from ${longDay(s.from)} to ${longDay(s.to)}`;
	const column = (from: string, to: string): DocumentColumn => {
		if (sheet) return { title: `As at ${shortDay(to)}`, heading: ['As at', shortDay(to)] };
		if (wholeYear(from, to)) return { title: `Year ended ${shortDay(to)}`, heading: ['Year ended', shortDay(to)] };
		return { title: `${shortDay(from)} – ${shortDay(to)}`, heading: [`${shortDay(from)} –`, shortDay(to)] };
	};
	const columns = [column(s.from, s.to), ...(s.compare ? [column(s.compare.from, s.compare.to)] : [])];
	const blank = s.compare?.blank && s.booksStartOn;
	const where = s.location ? ` · ${s.location.name} only` : '';
	const [unit, sheetUnit] = !blank
		? ['All amounts in ₹', 'All amounts in ₹']
		: sheet
			? [
					`All amounts in ₹ · the books start on ${shortDay(s.booksStartOn as string)}, so there are no figures as at ${shortDay((s.compare as { to: string }).to)}`,
					`All amounts in ₹ · the books start on ${shortDay(s.booksStartOn as string)}`,
				]
			: [
					'All amounts in ₹ · the first year of these books, so there are no figures for the year before',
					'All amounts in ₹ · the first year of these books',
				];
	const notes = withNotes ? s.notes : [];
	return {
		company: s.company,
		sheet: sheet ? 'Balance sheet' : 'Profit and loss',
		title: sheet ? `BALANCE SHEET AS AT ${longDay(s.to).toUpperCase()}` : `${name} ${span}`.toUpperCase(),
		unit: `${unit}${where}`,
		sheetUnit: `${sheetUnit}${where}`,
		columns,
		noted: withNotes,
		rows: s.lines.map((line) => ({
			label: lineWords(line.label, line.words),
			note: withNotes ? line.note : null,
			values: [line.thisPaise, ...(s.compare ? [line.lastPaise] : [])],
			kind: line.kind,
			depth: line.depth,
		})),
		dashForNothing: false,
		notesSheet: sheet ? 'BS notes' : 'P&L notes',
		notesTitle: `NOTES TO THE ${sheet ? 'BALANCE SHEET' : name.toUpperCase()}`,
		notesUnit: sheet
			? `All amounts in ₹, as at ${longDay(s.to)}`
			: `All amounts in ₹, ${span.replace(/^for the /, '')}`,
		notesColumn: (columns[0] as DocumentColumn).title,
		notes: notes.map((note) => ({
			number: note.number,
			title: note.title,
			rows: note.rows.map((row) => ({ label: noteWords(row, note.openingOn), paise: row.paise })),
			totalLabel: note.kind === 'capital' ? `As on ${shortDay(s.to)}` : 'Total',
			paise: note.paise,
		})),
		partners: withNotes ? partnersTable(s) : null,
		footer: `${s.company.tradeName} · ${
			sheet
				? `Balance sheet as at ${shortDay(s.to)}`
				: `${name}, ${fy ?? `${shortDay(s.from)} – ${shortDay(s.to)}`}`
		}${where}`,
		signed: true,
		landscape: false,
		fileName: `${sheet ? 'balance-sheet' : 'profit-and-loss'}-${fileDay(s.from, s.to)}`,
	};
}

/**
 * Profit and loss by location as the documents draw it: a column per location (its short code over its name) and
 * the total; the top lines only, or every line when the notes are asked for (Show notes). A dash for nothing.
 */
export function byLocationDocument(r: PlByLocation, company: StatementCompany, withLines: boolean): StatementDocument {
	const fy = financialYear(r.from, r.to);
	const span = wholeYear(r.from, r.to)
		? `for the year ended ${longDay(r.to)}`
		: `for the period from ${longDay(r.from)} to ${longDay(r.to)}`;
	const tops = r.rows.filter((row) => row.depth === 0);
	const last = tops.at(-1);
	return {
		company,
		sheet: 'Profit and loss by location',
		title: `PROFIT AND LOSS BY LOCATION ${span}`.toUpperCase(),
		unit: 'All amounts in ₹ · how each location did; Total is the company’s profit and loss',
		sheetUnit: 'All amounts in ₹ · how each location did; Total is the company’s profit and loss',
		columns: [
			...r.locations.map((l) => ({
				title: `${l.shortCode || l.name} · ${l.name}`,
				heading: [l.shortCode || l.name, l.name] as [string, string],
			})),
			{ title: 'Total', heading: ['Total', ''] },
		],
		noted: false,
		rows: r.rows
			.filter((row) => withLines || row.depth === 0)
			.map((row) => ({
				label: row.label,
				note: null,
				values: [...r.locations.map((l) => row.byLocation[l.id] ?? 0), row.totalPaise],
				kind: row === last && tops.length > 1 ? ('grand' as const) : ('line' as const),
				depth: row.depth,
				bold: row.depth === 0,
			})),
		dashForNothing: true,
		notesSheet: '',
		notesTitle: '',
		notesUnit: '',
		notesColumn: '',
		notes: [],
		partners: null,
		footer: `${company.tradeName} · Profit and loss by location, ${fy ?? `${shortDay(r.from)} – ${shortDay(r.to)}`}`,
		signed: false,
		landscape: r.locations.length > 4,
		fileName: `pl-by-location-${fileDay(r.from, r.to)}`,
	};
}

const CSS = `@page { size: A4 PAGE; margin: 16mm 16mm 18mm; }
body { font: 10.5pt/1.45 'Public Sans', 'Helvetica Neue', Arial, sans-serif; color: #111; margin: 0 }
.head { text-align: center; margin-bottom: 10pt } .head h1 { font-size: 17pt; letter-spacing: .06em; margin: 0 0 2pt }
.head p { margin: 0; font-size: 9.5pt; color: #333 } h2 { text-align: center; font-size: 11.5pt; letter-spacing: .04em; margin: 12pt 0 2pt }
.unit { text-align: center; font-size: 8.5pt; color: #555; margin-bottom: 8pt }
table { width: 100%; border-collapse: collapse; font-variant-numeric: tabular-nums } thead { display: table-header-group }
th { font-size: 9pt; text-align: right; border-top: 1.2pt solid #111; border-bottom: .8pt solid #111; padding: 5pt 4pt; vertical-align: bottom }
th:first-child, td:first-child { text-align: left } th.n, td.n { text-align: center; width: 34pt }
td { padding: 3.5pt 4pt; text-align: right; vertical-align: top; white-space: nowrap } td:first-child { white-space: normal }
tr.g td { font-weight: 700; padding-top: 8pt } tr.b td { font-weight: 700 } tr.d1 td:first-child { padding-left: 16pt } tr.d2 td:first-child { padding-left: 28pt }
tr.t td { border-top: .8pt solid #111; font-weight: 700 } tr.gr td { border-top: .8pt solid #111; border-bottom: 2.4pt double #111; font-weight: 700 }
.sig { display: flex; justify-content: space-between; margin-top: 34pt; font-size: 9.5pt; break-inside: avoid }
.sig > div { width: 46% } .sig .top { min-height: 44pt } .sig .line { margin-top: 30pt; border-top: .6pt solid #555; padding-top: 3pt }
.pb { break-before: page } .muted { color: #555 } .place { font-size: 9pt }
.notes h3 { font-size: 10pt; margin: 12pt 0 3pt; break-after: avoid } .notes td:first-child { padding-left: 4pt } .notes table { break-inside: auto }`;

/** The centred header, the title and the unit line. */
function header(doc: StatementDocument, title: string, unit: string): string {
	const lines = headerLines(doc.company)
		.filter(Boolean)
		.map((line) => `<p>${e(line)}</p>`)
		.join('');
	return `<div class="head"><h1>${e(doc.company.tradeName.toUpperCase())}</h1>${lines}</div><h2>${e(title)}</h2><div class="unit">${e(unit)}</div>`;
}

/** The CA's block (filled in by the CA) and the business's: "For <trade name>" over each person who signs. */
function signatures(company: StatementCompany): string {
	const people = company.people.length
		? company.people.map((person) => `<div class="line">${e(person.name)}, ${ROLE[person.role]}</div>`).join('')
		: '<div class="line">Authorised signatory</div>';
	return `<div class="sig"><div><div class="top">As per our report of even date<br><b>For ______________ &amp; Co.</b><br>Chartered Accountants · FRN ________</div><div class="line">Partner · M. No. ________ · UDIN ______________</div></div>
<div style="text-align:right"><div class="top"><b>For ${e(company.tradeName)}</b></div>${people}</div></div>
<p class="muted place">Place: ${e(company.place || '____________')} · Date: ____________</p>`;
}

/** The statement as one HTML document for the renderer (the documents' fonts come in `fontFaces`). */
export function statementHtml(doc: StatementDocument, fontFaces: string): string {
	const figureCells = (values: (number | null)[]) =>
		values.map((value) => `<td>${e(inr(value, doc.dashForNothing))}</td>`).join('');
	const span = doc.columns.length + (doc.noted ? 2 : 1);
	const rows = doc.rows
		.map((row) => {
			if (row.kind === 'heading') return `<tr class="g"><td colspan="${span}">${e(row.label)}</td></tr>`;
			const kind = { line: `d${Math.min(row.depth, 2)}${row.bold ? ' b' : ''}`, total: 't', grand: 'gr' }[
				row.kind
			];
			const note = doc.noted ? `<td class="n">${row.note ?? ''}</td>` : '';
			return `<tr class="${kind}"><td>${e(row.label)}</td>${note}${figureCells(row.values)}</tr>`;
		})
		.join('');
	const heads = doc.columns
		.map((c) => `<th>${e(c.heading[0])}${c.heading[1] ? `<br>${e(c.heading[1])}` : ''}</th>`)
		.join('');
	const notes = doc.notes
		.map(
			(note) =>
				`<h3>Note ${note.number} · ${e(note.title)}</h3><table><tbody>${note.rows
					.map((row) => `<tr><td>${e(row.label)}</td><td>${e(inr(row.paise))}</td></tr>`)
					.join(
						'',
					)}<tr class="t"><td>${e(note.totalLabel)}</td><td>${e(inr(note.paise))}</td></tr></tbody></table>`,
		)
		.join('');
	const partners = doc.partners
		? `<h3>Partners’ capital and current accounts</h3><table><thead><tr><th>Particulars</th>${doc.partners.columns
				.map((name) => `<th>${e(name)}</th>`)
				.join('')}</tr></thead><tbody>${doc.partners.rows
				.map(
					(row) =>
						`<tr class="${row.bold ? 't' : ''}"><td>${e(row.label)}</td>${row.values.map((v) => `<td>${e(inr(v))}</td>`).join('')}</tr>`,
				)
				.join('')}</tbody></table>`
		: '';
	const css = CSS.replace('PAGE', doc.landscape ? 'landscape' : 'portrait');
	return `<!doctype html><html><head><meta charset="utf-8"><title>${e(doc.title)}</title><style>${fontFaces}
${css}</style></head><body>${header(doc, doc.title, doc.unit)}
<table><thead><tr><th>Particulars</th>${doc.noted ? '<th class="n">Note</th>' : ''}${heads}</tr></thead><tbody>${rows}</tbody></table>${
		doc.signed ? signatures(doc.company) : ''
	}${
		doc.notes.length || partners
			? `<div class="pb"></div>${header(doc, doc.notesTitle, doc.notesUnit)}<div class="notes">${notes}${partners}</div>`
			: ''
	}</body></html>`;
}

/** The PDF's footer band on every page: the statement, and "Page x of y". */
export function statementFooter(doc: StatementDocument): string {
	return `<div style="font:8px Arial,sans-serif;color:#666;width:100%;padding:0 16mm;display:flex;justify-content:space-between"><span>${e(doc.footer)}</span><span>Page <span class="pageNumber"></span> of <span class="totalPages"></span></span></div>`;
}

/** Excel's own number format: Indian grouping on a computer set to India, a loss in brackets, nothing as a dash. */
const NUMBER = '#,##0.00;(#,##0.00);"–"';

interface SheetColumn {
	title: string;
	width: number;
	numeric: boolean;
	centred?: boolean;
}

/** One sheet: the header block (rows 1–7) merged over the columns, headings and filters on row 9, data from row 10. */
function addSheet(
	book: ExcelJS.Workbook,
	doc: StatementDocument,
	name: string,
	title: string,
	unit: string,
	columns: SheetColumn[],
	data: { values: (string | number | null)[]; indent: number; bold: boolean; total: boolean; grand: boolean }[],
): void {
	const sheet = book.addWorksheet(name, {
		views: [{ state: 'frozen', ySplit: 9, showGridLines: false }],
		pageSetup: {
			paperSize: 9,
			orientation: doc.landscape ? 'landscape' : 'portrait',
			fitToPage: true,
			fitToWidth: 1,
			fitToHeight: 0,
			printTitlesRow: '9:9',
		},
	});
	sheet.columns = columns.map((column) => ({ width: column.width }));
	const last = sheet.getColumn(columns.length).letter;
	const block = [doc.company.tradeName.toUpperCase(), ...headerLines(doc.company), null, title, unit];
	block.forEach((text, at) => {
		const row = at + 1;
		if (text === null) return;
		sheet.mergeCells(`A${row}:${last}${row}`);
		const cell = sheet.getCell(`A${row}`);
		cell.value = text;
		cell.alignment = { horizontal: 'center', vertical: 'middle' };
		cell.font = {
			bold: row === 1 || row === 6,
			size: row === 1 ? 16 : row === 6 ? 12 : 10,
			italic: row === 7,
			color: { argb: row === 7 ? 'FF555555' : 'FF111111' },
		};
	});
	const head = sheet.getRow(9);
	columns.forEach((column, at) => {
		const cell = head.getCell(at + 1);
		cell.value = column.title;
		cell.font = { bold: true };
		cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFE7F0EC' } };
		cell.border = { top: { style: 'thin' }, bottom: { style: 'thin' } };
		cell.alignment = {
			horizontal: column.numeric ? 'right' : column.centred ? 'center' : 'left',
			vertical: 'middle',
			wrapText: true,
		};
	});
	head.height = 32;
	data.forEach((line, at) => {
		const row = sheet.getRow(10 + at);
		line.values.forEach((value, index) => {
			const cell = row.getCell(index + 1);
			const column = columns[index] as SheetColumn;
			cell.value = value;
			if (column.numeric) cell.numFmt = NUMBER;
			if (index === 0 && line.indent) cell.alignment = { indent: line.indent };
			if (column.centred) cell.alignment = { horizontal: 'center' };
			if (line.bold || line.total || line.grand) cell.font = { bold: true };
			if (line.total) cell.border = { top: { style: 'thin' } };
			if (line.grand) cell.border = { top: { style: 'thin' }, bottom: { style: 'double' } };
		});
	});
	sheet.autoFilter = { from: 'A9', to: `${last}${9 + data.length}` };
}

/** The workbook: each statement's sheet, then its notes sheet when it has notes. */
export async function statementWorkbook(doc: StatementDocument): Promise<Uint8Array> {
	const book = new ExcelJS.Workbook();
	book.creator = doc.company.tradeName;
	const figures = doc.columns.map((c) => ({ title: c.title, width: 22, numeric: true }));
	const columns: SheetColumn[] = [
		{ title: 'Particulars', width: 50, numeric: false },
		...(doc.noted ? [{ title: 'Note', width: 8, numeric: false, centred: true }] : []),
		...figures,
	];
	addSheet(
		book,
		doc,
		doc.sheet,
		doc.title,
		doc.sheetUnit,
		columns,
		doc.rows.map((row) => ({
			values: [
				row.label,
				...(doc.noted ? [row.note] : []),
				...row.values.map((v) => (row.kind === 'heading' || v === null ? null : v / 100)),
			],
			indent: row.kind === 'line' ? Math.min(row.depth, 2) : 0,
			bold: row.kind === 'heading' || Boolean(row.bold),
			total: row.kind === 'total',
			grand: row.kind === 'grand',
		})),
	);
	if (doc.notes.length)
		addSheet(
			book,
			doc,
			doc.notesSheet,
			doc.notesTitle,
			'All amounts in ₹ · filter by Note to see one note',
			[
				{ title: 'Note', width: 8, numeric: false },
				{ title: 'Note title', width: 34, numeric: false },
				{ title: 'Ledger', width: 44, numeric: false },
				{ title: doc.notesColumn, width: 22, numeric: true },
			],
			doc.notes.flatMap((note) => [
				...note.rows.map((row) => ({
					values: [note.number, note.title, row.label, row.paise / 100],
					indent: 0,
					bold: false,
					total: false,
					grand: false,
				})),
				...(note.totalLabel === 'Total'
					? []
					: [
							{
								values: [note.number, note.title, note.totalLabel, note.paise / 100],
								indent: 0,
								bold: true,
								total: true,
								grand: false,
							},
						]),
			]),
		);
	if (doc.partners)
		addSheet(
			book,
			doc,
			'Partners accounts',
			'PARTNERS’ CAPITAL AND CURRENT ACCOUNTS',
			doc.notesUnit,
			[
				{ title: 'Particulars', width: 40, numeric: false },
				...doc.partners.columns.map((name) => ({ title: name, width: 22, numeric: true })),
			],
			doc.partners.rows.map((row) => ({
				values: [row.label, ...row.values.map((v) => v / 100)],
				indent: 0,
				bold: row.bold,
				total: row.bold,
				grand: false,
			})),
		);
	return new Uint8Array(await book.xlsx.writeBuffer());
}
