import { createHash, randomBytes } from 'node:crypto';
import { chmodSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { z } from 'zod';

import { type Login, ROLES, normalId, pinMatches } from './logins.js';

/**
 * The portal's logins, wrong tries and open sessions: `logins.db`, beside the answers but a file of its own, so
 * clearing, moving or losing one never touches the other.
 *
 * One copy, like answers.db and for the same reason (store.ts): the program runs once, on its own disk. Losing the file
 * costs nobody anything but a new sign-in, because the server fills it from its settings at every start.
 *
 * Copies, and how each follows its source:
 * - `logins` follows the list in the release's settings (PORTAL_LOGINS): written again whole at every start, in one
 *   transaction (`match`). On the Mac, where that setting is not given, this file is the list itself;
 * - `sessions.login_id` is the login's own ID; a login that leaves the list, or whose PIN changes, takes its sessions
 *   with it in the same transaction.
 */

export const TRIES = 5;
export const LOCK_MS = 15 * 60_000;
export const IDLE_MS = 15 * 60_000;
export const SESSION_MS = 12 * 60 * 60_000;
/** The release check's own session (a machine that already passed Cloudflare Access): long enough to ask for each file. */
export const MACHINE_MS = 10 * 60_000;
/** Being used is written down at most this often. */
const NOTE_MS = 20_000;

const MIGRATIONS = [
	`CREATE TABLE IF NOT EXISTS logins (
		id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE, name TEXT NOT NULL,
		role TEXT NOT NULL CHECK (role IN ('developer', 'owner', 'ca')), pin TEXT NOT NULL,
		tries INTEGER NOT NULL DEFAULT 0, locked_until INTEGER NOT NULL DEFAULT 0);
	CREATE TABLE IF NOT EXISTS sessions (
		token TEXT PRIMARY KEY, login_id TEXT REFERENCES logins (id) ON DELETE CASCADE,
		started_at INTEGER NOT NULL, used_at INTEGER NOT NULL, ends_at INTEGER NOT NULL);`,
];

const loginRow = z.object({
	id: z.string(),
	email: z.string(),
	name: z.string(),
	role: z.enum(ROLES),
	pin: z.string(),
});
const doorRow = z.object({ pin: z.string(), tries: z.number(), locked_until: z.number() });
const sessionRow = z.object({ login_id: z.string().nullable(), used_at: z.number(), ends_at: z.number() });

/** What a request's session is: none, waiting for its PIN after 15 minutes without use, open, or the release check's. */
export type Session =
	| { kind: 'none' }
	| { kind: 'locked'; login: Login; idleLeft: 0 }
	| { kind: 'open'; login: Login; idleLeft: number }
	| { kind: 'machine' };

export type EnterResult =
	{ kind: 'open'; token: string } | { kind: 'wrong'; left: number } | { kind: 'locked'; until: number };

/** The database keeps only a hash of a session's token, so a copy of the file opens nothing. */
const stored = (token: string): string => createHash('sha256').update(token).digest('base64url');

export class LoginsStore {
	private constructor(private readonly db: DatabaseSync) {}

	/** Opens (and creates, readable by the owner only) `logins.db` in `dir`. */
	static open(dir: string): LoginsStore {
		mkdirSync(dir, { recursive: true, mode: 0o700 });
		const file = join(dir, 'logins.db');
		const db = new DatabaseSync(file);
		chmodSync(file, 0o600);
		db.exec(
			'PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000; PRAGMA foreign_keys = ON; PRAGMA temp_store = MEMORY;',
		);
		const version = z.object({ user_version: z.number() }).parse(db.prepare('PRAGMA user_version').get());
		for (let step = version.user_version; step < MIGRATIONS.length; step++) {
			db.exec('BEGIN IMMEDIATE');
			db.exec(`${MIGRATIONS[step]}\nPRAGMA user_version = ${step + 1};`);
			db.exec('COMMIT');
		}
		return new LoginsStore(db);
	}

	close(): void {
		this.db.close();
	}

	private tx<T>(work: () => T): T {
		this.db.exec('BEGIN IMMEDIATE');
		try {
			const result = work();
			this.db.exec('COMMIT');
			return result;
		} catch (error) {
			this.db.exec('ROLLBACK');
			throw error;
		}
	}

	/** Everyone who can sign in, by login ID. */
	all(): Login[] {
		return this.db
			.prepare('SELECT id, email, name, role, pin FROM logins ORDER BY id')
			.all()
			.map((row) => loginRow.parse(row));
	}

	/**
	 * Makes the file hold exactly `list`: new people in, changed ones replaced, removed ones out. Whoever's PIN changed
	 * or who left loses their open sessions, and a new PIN opens a locked login.
	 */
	match(list: readonly Login[]): void {
		this.tx(() => {
			const before = new Map(this.all().map((login) => [login.id, login]));
			const kept = new Set(list.map((login) => login.id));
			for (const id of before.keys())
				if (!kept.has(id)) this.db.prepare('DELETE FROM logins WHERE id = ?').run(id);
			// An email can pass from one login to another in the same list, so each is first moved out of the way.
			this.db.prepare("UPDATE logins SET email = 'moving:' || id").run();
			for (const { id, email, name, role, pin } of list) {
				this.db
					.prepare(
						`INSERT INTO logins (id, email, name, role, pin) VALUES (?, ?, ?, ?, ?)
						 ON CONFLICT (id) DO UPDATE SET email = excluded.email, name = excluded.name, role = excluded.role, pin = excluded.pin`,
					)
					.run(id, email, name, role, pin);
				const old = before.get(id);
				if (old !== undefined && old.pin !== pin) {
					this.db.prepare('UPDATE logins SET tries = 0, locked_until = 0 WHERE id = ?').run(id);
					this.db.prepare('DELETE FROM sessions WHERE login_id = ?').run(id);
				}
			}
		});
	}

	/** The login an email or a login ID belongs to, however it was typed. */
	find(typed: string): Login | null {
		const name = normalId(typed);
		const row = this.db
			.prepare('SELECT id, email, name, role, pin FROM logins WHERE id = ? OR email = ?')
			.get(name, name);
		return row === undefined ? null : loginRow.parse(row);
	}

	/** Until when a login is closed after five wrong PINs, or null while it is open. */
	lockedUntil(id: string, now: number): number | null {
		const row = doorRow.parse(this.db.prepare('SELECT pin, tries, locked_until FROM logins WHERE id = ?').get(id));
		return row.locked_until > now ? row.locked_until : null;
	}

	/**
	 * Tries a PIN. The fifth wrong one closes the login for 15 minutes; a right one opens a session, in place of the
	 * one this browser had. The try is counted in the same transaction it is judged in, so tries sent at once cannot
	 * slip past the fifth.
	 */
	enter(id: string, pin: string, now: number, replacing: string | null): EnterResult {
		return this.tx(() => {
			const door = doorRow.parse(
				this.db.prepare('SELECT pin, tries, locked_until FROM logins WHERE id = ?').get(id),
			);
			if (door.locked_until > now) return { kind: 'locked', until: door.locked_until };
			if (!pinMatches(pin, door.pin)) {
				const tries = door.tries + 1;
				const until = tries >= TRIES ? now + LOCK_MS : 0;
				this.db
					.prepare('UPDATE logins SET tries = ?, locked_until = ? WHERE id = ?')
					.run(until > 0 ? 0 : tries, until, id);
				return until > 0 ? { kind: 'locked', until } : { kind: 'wrong', left: TRIES - tries };
			}
			this.db.prepare('UPDATE logins SET tries = 0, locked_until = 0 WHERE id = ?').run(id);
			if (replacing !== null) this.end(replacing);
			return { kind: 'open', token: this.begin(id, now, SESSION_MS) };
		});
	}

	/** Opens a session for the release check, which Cloudflare Access has already let in by its service token. */
	enterMachine(now: number): string {
		return this.tx(() => this.begin(null, now, MACHINE_MS));
	}

	private begin(loginId: string | null, now: number, lasts: number): string {
		this.db.prepare('DELETE FROM sessions WHERE ends_at <= ?').run(now);
		const token = randomBytes(32).toString('base64url');
		this.db
			.prepare('INSERT INTO sessions (token, login_id, started_at, used_at, ends_at) VALUES (?, ?, ?, ?, ?)')
			.run(stored(token), loginId, now, now, now + lasts);
		return token;
	}

	/** Ends a session: the lock button. */
	end(token: string): void {
		this.db.prepare('DELETE FROM sessions WHERE token = ?').run(stored(token));
	}

	/** The session a cookie names. After 15 minutes without use it waits for its PIN; after 12 hours it is gone. */
	session(token: string | null, now: number): Session {
		if (token === null) return { kind: 'none' };
		const row = this.db
			.prepare('SELECT login_id, used_at, ends_at FROM sessions WHERE token = ?')
			.get(stored(token));
		if (row === undefined) return { kind: 'none' };
		const session = sessionRow.parse(row);
		if (session.ends_at <= now) return { kind: 'none' };
		if (session.login_id === null) return { kind: 'machine' };
		const login = loginRow.parse(
			this.db.prepare('SELECT id, email, name, role, pin FROM logins WHERE id = ?').get(session.login_id),
		);
		const idleLeft = session.used_at + IDLE_MS - now;
		return idleLeft > 0 ? { kind: 'open', login, idleLeft } : { kind: 'locked', login, idleLeft: 0 };
	}

	/** Notes that an open session is being used (written at most every 20 seconds). */
	used(token: string, now: number): void {
		this.db
			.prepare('UPDATE sessions SET used_at = ? WHERE token = ? AND used_at <= ?')
			.run(now, stored(token), now - NOTE_MS);
	}
}
