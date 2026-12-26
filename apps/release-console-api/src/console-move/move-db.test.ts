import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { afterEach, describe, expect, it } from 'vitest';

import {
	checkCopy,
	newerFigures,
	newerHere,
	prepareCopy,
	readCopy,
	replaceFrom,
	rowCounts,
	snapshot,
} from './move-db.js';
import { ConsoleStore } from '../store/console-store.js';

const stores: ConsoleStore[] = [];
afterEach(() => {
	for (const s of stores.splice(0)) s.onModuleDestroy();
	delete process.env['CONSOLE_DATA_DIR'];
});
function store(): { db: DatabaseSync; dir: string } {
	const dir = mkdtempSync(join(tmpdir(), 'release-console-move-db-'));
	process.env['CONSOLE_DATA_DIR'] = dir;
	const s = new ConsoleStore();
	stores.push(s);
	return { db: s.db(), dir };
}

describe('the copy’s database work', () => {
	it('checks a copy: there, whole, of the same version, made by Move the console', () => {
		const { db, dir } = store();
		expect(() => checkCopy(db, join(dir, 'missing.db'))).toThrow('That file is not a copy of a console.');
		writeFileSync(join(dir, 'text.db'), 'not a database at all, just words');
		expect(() => checkCopy(db, join(dir, 'text.db'))).toThrow('not a whole copy');
		// A plain database copy, not made by Move the console: no note of origin, or an empty one.
		snapshot(db, join(dir, 'plain.db'));
		expect(() => checkCopy(db, join(dir, 'plain.db'))).toThrow('not a copy made by Move the console');
		const empty = new DatabaseSync(join(dir, 'plain.db'));
		empty.exec('CREATE TABLE move_source (console_id TEXT NOT NULL, made_at TEXT NOT NULL)');
		empty.close();
		expect(() => checkCopy(db, join(dir, 'plain.db'))).toThrow('not a copy made by Move the console');
		snapshot(db, join(dir, 'copy.db'));
		prepareCopy(join(dir, 'copy.db'), 'c1', '2026-12-06T10:00:00.000Z', 'server');
		expect(checkCopy(db, join(dir, 'copy.db'))).toEqual({
			from: 'c1',
			madeAt: '2026-12-06T10:00:00.000Z',
			runsOn: 'server',
			agents: {},
		});
		const older = new DatabaseSync(join(dir, 'copy.db'));
		older.exec('PRAGMA user_version = 3');
		older.close();
		expect(() => checkCopy(db, join(dir, 'copy.db'))).toThrow('another version (3, this one');
		// Read anyway, so the screen can say it is of another version.
		expect(readCopy(db, join(dir, 'copy.db'))).toMatchObject({ from: 'c1', version: 3, here: 9 });
	});

	it('reads a copy made before copies said where they ran, or before the agents came', () => {
		const { db, dir } = store();
		snapshot(db, join(dir, 'old.db'));
		const old = new DatabaseSync(join(dir, 'old.db'));
		old.exec(
			"DROP TABLE agents; CREATE TABLE move_source (console_id TEXT NOT NULL, made_at TEXT NOT NULL); INSERT INTO move_source VALUES ('c0', 'then')",
		);
		old.close();
		const read = readCopy(db, join(dir, 'old.db'));
		expect(read).toMatchObject({ from: 'c0', madeAt: 'then', runsOn: null, agents: {} });
		expect(read.tables['agents']).toBeUndefined();
		expect(read.tables['audit']).toBe(0);
	});

	it('names each agent this console holds newer figures for', () => {
		const at = (h: number) => `2026-12-06T${String(h).padStart(2, '0')}:00:00.000Z`;
		expect(
			newerHere(
				{ 'staging/a': at(10), 'staging/b': at(9), 'staging/c': null, 'production/d': at(8) },
				{ 'staging/a': at(9), 'staging/b': at(9), 'staging/c': at(1) },
			),
		).toEqual([
			'staging/a (here 2026-12-06 15:30 India time, in the copy 2026-12-06 14:30 India time)',
			'production/d (here 2026-12-06 13:30 India time, in the copy none)',
		]);
		expect(newerFigures({ 'staging/a': at(10) }, {})).toEqual([{ agent: 'staging/a', here: at(10), copy: null }]);
	});

	it('replaces the tables in one transaction, and puts nothing in when the settings cannot be written', () => {
		const { db, dir } = store();
		db.prepare("INSERT INTO audit (at, project_id, action, detail) VALUES ('x', NULL, 'here', 'mine')").run();
		snapshot(db, join(dir, 'copy.db'));
		const copy = new DatabaseSync(join(dir, 'copy.db'));
		copy.exec(
			"DELETE FROM audit; INSERT INTO audit (at, project_id, action, detail) VALUES ('y', NULL, 'there', 'theirs')",
		);
		copy.close();
		expect(() =>
			replaceFrom(db, join(dir, 'copy.db'), () => {
				throw new Error('settings refused');
			}),
		).toThrow('settings refused');
		expect(rowCounts(db)['audit']).toBe(1);
		expect((db.prepare('SELECT action FROM audit').get() as { action: string }).action).toBe('here');
		let state: string | null = 'unset';
		expect(replaceFrom(db, join(dir, 'copy.db'), (json) => (state = json)).tables['audit']).toBe(1);
		expect(state).toBeNull();
		expect((db.prepare('SELECT action FROM audit').get() as { action: string }).action).toBe('there');
	});
});
