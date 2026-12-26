import { chmodSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { z } from 'zod';

import { ROLES, type Role } from './logins.js';
import { type Box, boxSchema } from './questions.js';

/**
 * The answers' one SQLite file, `answers.db` in the data folder (node:sqlite, WAL).
 *
 * Deliberately one copy (developer, 23 Dec 2026: "Use a SQLite file"): this file sits on the program's own disk and the
 * program runs as exactly one copy, so it is an exception to AGENTS.md's "Right with any number of copies" rule ("nothing
 * is kept on a server's own disk"). `pnpm check:single-copy` reads only apps/api, apps/storefront and packages, so the
 * exception is written here rather than in scripts/single-copy-allowlist.json. The safety copy is the developer's JSON
 * and Word downloads. Every write runs in one immediate transaction, so a second process (the seed) never interleaves.
 *
 * Copies, and how each follows its source:
 * - `answers` is the current answer; `history` keeps every answer as it was given, on purpose (kept as issued);
 * - `qhash` is the hash of the question's words an answer was given for, kept as issued on purpose, so a question
 *   reworded later shows as such until someone answers again;
 * - `by_role` / `resolved_role` and `by_login` / `resolved_login` are the person's role and login ID on the day, kept as
 *   issued on purpose beside their email: a history still names who answered after a login is changed or removed;
 * - `boxes` holds the follow-up boxes themselves, not a copy: `pnpm portal:answers boxes <file>` replaces them all.
 */

export const STATUSES = ['final', 'provisional', 'out_of_scope'] as const;
export type Status = (typeof STATUSES)[number];

/** What a history line records: a save, an undo, the seed's import, a cleared import, or a rewritten question. */
export type Action = 'save' | 'undo' | 'import' | 'import-cleared' | 'rewritten';

/** Who did something: the signed-in email (kept, never shown), and the role and login ID (shown). */
export interface Person {
	email: string;
	role: Role;
	/** Their login ID in the portal; '' for what was written before people had logins, or from this computer itself. */
	login: string;
}

/** What one answer says. */
export interface AnswerContent {
	ticked: string[];
	note: string;
	status: Status | null;
	statusNote: string;
	cells: Record<string, string>;
	qhash: string;
}

export interface Answer extends AnswerContent {
	qkey: string;
	rev: number;
	by: Role;
	/** The login ID it was saved with; '' when none was known. */
	who: string;
	at: string;
	/** 'pdf' while the current answer is the one the seed loaded from the owner's filled PDF. */
	from: 'pdf' | null;
}

export interface HistoryLine {
	rev: number;
	action: Action;
	by: Role;
	who: string;
	at: string;
	ticked: string[];
	note: string;
	status: Status | null;
	statusNote: string;
	cells: Record<string, string>;
	reason: string | null;
}

/** A history line as the developer's JSON download keeps it: with the hash of the words it was given for. */
export interface ExportedHistoryLine extends HistoryLine {
	qhash: string;
}

export interface Comment {
	id: number;
	replyTo: number | null;
	text: string;
	by: Role;
	who: string;
	at: string;
	resolved: { by: Role; who: string; at: string } | null;
}

export interface CommentCounts {
	total: number;
	open: number;
}

export interface State {
	seq: number;
	answers: Record<string, Answer>;
	history: Record<string, number>;
	comments: Record<string, CommentCounts>;
	/** Questions with a `rewritten` history line. */
	rewritten: string[];
	/** The follow-up boxes, in page order. */
	boxes: Box[];
}

/** One line a seed writes: an `import` becomes the current answer (rev 1); the others are history only (rev 0). */
export interface SeedLine {
	qkey: string;
	action: 'import' | 'import-cleared' | 'rewritten';
	content: AnswerContent;
	person: Person;
	at: string;
	reason: string | null;
}

export type SaveResult = { kind: 'saved'; answer: Answer; seq: number } | { kind: 'conflict'; current: Answer | null };
export type UndoResult =
	| { kind: 'undone'; answer: Answer; seq: number }
	| { kind: 'conflict'; current: Answer | null }
	| { kind: 'not_undoable' };
export type CommentResult =
	{ kind: 'added'; comment: Comment; counts: CommentCounts; seq: number } | { kind: 'no_parent' };
export type ResolveResult =
	| { kind: 'resolved'; qkey: string; comment: Comment; counts: CommentCounts; seq: number | null }
	| { kind: 'missing' };
/** `in_use`: boxes left out of the new set that people have already answered or commented on. */
export type BoxesResult = { kind: 'set'; seq: number } | { kind: 'in_use'; qkeys: string[] };
export type SeedResult =
	{ kind: 'loaded'; seq: number } | { kind: 'already'; at: string } | { kind: 'busy'; qkeys: string[] };

/** Everything another answers file held (the developer's JSON download, flattened), to restore as it was. */
export interface ImportData {
	seq: number;
	exportedAt: string;
	answers: Answer[];
	/** Oldest first within each question. */
	history: { qkey: string; line: ExportedHistoryLine }[];
	/** By id, so a reply always follows what it replies to. */
	comments: { qkey: string; comment: Comment }[];
	boxes: Box[];
}
export interface ImportCounts {
	answers: number;
	history: number;
	comments: number;
}
export type ImportResult = { kind: 'imported'; counts: ImportCounts } | { kind: 'not_empty' };

/** Each step brings the file one version forward (`user_version`), in the same transaction as that number. */
const MIGRATIONS = [
	`CREATE TABLE IF NOT EXISTS answers (
		qkey TEXT PRIMARY KEY, rev INTEGER NOT NULL, ticked TEXT NOT NULL, note TEXT NOT NULL,
		status TEXT CHECK (status IN ('final', 'provisional', 'out_of_scope')), status_note TEXT NOT NULL,
		cells TEXT NOT NULL, qhash TEXT NOT NULL, by_email TEXT NOT NULL, by_role TEXT NOT NULL, at TEXT NOT NULL);
	CREATE TABLE IF NOT EXISTS history (
		id INTEGER PRIMARY KEY AUTOINCREMENT, qkey TEXT NOT NULL, rev INTEGER NOT NULL,
		action TEXT NOT NULL CHECK (action IN ('save', 'undo', 'import', 'import-cleared', 'rewritten')),
		ticked TEXT NOT NULL, note TEXT NOT NULL, status TEXT, status_note TEXT NOT NULL, cells TEXT NOT NULL,
		qhash TEXT NOT NULL, by_email TEXT NOT NULL, by_role TEXT NOT NULL, at TEXT NOT NULL, reason TEXT);
	CREATE INDEX IF NOT EXISTS history_question ON history (qkey, id);
	CREATE UNIQUE INDEX IF NOT EXISTS history_answer_rev ON history (qkey, rev) WHERE rev > 0;
	CREATE TABLE IF NOT EXISTS comments (
		id INTEGER PRIMARY KEY AUTOINCREMENT, qkey TEXT NOT NULL, reply_to INTEGER REFERENCES comments (id),
		text TEXT NOT NULL, by_email TEXT NOT NULL, by_role TEXT NOT NULL, at TEXT NOT NULL,
		resolved_by TEXT, resolved_role TEXT, resolved_at TEXT);
	CREATE INDEX IF NOT EXISTS comments_question ON comments (qkey, id);
	CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);`,
	// 25 Dec 2026: people sign in with a login of their own, and every line names it.
	`ALTER TABLE answers ADD COLUMN by_login TEXT NOT NULL DEFAULT '';
	ALTER TABLE history ADD COLUMN by_login TEXT NOT NULL DEFAULT '';
	ALTER TABLE comments ADD COLUMN by_login TEXT NOT NULL DEFAULT '';
	ALTER TABLE comments ADD COLUMN resolved_login TEXT NOT NULL DEFAULT '';`,
	// 26 Dec 2026: follow-up boxes around questions whose answers disagree or need more details.
	`CREATE TABLE boxes (qkey TEXT PRIMARY KEY, place INTEGER NOT NULL, box TEXT NOT NULL, at TEXT NOT NULL);`,
];

/** A JSON text column, read back through its schema. */
const json = <T extends z.ZodType>(schema: T) =>
	z.string().transform((text): z.infer<T> => schema.parse(JSON.parse(text)));
const roleSchema = z.enum(ROLES);
const statusSchema = z.enum(STATUSES).nullable();
const tickedSchema = json(z.array(z.string()));
const cellsSchema = json(z.record(z.string(), z.string()));

const ANSWER_COLUMNS =
	'a.qkey, a.rev, a.ticked, a.note, a.status, a.status_note, a.cells, a.qhash, a.by_role, a.by_login, a.at, h.action';
const ANSWER_FROM = 'answers a LEFT JOIN history h ON h.qkey = a.qkey AND h.rev = a.rev AND h.rev > 0';
const answerRow = z
	.object({
		qkey: z.string(),
		rev: z.number(),
		ticked: tickedSchema,
		note: z.string(),
		status: statusSchema,
		status_note: z.string(),
		cells: cellsSchema,
		qhash: z.string(),
		by_role: roleSchema,
		by_login: z.string(),
		at: z.string(),
		action: z.string().nullable(),
	})
	.transform((row): Answer => ({
		qkey: row.qkey,
		rev: row.rev,
		ticked: row.ticked,
		note: row.note,
		status: row.status,
		statusNote: row.status_note,
		cells: row.cells,
		qhash: row.qhash,
		by: row.by_role,
		who: row.by_login,
		at: row.at,
		from: row.action === 'import' ? 'pdf' : null,
	}));

const HISTORY_COLUMNS =
	'qkey, rev, action, ticked, note, status, status_note, cells, qhash, by_role, by_login, at, reason';
const historyRow = z
	.object({
		qkey: z.string(),
		rev: z.number(),
		action: z.enum(['save', 'undo', 'import', 'import-cleared', 'rewritten']),
		ticked: tickedSchema,
		note: z.string(),
		status: statusSchema,
		status_note: z.string(),
		cells: cellsSchema,
		qhash: z.string(),
		by_role: roleSchema,
		by_login: z.string(),
		at: z.string(),
		reason: z.string().nullable(),
	})
	.transform((row) => ({
		qkey: row.qkey,
		line: {
			qhash: row.qhash,
			rev: row.rev,
			action: row.action,
			by: row.by_role,
			who: row.by_login,
			at: row.at,
			ticked: row.ticked,
			note: row.note,
			status: row.status,
			statusNote: row.status_note,
			cells: row.cells,
			reason: row.reason,
		} satisfies ExportedHistoryLine,
	}));

const COMMENT_COLUMNS =
	"id, qkey, reply_to, text, by_role, by_login, at, CASE WHEN resolved_at IS NULL THEN 'null' ELSE json_object('by', resolved_role, 'who', resolved_login, 'at', resolved_at) END AS resolved";
const commentRow = z
	.object({
		id: z.number(),
		qkey: z.string(),
		reply_to: z.number().nullable(),
		text: z.string(),
		by_role: roleSchema,
		by_login: z.string(),
		at: z.string(),
		resolved: json(z.object({ by: roleSchema, who: z.string(), at: z.string() }).nullable()),
	})
	.transform((row) => ({
		qkey: row.qkey,
		comment: {
			id: row.id,
			replyTo: row.reply_to,
			text: row.text,
			by: row.by_role,
			who: row.by_login,
			at: row.at,
			resolved: row.resolved,
		} satisfies Comment,
	}));

const boxRow = z.object({ box: json(boxSchema) }).transform((row) => row.box);

const countsRow = z.object({ qkey: z.string(), total: z.number(), open: z.number() });

export class AnswersStore {
	private constructor(private readonly db: DatabaseSync) {}

	/** Opens (and creates, readable by the owner only) `answers.db` in `dir`, bringing it up to date. */
	static open(dir: string): AnswersStore {
		mkdirSync(dir, { recursive: true, mode: 0o700 });
		const file = join(dir, 'answers.db');
		const db = new DatabaseSync(file);
		chmodSync(file, 0o600);
		// Temporary tables in memory: the server's root file system is read-only, and only the data folder is written.
		db.exec(
			'PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000; PRAGMA foreign_keys = ON; PRAGMA temp_store = MEMORY;',
		);
		const version = z.object({ user_version: z.number() }).parse(db.prepare('PRAGMA user_version').get());
		for (let step = version.user_version; step < MIGRATIONS.length; step++) {
			db.exec('BEGIN IMMEDIATE');
			db.exec(`${MIGRATIONS[step]}\nPRAGMA user_version = ${step + 1};`);
			db.exec('COMMIT');
		}
		return new AnswersStore(db);
	}

	close(): void {
		this.db.close();
	}

	/** Runs `work` in one immediate transaction: all of it is written, or none. */
	private tx<T>(work: () => T): T {
		this.db.exec('BEGIN IMMEDIATE');
		try {
			const result = work();
			this.db.exec('COMMIT');
			return result;
		} catch (error) {
			this.db.exec('ROLLBACK');
			throw error;
		}
	}

	/** The number every change moves on by one, so a page knows which events are newer than what it read. */
	seq(): number {
		const row = this.db.prepare("SELECT value FROM meta WHERE key = 'seq'").get();
		return row === undefined ? 0 : Number(row['value']);
	}

	private bumpSeq(): number {
		this.db
			.prepare(
				"INSERT INTO meta (key, value) VALUES ('seq', '1') ON CONFLICT (key) DO UPDATE SET value = CAST(value AS INTEGER) + 1",
			)
			.run();
		return this.seq();
	}

	/** The current answer to a question, or null when it has none. */
	current(qkey: string): Answer | null {
		const row = this.db.prepare(`SELECT ${ANSWER_COLUMNS} FROM ${ANSWER_FROM} WHERE a.qkey = ?`).get(qkey);
		return row === undefined ? null : answerRow.parse(row);
	}

	state(): State {
		const answers = this.db
			.prepare(`SELECT ${ANSWER_COLUMNS} FROM ${ANSWER_FROM} ORDER BY a.qkey`)
			.all()
			.map((row) => answerRow.parse(row));
		const history = this.db
			.prepare('SELECT qkey, COUNT(*) AS total, 0 AS open FROM history GROUP BY qkey ORDER BY qkey')
			.all()
			.map((row) => countsRow.parse(row));
		const rewritten = this.db
			.prepare("SELECT DISTINCT qkey FROM history WHERE action = 'rewritten' ORDER BY qkey")
			.all()
			.map((row) => z.object({ qkey: z.string() }).parse(row).qkey);
		return {
			seq: this.seq(),
			answers: Object.fromEntries(answers.map((answer) => [answer.qkey, answer])),
			history: Object.fromEntries(history.map((row) => [row.qkey, row.total])),
			comments: Object.fromEntries(
				this.allCounts().map((row) => [row.qkey, { total: row.total, open: row.open }]),
			),
			rewritten,
			boxes: this.boxes(),
		};
	}

	/** The follow-up boxes, in page order. */
	boxes(): Box[] {
		return this.db
			.prepare('SELECT box FROM boxes ORDER BY place')
			.all()
			.map((row) => boxRow.parse(row));
	}

	private insertBoxes(boxes: readonly Box[], at: string): void {
		const insert = this.db.prepare('INSERT INTO boxes (qkey, place, box, at) VALUES (?, ?, ?, ?)');
		boxes.forEach((box, place) => insert.run(box.key, place, JSON.stringify(box), at));
	}

	/**
	 * Puts `boxes` in place of the ones there are. A box people have answered or commented on cannot be left out: its
	 * history would belong to a question nobody can see. One whose words change keeps its answer, shown as reworded.
	 */
	setBoxes(boxes: readonly Box[], at: string): BoxesResult {
		return this.tx(() => {
			const kept = new Set(boxes.map((box) => box.key));
			const used = this.db.prepare(
				'SELECT qkey FROM history WHERE qkey = ? UNION SELECT qkey FROM comments WHERE qkey = ?',
			);
			const qkeys = this.boxes()
				.map((box) => box.key)
				.filter((key) => !kept.has(key) && used.get(key, key) !== undefined);
			if (qkeys.length > 0) return { kind: 'in_use', qkeys };
			this.db.exec('DELETE FROM boxes');
			this.insertBoxes(boxes, at);
			return { kind: 'set', seq: this.bumpSeq() };
		});
	}

	private insertAnswer(qkey: string, rev: number, content: AnswerContent, person: Person, at: string): void {
		this.db
			.prepare(
				`INSERT INTO answers (qkey, rev, ticked, note, status, status_note, cells, qhash, by_email, by_role, by_login, at)
				 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
				 ON CONFLICT (qkey) DO UPDATE SET rev = excluded.rev, ticked = excluded.ticked, note = excluded.note,
				 status = excluded.status, status_note = excluded.status_note, cells = excluded.cells,
				 qhash = excluded.qhash, by_email = excluded.by_email, by_role = excluded.by_role,
				 by_login = excluded.by_login, at = excluded.at`,
			)
			.run(qkey, rev, ...columnsOf(content), person.email, person.role, person.login, at);
	}

	private insertHistory(
		qkey: string,
		rev: number,
		action: Action,
		content: AnswerContent,
		person: Person,
		at: string,
		reason: string | null,
	): void {
		this.db
			.prepare(
				`INSERT INTO history (qkey, rev, action, ticked, note, status, status_note, cells, qhash, by_email, by_role, by_login, at, reason)
				 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
			)
			.run(qkey, rev, action, ...columnsOf(content), person.email, person.role, person.login, at, reason);
	}

	/** Writes the answer (rev 0: history only) and its history line; the caller holds the transaction. */
	private write(
		qkey: string,
		rev: number,
		content: AnswerContent,
		person: Person,
		at: string,
		action: Action,
		reason: string | null,
	): Answer {
		if (rev > 0) this.insertAnswer(qkey, rev, content, person, at);
		this.insertHistory(qkey, rev, action, content, person, at, reason);
		const { role: by, login: who } = person;
		return { qkey, rev, ...content, by, who, at, from: action === 'import' ? 'pdf' : null };
	}

	/**
	 * Saves an answer when the current revision is still `baseRev` (null: the question has no answer yet); otherwise
	 * answers the current one, so nobody overwrites a save they have not seen. An empty answer is saved like any other.
	 */
	save(qkey: string, baseRev: number | null, content: AnswerContent, person: Person, at: string): SaveResult {
		return this.tx(() => {
			const current = this.current(qkey);
			if ((current === null ? null : current.rev) !== baseRev) return { kind: 'conflict', current };
			const answer = this.write(qkey, baseRev === null ? 1 : baseRev + 1, content, person, at, 'save', null);
			return { kind: 'saved', answer, seq: this.bumpSeq() };
		});
	}

	/**
	 * Takes back the person's own last save, while it is still the current revision: the answer before it comes back
	 * as a new revision (an empty one when that save was the first). `blankHash` is the question's hash for that case.
	 */
	undo(qkey: string, rev: number, person: Person, at: string, blankHash: string): UndoResult {
		return this.tx(() => {
			const current = this.current(qkey);
			if (current === null || current.rev !== rev) return { kind: 'conflict', current };
			const own = this.db
				.prepare("SELECT id FROM history WHERE qkey = ? AND rev = ? AND action = 'save' AND by_email = ?")
				.get(qkey, rev, person.email);
			if (own === undefined) return { kind: 'not_undoable' };
			const before = this.db
				.prepare(`SELECT ${HISTORY_COLUMNS} FROM history WHERE qkey = ? AND rev = ? AND rev > 0`)
				.get(qkey, rev - 1);
			const content: AnswerContent =
				before === undefined
					? { ticked: [], note: '', status: null, statusNote: '', cells: {}, qhash: blankHash }
					: contentOf(historyRow.parse(before).line);
			const answer = this.write(qkey, rev + 1, content, person, at, 'undo', null);
			return { kind: 'undone', answer, seq: this.bumpSeq() };
		});
	}

	/** A question's history, newest first. */
	history(qkey: string): HistoryLine[] {
		return this.db
			.prepare(`SELECT ${HISTORY_COLUMNS} FROM history WHERE qkey = ? ORDER BY id DESC`)
			.all(qkey)
			.map((row) => {
				const { qhash: _qhash, ...line } = historyRow.parse(row).line;
				return line;
			});
	}

	/** Every question's history, newest first, by question, each line with its words' hash (for the download). */
	allHistory(): Record<string, ExportedHistoryLine[]> {
		const out: Record<string, ExportedHistoryLine[]> = {};
		for (const row of this.db.prepare(`SELECT ${HISTORY_COLUMNS} FROM history ORDER BY id DESC`).all()) {
			const { qkey, line } = historyRow.parse(row);
			(out[qkey] ??= []).push(line);
		}
		return out;
	}

	/** A question's comments, oldest first. */
	comments(qkey: string): Comment[] {
		return this.db
			.prepare(`SELECT ${COMMENT_COLUMNS} FROM comments WHERE qkey = ? ORDER BY id`)
			.all(qkey)
			.map((row) => commentRow.parse(row).comment);
	}

	/** Every question's comments, oldest first, by question. */
	allComments(): Record<string, Comment[]> {
		const out: Record<string, Comment[]> = {};
		for (const row of this.db.prepare(`SELECT ${COMMENT_COLUMNS} FROM comments ORDER BY id`).all()) {
			const { qkey, comment } = commentRow.parse(row);
			(out[qkey] ??= []).push(comment);
		}
		return out;
	}

	private allCounts(qkey?: string): z.infer<typeof countsRow>[] {
		const filter = qkey === undefined ? '' : 'WHERE qkey = ?';
		return this.db
			.prepare(
				`SELECT qkey, COUNT(*) AS total, COUNT(*) - COUNT(resolved_at) AS open FROM comments ${filter} GROUP BY qkey ORDER BY qkey`,
			)
			.all(...(qkey === undefined ? [] : [qkey]))
			.map((row) => countsRow.parse(row));
	}

	/** How many comments a question has, and how many are still open. */
	counts(qkey: string): CommentCounts {
		const [row] = this.allCounts(qkey);
		return row === undefined ? { total: 0, open: 0 } : { total: row.total, open: row.open };
	}

	private comment(id: number): { qkey: string; comment: Comment } | undefined {
		const row = this.db.prepare(`SELECT ${COMMENT_COLUMNS} FROM comments WHERE id = ?`).get(id);
		return row === undefined ? undefined : commentRow.parse(row);
	}

	/** Adds a comment, or a reply to one of the same question's comments. */
	addComment(qkey: string, text: string, replyTo: number | null, person: Person, at: string): CommentResult {
		return this.tx(() => {
			if (replyTo !== null && this.comment(replyTo)?.qkey !== qkey) return { kind: 'no_parent' };
			const added = this.db
				.prepare(
					'INSERT INTO comments (qkey, reply_to, text, by_email, by_role, by_login, at) VALUES (?, ?, ?, ?, ?, ?, ?)',
				)
				.run(qkey, replyTo, text, person.email, person.role, person.login, at);
			const seq = this.bumpSeq();
			const { comment } = commentRow.parse(
				this.db.prepare(`SELECT ${COMMENT_COLUMNS} FROM comments WHERE id = ?`).get(added.lastInsertRowid),
			);
			return { kind: 'added', comment, counts: this.counts(qkey), seq };
		});
	}

	/** Marks a comment resolved; one already resolved stays as it was (and `seq` is null: nothing changed). */
	resolveComment(id: number, person: Person, at: string): ResolveResult {
		return this.tx(() => {
			const changed = this.db
				.prepare(
					'UPDATE comments SET resolved_by = ?, resolved_role = ?, resolved_login = ?, resolved_at = ? WHERE id = ? AND resolved_at IS NULL',
				)
				.run(person.email, person.role, person.login, at, id);
			const found = this.comment(id);
			if (found === undefined) return { kind: 'missing' };
			const seq = changed.changes === 0 ? null : this.bumpSeq();
			return { kind: 'resolved', qkey: found.qkey, comment: found.comment, counts: this.counts(found.qkey), seq };
		});
	}

	/**
	 * Writes a seed's lines once (kept in `meta` under `key`): nothing when it was written before, or when any of its
	 * questions already has history (a seed never writes over anyone's answers).
	 */
	seedOnce(key: string, lines: readonly SeedLine[], at: string): SeedResult {
		return this.tx(() => {
			const done = this.db.prepare('SELECT value FROM meta WHERE key = ?').get(key);
			if (done !== undefined) return { kind: 'already', at: String(done['value']) };
			const qkeys = [...new Set(lines.map((line) => line.qkey))];
			const busy = qkeys.filter(
				(qkey) => this.db.prepare('SELECT id FROM history WHERE qkey = ? LIMIT 1').get(qkey) !== undefined,
			);
			if (busy.length > 0) return { kind: 'busy', qkeys: busy };
			for (const line of lines)
				this.write(
					line.qkey,
					line.action === 'import' ? 1 : 0,
					line.content,
					line.person,
					line.at,
					line.action,
					line.reason,
				);
			this.db.prepare('INSERT INTO meta (key, value) VALUES (?, ?)').run(key, at);
			return { kind: 'loaded', seq: this.bumpSeq() };
		});
	}

	/**
	 * Restores another answers file (the Mac's, moved to the server) as it was: the same revisions, times, roles and
	 * login IDs, comments with the same ids, and the same `seq`. Only into an empty file, in one transaction. Nobody's email is in
	 * the download, so restored lines keep none (an undo of a restored save is refused). A `meta` line says when.
	 */
	importAll(data: ImportData, at: string): ImportResult {
		return this.tx(() => {
			const used = z
				.object({ total: z.number() })
				.parse(
					this.db
						.prepare(
							'SELECT (SELECT COUNT(*) FROM answers) + (SELECT COUNT(*) FROM history) + (SELECT COUNT(*) FROM comments) + (SELECT COUNT(*) FROM boxes) AS total',
						)
						.get(),
				);
			if (used.total > 0) return { kind: 'not_empty' };
			for (const answer of data.answers)
				this.insertAnswer(answer.qkey, answer.rev, answer, restored(answer), answer.at);
			for (const { qkey, line } of data.history)
				this.insertHistory(qkey, line.rev, line.action, line, restored(line), line.at, line.reason);
			for (const { qkey, comment } of data.comments) {
				const resolved =
					comment.resolved === null
						? [null, null, '', null]
						: ['', comment.resolved.by, comment.resolved.who, comment.resolved.at];
				this.db
					.prepare(
						`INSERT INTO comments (id, qkey, reply_to, text, by_email, by_role, by_login, at, resolved_by, resolved_role, resolved_login, resolved_at)
						 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
					)
					.run(
						comment.id,
						qkey,
						comment.replyTo,
						comment.text,
						'',
						comment.by,
						comment.who,
						comment.at,
						...resolved,
					);
			}
			this.insertBoxes(data.boxes, at);
			const meta = this.db.prepare('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)');
			meta.run('seq', String(data.seq));
			meta.run('imported', JSON.stringify({ at, exportedAt: data.exportedAt }));
			return {
				kind: 'imported',
				counts: { answers: data.answers.length, history: data.history.length, comments: data.comments.length },
			};
		});
	}
}

/** Who a restored line says did it: their role and login ID, and no email, because the download holds none. */
const restored = (line: { by: Role; who: string }): Person => ({ email: '', role: line.by, login: line.who });

function contentOf(line: AnswerContent): AnswerContent {
	const { ticked, note, status, statusNote, cells, qhash } = line;
	return { ticked, note, status, statusNote, cells, qhash };
}

/** An answer's own columns, in the tables' order. */
function columnsOf(content: AnswerContent) {
	return [
		JSON.stringify(content.ticked),
		content.note,
		content.status,
		content.statusNote,
		JSON.stringify(content.cells),
		content.qhash,
	] as const;
}
