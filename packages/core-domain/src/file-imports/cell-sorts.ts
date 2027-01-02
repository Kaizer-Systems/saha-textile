import type { FileCellSort, FileImportHead } from '@saha-textile/contracts';

import { readAmount } from './amount-cell';

/** What the first rows show of each column. */
export type ColumnHabits = Pick<FileImportHead, 'sorts' | 'filled'>;

/** From so many digits on, a number names something (a parcel, a telephone) and counts nothing. */
const LONG_FROM = 8;
const MONTHS = 'jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec';
/** A day as files write one, with or without a time behind it. */
const DAY = new RegExp(
	`^(?:\\d{1,4}[-/.]\\d{1,2}[-/.]\\d{1,4}|\\d{1,2}[-/. ]?(?:${MONTHS})[a-z]*[-/., ]{0,2}\\d{2,4})(?:[ t,]+\\d{1,2}:\\d{2}.*)?$`,
	'i',
);
/** Words for "nothing here", which stand in a column of any sort. */
const NOTHING = /^(?:n\.?\/?a\.?|nil|null|none)$/i;

/** What stands in a cell; null when nothing does, or only a dash or a word for it. */
export function sortOf(cell: string): FileCellSort | null {
	const said = cell.trim().replace(/^'/, '');
	if (!/[\p{L}\p{N}]/u.test(said) || NOTHING.test(said)) return null;
	if (/^\d+$/.test(said)) return said.length < LONG_FROM ? 'digits' : 'long';
	if (readAmount(said)) return 'amount';
	if (DAY.test(said)) return 'day';
	return /\p{N}/u.test(said) ? 'mixed' : 'words';
}

/** What may stand in a column that holds one sort: 2 and 2.5, 12 and 12A, SR1001 and 1002, "Park Street" and "12 Park Street". */
const MAY_STAND: Readonly<Record<FileCellSort, readonly FileCellSort[]>> = {
	digits: ['digits', 'amount', 'mixed'],
	amount: ['amount', 'digits'],
	long: ['long', 'mixed'],
	day: ['day'],
	words: ['words', 'mixed'],
	mixed: ['mixed', 'words', 'long', 'digits'],
};

/**
 * What the first rows hold in each of so many columns. Only a row with all its cells shows what a column holds, since in a
 * shorter one a cell may stand under the wrong heading. A column is a filled one when hardly any row goes without it: the
 * square of their number is at most the number of all rows, so 1 of 3, 10 of 100 and 50 of 2,500.
 */
export function columnHabits(rows: readonly (readonly string[])[], columns: number, width: number): ColumnHabits {
	const found = Array.from({ length: columns }, () => ({ sorts: new Set<FileCellSort>(), rows: 0 }));
	for (const cells of rows)
		for (const [at, cell] of cells.entries()) {
			const column = found[at];
			if (!column || !cell.trim()) continue;
			column.rows += 1;
			const sort = cells.length === width ? sortOf(cell) : null;
			if (sort) column.sorts.add(sort);
		}
	const isFilled = (times: number) => times > 0 && (rows.length - times) ** 2 <= rows.length;
	return {
		sorts: found.map(({ sorts }) => [...sorts].sort()),
		filled: found.flatMap((column, at) => (isFilled(column.rows) ? [at] : [])),
	};
}

/** Whether each cell of a row is one its column may hold; a column nobody knows anything of may hold any. */
export const fitsItsColumns = (cells: readonly string[], { sorts }: ColumnHabits): boolean =>
	cells.every((cell, at) => {
		const holds = sorts[at] ?? [];
		const sort = sortOf(cell);
		return !sort || !holds.length || holds.some((one) => MAY_STAND[one].includes(sort));
	});

/** Whether a row that isn't blank has nothing in a column that nearly every row fills. */
export const lacksAFilledOne = (cells: readonly string[], { filled }: ColumnHabits): boolean =>
	cells.some((cell) => cell.trim()) && filled.some((at) => !cells[at]?.trim());
