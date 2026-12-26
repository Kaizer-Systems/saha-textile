import type { PaperBook, PaperLeaf } from '@saha-textile/contracts';

import type { LeafTally } from '../orders/paper-books';
import type { TransactionContext } from './transaction-manager.port';

/** Another book already has this prefix (the unique key in `once-per.ts`). */
export class PaperPrefixTakenError extends Error {
	constructor(readonly prefix: string) {
		super(`The prefix ${prefix} belongs to another paper book`);
		this.name = 'PaperPrefixTakenError';
	}
}

/** The leaf is already entered or cancelled: its own line, for the refusal to name what has it. */
export class PaperLeafTakenError extends Error {
	constructor(readonly line: PaperLeaf) {
		super(`Leaf ${line.number} is already ${line.state}`);
		this.name = 'PaperLeafTakenError';
	}
}

/** The leaf is outside the book as it is now, or the book is gone: its numbers were changed meanwhile. */
export class PaperLeafOutsideError extends Error {
	constructor(
		readonly bookId: string,
		readonly leaf: number,
	) {
		super(`Leaf ${leaf} is outside the paper book ${bookId}`);
		this.name = 'PaperLeafOutsideError';
	}
}

/**
 * Paper invoice books and their leaves. A leaf's line is written once and never changed: the same leaf of a book can be
 * entered or cancelled only once, whichever counter or copy of the API asks (one line per book and leaf).
 */
export interface PaperBookRepository {
	/** Every book, in the order of their prefixes. */
	list(): Promise<PaperBook[]>;
	get(id: string): Promise<PaperBook | null>;
	/** Refused with `PaperPrefixTakenError` when another book has the prefix. */
	insert(book: PaperBook): Promise<void>;
	/**
	 * Saves over the revision the editor read, else throws `StaleRevisionError`. The first leaf moves the revision too, so
	 * a book's numbers can't be changed by an editor who read it before a leaf was entered.
	 */
	update(book: PaperBook, expectedRevision: number): Promise<PaperBook>;
	/** Each book's leaves already written down, counted: for the list of books. A book without any is left out. */
	tallies(): Promise<Map<string, LeafTally>>;
	/** A book's lines, in the order of their leaves. */
	leaves(bookId: string): Promise<PaperLeaf[]>;
	leaf(bookId: string, leaf: number): Promise<PaperLeaf | null>;
	/**
	 * Writes a leaf's one line and marks its book as started, both in one transaction (the caller's, when given).
	 * Throws `PaperLeafTakenError` when the leaf already has a line, `PaperLeafOutsideError` when it is not one of the
	 * book's own.
	 */
	write(line: PaperLeaf, context?: TransactionContext): Promise<void>;
}
