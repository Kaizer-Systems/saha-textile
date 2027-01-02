import type { DetailRow } from '@saha-textile/contracts';

import { dayBefore, istDay } from '../days/days';
import { rowsBy } from './dated-details';

/** An earlier name, or one that holds from a day to come, as the page lists it. */
export interface NameOverTime {
	id: string;
	/** What it was called then, of the names that changed. */
	names: string[];
	from: string | null;
	to: string | null;
	/** It holds from a day to come: it can still be taken back. */
	next: boolean;
	/** Who wrote the change down, and when: the change that ended an earlier name, or the one that begins the next. */
	by: string | null;
	at: string;
}

/**
 * The names of a record over time, the newest on top: each that doesn't hold today with the days it held, and since when
 * the present first name holds (null: from the start). A name put right holds from the same day as the wrong one, which
 * is left out: it was never a name of its own, and the edit log has it.
 */
export function namesOverTime<Row extends DetailRow>(
	rows: readonly Row[],
	namesOf: (row: Row) => readonly (string | null)[],
	now: Date,
): { since: string | null; rows: NameOverTime[] } {
	const today = istDay(now);
	const byDay = new Map<string, Row>();
	for (const row of [...rows].sort((a, b) => a.recordedAt.localeCompare(b.recordedAt)))
		byDay.set(row.from ?? '', row);
	const held = [...byDay.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([, row]) => row);
	const present = rowsBy(held, { day: today, known: now.toISOString() }).length - 1;

	const said = (name: string | null): name is string => !!name;
	const changed = (row: Row, beside: Row) => namesOf(row).filter((name, at) => name !== namesOf(beside)[at]);
	const listed = held.flatMap((row, at): NameOverTime[] => {
		if (at === present) return [];
		const next = at > present;
		const after = held[at + 1];
		const change = (next ? row : after) as Row;
		const names = changed(row, (next ? held[at - 1] : after) as Row).filter(said);
		if (!names.length && !next) return [];
		const to = after ? dayBefore(after.from as string) : null;
		// One that only loses a name says what it is called then.
		const called = names.length ? names : namesOf(row).filter(said);
		return [{ id: row.id, names: called, from: row.from, to, next, by: change.recordedBy, at: change.recordedAt }];
	});

	let since = present;
	while (since > 0 && namesOf(held[since - 1] as Row)[0] === namesOf(held[since] as Row)[0]) since -= 1;
	return { since: held[since]?.from ?? null, rows: listed.reverse() };
}
