import { randomBytes } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { Injectable, type OnModuleDestroy } from '@nestjs/common';
import { type AuditEntry, auditEntrySchema } from '@saha-textile/release-console-contracts';

import { type ConsoleFile, consoleFileSchema, emptyConsoleFile, oldLockSchema } from './console-file.js';
import { type Now, oneStep } from './one-step.js';
import { type Who, THE_CONSOLE, whoNow } from './who.js';

/** Where the console keeps its database: `CONSOLE_DATA_DIR`, or the Mac's Application Support folder. */
export function dataDir(): string {
	return process.env['CONSOLE_DATA_DIR'] ?? join(homedir(), 'Library', 'Application Support', 'Release Console');
}

/** Each step brings the database one version forward; the version is kept in `user_version`. */
const MIGRATIONS = [
	`CREATE TABLE state (id INTEGER PRIMARY KEY CHECK (id = 1), json TEXT NOT NULL);
	 CREATE TABLE audit (id INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT NOT NULL, project_id TEXT, action TEXT NOT NULL, detail TEXT NOT NULL);
	 CREATE INDEX audit_project ON audit (project_id, id);`,
	`CREATE TABLE samples (ts INTEGER NOT NULL, source TEXT NOT NULL, name TEXT NOT NULL, value REAL NOT NULL);
	 CREATE INDEX samples_lookup ON samples (source, name, ts);
	 CREATE TABLE runs (id TEXT PRIMARY KEY, kind TEXT NOT NULL, started_at TEXT NOT NULL, finished_at TEXT, status TEXT NOT NULL, json TEXT NOT NULL);`,
	`CREATE TABLE alerts (id INTEGER PRIMARY KEY AUTOINCREMENT, rule TEXT NOT NULL, subject TEXT NOT NULL, level TEXT NOT NULL, title TEXT NOT NULL, detail TEXT NOT NULL, fired_at TEXT NOT NULL, resolved_at TEXT);
	 CREATE INDEX alerts_open ON alerts (resolved_at, rule, subject);`,
	`CREATE TABLE requests (minute INTEGER NOT NULL, service TEXT NOT NULL, method TEXT NOT NULL, route TEXT NOT NULL, count INTEGER NOT NULL, e5 INTEGER NOT NULL, e4 INTEGER NOT NULL, buckets TEXT NOT NULL);
	 CREATE INDEX requests_minute ON requests (minute);`,
	`CREATE TABLE not_found (minute INTEGER NOT NULL, route TEXT NOT NULL, referrer TEXT NOT NULL, count INTEGER NOT NULL);
	 CREATE INDEX not_found_minute ON not_found (minute);`,
	`CREATE TABLE client_builds (minute INTEGER NOT NULL, service TEXT NOT NULL, build TEXT NOT NULL, installed INTEGER NOT NULL, count INTEGER NOT NULL);
	 CREATE INDEX client_builds_minute ON client_builds (minute);`,
	// Alerts can be acknowledged and snoozed (Servers Anywhere brief D2.6).
	`ALTER TABLE alerts ADD COLUMN acknowledged_at TEXT;
	 ALTER TABLE alerts ADD COLUMN snoozed_until TEXT;`,
	// Server agents (brief D1): each server's pinned public key, and its figures in three tiers
	// (30-second points for 24 hours, 5-minute points for 30 days, hourly points for 12 months).
	`CREATE TABLE agents (environment TEXT NOT NULL, server TEXT NOT NULL, public_key TEXT NOT NULL, enrolled_at TEXT NOT NULL, last_at TEXT, last_seq INTEGER, PRIMARY KEY (environment, server));
	 CREATE TABLE fleet_samples (tier INTEGER NOT NULL, ts INTEGER NOT NULL, agent TEXT NOT NULL, source TEXT NOT NULL, name TEXT NOT NULL, value REAL NOT NULL);
	 CREATE INDEX fleet_samples_lookup ON fleet_samples (agent, tier, source, name, ts);`,
	// Accounts (brief "Console Sign-in and Access", 25 Dec 2026), the codes that let people in, and who did each thing.
	`CREATE TABLE accounts (id TEXT PRIMARY KEY, name TEXT NOT NULL, email TEXT NOT NULL, login TEXT NOT NULL, pin TEXT, password TEXT, preferred TEXT NOT NULL DEFAULT 'pin', failures INTEGER NOT NULL DEFAULT 0, locked_until TEXT, photo BLOB, photo_version TEXT, created_at TEXT NOT NULL, last_sign_in TEXT);
	 CREATE UNIQUE INDEX accounts_email ON accounts (email COLLATE NOCASE);
	 CREATE UNIQUE INDEX accounts_login ON accounts (login COLLATE NOCASE);
	 CREATE TABLE account_codes (id TEXT PRIMARY KEY, kind TEXT NOT NULL, code_hash TEXT NOT NULL, token_hash TEXT NOT NULL, account_id TEXT NOT NULL, name TEXT NOT NULL, email TEXT NOT NULL, login TEXT NOT NULL, asked_by TEXT, until INTEGER NOT NULL, opened_at INTEGER, used_at INTEGER);
	 CREATE TABLE removed (id TEXT PRIMARY KEY, at TEXT NOT NULL);
	 ALTER TABLE audit ADD COLUMN account_id TEXT;
	 ALTER TABLE audit ADD COLUMN who TEXT;`,
];

/** One line of an older audit file; a damaged one is left out. */
function legacyLine(line: string): AuditEntry[] {
	try {
		return [auditEntrySchema.parse(JSON.parse(line))];
	} catch {
		return [];
	}
}

/** Notes an account or a device as removed, so a copy of the console made before that does not bring it back. */
export const noteRemoved = (db: DatabaseSync, id: string): void => {
	db.prepare('INSERT OR REPLACE INTO removed (id, at) VALUES (?, ?)').run(id, new Date().toISOString());
};

/** An id nobody can guess: an account's, a device's, a code's. */
export const newId = (): string => randomBytes(16).toString('base64url');

/**
 * The console's own database: one SQLite file (`console.db`) in the data folder, readable by the
 * owner only. It holds projects, key links (never key values), the accounts with their PINs' hashes, the
 * audit trail, stats history and run history. A first start imports an older `console.json` and
 * `audit.jsonl`, then renames them.
 */
@Injectable()
export class ConsoleStore implements OnModuleDestroy {
	private readonly dir = dataDir();
	private handle: DatabaseSync | null = null;
	private cache: ConsoleFile | null = null;
	/** The parts of the console whose own tables are there. */
	private readonly made = new Set<string>();

	/** The open database, created and brought up to date on first use. */
	db(): DatabaseSync {
		if (this.handle) return this.handle;
		mkdirSync(this.dir, { recursive: true, mode: 0o700 });
		const file = join(this.dir, 'console.db');
		const db = new DatabaseSync(file);
		chmodSync(file, 0o600);
		db.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000; PRAGMA foreign_keys = ON;');
		// One version at a time, each whole. The version is read inside its step: the command for a forgotten PIN can
		// start at the same moment as the console's API.
		const forward = (): boolean => {
			const { user_version: v } = db.prepare('PRAGMA user_version').get() as { user_version: number };
			const next = MIGRATIONS[v];
			if (next === undefined) return false;
			db.exec(next);
			db.exec(`PRAGMA user_version = ${v + 1}`);
			return true;
		};
		while (oneStep(db, forward));
		this.handle = db;
		this.importLegacy(db);
		this.adoptOldLock(db);
		return db;
	}

	onModuleDestroy(): void {
		this.handle?.close();
		this.handle = null;
		this.made.clear();
	}

	/** Everything one press saves, as one step (one-step.ts): the change, its audit line, every table it touches. */
	step<T>(work: () => Now<T>): Now<T> {
		return oneStep(this.db(), work);
	}

	/**
	 * Refuses to go on inside a step. A PIN is checked before one: a wrong try is counted also when nothing else is
	 * saved, and the step would take the count back with it.
	 */
	apart(): void {
		if (this.db().isTransaction) throw new Error('Check the PIN before the step, not in it.');
	}

	/** The database with a part's own tables in it, made on first use, and again after a step that made them failed. */
	tables(part: string, make: (db: DatabaseSync) => void): DatabaseSync {
		const db = this.db();
		if (this.made.has(part)) return db;
		oneStep(db, () => make(db));
		if (!db.isTransaction) this.made.add(part);
		return db;
	}

	/** The state; what a step has written of it is remembered only once the step is kept. */
	read(): ConsoleFile {
		if (this.cache) return this.cache;
		const db = this.db();
		const row = db.prepare('SELECT json FROM state WHERE id = 1').get() as { json: string } | undefined;
		const file = row ? consoleFileSchema.parse(JSON.parse(row.json)) : emptyConsoleFile();
		if (!db.isTransaction) this.cache = file;
		return file;
	}

	write(next: ConsoleFile): void {
		const parsed = consoleFileSchema.parse(next);
		this.db()
			.prepare('INSERT INTO state (id, json) VALUES (1, ?) ON CONFLICT (id) DO UPDATE SET json = excluded.json')
			.run(JSON.stringify(parsed));
		this.cache = null;
	}

	/** Changes the state as it is now: read and written in one step. */
	update(change: (file: ConsoleFile) => ConsoleFile): ConsoleFile {
		return this.step(() => {
			this.write(change(structuredClone(this.read())));
			return this.read();
		});
	}

	/**
	 * Writes one line of the audit. Who did it is the person whose request is running (who.ts), or the console itself for
	 * its own timers and its servers' agents; `null` names nobody (the first account before it has a name). The name is
	 * kept as it was that day, on purpose: a person renamed or removed later stays in the audit as they were.
	 */
	audit(projectId: string | null, action: string, detail: string, who: Who | null = whoNow() ?? THE_CONSOLE): void {
		this.db()
			.prepare('INSERT INTO audit (at, project_id, action, detail, account_id, who) VALUES (?, ?, ?, ?, ?, ?)')
			.run(new Date().toISOString(), projectId, action, detail, who?.id ?? null, who?.name ?? null);
	}

	/**
	 * Newest first; one project's entries, or every entry when `projectId` is null. With an `action`, the newest of that
	 * action alone, however many other lines came after them.
	 */
	auditEntries(projectId: string | null, limit = 500, action: string | null = null): AuditEntry[] {
		const asked = [
			['a.project_id = ?', projectId],
			['a.action = ?', action],
		].filter((one): one is [string, string] => one[1] !== null);
		const rows = this.db()
			.prepare(
				`SELECT a.at, a.project_id, a.action, a.detail, a.account_id, a.who, p.photo_version
				 FROM audit a LEFT JOIN accounts p ON p.id = a.account_id
				 ${asked.length ? `WHERE ${asked.map(([is]) => is).join(' AND ')}` : ''} ORDER BY a.id DESC LIMIT ?`,
			)
			.all(...asked.map(([, value]) => value), limit) as {
			at: string;
			project_id: string | null;
			action: string;
			detail: string;
			account_id: string | null;
			who: string | null;
			photo_version: string | null;
		}[];
		return rows.flatMap((r) => {
			const parsed = auditEntrySchema.safeParse({
				at: r.at,
				projectId: r.project_id,
				action: r.action,
				detail: r.detail,
				who: r.who === null ? null : { id: r.account_id, name: r.who, photo: r.photo_version },
			});
			return parsed.success ? [parsed.data] : [];
		});
	}

	/** Moves an older file-based console into the database once, keeping the old files renamed. */
	private importLegacy(db: DatabaseSync): void {
		const jsonFile = join(this.dir, 'console.json');
		const auditFile = join(this.dir, 'audit.jsonl');
		const hasState = db.prepare('SELECT 1 FROM state WHERE id = 1').get() !== undefined;
		if (!hasState && existsSync(jsonFile)) {
			const json = readFileSync(jsonFile, 'utf8');
			if (consoleFileSchema.safeParse(JSON.parse(json)).success) {
				// As it is: its PIN is still in it, for adoptOldLock.
				db.prepare('INSERT INTO state (id, json) VALUES (1, ?)').run(json);
				renameSync(jsonFile, `${jsonFile}.imported`);
			}
		}
		if (existsSync(auditFile)) {
			const lines = readFileSync(auditFile, 'utf8').split('\n').flatMap(legacyLine);
			const there = db.prepare('SELECT 1 FROM audit WHERE at = ? AND action = ? AND detail = ?');
			const insert = db.prepare('INSERT INTO audit (at, project_id, action, detail) VALUES (?, ?, ?, ?)');
			oneStep(db, () => {
				const [first] = lines;
				// All of them came in at an earlier start, which stopped before the file had its new name.
				if (first && there.get(first.at, first.action, first.detail)) return;
				for (const e of lines) insert.run(e.at, e.projectId, e.action, e.detail);
			});
			renameSync(auditFile, `${auditFile}.imported`);
		}
	}

	/**
	 * Before accounts the console had one PIN for everybody, kept in its state. Once, that PIN, its password and its lock
	 * become the console's first account, still without a name: the lock screen asks for it after the PIN ("One more
	 * step: make this PIN yours."). They leave the state in the same transaction, so nothing keeps a second copy.
	 */
	private adoptOldLock(db: DatabaseSync): void {
		oneStep(db, () => {
			const row = db.prepare('SELECT json FROM state WHERE id = 1').get() as { json: string } | undefined;
			if (!row) return;
			const state: unknown = JSON.parse(row.json);
			const old = oldLockSchema.parse(state);
			if (!old.pin) return;
			if (!db.prepare('SELECT 1 FROM accounts').get())
				db.prepare(
					`INSERT INTO accounts (id, name, email, login, pin, password, preferred, failures, locked_until, created_at)
					 VALUES (?, '', '', '', ?, ?, ?, ?, ?, ?)`,
				).run(
					newId(),
					JSON.stringify(old.pin),
					old.password && JSON.stringify(old.password),
					old.preferred,
					old.lock.failures,
					old.lock.lockedUntil,
					new Date().toISOString(),
				);
			db.prepare('UPDATE state SET json = ? WHERE id = 1').run(JSON.stringify(consoleFileSchema.parse(state)));
		});
	}
}
