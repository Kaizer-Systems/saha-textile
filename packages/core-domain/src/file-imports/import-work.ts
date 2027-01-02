import type {
	ExactSum,
	FileImport,
	FileImportAnswered,
	FileImportKind,
	FileImportMark,
	FileImportRow,
	FileImportTrouble,
} from '@saha-textile/contracts';

import type { TransactionContext } from '../ports/index';

import type { RawRow } from './raw-rows';

/** What a kind reads from one row: the same row always gives the same, since the file is read a second time to check. */
export interface ReadRow {
	/** What the row is known by in its file (a number, a name), null where it has none: the same again further down is found by it. */
	readonly key: string | null;
	readonly values: FileImportRow['values'];
	readonly marks: readonly FileImportMark[];
	/** The row's share of the sums its kind keeps, in paise. */
	readonly sums: Readonly<Record<string, bigint>>;
}

/**
 * Of each of these keys the last row of the file before a batch which has it, with what it was matched to. So a kind knows a
 * second row of the same number for the second, wherever the batches are cut.
 */
export type EarlierRows = (keys: readonly string[]) => Promise<readonly Pick<FileImportRow, 'row' | 'key' | 'match'>[]>;

/** One row as it was written where it will count, as text, to be compared with what was to be written. */
export interface WrittenRow {
	readonly row: number;
	readonly text: string;
}

/** What has to be known of a kind before any of its rows is read. */
export interface ImportKind {
	readonly kind: FileImportKind;
	/** A person says which heading holds what before the rows are read. */
	readonly asksForColumns: boolean;
	/** Whether these columns will do for this heading: each name one of the kind's, and none missing it can't do without. */
	columnsFit(columns: Readonly<Record<string, number>>, heading: readonly string[]): boolean;
	/** Whether this is an answer to a marked row. */
	answerFits(says: FileImportAnswered['says']): boolean;
	/**
	 * What a row comes in with, its share of the sums its kind keeps: as a person answered it, or else as it was read (then the
	 * very sums `read` gave). What it was matched to has no part in it.
	 */
	comesIn(row: Pick<FileImportRow, 'values' | 'answer'>): Readonly<Record<string, bigint>>;
}

/**
 * What one kind of file brings to the common way: how a row is read, what it is matched to, where it is written. Everything
 * else (the batches, the stops, the sums, the check, giving up) is the same for all of them.
 */
export interface ImportWork extends ImportKind {
	/** A row that couldn't be taken apart (`fault`) has no cells; the common part marks it, and it waits for an answer. */
	read(row: RawRow, file: FileImport): ReadRow;
	/** What is wrong with the file as a whole, once all of it is read; null when nothing is. */
	wrong(file: FileImport): FileImportTrouble | null;
	/** A mark of everything the rows are about to be matched against, which changes with it; `count` compares the import's. */
	basis(file: FileImport): Promise<string | null>;
	/** What each row of a batch is matched to, in their order; those before it have been matched already. It only reads. */
	lookUp(
		rows: readonly FileImportRow[],
		file: FileImport,
		earlier: EarlierRows,
	): Promise<readonly Pick<FileImportRow, 'match' | 'found' | 'needs'>[]>;
	/** Writes a batch where it will count, each row with the import's id, inside the batch's own step. Nobody sees it yet. */
	write(rows: readonly FileImportRow[], file: FileImport, context: TransactionContext): Promise<void>;
	/** What `write` is to have written for a row, as text, with the answer a person gave it. */
	expected(row: FileImportRow, file: FileImport): string;
	/** What stands there for the rows from one number to another, both included. */
	written(file: FileImport, from: number, to: number): Promise<readonly WrittenRow[]>;
	/** How many those are, and their sums, as the database itself adds them up. */
	writtenTotals(
		file: FileImport,
		from: number,
		to: number,
	): Promise<{ rows: number; sums: Readonly<Record<string, ExactSum>> }>;
	/** The first and the last row it wrote. */
	writtenEnds(file: FileImport): Promise<{ first: number | null; last: number | null }>;
	/**
	 * Takes away up to so many of what it wrote, and says how many those were: fewer than that when it is the last of it. Nobody
	 * sees them: the import was given up, its rows are looked up again, or it was undone.
	 */
	takeAway(file: FileImport, atMost: number, context: TransactionContext): Promise<number>;
}

/** The last small step of a kind, and its undo: the one moment at which all of an import counts, or none of it any more. */
export interface ImportCounting {
	readonly kind: FileImportKind;
	/**
	 * Makes it count, with its line in the edit log, in the step given; or says why it can't, and has written nothing. What the
	 * rows were matched against may have changed since (`basis`): then it can't.
	 */
	count(file: FileImport, context: TransactionContext): Promise<FileImportTrouble | null>;
	/** Takes that back in the same way. */
	uncount(file: FileImport, by: string | null, context: TransactionContext): Promise<FileImportTrouble | null>;
}
