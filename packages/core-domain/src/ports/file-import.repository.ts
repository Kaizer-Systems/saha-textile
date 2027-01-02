import type {
	ExactSum,
	FileImport,
	FileImportKind,
	FileImportRow,
	FileImportRowsShown,
	FileImportState,
} from '@saha-textile/contracts';

import type { TransactionContext } from './transaction-manager.port';

/** One import of this kind for this place is under way already: a unique index says so, also of two at the same moment. */
export class ImportUnderWayError extends Error {
	constructor() {
		super('import_under_way');
		this.name = 'ImportUnderWayError';
	}
}

/** Where an import has to stand for a change of it. What isn't named is as good as any. */
export interface ImportStand {
	readonly state: FileImportState;
	readonly run: number;
	/** Where the next batch begins: nobody else did the batch meanwhile. Blank rows move only the byte. */
	readonly row?: number;
	readonly byte?: number;
	/** What the person looked at is still what stands. */
	readonly choices?: number;
}

/** The record of each file brought in, whatever its kind. */
export interface FileImportRepository {
	/** Saves a new one; refused with `ImportUnderWayError`. */
	insert(made: FileImport, context: TransactionContext): Promise<void>;
	find(id: string, context?: TransactionContext): Promise<FileImport | null>;
	underWay(kind: FileImportKind, placeId: string, context?: TransactionContext): Promise<FileImport | null>;
	/** Changes it if it still stands as named, and answers it as it is then; null when it has moved. */
	change(
		id: string,
		from: ImportStand,
		to: Partial<Omit<FileImport, 'id'>>,
		context?: TransactionContext,
	): Promise<FileImport | null>;
	/**
	 * What the worker does next: an import with work to do whose wait is over (`hasWork`). The one that moved longest ago
	 * comes first, so several take turns.
	 */
	nextForWork(now: string): Promise<FileImport | null>;
	/** Those at their last step whose wait is over, the one that moved longest ago first. */
	atLastStep(now: string): Promise<FileImport[]>;
	/** Uploads nobody has gone on with since then. */
	quietUploads(before: string): Promise<FileImport[]>;
	/**
	 * What the bell tells somebody: the imports they began that wait for them or have stopped, and those that came in, or
	 * were given up because nothing arrived, since then; with `room` also everybody's that wait for room on the database's
	 * disk. The one that moved last comes first.
	 */
	toTell(asked: {
		readonly by: string;
		readonly since: string;
		readonly room: boolean;
		readonly most: number;
	}): Promise<FileImport[]>;
}

/** What the database itself adds up over some of the waiting rows of an import. */
export interface ImportRowTotals {
	readonly rows: number;
	readonly sums: Readonly<Record<string, ExactSum>>;
	readonly marks: Readonly<Record<string, number>>;
	readonly found: Readonly<Record<string, number>>;
	readonly open: number;
}

/** The rows of a file while its import is under way, in a place of their own for each import. */
export interface FileImportRowRepository {
	/** Makes the place for them; done twice, it stays as it is. */
	open(importId: string): Promise<void>;
	insert(importId: string, rows: readonly FileImportRow[], context: TransactionContext): Promise<void>;
	/**
	 * Those from one number to another, both included, in their order. Where a limit is given they end with the row that
	 * reaches so many bytes of the file, and the ones after it aren't loaded.
	 */
	range(importId: string, from: number, to: number, mostBytes?: number): Promise<FileImportRow[]>;
	/** Of each of these keys the last row before that one which has it, with what it was matched to. */
	lastWith(
		importId: string,
		keys: readonly string[],
		before: number,
	): Promise<Pick<FileImportRow, 'row' | 'key' | 'match'>[]>;
	/** What each was matched to, and whether it needs an answer; its marks are only told. An answer already given stays. */
	match(
		importId: string,
		rows: readonly Pick<FileImportRow, 'row' | 'marks' | 'match' | 'found' | 'needs'>[],
		context: TransactionContext,
	): Promise<void>;
	/** A row a person is shown (`isListed`), as this step finds it; null when there is none, or nothing is marked in it. */
	asked(importId: string, row: number, context: TransactionContext): Promise<FileImportRow | null>;
	/** What a person says to it, in the place of an earlier answer. */
	answer(
		importId: string,
		row: number,
		answer: NonNullable<FileImportRow['answer']>,
		context: TransactionContext,
	): Promise<void>;
	/**
	 * The rows a person is shown (`isListed`), those that need an answer first; the record says how many there are. They come
	 * from where they wait, and from where they stay (`keep`) once the import counts and no row waits any more.
	 */
	listed(
		importId: string,
		query: { page: number; pageSize: number; show?: FileImportRowsShown },
	): Promise<FileImportRow[]>;
	/** How many of those needed an answer, given or not. */
	needed(importId: string): Promise<number>;
	/** Over the rows from one number to another, both included. */
	totals(importId: string, sums: readonly string[], from: number, to: number): Promise<ImportRowTotals>;
	/** The first and the last of them. */
	ends(importId: string): Promise<{ first: number | null; last: number | null }>;
	/**
	 * Copies those a person is shown to where they stay, from one number on, up to so many and so many bytes of the file, and
	 * says their numbers: none when there is no more. They stay as they were when the import came to count, on purpose.
	 */
	keep(
		importId: string,
		from: number,
		most: { readonly rows: number; readonly bytes: number },
		context: TransactionContext,
	): Promise<number[]>;
	/** Takes away up to so many of those that stayed, and says how many it took. */
	forget(importId: string, atMost: number, context: TransactionContext): Promise<number>;
	/** How much of the disk they take. */
	roomBytes(importId: string): Promise<number>;
	/** All that wait, at once; nothing happens when there are none. */
	drop(importId: string): Promise<void>;
}

/** The database's own disk; null where it can't be known. */
export interface DatabaseRoomPort {
	room(): Promise<{ totalBytes: number; usedBytes: number } | null>;
}
