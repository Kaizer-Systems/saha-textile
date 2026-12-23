import type { TdsReceivable } from '@saha-textile/contracts';

/**
 * Brief 26 revision 10, H7: reading our TDS statement, Form 26AS from TRACES or the AIS from the income-tax portal, to
 * tick "In 26AS" on the TDS customers deducted from us. A statement row is one deduction a deductor reported.
 */
export interface TdsStatementRow {
	deductor: string;
	/** The deductor's TAN when the statement gives it. */
	tan: string | null;
	/** The section as the statement names it ("194Q"); empty when it gives none. */
	section: string;
	/** The day paid or credited (ISO). */
	date: string;
	/** 26AS's status of booking: F final, P provisional, U unmatched, O overbooked; null when the statement has none. */
	status: string | null;
	amountPaidINR: number;
	taxINR: number;
}

export type TdsStatementFormat = '26as' | 'ais';

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const TAN = /\b([A-Z]{4}\d{5}[A-Z])\b/;
const pad = (n: number) => String(n).padStart(2, '0');

/** "30-Dec-2022", "30/12/2022", "30-12-2022" or "2022-12-30" as an ISO day; null when it isn't one. */
export function statementDay(text: string): string | null {
	const value = text.trim();
	let day: number, month: number, year: number;
	const named = /^(\d{1,2})[-/ ]([A-Za-z]{3})[A-Za-z]*[-/ ](\d{4})$/.exec(value);
	const numeric = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/.exec(value);
	const iso = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
	if (named)
		[day, month, year] = [
			Number(named[1]),
			MONTHS.indexOf((named[2] as string).toLowerCase()) + 1,
			Number(named[3]),
		];
	else if (numeric) [day, month, year] = [Number(numeric[1]), Number(numeric[2]), Number(numeric[3])];
	else if (iso) [year, month, day] = [Number(iso[1]), Number(iso[2]), Number(iso[3])];
	else return null;
	const date = new Date(Date.UTC(year, month - 1, day));
	if (month < 1 || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return null;
	return `${year}-${pad(month)}-${pad(day)}`;
}

/** An amount as statements write it ("27,887.00", "₹ 50"); null when it isn't one. */
function amount(text: string): number | null {
	const value = text.replace(/[₹,\s]|Rs\.?/gi, '');
	return /^-?\d+(\.\d+)?$/.test(value) ? Number(value) : null;
}

/** "TDS-194Q", "194 Q", "u/s 194Q" as "194Q". */
function sectionOf(text: string): string {
	return text
		.toUpperCase()
		.replace(/^TDS[-\s]*/, '')
		.replace(/^U\/S\s*/, '')
		.replace(/[^0-9A-Z()]/g, '');
}

/**
 * Form 26AS as TRACES exports it as text ("^" between fields): Part I, each deductor's line (Sr. No., name, TAN, …)
 * followed by its transactions (^Sr. No.^Section^Transaction Date^Status of Booking^Date of Booking^Remarks^Amount
 * Paid / Credited^Tax Deducted^TDS Deposited). Other parts (15G/15H, property, refunds) carry no deduction from us.
 */
export function read26asText(text: string): TdsStatementRow[] | null {
	const lines = text.split(/\r?\n/);
	const start = lines.findIndex((line) => /^\^?PART-I\s*-/i.test(line.trim()));
	if (start < 0) return null;
	const rows: TdsStatementRow[] = [];
	let deductor = '';
	let tan: string | null = null;
	for (const line of lines.slice(start + 1)) {
		if (/^\^?PART-/i.test(line.trim())) break;
		const fields = line.split('^').map((field) => field.trim());
		/** A field, empty past the end of a short line. */
		const at = (index: number) => fields[index] ?? '';
		if (/^\d+$/.test(at(0))) {
			deductor = at(1);
			tan = TAN.exec(at(2).toUpperCase())?.[1] ?? null;
			continue;
		}
		if (at(0) !== '' || !/^\d+$/.test(at(1))) continue;
		const date = statementDay(at(3));
		const paid = amount(at(7));
		const tax = amount(at(8));
		if (!date || paid === null || tax === null) continue;
		rows.push({
			deductor,
			tan,
			section: sectionOf(at(2)),
			date,
			status: at(4).toUpperCase() || null,
			amountPaidINR: paid,
			taxINR: tax,
		});
	}
	return rows;
}

/** Comma-separated values with quotes, as spreadsheets save them. */
function csvRows(text: string): string[][] {
	const rows: string[][] = [];
	let row: string[] = [];
	let cell = '';
	let quoted = false;
	for (let i = 0; i < text.length; i++) {
		const char = text[i] as string;
		if (quoted) {
			if (char === '"' && text[i + 1] === '"') {
				cell += '"';
				i++;
			} else if (char === '"') quoted = false;
			else cell += char;
		} else if (char === '"') quoted = true;
		else if (char === ',') {
			row.push(cell);
			cell = '';
		} else if (char === '\n' || char === '\r') {
			if (char === '\r' && text[i + 1] === '\n') i++;
			row.push(cell);
			rows.push(row);
			row = [];
			cell = '';
		} else cell += char;
	}
	if (cell || row.length) rows.push([...row, cell]);
	return rows;
}

type AisField = 'deductor' | 'tan' | 'section' | 'date' | 'paid' | 'tax' | 'status';
/** Each column's heading as the AIS and spreadsheet copies of 26AS name it; checked in this order. */
const AIS_HEADINGS: ReadonlyArray<[AisField, RegExp]> = [
	['tax', /tds\s*deducted|tax\s*deducted/i],
	['paid', /amount\s*(paid|credited)|paid\s*\/\s*credited/i],
	['tan', /\btan\b/i],
	['deductor', /information\s*source|name\s*of\s*(the\s*)?deductor|deductor/i],
	['section', /section|information\s*code/i],
	['date', /date\s*of\s*(payment|credit)|transaction\s*date|^date$/i],
	['status', /status/i],
];

/**
 * The AIS's TDS information as a CSV from the income-tax portal (or 26AS saved as a spreadsheet): the heading row is
 * found by its amount and TDS columns, and each row gives its deductor and section, or takes them from the group row
 * above it, as the AIS lists a source's transactions under it. A source written "NAME (TAN)" gives both.
 */
export function readAisCsv(text: string): TdsStatementRow[] | null {
	const table = csvRows(text);
	const at = table.findIndex(
		(row) => row.some((c) => /tds\s*deducted|tax\s*deducted/i.test(c)) && row.some((c) => /amount/i.test(c)),
	);
	if (at < 0) return null;
	const columns = new Map<AisField, number>();
	(table[at] as string[]).forEach((heading, index) => {
		const field = AIS_HEADINGS.find(([name, test]) => !columns.has(name) && test.test(heading.trim()))?.[0];
		if (field) columns.set(field, index);
	});
	const cell = (row: string[], field: AisField) => {
		const index = columns.get(field);
		return index === undefined ? '' : (row[index] ?? '').trim();
	};
	const rows: TdsStatementRow[] = [];
	let deductor = '';
	let tan: string | null = null;
	let section = '';
	for (const row of table.slice(at + 1)) {
		const source = cell(row, 'deductor');
		if (source) {
			tan = TAN.exec(cell(row, 'tan').toUpperCase())?.[1] ?? TAN.exec(source.toUpperCase())?.[1] ?? null;
			deductor = source.replace(/\(\s*[A-Z]{4}\d{5}[A-Z]\s*\)/i, '').trim();
		}
		if (cell(row, 'section')) section = sectionOf(cell(row, 'section'));
		const date = statementDay(cell(row, 'date'));
		const paid = amount(cell(row, 'paid'));
		const tax = amount(cell(row, 'tax'));
		if (!date || paid === null || tax === null) continue;
		rows.push({
			deductor,
			tan,
			section,
			date,
			status: cell(row, 'status').toUpperCase() || null,
			amountPaidINR: paid,
			taxINR: tax,
		});
	}
	return rows;
}

/** Reads either statement: TRACES' 26AS text by its "PART-I" heading, anything else as the AIS's CSV. */
export function readTdsStatement(
	text: string,
): { format: TdsStatementFormat; rows: TdsStatementRow[] } | 'tds_statement_unreadable' {
	const form26as = read26asText(text);
	if (form26as) return { format: '26as', rows: form26as };
	const ais = readAisCsv(text);
	return ais ? { format: 'ais', rows: ais } : 'tds_statement_unreadable';
}

const NOISE = new Set(['m', 's', 'ms', 'the', 'pvt', 'private', 'ltd', 'limited', 'llp', 'co', 'company', 'and']);
const words = (name: string) =>
	name
		.toLowerCase()
		.replace(/&/g, ' and ')
		.split(/[^a-z0-9]+/)
		.filter((word) => word && !NOISE.has(word));

/** The same party: the same words once "Pvt Ltd", "M/s" and the like are set aside, or all of one inside the other. */
export function sameParty(ours: string, theirs: string): boolean {
	const a = words(ours);
	const b = words(theirs);
	if (!a.length || !b.length) return false;
	const [short, long] = a.length <= b.length ? [a, b] : [b, a];
	return short.every((word) => long.includes(word));
}

/**
 * Under the 2025 Act's section 393, which takes in every old section: "393(1)…" as written, or a bare payment code
 * (1001–1099) as 26AS and the AIS show from tax year 2026-27 ("1023", "TDS-1023"). CBDT's code table would map each
 * code to its old section; until it is confirmed, any code counts as the 393 family.
 */
function under393(section: string): boolean {
	if (section.startsWith('393')) return true;
	const code = /^\d{4}$/.test(section) ? Number(section) : 0;
	return code >= 1001 && code <= 1099;
}

/** The same section, or either under the 2025 Act's section 393. */
function sameSection(ours: string, theirs: string): boolean {
	const a = sectionOf(ours);
	const b = sectionOf(theirs);
	return !a || !b || a === b || under393(a) || under393(b);
}

export type TdsStatementMiss = 'not_final' | 'not_ours' | 'already_ticked';

/**
 * H7: matches a statement's rows to the TDS customers deducted from us, never one either way twice. A row matches a
 * deduction of the same TDS return period, the same party by name (a business keeps no TAN with us), the same section
 * and the same tax within ₹1 (deductors round it). Rows 26AS hasn't booked as final or provisional (U, O) are listed
 * to chase, as are rows with nothing of ours, and rows whose deduction is already ticked.
 *
 * `periodOf` names the return period a day falls in (the caller reads it from the TDS due-date rules, `tdsReturnPeriod`
 * of RS-TDS-DUE: no quarter is written here); a day it has no period for matches nothing.
 */
export function matchTdsStatement(
	receivables: readonly TdsReceivable[],
	rows: readonly TdsStatementRow[],
	periodOf: (day: string) => string | null,
): {
	ticked: { receivableId: string; row: TdsStatementRow }[];
	missed: { row: TdsStatementRow; reason: TdsStatementMiss }[];
} {
	const taken = new Set<string>();
	const ticked: { receivableId: string; row: TdsStatementRow }[] = [];
	const missed: { row: TdsStatementRow; reason: TdsStatementMiss }[] = [];
	for (const row of [...rows].sort((a, b) => a.date.localeCompare(b.date))) {
		if (row.status && row.status !== 'F' && row.status !== 'P') {
			missed.push({ row, reason: 'not_final' });
			continue;
		}
		const period = periodOf(row.date);
		const fits = receivables.filter(
			(r) =>
				!r.reversed &&
				!taken.has(r.id) &&
				period !== null &&
				periodOf(r.date) === period &&
				Math.abs(r.amountINR - row.taxINR) <= 1 &&
				sameSection(r.section, row.section) &&
				sameParty(r.partyName, row.deductor),
		);
		const open = fits.find((r) => !r.in26as);
		const found = open ?? fits[0];
		if (!found) {
			missed.push({ row, reason: 'not_ours' });
			continue;
		}
		taken.add(found.id);
		if (open) ticked.push({ receivableId: open.id, row });
		else missed.push({ row, reason: 'already_ticked' });
	}
	return { ticked, missed };
}
