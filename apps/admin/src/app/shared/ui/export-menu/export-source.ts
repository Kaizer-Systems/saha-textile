import { HttpErrorResponse } from '@angular/common/http';

import { TranslocoService } from '@jsverse/transloco';

import { refusalCode, refusalWords } from '@core/accounts/books-refusal';
import { ExportRefusal } from '@core/lists/every-row';
import { apiIssues } from '@core/purchasing/purchasing-format';

import { cellText, filterText, type ExportFilter, type Translate } from './export-words';

import type { ExportColumn, ExportFormat, ExportRequestInput } from '@saha-textile/contracts';

export type Cell = string | number | null;

/**
 * How a list too long for one file is cut into several. A list that says nothing is cut between any two rows, and a file
 * says which rows it holds.
 */
export interface ExportCut {
	/** Each row's own day (`2027-04-01`), for a list that runs by day: a file then ends with a whole day. */
	days?: readonly (string | null)[];
	/** The period asked for, where no filter above the table names it. */
	asked?: { from?: string | null | undefined; to?: string | null | undefined };
	/** What each row belongs to (a person, a report's group), for a list without days: a file ends with a whole one. */
	groups?: readonly string[];
	/** A statement: the column with the balance after each row, and the one its words stand in. A part begins and ends with it. */
	balance?: { column: number; words: number; newestFirst?: true };
	/** The last row is the whole list's totals. A part shows its own instead, of the columns that simply add up. */
	total?: { sums: readonly number[] };
	/** Only right as a whole (a trial balance, a return): refused when it is too long, never cut. */
	whole?: true;
}

/** What a screen exports: the same file name, header and rows its CSV download used, with the filters it had. */
export interface ExportSource extends ExportCut {
	/** Without the extension: `trial-balance_2026-11-25`. */
	fileName: string;
	title: string;
	header: readonly string[];
	rows: ReadonlyArray<ReadonlyArray<Cell>>;
	filters?: readonly ExportFilter[];
	/** A column's kind by its place; numbers and `YYYY-MM-DD` dates are found by themselves. */
	kinds?: Readonly<Record<number, ExportColumn['kind']>>;
	area?: 'accounts' | 'other';
	/** The list has filters and no period: when one file can't take it, the reader is told to narrow the filters. */
	narrowedBy?: 'filters';
}

/** The shape of a screen's CSV writer (`downloadCsv`), so its own code can feed the Export menu too, which also cuts. */
export type CsvWriter = (
	fileName: string,
	header: readonly string[],
	rows: ReadonlyArray<ReadonlyArray<Cell>>,
	cut?: ExportCut,
) => void;

/** A screen's CSV code run once with a stand-in writer: what it would have saved, as an export. */
export function captured(
	title: string,
	area: 'accounts' | 'other',
	write: (save: CsvWriter) => void,
	more: Pick<ExportSource, 'narrowedBy'> = {},
): ExportSource | null {
	let out: ExportSource | null = null;
	write((fileName, header, rows, cut) => {
		out = { fileName, title, header, rows, area, ...cut, ...more };
	});
	return out;
}

/** A refusal of an export whose words are another page's. */
export const EXPORT_NAMED: Readonly<Record<string, string>> = {
	export_too_large: 'import_problem_export_too_large',
};

/** The request itself was over the server's size: a 413 that names no reason (a list too long for a PDF names its own). */
const tooMany = (error: unknown): boolean =>
	error instanceof HttpErrorResponse && error.status === 413 && !apiIssues(error).length;

/**
 * Why an export didn't go through, in the reader's words: too many rows for one file, or for a PDF (which says how many it
 * takes), a PDF the server couldn't draw, or that it failed. A list too long for one file is made shorter by its period, or
 * by its filters when it has no period (`narrowedBy`).
 */
export function exportRefusal(
	error: unknown,
	transloco: Pick<TranslocoService, 'translate'>,
	list: Pick<ExportSource, 'narrowedBy' | 'rows'> | null = null,
): string {
	const refused = tooMany(error) ? new ExportRefusal('export_too_large') : error;
	if (list?.narrowedBy && refusalCode(refused) === 'export_too_large')
		return transloco.translate('export_problem_narrow_filters', { rows: list.rows.length.toLocaleString('en-IN') });
	const { key, params } = refusalWords(
		refused,
		'export_problem_',
		(word, values) => transloco.translate(word, values),
		{ named: EXPORT_NAMED },
	);
	return transloco.translate(key, params);
}

/** Whole words only, so "Days overdue" or "Net weight" stay numbers ("Tax rate %" too: rates are not money). */
const MONEY_WORDS =
	/₹|\b(amount|total|debit|credit|balance|value|paid|due|tax|price|cost|gross|net)\b(?!\s*(rate|weight|%|days?|count))/i;

/** Each column's kind: as given, else money for numbers under a money heading, number, date, or text. */
export function exportColumns(source: ExportSource): ExportColumn[] {
	return source.header.map((label, i) => {
		const given = source.kinds?.[i];
		if (given) return { key: `c${i}`, label, kind: given };
		const values = source.rows.map((row) => row[i]).filter((v) => v !== null && v !== '');
		const numbers = values.length > 0 && values.every((v) => typeof v === 'number');
		const dates = values.length > 0 && values.every((v) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v));
		const kind: ExportColumn['kind'] = numbers
			? MONEY_WORDS.test(label)
				? 'money'
				: 'number'
			: dates
				? 'date'
				: 'text';
		return { key: `c${i}`, label, kind };
	});
}

/** A name a file may have: small letters, digits and hyphens. */
export const fileNameOf = (name: string, most = 80): string =>
	name
		.toLowerCase()
		.replace(/\.csv$/, '')
		.replace(/[^a-z0-9]+/g, '-')
		.replace(/^-/, '')
		.slice(0, most)
		.replace(/-$/, '') || 'export';

/** The export request for a screen's rows in one format. On a PDF the days are written in the admin's language. */
export function exportRequest(source: ExportSource, format: ExportFormat, t: Translate): ExportRequestInput {
	const columns = exportColumns(source);
	const rows = source.rows.map((row) =>
		Object.fromEntries(columns.map((c, i) => [c.key, cellText(row[i] ?? null, format)])),
	);
	const totals = source.total ? rows.pop() : undefined;
	return {
		format,
		title: source.title,
		fileName: fileNameOf(source.fileName),
		filters: (source.filters ?? []).map((f) => ({ label: f.label, value: filterText(f, format, t) })),
		columns,
		rows,
		...(totals ? { totals } : {}),
		area: source.area ?? 'other',
	};
}
