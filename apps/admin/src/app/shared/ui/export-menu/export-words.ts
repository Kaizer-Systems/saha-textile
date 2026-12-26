import { monthText } from '@core/date-rules/date-text';
import { wordsOfDay } from '@core/i18n/date-language';
import { shortDate } from '@core/purchasing/purchasing-format';

import type { ExportFormat } from '@saha-textile/contracts';

export type Translate = (key: string, params?: Record<string, unknown>) => string;

/**
 * A filter the screen had, written above the exported table. A period, a day (`2027-04-01`) or a month (`2027-04`) is given
 * as such, because a CSV and an Excel file write it as data and a PDF as words.
 */
export type ExportFilter = { label: string } & (
	| { value: string }
	| { period: { from?: string | null | undefined; to?: string | null | undefined } }
	| { date: string }
);

/** "1 April 2026", in the admin's language. */
export const dayWords = (day: string, year = true): string =>
	wordsOfDay(day, { day: 'numeric', month: 'long', ...(year ? { year: 'numeric' } : {}) });

/** "1 April 2026 to 31 March 2027", the first day's year only when it is another; a period without an end says so. */
export function periodWords(from: string | null | undefined, to: string | null | undefined, t: Translate): string {
	if (!from && !to) return t('export_span_all');
	if (!to) return t('export_span_from', { from: dayWords(from as string) });
	if (!from) return t('export_span_to', { to: dayWords(to) });
	if (from === to) return dayWords(to);
	return t('export_span', { from: dayWords(from, from.slice(0, 4) !== to.slice(0, 4)), to: dayWords(to) });
}

/** The days a file holds, in the list's own order: "1 April to 14 September 2026", or newest first "31 March 2027 back to 9 February 2027". */
export function rangeWords(first: string, last: string, t: Translate): string {
	return first > last
		? t('export_span_back', { from: dayWords(first), to: dayWords(last) })
		: periodWords(first, last, t);
}

/** A count as the admin writes it: 48,600. */
export const countWords = (count: number): string => count.toLocaleString('en-IN');

/** A filter as the file's format writes it. */
export function filterText(filter: ExportFilter, format: ExportFormat, t: Translate): string {
	if ('value' in filter) return filter.value;
	if ('date' in filter) {
		if (format !== 'pdf') return filter.date;
		return filter.date.length === 7 ? monthText(filter.date) : dayWords(filter.date);
	}
	const { from, to } = filter.period;
	return format === 'pdf' ? periodWords(from, to, t) : `${from ?? '—'} – ${to ?? '—'}`;
}

/** A cell as the format writes it: on a PDF a day stands as the admin's own screens write it, "1 Apr 2026". */
export const cellText = <Cell>(cell: Cell, format: ExportFormat): Cell | string =>
	format === 'pdf' && typeof cell === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(cell) ? shortDate(cell) : cell;
