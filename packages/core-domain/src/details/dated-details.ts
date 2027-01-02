import type { DetailChange, DetailRow } from '@saha-textile/contracts';

import { istDay } from '../days/days';

/** The details a row holds, without what every row says about itself. */
export type DetailFields<Row extends DetailRow> = Omit<Row, keyof DetailRow>;

/**
 * A day, and the moment up to which what was written down counts: a paper's own day and the moment of its issue. With
 * the paper's key a row that names it counts too, whenever it was written down.
 */
export interface DetailMoment {
	day: string;
	known: string;
	paper?: string;
}

/** Whether `row` stands over `other` for a day both hold for: the later day, and of one day the one recorded last. */
const standsOver = (row: DetailRow, other: DetailRow): boolean =>
	(row.from ?? '') === (other.from ?? '')
		? row.recordedAt >= other.recordedAt
		: (row.from ?? '') > (other.from ?? '');

/** The rows known at a moment whose day has come. */
export function rowsBy<Row extends DetailRow>(rows: readonly Row[], { day, known, paper }: DetailMoment): Row[] {
	return rows.filter(
		(row) =>
			(row.recordedAt <= known || (paper !== undefined && !!row.papers?.includes(paper))) &&
			(row.from === null || row.from <= day),
	);
}

/**
 * The row that holds on a day, as it was known at a moment: of the rows recorded by then, the latest one whose day has
 * come. A paper asks with its own day and the moment it was issued, so a row recorded later never reaches it, whatever
 * day that row is for; a leaf of a bill book typed in later asks with the leaf's day. What was asked before the first
 * row was recorded gets the first row: nothing older is known. Null only when there are no rows at all.
 */
export function detailOn<Row extends DetailRow>(rows: readonly Row[], when: DetailMoment): Row | null {
	let found: Row | null = null;
	for (const row of rowsBy(rows, when)) if (!found || standsOver(row, found)) found = row;
	return found ?? rows[0] ?? null;
}

/** The fields of a row, for the record that shows today's. */
export function detailFields<Row extends DetailRow>(row: Row): DetailFields<Row> {
	const { id: _i, from: _f, recordedAt: _a, recordedBy: _b, kind: _k, reason: _r, papers: _p, ...fields } = row;
	return fields;
}

/** The record with the details that held on a day, as they were known at a moment. */
export function withDetailsOn<Row extends DetailRow, Held extends object>(
	record: Held,
	rows: readonly Row[] | undefined,
	when: DetailMoment,
): Held {
	const row = detailOn(rows ?? [], when);
	return row ? { ...record, ...detailFields(row) } : record;
}

/** The record with the details that hold now: a row for a day to come takes over by itself on that day. */
export function withDetailsOf<Row extends DetailRow, Held extends object>(
	record: Held,
	rows: readonly Row[] | undefined,
	now: Date,
): Held {
	return withDetailsOn(record, rows, { day: istDay(now), known: now.toISOString() });
}

/** The rows still to come, the nearest first. */
export function detailsToCome<Row extends DetailRow>(rows: readonly Row[], today: string): Row[] {
	return rows.filter((row) => row.from !== null && row.from > today).sort((a, b) => (standsOver(a, b) ? 1 : -1));
}

/** What a change says of itself: which kind, its day, why, and the papers it still reaches. */
export type DetailAnswer = Pick<DetailChange, 'kind' | 'on' | 'reason' | 'putRight'>;
/** A save nobody was asked about: the details are put right from where they began. */
const PUT_RIGHT: DetailAnswer = { kind: 'slip', on: null, reason: '', putRight: [] };

/** Who writes a row, when, and the id it gets. */
export interface DetailWriter {
	by: string | null;
	now: Date;
	newId: () => string;
}

/**
 * The rows after a change, or why it can't be. The first change also writes down what was there before, held since ever.
 * A change on a day holds from that day; it may not lie before the day the present details hold from, because those had
 * begun by then. A typing mistake holds from the same day as the row it puts right.
 */
export function detailsAfter<Row extends DetailRow>(
	rows: readonly Row[],
	{ present, next, madeAt }: { present: DetailFields<Row>; next: DetailFields<Row>; madeAt: string },
	change: DetailAnswer,
	{ by, now, newId }: DetailWriter,
): { rows: Row[] } | { problem: 'detail_day_before_last'; since: string } {
	const at = now.toISOString();
	const first = {
		...present,
		id: newId(),
		from: null,
		recordedAt: madeAt,
		recordedBy: null,
		kind: 'first',
		reason: null,
	};
	const held = rows.length ? [...rows] : [first as unknown as Row];
	// Never null: there is at least the row just written.
	const today = detailOn(held, { day: istDay(now), known: at }) as Row;
	if (change.kind === 'day' && today.from && (change.on as string) < today.from)
		return { problem: 'detail_day_before_last', since: today.from };
	const row = {
		...next,
		id: newId(),
		from: change.kind === 'day' ? change.on : today.from,
		recordedAt: at,
		recordedBy: by,
		kind: change.kind,
		reason: change.reason || null,
		...(change.putRight.length ? { papers: change.putRight } : {}),
	};
	return { rows: [...held, row as unknown as Row] };
}

/** The rows without one that hasn't begun, or why it stays: once its day has come, papers may carry it. */
export function detailsWithout<Row extends DetailRow>(
	rows: readonly Row[],
	id: string,
	today: string,
): { rows: Row[]; undone: Row } | { problem: 'detail_row_unknown' | 'detail_has_begun' } {
	const undone = rows.find((row) => row.id === id);
	if (!undone) return { problem: 'detail_row_unknown' };
	if (undone.from === null || undone.from <= today) return { problem: 'detail_has_begun' };
	return { rows: rows.filter((row) => row !== undone), undone };
}

/** What a save writes: the rows, if the record keeps any, and the details it shows today. */
export interface DetailsSaved<Row extends DetailRow> {
	rows: Row[] | undefined;
	shown: DetailFields<Row>;
}

/**
 * The details a save leaves behind. Saved without an answer (nothing carries them yet) they only replace what was there,
 * as a typing mistake does where the record already keeps rows. Nothing changed: nothing is written down.
 */
export function detailsSaved<Row extends DetailRow>(
	rows: readonly Row[] | undefined,
	facts: { present: DetailFields<Row>; next: DetailFields<Row>; madeAt: string },
	change: DetailAnswer | null | undefined,
	writer: DetailWriter,
): DetailsSaved<Row> | { problem: 'detail_day_before_last'; since: string } {
	const held = rows?.length ? [...rows] : undefined;
	if (!detailsDiffer(facts.present, facts.next)) return { rows: held, shown: facts.next };
	if (!held && !change) return { rows: undefined, shown: facts.next };
	const made = detailsAfter(rows ?? [], facts, change ?? PUT_RIGHT, writer);
	if ('problem' in made) return made;
	const now = { day: istDay(writer.now), known: writer.now.toISOString() };
	return { rows: made.rows, shown: detailFields(detailOn(made.rows, now) as Row) };
}

/** Whether a save would change a detail: the same words with other spaces around them are the same detail. */
export function detailsDiffer(present: object, next: object): boolean {
	return changedDetails(present, next).length > 0;
}

/** The details a save would change, by name. */
export function changedDetails(present: object, next: object): string[] {
	const [was, is] = [present as Record<string, unknown>, next as Record<string, unknown>];
	const text = (value: unknown) =>
		typeof value === 'string' ? value.trim() : value == null ? '' : JSON.stringify(value);
	return Object.keys(is).filter((name) => text(was[name]) !== text(is[name]));
}
