import { z } from 'zod';

import { Id, IsoDateTime } from './common';

/**
 * A file brought in, of any size (developer, 31 Dec 2026: "no limit on number of rows on any import"). The file goes
 * straight to the storage and the worker reads it in batches; what each batch wrote and where the next one begins are
 * saved in one step, so a stop anywhere loses nothing. Nothing of it counts before the last step.
 */

/** What can be brought in this way. */
export const FileImportKind = z.enum(['parcels']);
export type FileImportKind = z.infer<typeof FileImportKind>;

/** Where an import stands. What may follow is one table in core, `IMPORT_TABLE`. */
export const FileImportState = z.enum([
	/** The browser is sending the file to the storage. */
	'arriving',
	/** Its headings are read; a person says which column holds what. */
	'columns',
	'reading',
	/** Its rows are looked up in what we have. */
	'matching',
	/** A person answers the rows that need one, and says "Bring in". */
	'placing',
	'bringing',
	/** The file is read a second time, against its rows and what was written. */
	'checking',
	/** The one small step with which all of it counts. */
	'last_step',
	/** The last step was refused: what it says has to be put right. */
	'needs_you',
	'brought_in',
	/** It can't go on with this file. Nothing of it counts. */
	'stopped',
	/** Given up: what it wrote is being taken away. */
	'removing',
	'given_up',
	'undone',
]);
export type FileImportState = z.infer<typeof FileImportState>;

/** The alphabet a file is written in. */
export const FileLetters = z.enum(['utf-8', 'utf-16le', 'utf-16be']);
export type FileLetters = z.infer<typeof FileLetters>;

/** A whole number of any length, as text: sums over a file of any size stay exact. */
export const ExactSum = z.string().regex(/^-?\d+$/);
export type ExactSum = z.infer<typeof ExactSum>;

/**
 * What kind of thing stands in a cell, as far as its signs show: a few digits, an amount with its decimals or commas, a long
 * number that names something, a day, words, or words and digits in one.
 */
export const FileCellSort = z.enum(['digits', 'amount', 'long', 'day', 'words', 'mixed']);
export type FileCellSort = z.infer<typeof FileCellSort>;

/** What the start of the file says about the rest. */
export const FileImportHead = z.object({
	letters: FileLetters,
	separator: z.enum([',', ';', '\t']),
	/** The heading row's cells, as the file writes them. */
	heading: z.array(z.string()),
	/**
	 * What the first rows hold under each heading, column by column: none where they have nothing there. A row with too few
	 * cells is measured by it, since a cell may be missing in its middle.
	 */
	sorts: z.array(z.array(FileCellSort)),
	/** The columns that nearly every one of the first rows fills. */
	filled: z.array(z.number().int().nonnegative()),
	/** Where the first row under the heading begins. */
	byte: z.number().int().nonnegative(),
	/** Its line, and its number as a spreadsheet shows it: there a cell over two lines is still one row. */
	line: z.number().int().positive(),
	number: z.number().int().positive(),
});
export type FileImportHead = z.infer<typeof FileImportHead>;

/** Where the next batch begins: the file's byte, line and row as a spreadsheet counts, and which of our rows comes next. */
export const FileImportPlace = z.object({
	byte: z.number().int().nonnegative(),
	line: z.number().int().positive(),
	number: z.number().int().positive(),
	row: z.number().int().positive(),
});
export type FileImportPlace = z.infer<typeof FileImportPlace>;

/** What was wrong with one value, and what became of it. A mark that stops has to be answered before "Bring in". */
export const FileImportMark = z.object({
	/** A short code; its words are made when it is shown. */
	code: z.string().regex(/^[a-z][a-z0-9_]*$/),
	/** What the file says, whole. */
	said: z.string(),
	/** What was made of it; null when nothing was. */
	made: z.string().nullable(),
	stops: z.boolean(),
});
export type FileImportMark = z.infer<typeof FileImportMark>;

/** What a person said to a marked row, who it was and when. */
export const FileImportAnswered = z.object({
	says: z.record(z.string(), z.unknown()),
	by: Id.nullable(),
	at: IsoDateTime,
});
export type FileImportAnswered = z.infer<typeof FileImportAnswered>;

/** One row of the file while its import is under way. */
export const FileImportRow = z.object({
	/** 1, 2, 3 … without a gap. */
	row: z.number().int().positive(),
	/** Its first line in the file, how many lines it takes, and its number as a spreadsheet shows it. */
	line: z.number().int().positive(),
	lines: z.number().int().positive(),
	number: z.number().int().positive(),
	/** Its bytes: from the first, up to the one after its line end. */
	from: z.number().int().nonnegative(),
	to: z.number().int().positive(),
	/** What its kind knows it by, to find the same again in the file; null where the row has nothing of the sort. */
	key: z.string().min(1).nullable(),
	/** What the kind read from it, and what was wrong with it. */
	values: z.record(z.string(), z.unknown()),
	marks: z.array(FileImportMark),
	/** Its own share of the import's sums. */
	sums: z.record(z.string(), ExactSum),
	/** What it was matched to, null where there is nothing; and the marks that came up then. */
	match: z.record(z.string(), z.unknown()).nullable(),
	found: z.array(FileImportMark),
	/** It can't be brought in before a person has answered it. */
	needs: z.boolean(),
	answer: FileImportAnswered.nullable(),
});
export type FileImportRow = z.infer<typeof FileImportRow>;

/**
 * Why it isn't going on just now; it goes on by itself once this has passed: the storage doesn't answer, the database's disk
 * has no room, or what it did last failed and is tried `again`.
 */
export const FileImportWaiting = z.object({
	for: z.enum(['storage', 'room', 'again']),
	since: IsoDateTime,
	/** How many bytes the database's disk is short of. */
	missingBytes: z.number().int().positive().nullable(),
	/** When it is tried again, and how often it was. */
	again: IsoDateTime,
	times: z.number().int().positive(),
});
export type FileImportWaiting = z.infer<typeof FileImportWaiting>;

/** Why it stopped, or what the last step was refused with. */
export const FileImportTrouble = z.object({
	code: z.string().regex(/^[a-z][a-z0-9_]*$/),
	/** The row it is about, as a spreadsheet shows it. */
	number: z.number().int().positive().nullable(),
	details: z.record(z.string(), z.union([z.string(), z.number()])).default({}),
});
export type FileImportTrouble = z.infer<typeof FileImportTrouble>;

export const FileImport = z.object({
	id: Id,
	kind: FileImportKind,
	/** What it is for: an expense bill, a bank account. One is under way for one kind and place. */
	placeId: Id,
	state: FileImportState,
	/** Grows with every change of state, so a worker that was overtaken never takes a later round for its own. */
	run: z.number().int().positive(),
	file: z.object({
		name: z.string().trim().min(1).max(255),
		bytes: z.number().int().positive(),
		/** A mark made from all of its bytes: an upload goes on with the same file only, never with one that was changed since. */
		sameness: z.string().min(1).max(200),
		/** Its private key in the storage; null once it is deleted there. */
		key: z.string().min(1).nullable(),
		/** The upload in parts, while it arrives, and how many of them had arrived when the storage was last asked. */
		uploadId: z.string().min(1).nullable(),
		parts: z.number().int().nonnegative(),
		/** The storage's own mark for it: a file that was changed is never read on. */
		etag: z.string().min(1).nullable(),
	}),
	head: FileImportHead.nullable(),
	/** Which heading holds what, by the column's place in the row. */
	columns: z.record(z.string(), z.number().int().nonnegative()).nullable(),
	at: FileImportPlace,
	/** How many rows the file has; null until it is read to its end. */
	rows: z.number().int().nonnegative().nullable(),
	/** Sums over the rows read: their lines, the blank ones, and the kind's own, in paise. */
	sums: z.record(z.string(), ExactSum),
	/**
	 * What people's answers change in those sums: what each answered row comes in with, less what was read from it. Added to
	 * `sums` it is what comes in. It is worked out from the rows and follows them in the same step as each answer.
	 */
	answered: z.record(z.string(), ExactSum),
	/** How often each mark came up in the file, and when its rows were looked up. */
	marks: z.record(z.string(), z.number().int().positive()),
	found: z.record(z.string(), z.number().int().positive()),
	/**
	 * How many rows still need an answer, and how many a person is shown: those with a mark or a need. They stay with an import
	 * that counts, and go when it is given up or undone.
	 */
	open: z.number().int().nonnegative(),
	listed: z.number().int().nonnegative(),
	/**
	 * What its rows were matched against, as the kind's own mark of it, taken before the first was looked up. The last step
	 * is refused when it has changed since, and the rows are looked up again.
	 */
	basis: z.string().nullable(),
	/** The same sums again, from the second reading. */
	check: z.record(z.string(), ExactSum),
	/** Grows with every answer and choice, so "Bring in" is for what the person looked at. */
	choices: z.number().int().nonnegative(),
	/** How often a batch was begun at this row without an end; single rows are taken up to this one. */
	begun: z.number().int().nonnegative(),
	singlyTo: z.number().int().nonnegative(),
	/** Something of it is written where it will count: it has to be taken away before its rows are looked up again. */
	written: z.boolean(),
	/** Its file and its waiting rows are kept as long as it isn't over. */
	tidied: z.boolean(),
	waiting: FileImportWaiting.nullable(),
	trouble: FileImportTrouble.nullable(),
	startedBy: Id.nullable(),
	/** Who pressed "Bring in": the edit log's line about its last step names them. */
	broughtInBy: Id.nullable(),
	startedAt: IsoDateTime,
	/** When it last moved: of several, the one that waited longest goes next. */
	movedAt: IsoDateTime,
	endedAt: IsoDateTime.nullable(),
});
export type FileImport = z.infer<typeof FileImport>;

/** An import as its page shows it: all of it but where its file lies. */
export const FileImportView = FileImport.omit({ basis: true }).extend({
	file: FileImport.shape.file.pick({ name: true, bytes: true }),
});
export type FileImportView = z.infer<typeof FileImportView>;

/** A file somebody wants to bring in, before its first part is sent. */
export const FileImportStart = FileImport.shape.file.pick({ name: true, bytes: true, sameness: true });
export type FileImportStart = z.infer<typeof FileImportStart>;

/** The parts of the file the browser wants to send next. */
export const FileImportPartsAsked = z.object({ numbers: z.array(z.number().int().min(1).max(10_000)).max(50) });
export type FileImportPartsAsked = z.infer<typeof FileImportPartsAsked>;

/** How large a part is, which ones have arrived, and a signed address in the storage for each one asked for. */
export const FileImportParts = z.object({
	partBytes: z.number().int().positive(),
	arrived: z.array(z.object({ partNumber: z.number().int().positive(), size: z.number().int().nonnegative() })),
	urls: z.array(z.object({ partNumber: z.number().int().positive(), url: z.string().min(1) })),
});
export type FileImportParts = z.infer<typeof FileImportParts>;

/** Which heading holds what, by the column's place in the row. */
export const FileImportColumns = z.object({ columns: z.record(z.string().max(40), z.number().int().nonnegative()) });
export type FileImportColumns = z.infer<typeof FileImportColumns>;

/**
 * What a person says to one row; each kind says which answers fit. `expectedUpdatedAt` is when the answer they saw there was
 * given, null where they saw none: one that somebody else gave since is never written over.
 */
export const FileImportAnswer = z.object({
	says: FileImportAnswered.shape.says,
	expectedUpdatedAt: FileImportAnswered.shape.at.nullable(),
});
export type FileImportAnswer = z.infer<typeof FileImportAnswer>;

/** "Bring in", for the choices the person looked at. */
export const FileImportBringIn = FileImport.pick({ choices: true });
export type FileImportBringIn = z.infer<typeof FileImportBringIn>;

/** Which of them: all, those that wait for an answer, those that needed one and have it, or those that are only marked. */
export const FileImportRowsShown = z.enum(['all', 'open', 'answered', 'marked']);
export type FileImportRowsShown = z.infer<typeof FileImportRowsShown>;
export const FileImportRowsQuery = z.object({
	page: z.coerce.number().int().positive().default(1),
	show: FileImportRowsShown.default('all'),
});
export type FileImportRowsQuery = z.infer<typeof FileImportRowsQuery>;

/** The rows with a mark or a need, those to be answered first, 50 a page. */
export const FileImportRows = z.object({
	rows: z.array(FileImportRow),
	/** How many there are of those asked for, of all, and of those that needed an answer. */
	total: z.number().int().nonnegative(),
	listed: z.number().int().nonnegative(),
	needed: z.number().int().nonnegative(),
	/** The names of those who answered a row of this page, by their id. */
	names: z.record(Id, z.string()),
});
export type FileImportRows = z.infer<typeof FileImportRows>;
