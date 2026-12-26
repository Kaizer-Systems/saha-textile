import { Injectable, signal } from '@angular/core';

const KEY = 'release-console-session';
const PLACE = 'release-console-place';
const PERSON = 'release-console-person';
const LAST_ID = 'release-console-last-id';

/** Whose session this tab has (or had, before it locked), and the email or login ID they signed in with. */
export interface TabPerson {
	id: string;
	typed: string;
}
/** A session whose account has no name yet: the sign-in asks for it before it opens the console. */
export interface NamelessSession {
	session: string;
	account: string;
}

function read(storage: () => Storage, key: string): string | null {
	try {
		return storage().getItem(key);
	} catch {
		return null;
	}
}
/** Stores a value, or removes it; storage blocked: what the page knows lasts until it reloads. */
function write(storage: () => Storage, key: string, value: string | null): void {
	try {
		if (value === null) storage().removeItem(key);
		else storage().setItem(key, value);
	} catch {
		/* storage blocked */
	}
}
const tab = () => sessionStorage;
const browser = () => localStorage;

function readPerson(): TabPerson | null {
	try {
		const p = JSON.parse(read(tab, PERSON) ?? 'null') as Partial<TabPerson> | null;
		return typeof p?.id === 'string' && typeof p.typed === 'string' ? { id: p.id, typed: p.typed } : null;
	} catch {
		return null;
	}
}

/**
 * The unlocked session's token. It lives in this tab's session storage only, so closing the tab locks the console; the
 * local API also ends it after 15 idle minutes (12 hours after a passkey sign-in) or a restart. The tab remembers whose
 * session it was, so a lock in the middle of the work opens at that person's picture and PIN; "Lock now" and "Not you?"
 * forget it. The last email or login ID typed is kept in this browser, to fill the box in the next time.
 */
@Injectable({ providedIn: 'root' })
export class ConsoleSession {
	readonly token = signal<string | null>(read(tab, KEY));
	readonly person = signal<TabPerson | null>(readPerson());
	readonly nameless = signal<NamelessSession | null>(null);

	set(token: string): void {
		this.token.set(token);
		write(tab, KEY, token);
	}

	/** The session is over; whose it was stays, for the PIN step. */
	clear(): void {
		this.token.set(null);
		write(tab, KEY, null);
	}

	/** Whose session this is. */
	belongsTo(person: TabPerson): void {
		this.person.set(person);
		write(tab, PERSON, JSON.stringify(person));
	}

	/** Nobody's any more: the sign-in asks for the email or login ID. */
	leave(): void {
		this.person.set(null);
		write(tab, PERSON, null);
	}

	/** The email or login ID typed last in this browser. */
	lastId(): string {
		return read(browser, LAST_ID) ?? '';
	}
	keepId(typed: string): void {
		write(browser, LAST_ID, typed);
	}

	/** Where the tab was when the console locked (a restart, idle time or Lock), to open again after unlocking. */
	keep(place: string): void {
		write(tab, PLACE, place);
	}

	/** The kept place, once, or the start page; the lock screen itself is never a place to return to. */
	take(): string {
		const place = read(tab, PLACE);
		write(tab, PLACE, null);
		return place?.startsWith('/') && !place.startsWith('/lock') ? place : '/';
	}
}
