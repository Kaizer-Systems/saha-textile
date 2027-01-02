/** The most rows one exported file takes; `exports.ts` says what follows from it. */
export const EXPORT_ROWS_MAX = 20_000;

/** The largest request the export route takes: one file's rows as JSON. `exports.ts` says where 12 MB comes from. */
export const EXPORT_BODY_MAX_BYTES = 12 * 1024 * 1024;

/** What one PDF takes; `exports.ts` says where the figures come from. */
export const EXPORT_PDF_CELLS_MAX = 20_000;
export const EXPORT_PDF_ROWS_MAX_BYTES = 768 * 1024;

/** Kept free in a request for all that isn't a row: the title, the filters and forty columns with their headings. */
const HEAD_BYTES = 256 * 1024;

/** How much of a list one file takes. */
export interface ExportRoom {
	rows: number;
	/** The rows as JSON in UTF-8, each with the comma after it. */
	bytes: number;
}

/** The room in one file of a format with so many columns. The page cuts a list by it, and the API refuses more than it. */
export const exportRoom = (format: 'csv' | 'xlsx' | 'pdf', columns: number): ExportRoom =>
	format === 'pdf'
		? { rows: Math.floor(EXPORT_PDF_CELLS_MAX / columns), bytes: EXPORT_PDF_ROWS_MAX_BYTES }
		: { rows: EXPORT_ROWS_MAX, bytes: EXPORT_BODY_MAX_BYTES - HEAD_BYTES };

/** One of the files a list that is too long for one is written in: the rows from `from` up to, and without, `to`. */
export interface ExportPart {
	from: number;
	to: number;
	/** The day of its first and of its last row, in the list's own order; null for a list that doesn't run by day. */
	first: string | null;
	last: string | null;
	/** Where one day (or one group) fills more than a file: which of its entries stand in this one, counted from 1. */
	split: { from: number; to: number; of: number } | null;
}

/** What belongs together in a list. A row's day counts only while the rows run by it, from the oldest or the newest. */
export interface ExportOrder {
	days?: readonly (string | null)[] | undefined;
	groups?: readonly string[] | undefined;
}

/** How long a row is in the request: JSON in UTF-8, where a Bengali letter takes three bytes, and the comma after it. */
function bytesOf(row: object): number {
	const text = JSON.stringify(row);
	let bytes = text.length + 1;
	for (let at = 0; at < text.length; at += 1) {
		const code = text.charCodeAt(at);
		// The two halves of a letter beyond U+FFFF take four bytes together.
		if (code > 0x7f) bytes += code < 0x800 || (code >= 0xd800 && code < 0xe000) ? 1 : 2;
	}
	return bytes;
}

/** Whether every row has a day and the days only go one way: a list a person sorted by something else has none. */
function runsByDay(days: readonly (string | null)[]): days is readonly string[] {
	const each = (inOrder: (before: string, day: string) => boolean) =>
		days.every((day, at) => day !== null && (at === 0 || inOrder(days[at - 1] as string, day)));
	return each((before, day) => before <= day) || each((before, day) => before >= day);
}

/**
 * A list cut into files that each fit, with every row in exactly one of them and in the list's own order:
 * - whole days go into a file until the next day doesn't fit, so a file ends with a complete day and the next one starts
 *   with the day after it;
 * - a day that doesn't fit into a file of its own takes as many as it needs, and they hold that day alone: it starts a new
 *   file even when the one before has room, and the day after it starts a new file again.
 *
 * Groups stay whole the same way in a list without days, and rows with neither are cut between any two. A single row that
 * is over the room by itself gets a file of its own.
 */
export function exportParts(rows: readonly object[], room: ExportRoom, order: ExportOrder = {}): ExportPart[] {
	const days = order.days && runsByDay(order.days) ? order.days : null;
	const keys = days ?? order.groups;
	/** The length of all rows before each one, so a file's length is one subtraction. */
	const before = [0];
	for (const row of rows) before.push((before.at(-1) as number) + bytesOf(row));
	const fits = (from: number, to: number): boolean =>
		to - from === 1 || (to - from <= room.rows && (before[to] as number) - (before[from] as number) <= room.bytes);
	const parts: ExportPart[] = [];
	const add = (from: number, to: number, split: ExportPart['split'] = null) =>
		parts.push({
			from,
			to,
			first: days ? (days[from] as string) : null,
			last: days ? (days[to - 1] as string) : null,
			split,
		});
	/** The file being filled holds the rows from `from` up to `start`, the first row of the day looked at. */
	let from = 0;
	let start = 0;
	while (start < rows.length) {
		let end = start + 1;
		while (keys && end < rows.length && keys[end] === keys[start]) end += 1;
		if (from < start && !fits(from, end)) {
			add(from, start);
			from = start;
		}
		if (!fits(from, end)) {
			while (from < end) {
				let to = from + 1;
				while (to < end && fits(from, to + 1)) to += 1;
				add(from, to, { from: from - start + 1, to: to - start, of: end - start });
				from = to;
			}
		}
		start = end;
	}
	if (from < rows.length) add(from, rows.length);
	return parts;
}
