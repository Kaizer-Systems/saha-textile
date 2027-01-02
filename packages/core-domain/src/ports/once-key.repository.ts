import type { TransactionContext } from './transaction-manager.port';

/** Whose save it is: the person ("guest" for a visitor), the route, and the key the page made for the form. */
export interface OnceKeyOf {
	readonly person: string;
	readonly route: string;
	readonly key: string;
}

/** What a save added: its id, and its number when it has one. Never a name, an amount or a copy of the answer. */
export interface OnceAdded {
	readonly id: string;
	readonly number: string | null;
}

/** A save that is done, as its key keeps it. */
export interface OnceKeyRow extends OnceKeyOf {
	/** SHA-256 (hex) of the address and the contents the save was sent with. */
	readonly contents: string;
	/** What it added, in the order it was added. */
	readonly added: readonly OnceAdded[];
	/** ISO time of the save. */
	readonly savedAt: string;
}

/** The key's save is done already: what is being worked out now must not be saved. */
export class OnceKeyTakenError extends Error {
	constructor() {
		super('once_key_taken');
		this.name = 'OnceKeyTakenError';
	}
}

/** The key's save is being saved by another request at this moment, and may still fail. */
export class OnceKeyBusyError extends Error {
	constructor() {
		super('once_key_busy');
		this.name = 'OnceKeyBusyError';
	}
}

/**
 * The once-only keys of saves that add something. A key is kept in the same step (`TransactionContext`) as the record it
 * guards, as the step's first write: a save that fails leaves no key, and a record is never saved without one.
 */
export interface OnceKeyRepository {
	/** The done save of a key; null while there is none. */
	find(of: OnceKeyOf): Promise<OnceKeyRow | null>;
	/**
	 * Keeps the key. One done already is refused with `OnceKeyTakenError`, one being saved at this moment with
	 * `OnceKeyBusyError`; the step then saves nothing.
	 */
	keep(row: Omit<OnceKeyRow, 'added'>, context: TransactionContext): Promise<void>;
	/** Writes what the step added on the key it kept. */
	made(of: OnceKeyOf, added: readonly OnceAdded[], context: TransactionContext): Promise<void>;
	/** Takes a key off, in the step that takes back what its save added: the same form may then save again. */
	forget(of: OnceKeyOf, context: TransactionContext): Promise<void>;
}
