import { expect } from 'vitest';

import type { ConsoleStore } from './console-store.js';

const STOPPED = 'the console stopped here';

const tablesOf = (store: ConsoleStore): string[] =>
	store
		.db()
		.prepare("SELECT name FROM main.sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
		.all()
		.map((t) => String(t['name']));

/** Everything the console keeps: every table of its database, row by row. */
export const everything = (store: ConsoleStore): Record<string, unknown[]> =>
	Object.fromEntries(
		tablesOf(store).map((t) => [t, store.db().prepare(`SELECT * FROM main."${t}" ORDER BY rowid`).all()]),
	);

/** Lets this many more rows be written, and fails the next one; `null` lets everything through again. */
function stopAfter(store: ConsoleStore, rows: number | null): void {
	const db = store.db();
	db.exec('CREATE TEMP TABLE IF NOT EXISTS stop_after (left_over INTEGER NOT NULL); DELETE FROM temp.stop_after;');
	for (const t of tablesOf(store))
		for (const what of ['INSERT', 'UPDATE', 'DELETE'])
			db.exec(`CREATE TEMP TRIGGER IF NOT EXISTS "stop_${t}_${what}" BEFORE ${what} ON main."${t}" BEGIN
				SELECT RAISE(ABORT, '${STOPPED}') FROM stop_after WHERE left_over = 0;
				UPDATE stop_after SET left_over = left_over - 1;
			END`);
	if (rows !== null) db.prepare('INSERT INTO temp.stop_after (left_over) VALUES (?)').run(rows);
}

/** One press on a console made for it. */
export interface Press {
	store: ConsoleStore;
	run: () => unknown;
}

/**
 * Does one thing again and again, each time on a console made for it: stopped before its first row, before its second,
 * and so on, until it goes through. Each time it was stopped, everything the console keeps must be as it was before the
 * press. Answers how many rows it writes, so that a test can say that there was more than one to stop between.
 */
export async function rowsOf(make: () => Press): Promise<number> {
	for (let rows = 0; ; rows += 1) {
		const { store, run } = make();
		const before = everything(store);
		stopAfter(store, rows);
		let failed: unknown = null;
		try {
			await run();
		} catch (err) {
			failed = err;
		}
		stopAfter(store, null);
		const after = everything(store);
		store.onModuleDestroy();
		if (failed === null) return rows;
		expect(failed).toMatchObject({ message: STOPPED });
		expect(after, `stopped after ${rows} of its rows`).toEqual(before);
	}
}
