import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createGunzip, createGzip } from 'node:zlib';

import { BadRequestException } from '@nestjs/common';
import {
	consoleModeNameSchema,
	indiaClock,
	indiaDay,
	type ConsoleModeName,
} from '@saha-textile/release-console-contracts';

import { keepPeople, ownPeople, withoutSecrets } from './move-people.js';
import { oneStep } from '../store/one-step.js';

/** This console's own move record, and the copy's note of where it came from: never carried from one to the other. */
export const OWN_TABLES: readonly string[] = ['console_move', 'move_source'];

/** A path as an SQL string. */
const quoted = (path: string) => `'${path.replaceAll("'", "''")}'`;

/** The tables a database holds (SQLite's own and the console's move records aside), sorted. */
export function tablesOf(db: DatabaseSync, schema = 'main'): string[] {
	return (
		db
			.prepare(
				`SELECT name FROM ${schema}.sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name`,
			)
			.all() as { name: string }[]
	)
		.map((r) => r.name)
		.filter((name) => !OWN_TABLES.includes(name));
}

/** How many rows each table holds. */
export function rowCounts(db: DatabaseSync, schema = 'main'): Record<string, number> {
	return Object.fromEntries(
		tablesOf(db, schema).map((t) => [
			t,
			Number((db.prepare(`SELECT COUNT(*) AS n FROM ${schema}."${t}"`).get() as { n: number }).n),
		]),
	);
}

/** Each linked agent (`environment/server`) and the last frame taken from it (ISO), or null. */
export function agentsOf(db: DatabaseSync, schema = 'main'): Record<string, string | null> {
	const rows = db
		.prepare(`SELECT environment, server, last_at FROM ${schema}.agents ORDER BY environment, server`)
		.all() as {
		environment: string;
		server: string;
		last_at: string | null;
	}[];
	return Object.fromEntries(rows.map((r) => [`${r.environment}/${r.server}`, r.last_at]));
}

/** A consistent copy of the open database, made at once (SQLite's VACUUM INTO). */
export function snapshot(db: DatabaseSync, path: string): void {
	db.exec(`VACUUM INTO ${quoted(path)}`);
}

/**
 * Readies a copy to leave: everybody's PIN, password, lock and passkeys go (move-people.ts), this console's move record
 * goes, and the copy notes which console made it, when, and where that console runs. Answers what it holds.
 */
export function prepareCopy(
	path: string,
	consoleId: string,
	at: string,
	runsOn: ConsoleModeName,
): { tables: Record<string, number>; agents: Record<string, string | null> } {
	const db = new DatabaseSync(path);
	try {
		// Overwrites what is taken out, instead of leaving it in the file's free space.
		db.exec('PRAGMA secure_delete = ON');
		withoutSecrets(db);
		db.exec(
			'DROP TABLE IF EXISTS console_move; CREATE TABLE move_source (console_id TEXT NOT NULL, made_at TEXT NOT NULL, runs_on TEXT);',
		);
		db.prepare('INSERT INTO move_source (console_id, made_at, runs_on) VALUES (?, ?, ?)').run(
			consoleId,
			at,
			runsOn,
		);
		return { tables: rowCounts(db), agents: agentsOf(db) };
	} finally {
		db.close();
	}
}

/** What a copy brought in says about itself, once checked. */
export interface CopyFacts {
	from: string;
	madeAt: string;
	/** Where the console that made it ran; null for a copy made before copies said so. */
	runsOn: ConsoleModeName | null;
	agents: Record<string, string | null>;
}

/** What a copy holds, read before it is brought in: its facts, its rows, and its version beside this console's. */
export interface CopyRead extends CopyFacts {
	tables: Record<string, number>;
	version: number;
	here: number;
}

const versionOf = (d: DatabaseSync) =>
	Number((d.prepare('PRAGMA user_version').get() as { user_version: number }).user_version);

/**
 * Reads a copy without bringing it in: an SQLite database that is whole, made by Move the console (its note of origin).
 * Plain words when it is not. A copy of another version is read too, so the screen can say so.
 */
export function readCopy(db: DatabaseSync, path: string): CopyRead {
	let copy: DatabaseSync;
	try {
		copy = new DatabaseSync(path, { readOnly: true });
	} catch {
		throw new BadRequestException('That file is not a copy of a console.');
	}
	try {
		let whole = '';
		try {
			whole = String((copy.prepare('PRAGMA quick_check').get() as { quick_check: string }).quick_check);
		} catch {
			// Not a database at all.
		}
		if (whole !== 'ok')
			throw new BadRequestException('That file is not a whole copy of a console; make a new one.');
		let source: { console_id: string; made_at: string; runs_on?: string | null } | undefined;
		try {
			source = copy.prepare('SELECT * FROM move_source').get() as typeof source;
		} catch {
			source = undefined;
		}
		if (!source) throw new BadRequestException('That file is not a copy made by Move the console.');
		let agents: Record<string, string | null> = {};
		try {
			agents = agentsOf(copy);
		} catch {
			// A copy from before the agents came: none to compare.
		}
		return {
			from: source.console_id,
			madeAt: source.made_at,
			runsOn: consoleModeNameSchema.safeParse(source.runs_on).data ?? null,
			agents,
			tables: rowCounts(copy),
			version: versionOf(copy),
			here: versionOf(db),
		};
	} finally {
		copy.close();
	}
}

/**
 * Checks a copy before it is brought in: whole, made by Move the console, and of the same version (the same tables,
 * column for column). Plain words when it is not.
 */
export function checkCopy(db: DatabaseSync, path: string): CopyFacts {
	const { from, madeAt, runsOn, agents, version, here } = readCopy(db, path);
	if (version !== here)
		throw new BadRequestException(
			`The copy comes from a console of another version (${version}, this one ${here}): update both to the same release first.`,
		);
	return { from, madeAt, runsOn, agents };
}

/** One agent this console holds newer figures for than the copy: its last frame here, and in the copy (or none). */
export interface NewerFigures {
	agent: string;
	here: string;
	copy: string | null;
}

/**
 * The agents this console holds newer figures for than the copy, each with both times. Bringing the copy in would
 * lose those figures, so it is refused unless the owner says to replace them.
 */
export function newerFigures(here: Record<string, string | null>, copy: Record<string, string | null>): NewerFigures[] {
	return Object.entries(here).flatMap(([agent, at]) => {
		const theirs = copy[agent] ?? null;
		if (at === null || (theirs !== null && Date.parse(theirs) >= Date.parse(at))) return [];
		return [{ agent, here: at, copy: theirs }];
	});
}

/** The same, in words: `staging/a (here 2026-12-06 15:30 India time, in the copy 2026-12-06 14:30 India time)`. */
export function newerHere(here: Record<string, string | null>, copy: Record<string, string | null>): string[] {
	const when = (at: string) => `${indiaDay(at)} ${indiaClock(at)} India time`;
	return newerFigures(here, copy).map(
		(n) => `${n.agent} (here ${when(n.here)}, in the copy ${n.copy === null ? 'none' : when(n.copy)})`,
	);
}

/** What a copy brought in: the rows of each table, and the id each of this console's people has now. */
export interface BroughtIn {
	tables: Record<string, number>;
	people: Map<string, string>;
}

/**
 * Replaces every table this console shares with the copy at `path` by the copy's rows, in one transaction; `state`
 * goes through `writeState`, and people keep the PINs and passkeys they have here (move-people.ts). `also` saves what
 * goes with it in the same transaction: the move's record and its audit line. Both get what this answers: the rows
 * brought in, and the id each of this console's people has now.
 */
export function replaceFrom(
	db: DatabaseSync,
	path: string,
	writeState: (copyJson: string | null) => void,
	also: (done: BroughtIn) => void = () => undefined,
): BroughtIn {
	db.exec(`ATTACH DATABASE ${quoted(path)} AS moved`);
	try {
		const theirs = new Set(tablesOf(db, 'moved'));
		const shared = tablesOf(db).filter((t) => theirs.has(t) && t !== 'state');
		const own = ownPeople(db);
		return oneStep(db, () => {
			const tables: Record<string, number> = {};
			for (const t of shared) {
				db.exec(`DELETE FROM main."${t}"`);
				tables[t] = Number(db.prepare(`INSERT INTO main."${t}" SELECT * FROM moved."${t}"`).run().changes);
			}
			const state = db.prepare('SELECT json FROM moved.state WHERE id = 1').get() as { json: string } | undefined;
			writeState(state?.json ?? null);
			const done = { tables, people: keepPeople(db, own) };
			also(done);
			return done;
		});
	} finally {
		db.exec('DETACH DATABASE moved');
	}
}

/** Compresses `from` into `to`; answers the compressed size and its SHA-256. */
export async function gzipTo(from: string, to: string): Promise<{ bytes: number; sha256: string }> {
	const hash = createHash('sha256');
	let bytes = 0;
	const count = new Transform({
		transform(chunk: Buffer, _enc, done) {
			hash.update(chunk);
			bytes += chunk.length;
			done(null, chunk);
		},
	});
	await pipeline(createReadStream(from), createGzip(), count, createWriteStream(to, { mode: 0o600 }));
	return { bytes, sha256: hash.digest('hex') };
}

/** Uncompresses `from` into `to`; a file that is not gzip is a plain refusal. */
export async function gunzipTo(from: string, to: string): Promise<void> {
	try {
		await pipeline(createReadStream(from), createGunzip(), createWriteStream(to, { mode: 0o600 }));
	} catch {
		throw new BadRequestException('The copy is not a compressed console copy.');
	}
}

/** A file's SHA-256. */
export async function sha256Of(path: string): Promise<string> {
	const hash = createHash('sha256');
	for await (const chunk of createReadStream(path)) hash.update(chunk as Buffer);
	return hash.digest('hex');
}
