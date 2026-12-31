import { firstValueFrom, type Observable } from 'rxjs';

import { callInTurn } from '@core/interceptors/request-flags';

import { waitAsked, waited } from './too-many-calls';

/** One page of a list, as the reader of it hands it over. */
export interface ListPart<Row> {
	rows: readonly Row[];
	/** How many rows the whole list holds now. */
	total: number;
}

/** How many times a list that changes under the reader is read from its start before the export is given up. */
export const LIST_READS = 3;

/** How many times in a row a page is asked for again after the API's "too many calls". */
export const TURNS_WAITED = 3;

/** How a list is read. */
export interface ListReading {
	/**
	 * An export's choice: when the API takes no more calls for now (429), the reader waits as long as the answer says and
	 * asks for the same page again. A screen leaves it out: somebody looking at an empty box is told at once.
	 *
	 * The page is free while the reader waits, so what the list is asked with is read once, before the first page.
	 */
	waits?: true;
}

/**
 * An export refused on the screen, before the server is asked for a file: a code in the shape the API refuses in, so
 * the same words are found for it (`refusalWords`).
 */
export class ExportRefusal extends Error {
	readonly error: { message: string };

	constructor(code: string) {
		super(code);
		this.error = { message: code };
	}
}

/**
 * Every row of a list that the server hands over a page at a time, in the list's own order, each row once. An export
 * asks for it, and a screen that needs a whole list to choose from, so neither holds one page only without a word:
 * - pages are read until as many rows as the list holds have come, however many a page takes;
 * - a row added above the reader's place pushes a row it has met on to the next page: that row is kept once, and the
 *   file is the list as it stood when the reading began;
 * - a row taken away moves one past the reader unseen, which shows in the count (fewer rows than there were, or a list
 *   that got shorter): the list is read again from its start, and after `LIST_READS` times the reading fails;
 * - a page that brings nothing new before the list's end, with nothing added, is no way forward either: read again, so
 *   the reading always ends;
 * - a page that can't be read fails with the server's own reason, for an export (`waits`) once waiting didn't help either.
 */
export async function everyRow<Row>(
	read: (page: number) => Promise<ListPart<Row>>,
	keyOf: (row: Row) => string,
	{ waits }: ListReading = {},
): Promise<Row[]> {
	const readPage = waits ? (page: number) => inTurn(() => read(page)) : read;
	for (let attempt = 1; attempt <= LIST_READS; attempt += 1) {
		const rows = await wholeList(readPage, keyOf);
		if (rows) return rows;
	}
	throw new ExportRefusal('list_changed');
}

/** What `ask` gives, asked again after each 429 a few times in a row; the last answer stands, whatever it is. */
async function inTurn<Answer>(ask: () => Promise<Answer>): Promise<Answer> {
	for (let turn = 1; turn <= TURNS_WAITED; turn += 1) {
		try {
			return await callInTurn(ask);
		} catch (error) {
			const wait = waitAsked(error);
			if (wait === null) throw error;
			await waited(wait);
		}
	}
	return ask();
}

/** The list read once from its start; null when rows left it meanwhile. */
async function wholeList<Row>(
	read: (page: number) => Promise<ListPart<Row>>,
	keyOf: (row: Row) => string,
): Promise<Row[] | null> {
	const met = new Map<string, Row>();
	let place = 0;
	let atStart: number | null = null;
	let before = 0;
	for (let page = 1; ; page += 1) {
		const { rows, total } = await read(page);
		atStart ??= total;
		if (total < before) return null;
		const grew = total > before;
		before = total;
		const known = met.size;
		for (const row of rows) if (!met.has(keyOf(row))) met.set(keyOf(row), row);
		place += rows.length;
		if (place >= total) return met.size >= atStart ? [...met.values()] : null;
		if (met.size === known && !grew) return null;
	}
}

/** `everyRow` for a list that answers `{ items, total }` and whose rows are told apart by their id. */
export function everyItem<Row extends { id: string }>(
	read: (page: number) => Observable<{ items: readonly Row[]; total: number }>,
	reading?: ListReading,
): Promise<Row[]> {
	return everyRow(
		async (page) => {
			const { items, total } = await firstValueFrom(read(page));
			return { rows: items, total };
		},
		(row) => row.id,
		reading,
	);
}
