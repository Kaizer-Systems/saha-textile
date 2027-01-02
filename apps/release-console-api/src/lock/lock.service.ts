import { randomBytes, randomInt, timingSafeEqual } from 'node:crypto';

import { ConflictException, ForbiddenException, Injectable, UnauthorizedException } from '@nestjs/common';
import type {
	AccountDetails,
	LockStatus,
	SignInMethod,
	SignInView,
	Unlock,
} from '@saha-textile/release-console-contracts';

import { hashPin, pinMatches } from './pin-hash.js';
import { type Account, AccountsStore, meOf, personOf, whoOf } from '../accounts/accounts-store.js';
import { ConsoleStore } from '../store/console-store.js';
import { type Who } from '../store/who.js';

export const MAX_TRIES = 5;
export const LOCK_MINUTES = 15;
/** A session opened with the PIN or the password ends after 15 idle minutes (Servers Anywhere brief D4). */
export const IDLE_MINUTES = 15;
/** A session opened with a device's passkey lasts 12 hours. */
export const PASSKEY_HOURS = 12;
/** A passkey device check gives a one-time code that the change sends in place of the PIN, within 2 minutes. */
export const CHECK_SECONDS = 120;

/** Whether two codes are the same, in constant time. */
function same(given: string, code: string): boolean {
	const a = Buffer.from(given);
	return a.length === code.length && timingSafeEqual(a, Buffer.from(code));
}

/** How a session was opened, and on which device when the device is known. */
export type SignInWay = 'pin' | 'passkey';
interface Session {
	/** Whose session it is. */
	account: string;
	since: number;
	last: number;
	way: SignInWay;
	device: string | null;
	/** The device's own passkey proved it (a passkey sign-in, check or new passkey); a PIN browser only says it. */
	proven: boolean;
}

/** What the audit says a session was opened with. */
const WITH: Record<'pin' | 'password', string> = { pin: 'the PIN', password: 'the password' };

/**
 * The console's lock, one for each account (brief "Console Sign-in and Access", 25 Dec 2026). Five wrong tries lock that
 * account for 15 minutes while the others still sign in, and the lock survives a restart because it is kept in the
 * console's database. Sessions live in memory only, so restarting the local API locks the console: one opened with the
 * PIN or the password ends after 15 idle minutes, one opened with a device's passkey after 12 hours.
 *
 * Every change is confirmed again (the device check): with the person's own PIN or password, or with a one-time code
 * that a passkey check on the same session gave (brief D4), so each change route reads one `pin` field whichever was used.
 */
@Injectable()
export class LockService {
	private readonly sessions = new Map<string, Session>();
	/** Per session, the one-time code its last passkey check gave, until it is used or expires. */
	private readonly checks = new Map<string, { code: string; until: number }>();
	/** Per session, a passkey code a project setting used: good for that save's other requests until it expires. */
	private readonly settingCodes = new Map<string, { code: string; until: number }>();
	/** Told of every confirmed change: the device it came from (when known) and what it was. */
	private readonly confirmed: ((device: string | null, what: string) => void)[] = [];

	constructor(
		private readonly store: ConsoleStore,
		private readonly accounts: AccountsStore = new AccountsStore(store),
	) {}

	status(session: string | undefined): LockStatus {
		const first = this.accounts.unnamed();
		const mine = this.accountOf(session) ?? first;
		return {
			pinSet: this.accounts.all().length > 0,
			named: !first,
			unlocked: this.valid(session),
			...this.lockOf(mine),
			account: mine && mine.name !== '' ? meOf(mine) : null,
		};
	}

	/** An account's own lock, and the ways it can be opened. */
	private lockOf(a: Account | null) {
		const lockedUntil = a && this.lockedUntil(a);
		return {
			passwordSet: !!a?.password,
			preferred: a?.password ? a.preferred : ('pin' as const),
			lockedUntil,
			triesLeft: lockedUntil ? 0 : MAX_TRIES - (a?.failures ?? 0),
		};
	}

	private viewOf(a: Account): SignInView {
		return { account: personOf(a), pinSet: !!a.pin, ...this.lockOf(a) };
	}

	/** The sign-in's first step: whose email or login ID this is, or null. */
	find(typed: string): SignInView | null {
		const a = this.accounts.find(typed);
		return a && this.viewOf(a);
	}

	/** The same for an account already found: its tries and its lock now. */
	view(account: string): SignInView | null {
		const a = this.accounts.get(account);
		return a && this.viewOf(a);
	}

	/** A new console's first PIN: it makes the first account, which is given its name next. */
	setup(pin: string): string {
		if (this.accounts.all().length) throw new ConflictException('A PIN is set already. Change it in your Profile.');
		const hash = hashPin(pin);
		return this.store.step(() => {
			const a = this.accounts.insert({ name: '', email: '', login: '' }, hash);
			this.store.audit(null, 'pin-set', 'The console’s first PIN was set', null);
			return this.open('pin', null, a.id);
		});
	}

	/** The first account says who it is: its PIN, password and devices stay as they are. */
	nameFirst(session: string | undefined, details: AccountDetails): void {
		const a = this.accountOf(session);
		if (!a) throw new UnauthorizedException('Unlock first.');
		if (a.name !== '') throw new ConflictException('This account has its name already. Change it in your Profile.');
		this.store.step(() => {
			this.accounts.rename(a.id, details);
			this.store.audit(
				null,
				'account-added',
				`${details.name} (${details.login}) · the console’s first account`,
				{ id: a.id, name: details.name },
			);
		});
	}

	/** The account a sign-in is for: the one its first step found, or the only one there is while it has no name. */
	private signingIn(given: Unlock): Account {
		const a = given.account === null ? this.accounts.unnamed() : this.accounts.get(given.account);
		if (a) return a;
		if (!this.accounts.all().length) throw new ConflictException('Set a PIN first.');
		throw new UnauthorizedException('Enter your email or login ID first.');
	}

	/** The PIN or the password; wrong tries of either count toward the same lock, the account's own. */
	unlock(input: Unlock | string): string {
		this.store.apart();
		const given = typeof input === 'string' ? { account: null, pin: input } : input;
		const a = this.signingIn(given);
		if (this.lockedUntil(a)) throw new ForbiddenException('Locked after too many wrong tries.');
		if (this.matches(a, given))
			return this.store.step(() => {
				this.accounts.setLock(a.id, 0, null);
				this.store.audit(
					null,
					'unlock',
					`Signed in with ${'pin' in given ? WITH.pin : WITH.password}`,
					whoOf(a),
				);
				return this.open('pin', null, a.id);
			});
		throw new UnauthorizedException(this.wrong(a, 'unlock-failed', ''));
	}

	/** True when the PIN or the password matches the account's stored hash. */
	private matches(a: Account, given: { pin: string } | { password: string }): boolean {
		if ('pin' in given) return !!a.pin && pinMatches(given.pin, a.pin);
		return !!a.password && pinMatches(given.password, a.password);
	}

	/** One more wrong try on an account; the fifth locks it. Says what to answer. */
	private wrong(a: Account, action: string, where: string): string {
		const failures = a.failures + 1;
		const out = failures >= MAX_TRIES;
		this.store.step(() => {
			this.accounts.setLock(
				a.id,
				out ? 0 : failures,
				out ? new Date(Date.now() + LOCK_MINUTES * 60_000).toISOString() : null,
			);
			this.store.audit(
				null,
				out ? 'locked-out' : action,
				out
					? `Locked for ${LOCK_MINUTES} minutes`
					: `Wrong PIN or password${where}, try ${failures} of ${MAX_TRIES}`,
				whoOf(a),
			);
		});
		return out ? 'Locked after too many wrong tries.' : 'Wrong PIN or password.';
	}

	/** Sets or changes the person's own password; their PIN is required. */
	setPassword(session: string | undefined, pin: string, password: string): void {
		const a = this.confirm(session, pin, 'set the password');
		const hash = hashPin(password);
		this.store.step(() => {
			this.accounts.setPassword(a.id, hash);
			this.store.audit(null, 'password-set', 'A password was set', whoOf(a));
		});
	}

	/** Removes the password; the PIN stays the way in. */
	removePassword(session: string | undefined, pin: string): void {
		const a = this.confirm(session, pin, 'remove the password');
		this.store.step(() => {
			this.accounts.setPassword(a.id, null);
			this.store.audit(null, 'password-removed', 'The password was removed', whoOf(a));
		});
	}

	/** Which way the PIN step opens first. */
	setPreferred(session: string | undefined, pin: string, method: SignInMethod): void {
		const a = this.confirm(session, pin, 'choose the sign-in method');
		if (method === 'password' && !a.password) throw new ConflictException('Set a password first.');
		this.store.step(() => {
			this.accounts.setPreferred(a.id, method);
			this.store.audit(null, 'sign-in-method', `Sign-in opens with ${WITH[method]}`, whoOf(a));
		});
	}

	/**
	 * Confirms a change with the person's PIN (or password) again: start a deploy, stop services, change the password.
	 * A wrong try counts toward the same five-try lock, and a lock-out ends every session of that account. Answers whose
	 * change it is. It comes before the step that saves the change, never in it: the wrong try is kept also when nothing
	 * is saved.
	 */
	confirm(session: string | undefined, secret: string, what: string): Account {
		this.store.apart();
		const a = this.accountOf(session);
		if (!a) throw new UnauthorizedException('Unlock first.');
		if (this.lockedUntil(a)) throw new ForbiddenException('Locked after too many wrong tries.');
		if (
			this.takeCheck(session as string, secret) ||
			this.matches(a, { pin: secret }) ||
			this.matches(a, { password: secret })
		) {
			this.store.step(() => {
				if (a.failures) this.accounts.setLock(a.id, 0, null);
				this.tell(session as string, what);
			});
			return a;
		}
		// 403, not 401: a wrong confirmation must not end the session that is still open.
		throw new ForbiddenException(this.wrongInside(a, 'confirm-failed', what));
	}

	/** A wrong PIN on an open session counts too, and the fifth ends every session of that account. */
	private wrongInside(a: Account, action: string, what: string): string {
		const words = this.wrong(a, action, ` for “${what}”`);
		if (this.lockedUntil(this.accounts.get(a.id) as Account)) this.endAccount(a.id);
		return words;
	}

	private tell(session: string, what: string): void {
		const device = (this.sessions.get(session) as Session).device;
		for (const tell of this.confirmed) tell(device, what);
	}

	changePin(session: string | undefined, current: string, next: string): void {
		this.store.apart();
		const a = this.accountOf(session);
		if (!a?.pin) throw new UnauthorizedException('Unlock first.');
		if (this.lockedUntil(a)) throw new ForbiddenException('Locked after too many wrong tries.');
		if (!pinMatches(current, a.pin)) {
			this.wrongInside(a, 'pin-change-failed', 'change the PIN');
			throw new UnauthorizedException('The current PIN is wrong.');
		}
		const hash = hashPin(next);
		this.store.step(() => {
			this.accounts.setPin(a.id, hash);
			if (a.failures) this.accounts.setLock(a.id, 0, null);
			this.store.audit(null, 'pin-changed', 'The PIN was changed', whoOf(a));
		});
	}

	/**
	 * A PIN chosen with a joining code (someone new, or a PIN given again): it opens the account, which then has no lock
	 * and no password from before, and no other session of it stays open. Part of the step that uses the code.
	 */
	joined(account: string, pin: string): string {
		const hash = hashPin(pin);
		return this.store.step(() => {
			this.accounts.setPin(account, hash);
			this.accounts.setPassword(account, null);
			this.accounts.setLock(account, 0, null);
			this.endAccount(account);
			return this.open('pin', null, account);
		});
	}

	lock(session: string | undefined): void {
		const a = this.accountOf(session);
		if (!a) return;
		this.store.audit(null, 'lock', 'The console was locked', whoOf(a));
		this.end(session as string);
	}

	private end(session: string): void {
		this.sessions.delete(session);
		this.checks.delete(session);
		this.settingCodes.delete(session);
	}

	/** Whose session it is, while it is open. */
	accountOf(session: string | undefined, moved?: ReadonlyMap<string, string>): Account | null {
		if (!session || !this.valid(session)) return null;
		const { account } = this.sessions.get(session) as Session;
		return this.accounts.get(moved?.get(account) ?? account);
	}

	/**
	 * The session's person as the audit names them; null without an open session, or before they have a name. `moved`
	 * says which id each person has in a copy that is just coming in, before the sessions follow it (accountsMoved).
	 */
	whoIs(session: string | undefined, moved?: ReadonlyMap<string, string>): Who | null {
		const a = this.accountOf(session, moved);
		return a && whoOf(a);
	}

	/**
	 * True when the session is known and still open: a PIN session its person used within 15 minutes, a passkey session
	 * within its 12 hours.
	 */
	valid(session: string | undefined): boolean {
		if (!session) return false;
		const s = this.sessions.get(session);
		if (s === undefined) return false;
		const now = Date.now();
		const over =
			s.way === 'passkey' ? now - s.since > PASSKEY_HOURS * 3_600_000 : now - s.last > IDLE_MINUTES * 60_000;
		if (over) {
			this.end(session);
			return false;
		}
		return true;
	}

	/** Its person is at an open session, or was `idle` seconds ago: a page's own requests keep nothing open. */
	used(session: string, idle = 0): void {
		const s = this.sessions.get(session);
		if (s) s.last = Math.max(s.last, Date.now() - idle * 1000);
	}

	/** Opens a session for an account: with its PIN or password (`pin`), or with a device's passkey, checked by the caller. */
	open(way: SignInWay, device: string | null, account: string): string {
		const session = randomBytes(32).toString('hex');
		const now = Date.now();
		this.accounts.signedIn(account, new Date(now).toISOString());
		this.sessions.set(session, {
			account,
			since: now,
			last: now,
			way,
			device,
			proven: way === 'passkey' && device !== null,
		});
		return session;
	}

	/** The device a session belongs to, when it is known (a passkey sign-in, or a device that said who it is). */
	deviceOf(session: string | undefined): string | null {
		return (session && this.valid(session) && this.sessions.get(session)?.device) || null;
	}

	/**
	 * Ties an open session to the device it runs on (a PIN sign-in on a listed device, or a device just added). `proven`
	 * when that device's own passkey was made or checked on this session; a device only said is not (review R5 F12).
	 */
	bind(session: string, device: string, proven = false): void {
		const s = this.sessions.get(session);
		if (s) {
			s.device = device;
			s.proven = proven;
		}
	}

	/** The session's device when its own passkey proved it: only that device is left out of a change's push. */
	provenDeviceOf(session: string | undefined): string | null {
		const device = this.deviceOf(session);
		// A device is known only for a session that is open, so the session is there.
		return device && (this.sessions.get(session as string) as Session).proven ? device : null;
	}

	/** Ends every session of a removed device at once (brief D4: removing a device ends its sessions). */
	endDevice(device: string): void {
		for (const [token, s] of this.sessions) if (s.device === device) this.end(token);
	}

	/** Ends every session of an account at once: locked out, removed, or its PIN given again. */
	endAccount(account: string): void {
		for (const [token, s] of this.sessions) if (s.account === account) this.end(token);
	}

	/**
	 * A copy brought in may carry a person under the other console's id for them: their open sessions here follow, and a
	 * session of an account that is no longer here ends.
	 */
	accountsMoved(to: ReadonlyMap<string, string>): void {
		for (const [token, s] of this.sessions) {
			s.account = to.get(s.account) ?? s.account;
			if (!this.accounts.get(s.account)) this.end(token);
		}
	}

	/** A one-time code for the session's next change, given after its passkey check passed. */
	grantCheck(session: string): string {
		const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
		this.checks.set(session, { code, until: Date.now() + CHECK_SECONDS * 1000 });
		return code;
	}

	/** Uses the session's one-time code, once: true when `secret` is that code and still within its time. */
	private takeCheck(session: string, secret: string): boolean {
		const c = this.checks.get(session);
		if (!c || !same(secret, c.code)) return false;
		this.checks.delete(session);
		return Date.now() <= c.until;
	}

	/**
	 * The device check for a project setting on the console's server (owner msg 66): the PIN or the password, or a
	 * passkey's one-time code, which then also covers the same save's other requests (a key and its slots) until it
	 * expires, so one Face ID answers one save.
	 */
	confirmSetting(session: string | undefined, secret: string, what: string): void {
		const kept = session ? this.settingCodes.get(session) : undefined;
		if (kept && Date.now() <= kept.until && this.valid(session) && same(secret, kept.code)) {
			this.tell(session as string, what);
			return;
		}
		const check = session ? this.checks.get(session) : undefined;
		this.confirm(session, secret, what);
		if (check && same(secret, check.code)) this.settingCodes.set(session as string, check);
	}

	/** Calls `tell` after every confirmed change, with the session's device (or null) and what the change was. */
	onConfirmed(tell: (device: string | null, what: string) => void): void {
		this.confirmed.push(tell);
	}

	/** Until when an account is locked after five wrong tries; null when it is not. */
	lockedUntil(a: Pick<Account, 'lockedUntil'>): string | null {
		return a.lockedUntil && Date.parse(a.lockedUntil) > Date.now() ? a.lockedUntil : null;
	}
}
