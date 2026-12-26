import { ConflictException } from '@nestjs/common';

import type { DatabaseSync, SQLInputValue } from 'node:sqlite';

/*
 * People when the console moves (brief "Console Sign-in and Access", 25 Dec 2026): names, emails, login IDs, pictures
 * and devices go along; PINs, passwords and passkeys never do. A person known to both consoles keeps the PIN, password,
 * lock and passkeys they have on the one they are brought into; everyone else sets theirs with a joining code.
 */

type Row = Record<string, SQLInputValue> & { id: string };
interface PersonRow extends Row {
	email: string;
	login: string;
}

/** What `replaceFrom` keeps of this console, read before the copy's rows take its tables. */
export interface OwnPeople {
	accounts: PersonRow[];
	/** The devices whose passkeys were made for this console. */
	passkeys: Row[];
	/** Accounts and devices removed here: a copy made before that does not bring them back. */
	removed: Row[];
}

const has = (db: DatabaseSync, table: string) =>
	db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(table) !== undefined;

/** Takes the PINs, passwords, locks, joining codes and passkeys out of a copy that is about to leave. */
export function withoutSecrets(copy: DatabaseSync): void {
	copy.exec(
		`UPDATE accounts SET pin = NULL, password = NULL, preferred = 'pin', failures = 0, locked_until = NULL;
		 DELETE FROM account_codes;`,
	);
	if (has(copy, 'devices'))
		copy.exec(
			`UPDATE devices SET credential_id = NULL, public_key = NULL, alg = NULL, sign_count = 0, transports = '[]',
			 rp_id = NULL, proof = 'Its passkey stayed on the other console: add this device again'
			 WHERE credential_id IS NOT NULL`,
		);
}

export function ownPeople(db: DatabaseSync): OwnPeople {
	const rows = (sql: string) => db.prepare(sql).all() as unknown[];
	return {
		accounts: rows('SELECT * FROM accounts ORDER BY created_at, rowid') as PersonRow[],
		passkeys: has(db, 'devices') ? (rows('SELECT * FROM devices WHERE credential_id IS NOT NULL') as Row[]) : [],
		removed: rows('SELECT * FROM removed') as Row[],
	};
}

const put = (db: DatabaseSync, table: string, row: Row) => {
	const columns = Object.keys(row);
	db.prepare(
		`INSERT OR REPLACE INTO ${table} (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`,
	).run(...Object.values(row));
};
const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** Who each of this console's people is in the copy: by id, else by email, else by login ID; nobody twice. */
function matched(own: PersonRow[], theirs: PersonRow[]): Map<string, string> {
	const to = new Map<string, string>();
	const taken = new Set<string>();
	const by = (is: (mine: PersonRow, other: PersonRow) => boolean) => {
		for (const mine of own) {
			const other = to.has(mine.id) ? undefined : theirs.find((t) => !taken.has(t.id) && is(mine, t));
			if (!other) continue;
			to.set(mine.id, other.id);
			taken.add(other.id);
		}
	};
	by((mine, other) => mine.id === other.id);
	by((mine, other) => same(mine.email, other.email));
	by((mine, other) => same(mine.login, other.login));
	return to;
}

/**
 * After the copy's rows are in, within the same transaction: gives this console's own people back their PIN, password,
 * lock and passkeys, keeps the ones the copy does not know, and leaves out whoever was removed on either console.
 * Answers the id each of this console's people has now, for the sessions that are open.
 */
export function keepPeople(db: DatabaseSync, own: OwnPeople): Map<string, string> {
	for (const r of own.removed) put(db, 'removed', r);
	const removed = 'SELECT id FROM removed';
	db.exec(`DELETE FROM accounts WHERE id IN (${removed})`);
	const gone = new Set((db.prepare(removed).all() as { id: string }[]).map((r) => r.id));
	const mine = own.accounts.filter((a) => !gone.has(a.id));
	const theirs = db.prepare('SELECT id, email, login FROM accounts').all() as unknown as PersonRow[];
	const to = matched(mine, theirs);
	for (const a of mine) {
		const now = to.get(a.id);
		if (now) {
			db.prepare(
				`UPDATE accounts SET pin = ?, password = ?, preferred = ?, failures = ?, locked_until = ?,
				 last_sign_in = coalesce(?, last_sign_in) WHERE id = ?`,
			).run(
				...(['pin', 'password', 'preferred', 'failures', 'locked_until', 'last_sign_in'].map(
					(c) => a[c],
				) as SQLInputValue[]),
				now,
			);
		} else if (a['pin'] !== null) {
			const other = theirs.find((t) => same(t.email, a.email) || same(t.login, a.login));
			if (other)
				throw new ConflictException(
					`Two people here have the email or the login ID of one person in the copy (${other.login}). Change one of them on their Profile first.`,
				);
			put(db, 'accounts', a);
		}
	}
	for (const d of own.passkeys)
		if (!gone.has(d.id))
			put(db, 'devices', { ...d, account_id: to.get(d['account_id'] as string) ?? d['account_id'] } as Row);
	if (has(db, 'devices'))
		db.exec(`DELETE FROM devices WHERE id IN (${removed}) OR account_id NOT IN (SELECT id FROM accounts)`);
	return to;
}
