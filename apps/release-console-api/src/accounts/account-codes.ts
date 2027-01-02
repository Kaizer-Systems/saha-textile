import { createHash, randomBytes } from 'node:crypto';

import { Injectable } from '@nestjs/common';
import {
	type AccountCode,
	type AccountCodeState,
	type AccountCodeView,
	type AccountDetails,
} from '@saha-textile/release-console-contracts';

import { JOIN_MINUTES, codeOf } from '../devices/device-joins.js';
import { ConsoleStore, newId } from '../store/console-store.js';

/** A joining code as the console keeps it: its code and link as hashes only. */
export interface CodeRow extends AccountDetails {
	id: string;
	kind: AccountCode['kind'];
	/** The account it makes (`join`), or whose PIN it gives again (`reset`). */
	account: string;
	/** Who made it, by name; null for the command on the console's own computer. */
	askedBy: string | null;
	until: number;
	openedAt: number | null;
	usedAt: number | null;
}

interface RawCode {
	id: string;
	kind: string;
	account_id: string;
	name: string;
	email: string;
	login: string;
	asked_by: string | null;
	until: number;
	opened_at: number | null;
	used_at: number | null;
}

const hashOf = (text: string) => createHash('sha256').update(text).digest('hex');
const COLUMNS = 'id, kind, account_id, name, email, login, asked_by, until, opened_at, used_at';

/**
 * The codes that let a person in: someone new, or a PIN given again (brief "Console Sign-in and Access"). One use, 5
 * minutes, like "Add another device". They are kept in the console's database, not in memory, so the command for a
 * forgotten PIN (reset-pin.ts), which runs beside the console's API, can make one too.
 */
@Injectable()
export class AccountCodes {
	constructor(private readonly store: ConsoleStore) {}

	/** A new code; an earlier one for the same person ends. `base` is the console's address the link opens. */
	make(
		kind: AccountCode['kind'],
		account: string,
		d: AccountDetails,
		askedBy: string | null,
		base: string,
		now = Date.now(),
	): AccountCode {
		const db = this.store.db();
		const id = newId();
		const token = randomBytes(32).toString('base64url');
		const code = codeOf();
		const until = now + JOIN_MINUTES * 60_000;
		this.store.step(() => {
			db.prepare('DELETE FROM account_codes WHERE until < ? OR email = ? COLLATE NOCASE').run(
				now - 60_000,
				d.email,
			);
			db.prepare(
				`INSERT INTO account_codes (id, kind, code_hash, token_hash, account_id, name, email, login, asked_by, until)
				 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
			).run(id, kind, hashOf(code), hashOf(token), account, d.name, d.email, d.login, askedBy, until);
		});
		return {
			id,
			name: d.name,
			kind,
			code,
			url: `${base}/join?a=${token}`,
			expiresAt: new Date(until).toISOString(),
		};
	}

	private where(clause: string, value: string): CodeRow | null {
		const r = this.store.db().prepare(`SELECT ${COLUMNS} FROM account_codes WHERE ${clause} = ?`).get(value) as
			RawCode | undefined;
		return r
			? {
					id: r.id,
					kind: r.kind === 'reset' ? 'reset' : 'join',
					account: r.account_id,
					name: r.name,
					email: r.email,
					login: r.login,
					askedBy: r.asked_by,
					until: r.until,
					openedAt: r.opened_at,
					usedAt: r.used_at,
				}
			: null;
	}

	/** The code a link holds, while it can still be used. */
	byToken(token: string, now = Date.now()): CodeRow | null {
		const c = this.where('token_hash', hashOf(token));
		return c && c.usedAt === null && c.until >= now ? c : null;
	}

	/** A typed code's link; null when it is nobody's. The link is made anew, so only its hash was ever kept. */
	tokenOf(code: string, now = Date.now()): string | null {
		const c = this.where('code_hash', hashOf(code));
		if (!c || c.usedAt !== null || c.until < now) return null;
		const token = randomBytes(32).toString('base64url');
		this.store.db().prepare('UPDATE account_codes SET token_hash = ? WHERE id = ?').run(hashOf(token), c.id);
		return token;
	}

	opened(id: string, now = Date.now()): void {
		this.store
			.db()
			.prepare('UPDATE account_codes SET opened_at = coalesce(opened_at, ?) WHERE id = ?')
			.run(now, id);
	}

	/** Uses the code: from now on it opens nothing. */
	use(id: string, now = Date.now()): void {
		this.store.db().prepare('UPDATE account_codes SET used_at = ? WHERE id = ?').run(now, id);
	}

	/** How far a code has got; one that is gone (ended, or replaced) has expired. */
	view(id: string, now = Date.now()): AccountCodeView {
		const c = this.where('id', id);
		const state: AccountCodeState = !c
			? 'expired'
			: c.usedAt !== null
				? 'joined'
				: c.until < now
					? 'expired'
					: c.openedAt !== null
						? 'opened'
						: 'waiting';
		return { state, expiresAt: new Date(c?.until ?? now).toISOString() };
	}

	end(id: string): void {
		this.store.db().prepare('DELETE FROM account_codes WHERE id = ? AND used_at IS NULL').run(id);
	}

	/** Ends every code of an account that is removed. */
	endOf(account: string): void {
		this.store.db().prepare('DELETE FROM account_codes WHERE account_id = ?').run(account);
	}

	/** Ends every open code: ten wrong codes were typed in a row. */
	endAll(): void {
		this.store.db().exec('DELETE FROM account_codes WHERE used_at IS NULL');
	}
}
