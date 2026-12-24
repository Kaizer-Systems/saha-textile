import type {
	CapitalAccountColumn,
	DocumentBlock,
	DocumentKind,
	DocumentSheet,
	FinancialStatement,
	FinancialYearSpan,
	PlByLocation,
	SheetColumn,
	SheetHeaderRow,
	StatementCompany,
	StatementNoteRow,
	StatementNoteText,
	StatementPerson,
	StatementWords,
} from '@saha-textile/contracts';
import { ourBlocks, starterSheet } from '@saha-textile/core-domain';
import ExcelJS from 'exceljs';

import { escapeHtml as e } from '../purchasing/purchase-order-document';

/**
 * Statements brief v2 (owner, 7 Dec 2026): a financial statement as a document. The PDF: A4, a centred header (the
 * trade name; the proprietor and PAN, a company's CIN or an LLP's LLPIN; the address; every GSTIN with its State),
 * the title with the period, the table, signature blocks for the CA and the business, the notes on the pages after,
 * and a footer with the statement and "Page x of y". The Excel file: the same header merged over the data's columns
 * in rows 1 to 7, the column headings and filters on row 9, frozen below it, real numbers from row 10, a notes sheet
 * with the note's number on every row, printed on A4 one page wide with row 9 repeated. Both in English.
 *
 * Locations brief §9 (9.1, approved 7 Dec 2026): the look is no longer code. Each statement prints with its active
 * format from Settings › Document formats, a PDF format's blocks or an Excel format's; the starter formats are the
 * look above, saved as data. The figures, notes, checks and the overdraft rule stay the books' (part 5).
 */

/** One figure column: its heading on one line (Excel) and on two (the PDF), and what it holds (§9's columns). */
export interface DocumentColumn {
	title: string;
	heading: [string, string];
	holds: 'thisPeriod' | 'yearBefore' | 'location' | 'total';
}

export interface DocumentRow {
	label: string;
	note: number | null;
	values: (number | null)[];
	kind: 'heading' | 'line' | 'total' | 'grand';
	depth: number;
	/** A line in bold without a rule (P&L by location's top lines). */
	bold?: boolean;
	/** P&L by location: a line under a section, shown with Show notes (and in Excel as its format says). */
	detail?: boolean;
}

export interface DocumentNote {
	number: number;
	title: string;
	/** A row with no figure is a sentence (what a year's close settled by a person's word). */
	rows: { label: string; paise: number | null }[];
	/** "Total", or a capital account's closing day ("As on 31 Mar 2026"); null for a note in words, which has none. */
	totalLabel: string | null;
	paise: number;
}

/** A firm's or an LLP's capital and current accounts, a column per partner's account (revision 6, C3). */
export interface PartnersTable {
	columns: string[];
	rows: { label: string; values: number[]; bold: boolean }[];
}

/** The statements' document kinds (§9). */
export type StatementDocKind = Extract<DocumentKind, 'profitAndLoss' | 'balanceSheet' | 'plByLocation'>;

/** A statement as the PDF and the workbook draw it. */
export interface StatementDocument {
	kind: StatementDocKind;
	company: StatementCompany;
	sheet: string;
	title: string;
	unit: string;
	/** The unit line in Excel, shorter than the PDF's. */
	sheetUnit: string;
	columns: DocumentColumn[];
	/** Whether Show notes is on: the notes (P&L by location: every line) go with it. */
	noted: boolean;
	rows: DocumentRow[];
	/** Nothing in a cell reads as a dash (P&L by location), not 0.00. */
	dashForNothing: boolean;
	notesSheet: string;
	notesTitle: string;
	notesUnit: string;
	notesColumn: string;
	notes: DocumentNote[];
	/** A firm's partners' accounts, after the notes. */
	partners: PartnersTable | null;
	footer: string;
	landscape: boolean;
	fileName: string;
	/**
	 * A-25: the statement has a problem (a ledger on no line, the two sides apart, a source the books lack), so the PDF
	 * and the workbook say so above the figures, naming the ledgers: it is never printed as if final. Null when clean.
	 */
	draft: string | null;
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
/** "Mar 2026", for a month written `2026-03`. */
const monthYear = (month: string): string => shortDay(`${month}-01`).slice(2);
/** "31 March 2026". */
export const longDay = (day: string): string => {
	const [y, m, d] = parts(day);
	return `${d} ${LONG_MONTHS[m - 1]} ${y}`;
};
const dayBefore = (day: string): string =>
	new Date(Date.parse(`${day}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
/**
 * "FY 2025-26" when a period is exactly the company's financial year (owner lock, 12 Dec 2026: the year as Settings ›
 * Company sets it, never 1 April written here; "FY 2026" for a calendar year), else null.
 */
export function financialYear(from: string, to: string, year: FinancialYearSpan): string | null {
	return from === year.from && to === year.to ? `FY ${year.label}` : null;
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
	return [ownerLine(company), company.here?.address ?? company.address, gstinLine(company, 'all')];
}

/** Who owns it and the PAN ("Proprietor: <name> · PAN …"), a company's CIN or an LLP's LLPIN. */
export function ownerLine(company: StatementCompany): string {
	const pan = company.pan ? `PAN ${company.pan}` : null;
	const owners = company.people.map((person) => person.name).join(', ');
	const who: Record<StatementCompany['kind'], string | null> = {
		proprietorship: owners ? `Proprietor: ${owners}` : null,
		partnership: owners ? `Partners: ${owners}` : null,
		llp: company.llpin ? `LLPIN ${company.llpin}` : null,
		private_limited_opc: company.cin ? `CIN ${company.cin}` : null,
		private_limited: company.cin ? `CIN ${company.cin}` : null,
	};
	return [who[company.kind], pan].filter(Boolean).join(' · ');
}

/**
 * §9: the GSTIN line: every GSTIN with its State, or only the chosen location's (§9b: a location's statement); the
 * whole business's statement prints every GSTIN either way.
 */
export function gstinLine(company: StatementCompany, of: 'all' | 'chosen'): string {
	if (of === 'chosen' && company.here)
		return company.here.gstin ? `GSTIN ${company.here.gstin} (${company.here.state})` : '';
	const gstins = company.gstins.map((g) => `${g.gstin} (${g.state})`).join(' · ');
	return gstins ? `GSTIN ${gstins}` : '';
}

/** §9: the phone and email line. */
export const contactLine = (company: StatementCompany): string =>
	[company.phone, company.email].filter(Boolean).join(' · ');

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

/** The title of a note in words. */
const TEXT_NOTE_TITLES = {
	stockCount: 'Stock count at the year end',
	payrollOutside: 'Payroll paid outside the accounting software',
} as const;

/** A note's line in words: what a year's close settled by a person's word, with the reason they gave. */
export function noteSentence(text: StatementNoteText): string {
	const place = text.place ?? '';
	const count = text.count;
	const away = count ? `${count.days} ${count.days === 1 ? 'day' : 'days'}` : '';
	const counted = count ? `counted on ${shortDay(count.on)} (${count.number})` : '';
	const said: Record<StatementNoteText['words'], string> = {
		stockNotCounted: `Stock at ${place} was not physically counted at the year end.`,
		stockCountedAfter: `Stock at ${place} was ${counted}, ${away} after the year end, and worked back to it.`,
		stockCountedBefore: `Stock at ${place} was ${counted}, ${away} before the year end, and worked forward to it.`,
		payrollOutside: `Payroll for ${text.months.map(monthYear).join(', ')} was paid outside the accounting software.`,
	};
	return `${said[text.words]} Reason: ${text.reason}`;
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
/** The names a kind of statement problem carries (`report_ledger_left_out:<name>`), in the order found. */
const namedIn = (problems: readonly string[], code: string): string[] =>
	problems.filter((p) => p.startsWith(`${code}:`)).map((p) => p.slice(code.length + 1));

/**
 * A-25: the words printed above a statement that has ANY problem, or null for a clean one. A ledger on no line and a
 * ledger in the profit but on no line above it are named; a source the books lack is named by its key; two sides
 * apart with nothing named still say so.
 */
export function draftMark(s: Pick<FinancialStatement, 'kind' | 'problems' | 'checks'>): string | null {
	const apart = s.checks.some((check) => check.kind === 'unbalanced');
	if (!s.problems.length && !apart) return null;
	const leftOut = namedIn(s.problems, 'report_ledger_left_out');
	const notItemised = namedIn(s.problems, 'report_ledger_not_itemised');
	const unknown = namedIn(s.problems, 'report_source_unknown').map((key) => key.replace(':', ' '));
	const named = new Set([
		...leftOut.map((n) => `report_ledger_left_out:${n}`),
		...notItemised.map((n) => `report_ledger_not_itemised:${n}`),
		...s.problems.filter((p) => p.startsWith('report_source_unknown:')),
	]);
	const other = s.problems.filter((p) => !named.has(p));
	const said = [
		leftOut.length ? `on no line: ${leftOut.join(', ')}` : '',
		notItemised.length ? `in the profit but on no line above it: ${notItemised.join(', ')}` : '',
		unknown.length ? `the layout reads what these books do not have: ${unknown.join(', ')}` : '',
		other.length ? other.join(', ') : '',
	].filter(Boolean);
	const head = s.kind === 'balanceSheet' || apart ? 'Draft: does not balance' : 'Draft: not final';
	return said.length ? `${head} (${said.join('; ')})` : head;
}

export function statementDocument(s: FinancialStatement, withNotes: boolean): StatementDocument {
	const sheet = s.kind === 'balanceSheet';
	const fy = financialYear(s.from, s.to, s.financialYear);
	const year = wholeYear(s.from, s.to);
	const name = sheet ? 'Balance sheet' : profitName(s.company);
	const span = year
		? `for the year ended ${longDay(s.to)}`
		: `for the period from ${longDay(s.from)} to ${longDay(s.to)}`;
	const column = (from: string, to: string, holds: 'thisPeriod' | 'yearBefore'): DocumentColumn => {
		if (sheet) return { title: `As at ${shortDay(to)}`, heading: ['As at', shortDay(to)], holds };
		if (wholeYear(from, to))
			return { title: `Year ended ${shortDay(to)}`, heading: ['Year ended', shortDay(to)], holds };
		return { title: `${shortDay(from)} – ${shortDay(to)}`, heading: [`${shortDay(from)} –`, shortDay(to)], holds };
	};
	const columns = [
		column(s.from, s.to, 'thisPeriod'),
		...(s.compare ? [column(s.compare.from, s.compare.to, 'yearBefore')] : []),
	];
	const blank = s.compare?.blank && s.booksStartOn;
	const draft = draftMark(s);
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
	return {
		kind: sheet ? 'balanceSheet' : 'profitAndLoss',
		company: s.company,
		sheet: sheet ? 'Balance sheet' : 'Profit and loss',
		title: sheet ? `BALANCE SHEET AS AT ${longDay(s.to).toUpperCase()}` : `${name} ${span}`.toUpperCase(),
		unit: `${unit}${where}`,
		// The workbook carries the draft mark in its unit line, above the figures.
		sheetUnit: `${draft ? `${draft} · ` : ''}${sheetUnit}${where}`,
		columns,
		noted: withNotes,
		rows: s.lines.map((line) => ({
			label: lineWords(line.label, line.words),
			note: line.note,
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
		notes: s.notes.map((note) =>
			note.kind === 'stockCount' || note.kind === 'payrollOutside'
				? {
						number: note.number,
						title: TEXT_NOTE_TITLES[note.kind],
						rows: (note.texts ?? []).map((text) => ({ label: noteSentence(text), paise: null })),
						totalLabel: null,
						paise: 0,
					}
				: {
						number: note.number,
						title: note.title,
						rows: note.rows.map((row) => ({ label: noteWords(row, note.openingOn), paise: row.paise })),
						totalLabel: note.kind === 'capital' ? `As on ${shortDay(s.to)}` : 'Total',
						paise: note.paise,
					},
		),
		partners: partnersTable(s),
		footer: `${s.company.tradeName} · ${
			sheet
				? `Balance sheet as at ${shortDay(s.to)}`
				: `${name}, ${fy ?? `${shortDay(s.from)} – ${shortDay(s.to)}`}`
		}${where}`,
		landscape: false,
		fileName: `${sheet ? 'balance-sheet' : 'profit-and-loss'}-${fileDay(s.from, s.to)}`,
		draft,
	};
}

/**
 * Profit and loss by location as the documents draw it: a column per location (its short code over its name) and
 * the total; the top lines, and every line under them marked `detail` (Show notes adds them). A dash for nothing.
 */
export function byLocationDocument(r: PlByLocation, company: StatementCompany, withLines: boolean): StatementDocument {
	const fy = financialYear(r.from, r.to, r.financialYear);
	const span = wholeYear(r.from, r.to)
		? `for the year ended ${longDay(r.to)}`
		: `for the period from ${longDay(r.from)} to ${longDay(r.to)}`;
	const tops = r.rows.filter((row) => row.depth === 0);
	const last = tops.at(-1);
	return {
		kind: 'plByLocation',
		company,
		sheet: 'Profit and loss by location',
		title: `PROFIT AND LOSS BY LOCATION ${span}`.toUpperCase(),
		unit: 'All amounts in ₹ · how each location did; Total is the company’s profit and loss',
		sheetUnit: 'All amounts in ₹ · how each location did; Total is the company’s profit and loss',
		columns: [
			...r.locations.map((l) => ({
				title: `${l.shortCode || l.name} · ${l.name}`,
				heading: [l.shortCode || l.name, l.name] as [string, string],
				holds: 'location' as const,
			})),
			{ title: 'Total', heading: ['Total', ''], holds: 'total' },
		],
		noted: withLines,
		rows: r.rows.map((row) => ({
			label: row.label,
			note: null,
			values: [...r.locations.map((l) => row.byLocation[l.id] ?? 0), row.totalPaise],
			kind: row === last && tops.length > 1 ? ('grand' as const) : ('line' as const),
			depth: row.depth,
			bold: row.depth === 0,
			detail: row.depth > 0,
		})),
		dashForNothing: true,
		notesSheet: '',
		notesTitle: '',
		notesUnit: '',
		notesColumn: '',
		notes: [],
		partners: null,
		footer: `${company.tradeName} · Profit and loss by location, ${fy ?? `${shortDay(r.from)} – ${shortDay(r.to)}`}`,
		landscape: r.locations.length > 4,
		fileName: `pl-by-location-${fileDay(r.from, r.to)}`,
		draft: null,
	};
}

/** The format's visible block of a type, or null. */
const shown = (blocks: readonly DocumentBlock[], type: DocumentBlock['type']): DocumentBlock | null =>
	blocks.find((block) => block.type === type && !block.hidden) ?? null;
const ticks = (block: DocumentBlock | null, field: string) => block?.fields.includes(field) === true;

const CSS = `@page { size: A4 PAGE; margin: 16mm 16mm 18mm; }
body { font: 10.5pt/1.45 'Public Sans', 'Helvetica Neue', Arial, sans-serif; color: #111; margin: 0 }
.head { text-align: center; margin-bottom: 10pt } .head h1 { font-size: 17pt; letter-spacing: .06em; margin: 0 0 2pt }
.head.left { text-align: left }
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

/** §9: the company header as its block ticks it: the trade name always, then each ticked line, centred or left. */
function header(doc: StatementDocument, block: DocumentBlock | null): string {
	const lines = [
		ticks(block, 'owner') ? ownerLine(doc.company) : '',
		ticks(block, 'address') ? (doc.company.here?.address ?? doc.company.address) : '',
		ticks(block, 'gstins') ? gstinLine(doc.company, block?.gstinsOf ?? 'all') : '',
		ticks(block, 'contact') ? contactLine(doc.company) : '',
	]
		.filter(Boolean)
		.map((line) => `<p>${e(line)}</p>`)
		.join('');
	const align = block?.align === 'left' ? ' left' : '';
	return `<div class="head${align}"><h1>${e(doc.company.tradeName.toUpperCase())}</h1>${lines}</div>`;
}

/** The title with the period, and the unit line under it. */
const titled = (title: string, unit: string) => `<h2>${e(title)}</h2><div class="unit">${e(unit)}</div>`;

/** The CA's block (filled in by the CA) and the business's: "For <trade name>" over each person who signs (§9: ticks). */
function signatures(company: StatementCompany, block: DocumentBlock): string {
	const people = company.people.length
		? company.people.map((person) => `<div class="line">${e(person.name)}, ${ROLE[person.role]}</div>`).join('')
		: '<div class="line">Authorised signatory</div>';
	const ca = ticks(block, 'caBlock')
		? `<div><div class="top">As per our report of even date<br><b>For ______________ &amp; Co.</b><br>Chartered Accountants · FRN ________</div><div class="line">Partner · M. No. ________ · UDIN ______________</div></div>`
		: '<div></div>';
	const business = ticks(block, 'businessBlock')
		? `<div style="text-align:right"><div class="top"><b>For ${e(company.tradeName)}</b></div>${people}</div>`
		: '<div></div>';
	const place = company.here?.place || company.place;
	return `${ca !== '<div></div>' || business !== '<div></div>' ? `<div class="sig">${ca}\n${business}</div>` : ''}${
		ticks(block, 'place')
			? `\n<p class="muted place">Place: ${e(place || '____________')} · Date: ____________</p>`
			: ''
	}`;
}

/** The statement's table: the lines with their note (when the notes go with it) and figures. */
function table(doc: StatementDocument, noted: boolean): string {
	const figureCells = (values: (number | null)[]) =>
		values.map((value) => `<td>${e(inr(value, doc.dashForNothing))}</td>`).join('');
	const span = doc.columns.length + (noted ? 2 : 1);
	const rows = doc.rows
		.filter((row) => !row.detail || doc.noted)
		.map((row) => {
			if (row.kind === 'heading') return `<tr class="g"><td colspan="${span}">${e(row.label)}</td></tr>`;
			const kind = { line: `d${Math.min(row.depth, 2)}${row.bold ? ' b' : ''}`, total: 't', grand: 'gr' }[
				row.kind
			];
			const note = noted ? `<td class="n">${row.note ?? ''}</td>` : '';
			return `<tr class="${kind}"><td>${e(row.label)}</td>${note}${figureCells(row.values)}</tr>`;
		})
		.join('');
	const heads = doc.columns
		.map((c) => `<th>${e(c.heading[0])}${c.heading[1] ? `<br>${e(c.heading[1])}` : ''}</th>`)
		.join('');
	return `<table><thead><tr><th>Particulars</th>${noted ? '<th class="n">Note</th>' : ''}${heads}</tr></thead><tbody>${rows}</tbody></table>`;
}

function notesHtml(doc: StatementDocument): string {
	return doc.notes
		.map(
			(note) =>
				`<h3>Note ${note.number} · ${e(note.title)}</h3><table><tbody>${note.rows
					.map((row) =>
						row.paise === null
							? `<tr><td>${e(row.label)}</td></tr>`
							: `<tr><td>${e(row.label)}</td><td>${e(inr(row.paise))}</td></tr>`,
					)
					.join('')}${
					note.totalLabel === null
						? ''
						: `<tr class="t"><td>${e(note.totalLabel)}</td><td>${e(inr(note.paise))}</td></tr>`
				}</tbody></table>`,
		)
		.join('');
}

function partnersHtml(partners: PartnersTable): string {
	return `<h3>Partners’ capital and current accounts</h3><table><thead><tr><th>Particulars</th>${partners.columns
		.map((name) => `<th>${e(name)}</th>`)
		.join('')}</tr></thead><tbody>${partners.rows
		.map(
			(row) =>
				`<tr class="${row.bold ? 't' : ''}"><td>${e(row.label)}</td>${row.values.map((v) => `<td>${e(inr(v))}</td>`).join('')}</tr>`,
		)
		.join('')}</tbody></table>`;
}

/**
 * The statement as one HTML document for the renderer (the documents' fonts come in `fontFaces`), drawn block by block
 * from its PDF format (§9): the blocks in the format's order, each only when shown. The notes (and a firm's partners'
 * accounts) go with it when Show notes is on and start a new page under the header again. `preview` draws the first
 * page only, padded as paper for the builder's frame, with the footer at its foot (the notes show in Preview PDF).
 */
export function statementHtml(
	doc: StatementDocument,
	fontFaces: string,
	blocks: readonly DocumentBlock[] = ourBlocks(doc.kind, 'pdf'),
	preview = false,
): string {
	const head = shown(blocks, 'companyHeader');
	const notesOn = doc.noted && shown(blocks, 'statementNotes') !== null && doc.notes.length > 0;
	const partnersOn = doc.noted && shown(blocks, 'partners') !== null && doc.partners !== null;
	// "From a new page": the notes and a firm's partners' accounts follow the statement's own page (its table and
	// signatures), under the header again, in the order the format lists them.
	const after = blocks.filter(
		(block) => !block.hidden && (block.type === 'statementNotes' || block.type === 'partners'),
	);
	const notesSection =
		notesOn || partnersOn
			? `<div class="pb"></div>${header(doc, head)}${titled(doc.notesTitle, doc.notesUnit)}<div class="notes">${after
					.map((block) =>
						block.type === 'statementNotes'
							? notesOn
								? notesHtml(doc)
								: ''
							: partnersOn && doc.partners
								? partnersHtml(doc.partners)
								: '',
					)
					.join('')}</div>`
			: '';
	const parts = blocks
		.filter((block) => !block.hidden)
		.map((block) => {
			switch (block.type) {
				case 'companyHeader':
					return header(doc, block);
				case 'statementTitle':
					// A-25: a statement with a problem says so above its figures, naming the ledgers.
					return `${titled(doc.title, doc.unit)}${doc.draft ? `<div class="unit"><b>${e(doc.draft)}</b></div>` : ''}`;
				case 'statementTable':
					return table(
						doc,
						doc.noted && doc.kind !== 'plByLocation' && shown(blocks, 'statementNotes') !== null,
					);
				case 'caSignatures':
					return signatures(doc.company, block);
				default:
					return '';
			}
		})
		.join('\n');
	const css = CSS.replace('PAGE', doc.landscape ? 'landscape' : 'portrait');
	const paper = preview
		? `body{padding:16mm 16mm 10mm;box-sizing:border-box;min-height:297mm;display:flex;flex-direction:column}.pv-foot{margin-top:auto;padding-top:14pt}`
		: '';
	const foot = preview ? `<div class="pv-foot">${statementFooter(doc, blocks)}</div>` : '';
	return `<!doctype html><html><head><meta charset="utf-8"><title>${e(doc.title)}</title><style>${fontFaces}
${css}${paper}</style></head><body>${parts}${preview ? '' : notesSection}${foot}</body></html>`;
}

/** The PDF's footer band on every page (§9: as the footer block ticks it): the statement, and "Page x of y". */
export function statementFooter(
	doc: StatementDocument,
	blocks: readonly DocumentBlock[] = ourBlocks(doc.kind, 'pdf'),
): string {
	const foot = shown(blocks, 'footer');
	const line = ticks(foot, 'footerLine') ? `<span>${e(doc.footer)}</span>` : '<span></span>';
	const pages = ticks(foot, 'pageNumber')
		? '<span>Page <span class="pageNumber"></span> of <span class="totalPages"></span></span>'
		: '<span></span>';
	return `<div style="font:8px Arial,sans-serif;color:#666;width:100%;padding:0 16mm;display:flex;justify-content:space-between">${line}${pages}</div>`;
}

/** Excel's own number formats (§9's "Numbers"): a loss in brackets or with a minus, nothing as a dash. */
const NUMBERS = { brackets: '#,##0.00;(#,##0.00);"–"', minus: '#,##0.00;-#,##0.00;"–"' } as const;

/** §9: an Excel format's settings, each read from its block (or ours where the block leaves one out). */
interface SheetLook {
	rows: SheetHeaderRow[];
	merge: 'data' | 'none';
	align: 'centre' | 'left';
	headingRow: number;
	fill: string | null;
	filters: boolean;
	freeze: boolean;
	headingStyle: boolean;
	columns: SheetColumn[];
	numbers: keyof typeof NUMBERS;
	indent: boolean;
	totalsBold: boolean;
	finalDouble: boolean;
	blankFirstYear: boolean;
	notesWithShowNotes: boolean;
	linesWithShowNotes: boolean;
	notesSheet: boolean;
	print: { orientation: 'portrait' | 'landscape' | 'auto'; oneWide: boolean; repeatHeadings: boolean } | null;
}

/** The look an Excel format asks for. */
export function sheetLook(kind: StatementDocKind, blocks: readonly DocumentBlock[]): SheetLook {
	const of = (type: DocumentBlock['type']) => blocks.find((block) => block.type === type) ?? null;
	const header = of('sheetHeader');
	const headings = of('sheetHeadings');
	const rows = of('sheetRows');
	const print = shown(blocks, 'printSetup');
	// Core's starter always gives a statement's header rows and its headings (row, fill and columns).
	const ours = {
		header: starterSheet(kind, 'sheetHeader') as Required<Pick<DocumentSheet, 'rows'>>,
		headings: starterSheet(kind, 'sheetHeadings') as Required<Pick<DocumentSheet, 'headingRow' | 'columns'>>,
	};
	const headerRows = header?.sheet?.rows ?? ours.header.rows;
	return {
		rows: headerRows,
		merge: header?.sheet?.merge ?? 'data',
		align: header?.align ?? 'centre',
		headingRow: Math.max(headings?.sheet?.headingRow ?? ours.headings.headingRow, headerRows.length + 1),
		fill: headings?.sheet?.fill ?? null,
		filters: ticks(headings, 'filters'),
		freeze: ticks(headings, 'freeze'),
		headingStyle: ticks(headings, 'headingStyle'),
		columns: headings?.sheet?.columns ?? ours.headings.columns,
		numbers: rows?.sheet?.numbers ?? 'brackets',
		indent: ticks(rows, 'indent'),
		totalsBold: ticks(rows, 'totalsBold'),
		finalDouble: ticks(rows, 'finalDouble'),
		blankFirstYear: ticks(rows, 'blankFirstYear'),
		notesWithShowNotes: ticks(rows, 'notesWithShowNotes'),
		linesWithShowNotes: ticks(rows, 'linesWithShowNotes'),
		notesSheet: shown(blocks, 'notesSheet') !== null,
		print: print
			? {
					orientation: print.sheet?.orientation ?? 'portrait',
					oneWide: ticks(print, 'oneWide'),
					repeatHeadings: ticks(print, 'repeatHeadings'),
				}
			: null,
	};
}

interface SheetCell {
	title: string;
	width: number;
	numeric: boolean;
	centred?: boolean;
}

interface SheetLine {
	values: (string | number | null)[];
	/** A sentence in place of a ledger: its cell wraps, so the whole of it prints. */
	wrap?: boolean;
	indent: number;
	bold: boolean;
	total: boolean;
	grand: boolean;
}

/** One sheet: the header rows merged over the columns, the headings (filters, freeze, fill) and the data under them. */
function addSheet(
	book: ExcelJS.Workbook,
	doc: StatementDocument,
	look: SheetLook,
	name: string,
	title: string,
	unit: string,
	columns: SheetCell[],
	data: SheetLine[],
): void {
	const at = look.headingRow;
	const print = look.print;
	const sheet = book.addWorksheet(name, {
		views: [look.freeze ? { state: 'frozen', ySplit: at, showGridLines: false } : { showGridLines: false }],
		...(print
			? {
					pageSetup: {
						paperSize: 9,
						orientation:
							print.orientation === 'auto'
								? doc.landscape
									? 'landscape'
									: 'portrait'
								: print.orientation,
						...(print.oneWide ? { fitToPage: true, fitToWidth: 1, fitToHeight: 0 } : {}),
						...(print.repeatHeadings ? { printTitlesRow: `${at}:${at}` } : {}),
					},
				}
			: {}),
	});
	sheet.columns = columns.map((column) => ({ width: column.width }));
	const last = sheet.getColumn(columns.length).letter;
	const text: Record<SheetHeaderRow['shows'], string | null> = {
		tradeName: doc.company.tradeName.toUpperCase(),
		owner: ownerLine(doc.company),
		address: doc.company.here?.address ?? doc.company.address,
		gstins: gstinLine(doc.company, 'all'),
		contact: contactLine(doc.company),
		blank: null,
		title,
		unit,
	};
	look.rows.forEach((item, index) => {
		const row = index + 1;
		const value = text[item.shows];
		if (value === null) return;
		if (look.merge === 'data' && columns.length > 1) sheet.mergeCells(`A${row}:${last}${row}`);
		const cell = sheet.getCell(`A${row}`);
		cell.value = value;
		cell.alignment = { horizontal: look.align === 'left' ? 'left' : 'center', vertical: 'middle' };
		cell.font = {
			bold: item.bold,
			size: item.size,
			italic: item.italic,
			color: { argb: item.shows === 'unit' ? 'FF555555' : 'FF111111' },
		};
	});
	const head = sheet.getRow(at);
	columns.forEach((column, index) => {
		const cell = head.getCell(index + 1);
		cell.value = column.title;
		if (look.headingStyle) cell.font = { bold: true };
		if (look.fill)
			cell.fill = {
				type: 'pattern',
				pattern: 'solid',
				fgColor: { argb: `FF${look.fill.slice(1).toUpperCase()}` },
			};
		if (look.headingStyle) cell.border = { top: { style: 'thin' }, bottom: { style: 'thin' } };
		cell.alignment = {
			horizontal: column.numeric ? 'right' : column.centred ? 'center' : 'left',
			vertical: 'middle',
			...(look.headingStyle ? { wrapText: true } : {}),
		};
	});
	head.height = 32;
	data.forEach((line, index) => {
		const row = sheet.getRow(at + 1 + index);
		const total = line.total || (line.grand && !look.finalDouble);
		line.values.forEach((value, column) => {
			const cell = row.getCell(column + 1);
			const spec = columns[column] as SheetCell;
			cell.value = value;
			if (spec.numeric) cell.numFmt = NUMBERS[look.numbers];
			if (column === 0 && line.indent && look.indent) cell.alignment = { indent: line.indent };
			if (spec.centred) cell.alignment = { horizontal: 'center' };
			if (line.wrap && !spec.numeric) cell.alignment = { ...cell.alignment, vertical: 'top', wrapText: true };
			if (line.bold || (look.totalsBold && total) || (line.grand && look.finalDouble)) cell.font = { bold: true };
			if (look.totalsBold && total) cell.border = { top: { style: 'thin' } };
			if (line.grand && look.finalDouble) cell.border = { top: { style: 'thin' }, bottom: { style: 'double' } };
		});
	});
	if (look.filters) sheet.autoFilter = { from: `A${at}`, to: `${last}${at + data.length}` };
}

/**
 * The workbook as its Excel format draws it (§9): the statement's sheet, then its notes sheet and a firm's partners'
 * accounts when the notes go with it (the format's condition: only when Show notes is on, or always).
 */
export function statementBook(
	doc: StatementDocument,
	blocks: readonly DocumentBlock[] = ourBlocks(doc.kind, 'xlsx'),
): ExcelJS.Workbook {
	const look = sheetLook(doc.kind, blocks);
	const book = new ExcelJS.Workbook();
	book.creator = doc.company.tradeName;
	const notesGo = doc.kind !== 'plByLocation' && look.notesSheet && (doc.noted || !look.notesWithShowNotes);
	const lines = doc.kind === 'plByLocation' && (doc.noted || !look.linesWithShowNotes);
	const picked: Array<{ cell: SheetCell; read: (row: DocumentRow) => string | number | null }> = [];
	for (const column of look.columns) {
		if (column.shows === 'particulars') {
			picked.push({
				cell: { title: 'Particulars', width: column.width, numeric: false },
				read: (row) => row.label,
			});
			continue;
		}
		if (column.shows === 'note') {
			if (notesGo)
				picked.push({
					cell: { title: 'Note', width: column.width, numeric: false, centred: true },
					read: (row) => row.note,
				});
			continue;
		}
		const holds = column.shows === 'yearBefore' ? 'yearBefore' : column.shows;
		doc.columns.forEach((figure, index) => {
			if (figure.holds !== holds) return;
			picked.push({
				cell: { title: figure.title, width: column.width, numeric: true },
				read: (row) => {
					if (row.kind === 'heading') return null;
					const value = row.values[index] ?? null;
					// The format's condition: the year before's column left blank in the books' first year, or zeros.
					if (value === null) return figure.holds === 'yearBefore' && !look.blankFirstYear ? 0 : null;
					return value / 100;
				},
			});
		});
	}
	addSheet(
		book,
		doc,
		look,
		doc.sheet,
		doc.title,
		doc.sheetUnit,
		picked.map((item) => item.cell),
		doc.rows
			.filter((row) => !row.detail || lines)
			.map((row) => ({
				values: picked.map((item) => item.read(row)),
				indent: row.kind === 'line' ? Math.min(row.depth, 2) : 0,
				bold: row.kind === 'heading' || Boolean(row.bold),
				total: row.kind === 'total',
				grand: row.kind === 'grand',
			})),
	);
	if (notesGo && doc.notes.length)
		addSheet(
			book,
			doc,
			look,
			doc.notesSheet,
			doc.notesTitle,
			'All amounts in ₹ · filter by Note to see one note',
			[
				{ title: 'Note', width: 8, numeric: false },
				// As the approved sample workbook has it: the note's title centred.
				{ title: 'Note title', width: 34, numeric: false, centred: true },
				{ title: 'Ledger', width: 44, numeric: false },
				{ title: doc.notesColumn, width: 22, numeric: true },
			],
			doc.notes.flatMap((note) => [
				...note.rows.map((row) => ({
					values: [note.number, note.title, row.label, row.paise === null ? null : row.paise / 100],
					wrap: row.paise === null,
					indent: 0,
					bold: false,
					total: false,
					grand: false,
				})),
				...(note.totalLabel === null || note.totalLabel === 'Total'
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
	if (notesGo && doc.partners)
		addSheet(
			book,
			doc,
			look,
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
	return book;
}

/** The workbook's file. */
export async function statementWorkbook(
	doc: StatementDocument,
	blocks: readonly DocumentBlock[] = ourBlocks(doc.kind, 'xlsx'),
): Promise<Uint8Array> {
	return new Uint8Array(await statementBook(doc, blocks).xlsx.writeBuffer());
}

/** Excel's column letters for the preview's top row. */
const letter = (n: number): string =>
	n <= 26 ? String.fromCharCode(64 + n) : letter(Math.floor((n - 1) / 26)) + letter(((n - 1) % 26) + 1);

/**
 * §9: "A live preview of the sheet" for the builder: the workbook's first sheet drawn as a grid (column letters, row
 * numbers, merged header rows, fill, bold, lines, the frozen row and the filter buttons) under a strip naming every
 * sheet, what is frozen and where the filters are. Drawn from the same workbook the file is saved from.
 */
export function sheetPreviewHtml(book: ExcelJS.Workbook, look: SheetLook): string {
	const sheet = book.worksheets[0] as ExcelJS.Worksheet;
	const width = sheet.columnCount;
	const merges = sheet.model.merges.map((range) => {
		const [from = '', to = ''] = range.split(':');
		const a = sheet.getCell(from);
		const b = sheet.getCell(to);
		return { row: Number(a.row), col: Number(a.col), span: Number(b.col) - Number(a.col) + 1 };
	});
	const covered = new Set<string>();
	for (const merge of merges) for (let c = 1; c < merge.span; c += 1) covered.add(`${merge.row}:${merge.col + c}`);
	const filtered = Boolean(sheet.autoFilter);
	const frozen = look.freeze ? look.headingRow : 0;
	const value = (cell: ExcelJS.Cell): string => {
		const raw = cell.value;
		if (raw === null || raw === undefined) return '';
		if (typeof raw === 'number' && cell.numFmt) {
			const paise = Math.round(raw * 100);
			if (paise === 0) return '–';
			const shown = inr(Math.abs(paise));
			return paise < 0 ? (cell.numFmt.includes('(') ? `(${shown})` : `-${shown}`) : shown;
		}
		return String(raw);
	};
	const style = (cell: ExcelJS.Cell): string => {
		const out: string[] = [];
		const font = cell.font ?? {};
		if (font.bold) out.push('font-weight:700');
		if (font.italic) out.push('font-style:italic');
		if (font.size) out.push(`font-size:${(font.size * 0.82).toFixed(1)}px`);
		if (font.color?.argb === 'FF555555') out.push('color:#555');
		const fill = cell.fill as { fgColor?: { argb?: string } } | undefined;
		if (fill?.fgColor?.argb) out.push(`background:#${fill.fgColor.argb.slice(2)}`);
		const align = cell.alignment ?? {};
		if (align.horizontal === 'center') out.push('text-align:center');
		if (align.horizontal === 'right' || (typeof cell.value === 'number' && !align.horizontal && cell.numFmt))
			out.push('text-align:right');
		if (align.indent) out.push(`padding-left:${4 + align.indent * 9}px`);
		if (align.wrapText) out.push('white-space:normal');
		const border = cell.border ?? {};
		if (border.top) out.push('border-top:1px solid #333');
		if (border.bottom)
			out.push(`border-bottom:${border.bottom.style === 'double' ? '3px double' : '1px solid'} #333`);
		return out.join(';');
	};
	const head = Array.from({ length: width }, (_, i) => `<th>${letter(i + 1)}</th>`).join('');
	const rows: string[] = [];
	for (let r = 1; r <= sheet.rowCount; r += 1) {
		const row = sheet.getRow(r);
		const cells: string[] = [];
		for (let c = 1; c <= width; c += 1) {
			if (covered.has(`${r}:${c}`)) continue;
			const cell = row.getCell(c);
			const span = merges.find((m) => m.row === r && m.col === c)?.span ?? 1;
			const button = filtered && r === look.headingRow ? '<span class="fb">▾</span>' : '';
			cells.push(
				`<td${span > 1 ? ` colspan="${span}"` : ''} style="${style(cell)}">${e(value(cell))}${button}</td>`,
			);
		}
		rows.push(`<tr${r === frozen ? ' class="fz"' : ''}><th>${r}</th>${cells.join('')}</tr>`);
	}
	const cols = Array.from(
		{ length: width },
		(_, i) => `<col style="width:${Math.round((sheet.getColumn(i + 1).width ?? 10) * 6.2 + 6)}px">`,
	).join('');
	const tabs = book.worksheets.map((s) => e(s.name)).join(' | ');
	const notes = [frozen ? `frozen below row ${frozen}` : '', filtered ? `filters on row ${look.headingRow}` : '']
		.filter(Boolean)
		.join(' · ');
	return `<!doctype html><html><head><meta charset="utf-8"><style>
body{margin:0;font:11px Arial,Helvetica,sans-serif;color:#111;background:#fff}
.tabs{font-size:9px;padding:4px 6px;background:#f3f3f3;border-bottom:1px solid #d9d9d9;color:#333}
table{border-collapse:collapse;table-layout:fixed}
th{background:#f3f3f3;color:#777;font-weight:400;font-size:9px;border:1px solid #e1e1e1;padding:1px 3px;text-align:center}
tr th:first-child{width:22px}
td{border:1px solid #ececec;padding:2px 4px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;position:relative;height:15px}
tr.fz td,tr.fz th{border-bottom:2px solid #9aa5a0}
.fb{position:absolute;right:2px;bottom:1px;font-size:8px;border:1px solid #bbb;background:#fff;line-height:9px;padding:0 1px;color:#555}
</style></head><body><div class="tabs">${tabs}${notes ? ` · ${e(notes)}` : ''}</div><table><colgroup><col style="width:22px">${cols}</colgroup><thead><tr><th></th>${head}</tr></thead><tbody>${rows.join('')}</tbody></table></body></html>`;
}
