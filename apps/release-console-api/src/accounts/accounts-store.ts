import { Injectable } from '@nestjs/common';
import {
	type AccountDetails,
	type AccountPerson,
	type Me,
	type SignInMethod,
	signInMethodSchema,
} from '@saha-textile/release-console-contracts';

import { type SecretHash, secretHashSchema } from '../store/console-file.js';
import { ConsoleStore, newId, noteRemoved } from '../store/console-store.js';
import { type Who } from '../store/who.js';

/** An account as the console keeps it. */
export interface Account {
	id: string;
	/** Empty only for the console's first account, until its person says who they are. */
	name: string;
	email: string;
	login: string;
	/** Null after a move brought the account here without its PIN: a joining code sets one. */
	pin: SecretHash | null;
	password: SecretHash | null;
	preferred: SignInMethod;
	failures: number;
	lockedUntil: string | null;
	/** The own photo's version, new with every upload; null for the default picture. */
	photo: string | null;
	createdAt: string;
	lastSignIn: string | null;
}

interface RawAccount {
	id: string;
	name: string;
	email: string;
	login: string;
	pin: string | null;
	password: string | null;
	preferred: string;
	failures: number;
	locked_until: string | null;
	photo_version: string | null;
	created_at: string;
	last_sign_in: string | null;
}

const COLUMNS =
	'id, name, email, login, pin, password, preferred, failures, locked_until, photo_version, created_at, last_sign_in';
const secret = (text: string | null): SecretHash | null =>
	text === null ? null : secretHashSchema.parse(JSON.parse(text));
const fromRaw = (r: RawAccount): Account => ({
	id: r.id,
	name: r.name,
	email: r.email,
	login: r.login,
	pin: secret(r.pin),
	password: secret(r.password),
	preferred: signInMethodSchema.parse(r.preferred),
	failures: r.failures,
	lockedUntil: r.locked_until,
	photo: r.photo_version,
	createdAt: r.created_at,
	lastSignIn: r.last_sign_in,
});

export const personOf = (a: Account): AccountPerson => ({ id: a.id, name: a.name, photo: a.photo });
export const meOf = (a: Account): Me => ({ ...personOf(a), email: a.email, login: a.login });
/** As the audit names them; nobody while the first account has no name. */
export const whoOf = (a: Account): Who | null => (a.name === '' ? null : { id: a.id, name: a.name });

/** The accounts table of the console's own database (store/console-store.ts makes it). */
@Injectable()
export class AccountsStore {
	constructor(private readonly store: ConsoleStore) {}

	/** Oldest first: the console's first account comes first. */
	all(): Account[] {
		return (
			this.store
				.db()
				.prepare(`SELECT ${COLUMNS} FROM accounts ORDER BY created_at, rowid`)
				.all() as unknown as RawAccount[]
		).map(fromRaw);
	}

	get(id: string): Account | null {
		const r = this.store.db().prepare(`SELECT ${COLUMNS} FROM accounts WHERE id = ?`).get(id) as
			RawAccount | undefined;
		return r ? fromRaw(r) : null;
	}

	/** The account with this email or login ID, whatever its capitals and the spaces around it. */
	find(typed: string): Account | null {
		const id = typed.trim();
		if (id === '') return null;
		const r = this.store
			.db()
			.prepare(`SELECT ${COLUMNS} FROM accounts WHERE email = ? COLLATE NOCASE OR login = ? COLLATE NOCASE`)
			.get(id, id) as RawAccount | undefined;
		return r ? fromRaw(r) : null;
	}

	/** The console's first account while it still has no name (one PIN from before accounts, or a new console). */
	unnamed(): Account | null {
		return this.all().find((a) => a.name === '') ?? null;
	}

	/** What stops these details: another account's email or login ID. Null when they are free for `self`. */
	taken(d: Pick<AccountDetails, 'email' | 'login'>, self: string | null = null): string | null {
		const other = (typed: string) => {
			const a = this.find(typed);
			return a !== null && a.id !== self;
		};
		if (other(d.email)) return 'Another account uses that email.';
		return other(d.login) ? 'Another account uses that login ID.' : null;
	}

	insert(d: AccountDetails, pin: SecretHash | null, id = newId(), at = new Date().toISOString()): Account {
		this.store
			.db()
			.prepare('INSERT INTO accounts (id, name, email, login, pin, created_at) VALUES (?, ?, ?, ?, ?, ?)')
			.run(id, d.name, d.email, d.login, pin && JSON.stringify(pin), at);
		return this.get(id) as Account;
	}

	/** Name, email and login ID. */
	rename(id: string, d: AccountDetails): void {
		this.store
			.db()
			.prepare('UPDATE accounts SET name = ?, email = ?, login = ? WHERE id = ?')
			.run(d.name, d.email, d.login, id);
	}

	setPin(id: string, pin: SecretHash): void {
		this.store.db().prepare('UPDATE accounts SET pin = ? WHERE id = ?').run(JSON.stringify(pin), id);
	}

	/** Sets the password, or takes it away (the PIN then opens first again). */
	setPassword(id: string, password: SecretHash | null): void {
		this.store
			.db()
			.prepare(
				"UPDATE accounts SET password = ?, preferred = CASE WHEN ? THEN preferred ELSE 'pin' END WHERE id = ?",
			)
			.run(password && JSON.stringify(password), password ? 1 : 0, id);
	}

	setPreferred(id: string, method: SignInMethod): void {
		this.store.db().prepare('UPDATE accounts SET preferred = ? WHERE id = ?').run(method, id);
	}

	/** Wrong tries so far, and until when the account is locked. */
	setLock(id: string, failures: number, lockedUntil: string | null): void {
		this.store
			.db()
			.prepare('UPDATE accounts SET failures = ?, locked_until = ? WHERE id = ?')
			.run(failures, lockedUntil, id);
	}

	signedIn(id: string, at = new Date().toISOString()): void {
		this.store.db().prepare('UPDATE accounts SET last_sign_in = ? WHERE id = ?').run(at, id);
	}

	/** The own photo (a JPEG of 256 × 256), or null for the default picture. */
	setPhoto(id: string, photo: Buffer | null): void {
		this.store
			.db()
			.prepare('UPDATE accounts SET photo = ?, photo_version = ? WHERE id = ?')
			.run(photo, photo && newId(), id);
	}

	photo(id: string, version: string): Buffer | null {
		const r = this.store
			.db()
			.prepare('SELECT photo FROM accounts WHERE id = ? AND photo_version = ?')
			.get(id, version) as { photo: Uint8Array } | undefined;
		return r ? Buffer.from(r.photo) : null;
	}

	remove(id: string): void {
		const db = this.store.db();
		this.store.step(() => {
			db.prepare('DELETE FROM accounts WHERE id = ?').run(id);
			noteRemoved(db, id);
		});
	}
}
