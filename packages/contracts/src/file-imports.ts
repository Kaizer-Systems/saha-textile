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

/** What the start of the file says about the rest. */
export const FileImportHead = z.object({
	letters: FileLetters,
	separator: z.enum([',', ';', '\t']),
	/** The heading row's cells, as the file writes them. */
	heading: z.array(z.string()),
	/** Where the first row under the heading begins. */
	byte: z.number().int().nonnegative(),
	/** Its line, as a spreadsheet counts them. */
	line: z.number().int().positive(),
});
export type FileImportHead = z.infer<typeof FileImportHead>;

/** Where the next batch begins: the file's byte and line, and the number its first row gets. */
export const FileImportPlace = z.object({
	byte: z.number().int().nonnegative(),
	line: z.number().int().positive(),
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

/** One row of the file while its import is under way. */
export const FileImportRow = z.object({
	/** 1, 2, 3 … without a gap. */
	row: z.number().int().positive(),
	/** Its first line in the file, and how many lines it takes. */
	line: z.number().int().positive(),
	lines: z.number().int().positive(),
	/** Its bytes: from the first, up to the one after its line end. */
	from: z.number().int().nonnegative(),
	to: z.number().int().positive(),
	/** What the kind read from it. */
	values: z.record(z.string(), z.unknown()),
	marks: z.array(FileImportMark),
	/** What it was matched to; null until then, and where there is nothing. */
	match: z.record(z.string(), z.unknown()).nullable(),
	/** What a person answered to its marks. */
	answer: z.record(z.string(), z.unknown()).nullable(),
});
export type FileImportRow = z.infer<typeof FileImportRow>;

/** Why it isn't going on just now; it goes on by itself once this has passed. */
export const FileImportWaiting = z.object({
	for: z.enum(['storage', 'room']),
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
	/** The row it is about, as a line of the file. */
	line: z.number().int().positive().nullable(),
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
		/** Its first and last piece and its size, as one mark: the same file is known again when an upload goes on. */
		sameness: z.string().min(1).max(200),
		/** Its private key in the storage; null once it is deleted there. */
		key: z.string().min(1).nullable(),
		/** The upload in parts, while it arrives. */
		uploadId: z.string().min(1).nullable(),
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
	/** How many rows carry each mark, and how many marks that stop are still open. */
	marks: z.record(z.string(), z.number().int().nonnegative()),
	open: z.number().int().nonnegative(),
	/** The same sums again, from the second reading. */
	check: z.record(z.string(), ExactSum),
	/** Grows with every answer and choice, so "Bring in" is for what the person looked at. */
	choices: z.number().int().nonnegative(),
	/** How often a batch was begun at this row without an end; single rows are taken up to this one. */
	begun: z.number().int().nonnegative(),
	singlyTo: z.number().int().nonnegative(),
	waiting: FileImportWaiting.nullable(),
	trouble: FileImportTrouble.nullable(),
	startedBy: Id.nullable(),
	startedAt: IsoDateTime,
	/** When it last moved: of several, the one that waited longest goes next. */
	movedAt: IsoDateTime,
	endedAt: IsoDateTime.nullable(),
});
export type FileImport = z.infer<typeof FileImport>;
