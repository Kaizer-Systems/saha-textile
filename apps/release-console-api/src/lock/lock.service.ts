import { randomBytes, randomInt, timingSafeEqual } from 'node:crypto';

import { ConflictException, ForbiddenException, Injectable, UnauthorizedException } from '@nestjs/common';
import type { LockStatus, SignInMethod, Unlock } from '@saha-textile/release-console-contracts';

import { hashPin, pinMatches } from './pin-hash.js';
import { ConsoleStore } from '../store/console-store.js';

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
	since: number;
	last: number;
	way: SignInWay;
	device: string | null;
	/** The device's own passkey proved it (a passkey sign-in, check or new passkey); a PIN browser only says it. */
	proven: boolean;
}

/**
 * The console's lock. Five wrong tries lock it for 15 minutes, and the lock survives a restart because it is kept
 * in the console file. Sessions live in memory only, so restarting the local API locks the console: one opened with
 * the PIN or the password ends after 15 idle minutes, one opened with a device's passkey after 12 hours.
 *
 * Every change is confirmed again (the device check): with the PIN or the password, or with a one-time code that a
 * passkey check on the same session gave (brief D4), so each change route reads one `pin` field whichever was used.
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

	constructor(private readonly store: ConsoleStore) {}

	status(session: string | undefined): LockStatus {
		const file = this.store.read();
		const lockedUntil = this.activeLock();
		return {
			pinSet: !!file.pin,
			passwordSet: !!file.password,
			preferred: file.password ? file.preferred : 'pin',
			unlocked: this.valid(session),
			lockedUntil,
			triesLeft: lockedUntil ? 0 : Math.max(0, MAX_TRIES - file.lock.failures),
		};
	}

	setup(pin: string): string {
		if (this.store.read().pin) throw new ConflictException('A PIN is set already. Change it in Console settings.');
		this.store.update((f) => ({ ...f, pin: hashPin(pin), lock: { failures: 0, lockedUntil: null } }));
		this.store.audit(null, 'pin-set', 'The console PIN was set');
		return this.open();
	}

	/** The PIN or the password; wrong tries of either count toward the same lock. */
	unlock(given: Unlock | string): string {
		const file = this.store.read();
		if (!file.pin) throw new ConflictException('Set a PIN first.');
		if (this.activeLock()) throw new ForbiddenException('Locked after too many wrong tries.');
		if (this.matches(typeof given === 'string' ? { pin: given } : given)) {
			this.store.update((f) => ({ ...f, lock: { failures: 0, lockedUntil: null } }));
			this.store.audit(null, 'unlock', 'The console was unlocked');
			return this.open();
		}
		const failures = file.lock.failures + 1;
		const lockedUntil = failures >= MAX_TRIES ? new Date(Date.now() + LOCK_MINUTES * 60_000).toISOString() : null;
		this.store.update((f) => ({ ...f, lock: { failures: lockedUntil ? 0 : failures, lockedUntil } }));
		this.store.audit(
			null,
			lockedUntil ? 'locked-out' : 'unlock-failed',
			lockedUntil
				? `Locked for ${LOCK_MINUTES} minutes`
				: `Wrong PIN or password, try ${failures} of ${MAX_TRIES}`,
		);
		throw new UnauthorizedException(lockedUntil ? 'Locked after too many wrong tries.' : 'Wrong PIN or password.');
	}

	/** True when the PIN or the password matches its stored hash. */
	private matches(given: Unlock): boolean {
		const file = this.store.read();
		if ('pin' in given) return !!file.pin && pinMatches(given.pin, file.pin);
		return !!file.password && pinMatches(given.password, file.password);
	}

	/** Sets or changes the console password; the PIN is required. */
	setPassword(session: string | undefined, pin: string, password: string): void {
		this.confirm(session, pin, 'set the password');
		this.store.update((f) => ({ ...f, password: hashPin(password) }));
		this.store.audit(null, 'password-set', 'The console password was set');
	}

	/** Removes the console password; the PIN stays the way in. */
	removePassword(session: string | undefined, pin: string): void {
		this.confirm(session, pin, 'remove the password');
		this.store.update((f) => ({ ...f, password: null, preferred: 'pin' }));
		this.store.audit(null, 'password-removed', 'The console password was removed');
	}

	/** Which way the lock screen opens first. */
	setPreferred(session: string | undefined, pin: string, method: SignInMethod): void {
		this.confirm(session, pin, 'choose the sign-in method');
		if (method === 'password' && !this.store.read().password) throw new ConflictException('Set a password first.');
		this.store.update((f) => ({ ...f, preferred: method }));
		this.store.audit(
			null,
			'sign-in-method',
			`The lock screen opens with the ${method === 'pin' ? 'PIN' : 'password'}`,
		);
	}

	/**
	 * Confirms a change with the PIN (or the password) again: start a deploy, stop services, change
	 * the password. A wrong try counts toward the same five-try lock, and a lock-out ends every session.
	 */
	confirm(session: string | undefined, secret: string, what: string): void {
		const file = this.store.read();
		if (!this.valid(session) || !file.pin) throw new UnauthorizedException('Unlock first.');
		if (this.activeLock()) throw new ForbiddenException('Locked after too many wrong tries.');
		if (
			this.takeCheck(session as string, secret) ||
			this.matches({ pin: secret }) ||
			this.matches({ password: secret })
		) {
			if (file.lock.failures) this.store.update((f) => ({ ...f, lock: { failures: 0, lockedUntil: null } }));
			const device = this.sessions.get(session as string)?.device ?? null;
			for (const tell of this.confirmed) tell(device, what);
			return;
		}
		const failures = file.lock.failures + 1;
		const lockedUntil = failures >= MAX_TRIES ? new Date(Date.now() + LOCK_MINUTES * 60_000).toISOString() : null;
		this.store.update((f) => ({ ...f, lock: { failures: lockedUntil ? 0 : failures, lockedUntil } }));
		if (lockedUntil) {
			this.sessions.clear();
			this.checks.clear();
			this.settingCodes.clear();
		}
		this.store.audit(
			null,
			lockedUntil ? 'locked-out' : 'confirm-failed',
			lockedUntil
				? `Locked for ${LOCK_MINUTES} minutes`
				: `Wrong PIN or password for “${what}”, try ${failures} of ${MAX_TRIES}`,
		);
		// 403, not 401: a wrong confirmation must not end the session that is still open.
		throw new ForbiddenException(lockedUntil ? 'Locked after too many wrong tries.' : 'Wrong PIN or password.');
	}

	changePin(session: string | undefined, current: string, next: string): void {
		const file = this.store.read();
		if (!this.valid(session) || !file.pin) throw new UnauthorizedException('Unlock first.');
		if (!pinMatches(current, file.pin)) {
			this.store.audit(null, 'pin-change-failed', 'The current PIN was wrong');
			throw new UnauthorizedException('The current PIN is wrong.');
		}
		this.store.update((f) => ({ ...f, pin: hashPin(next) }));
		this.store.audit(null, 'pin-changed', 'The console PIN was changed');
	}

	lock(session: string | undefined): void {
		if (session) {
			this.sessions.delete(session);
			this.checks.delete(session);
			this.settingCodes.delete(session);
		}
		this.store.audit(null, 'lock', 'The console was locked');
	}

	/**
	 * True when the session is known and still open: a PIN session not idle for 15 minutes (using it keeps it
	 * alive), a passkey session within its 12 hours.
	 */
	valid(session: string | undefined): boolean {
		if (!session) return false;
		const s = this.sessions.get(session);
		if (s === undefined) return false;
		const now = Date.now();
		const over =
			s.way === 'passkey' ? now - s.since > PASSKEY_HOURS * 3_600_000 : now - s.last > IDLE_MINUTES * 60_000;
		if (over) {
			this.sessions.delete(session);
			this.checks.delete(session);
			this.settingCodes.delete(session);
			return false;
		}
		s.last = now;
		return true;
	}

	/** Opens a session: with the PIN or the password (`pin`), or with a device's passkey, checked by its caller. */
	open(way: SignInWay = 'pin', device: string | null = null): string {
		const session = randomBytes(32).toString('hex');
		const now = Date.now();
		this.sessions.set(session, {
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
		for (const [token, s] of this.sessions) {
			if (s.device === device) {
				this.sessions.delete(token);
				this.checks.delete(token);
				this.settingCodes.delete(token);
			}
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
			const device = this.sessions.get(session as string)?.device ?? null;
			for (const tell of this.confirmed) tell(device, what);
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

	private activeLock(): string | null {
		const until = this.store.read().lock.lockedUntil;
		return until && Date.parse(until) > Date.now() ? until : null;
	}
}
