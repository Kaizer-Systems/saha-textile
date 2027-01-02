import type {
	ExactSum,
	FileImport,
	FileImportMark,
	FileImportRow,
	FileImportState,
	FileImportTrouble,
} from '@saha-textile/contracts';

import {
	StoredFileChangedError,
	type DatabaseRoomPort,
	type FileImportRepository,
	type FileImportRowRepository,
	type StoragePort,
	type TransactionContext,
	type TransactionManagerPort,
} from '../ports/index';

import { HEAD_BYTES, readHead } from './file-head';
import { afterBatch, BATCH_BYTES, FIRST_PACE, MOST_ROWS, nextTryMs, roomMissing, type ImportPace } from './import-pace';
import { addMarks, sumsWith, BLANK, inOneOrder, LINES, PRINT, printOf, sameSums, type ExactSums } from './import-sums';
import { afterEvent, type FileImportEvent } from './import-table';
import type { ImportWork, ReadRow } from './import-work';
import { RowReader, type RawRow, type ReadLetters } from './raw-rows';

/** A batch that ended the worker so often is done row by row; the row that does it alone so often again is named. */
const TRIES = 3;

export interface ImportEngineParts {
	readonly imports: FileImportRepository;
	readonly rows: FileImportRowRepository;
	readonly files: Pick<StoragePort, 'readFrom' | 'delete' | 'stopUploads'>;
	readonly transactions: TransactionManagerPort;
	readonly database: DatabaseRoomPort;
	readonly works: readonly ImportWork[];
	readonly read: ReadLetters;
	readonly now: () => Date;
	readonly rest: (ms: number) => Promise<void>;
	/** Told of a batch that failed for a reason the import doesn't know. */
	readonly onFault: (error: unknown, file: FileImport) => void;
	/** How many rows the largest batch takes, and how many bytes of the file: the tests cut batches of 1, 2, 3 and 7 rows. */
	readonly most?: number;
	readonly mostBytes?: number;
}

/** The storage didn't answer: the import waits for it, and nothing is lost. */
class StorageAway extends Error {}
/** Somebody else moved the import: this batch writes nothing. */
class Overtaken extends Error {}
/** Waiting rows aren't where the record says, as after a restored backup: the import stops, and nothing of it counts. */
class RowsMissing extends Error {}

/** The rows of the file from one place on, kept open from batch to batch of one round. */
class OpenFile {
	private readonly pieces: AsyncIterator<Uint8Array>;
	private readonly reader: RowReader;
	private waiting: RawRow[] = [];
	private ended = false;

	constructor(
		pieces: AsyncIterable<Uint8Array>,
		/** The byte its next row begins at. */
		public byte: number,
		reader: RowReader,
		/** How many bytes are still to come. */
		private left: number,
	) {
		this.pieces = pieces[Symbol.asyncIterator]();
		this.reader = reader;
	}

	/** The next rows, up to so many and up to so many bytes of them, and whether they are the file's last. */
	async take(most: number, mostBytes: number): Promise<{ rows: RawRow[]; last: boolean }> {
		const rows: RawRow[] = [];
		let bytes = 0;
		for (;;) {
			while (this.waiting.length && rows.length < most && bytes < mostBytes) {
				const row = this.waiting.shift() as RawRow;
				rows.push(row);
				bytes += row.to - row.from;
				this.byte = row.to;
			}
			if (this.waiting.length || this.ended) break;
			if (rows.length >= most || bytes >= mostBytes) break;
			const piece = await this.pieces.next().catch((error: unknown) => {
				throw error instanceof StoredFileChangedError ? error : new StorageAway(String(error));
			});
			// A line that broke off is no end of the file: the rows after it would be missing.
			if (piece.done && this.left > 0) throw new StorageAway(`cut short by ${this.left} bytes`);
			this.ended = piece.done === true;
			this.left -= piece.done ? 0 : piece.value.byteLength;
			this.waiting = piece.done ? this.reader.end() : this.reader.push(piece.value);
		}
		return { rows, last: this.ended && !this.waiting.length };
	}

	async close(): Promise<void> {
		await this.pieces.return?.();
	}
}

/** A row of blank cells is none; but the last one without its line end may be the beginning of a row that isn't. */
const isBlank = ({ fault, cells, cutOff }: RawRow) =>
	!fault && cells.every((cell) => !cell.trim()) && !(cutOff && cells.length > 1);
/**
 * The file breaks off inside this row: no line end closes it, and a cell is missing or a quote still open. A rest of spaces
 * alone is no row, and one with too many cells has them all.
 */
const breaksOff = ({ cutOff, fault, cells }: RawRow, width: number) =>
	cutOff &&
	(fault === 'quote_open' ||
		fault === 'too_long' ||
		(cells.length < width && cells.some((cell, at) => at > 0 || cell.trim())));
const trouble = (code: string, details: FileImportTrouble['details'] = {}, number: number | null = null) => ({
	code,
	number,
	details,
});
/** A letter that can't be shown: one the file's alphabet doesn't have, or a control mark within a cell. */
const DAMAGED = /\uFFFD|(?![\t\r\n])\p{Cc}/u;
/**
 * What is odd in a row whatever its kind, for a person to look at: it couldn't be taken apart (`fault`) and waits for their
 * answer; it may have been meant otherwise (`doubt`); a letter in a cell its kind reads can't be shown; no line end closes
 * it, so nobody can tell whether its last cell is whole.
 */
function oddities({ cells, fault, doubt, said, cutOff }: RawRow, { columns }: FileImport): FileImportMark[] {
	const mark = (code: string, what: string, made: string | null) => ({
		code,
		said: what,
		made,
		stops: code === fault,
	});
	const read = columns ? Object.values(columns).map((column) => cells[column] ?? '') : cells;
	const last = cells.at(-1) ?? null;
	return [
		...(fault ? [mark(fault, said, null)] : []),
		...(doubt ? [mark(doubt, said, null)] : []),
		...read.filter((cell) => DAMAGED.test(cell)).map((cell) => mark('letters_damaged', cell, cell)),
		...(cutOff ? [mark('last_row_open', last ?? said, last)] : []),
	];
}
/** How often each mark came up stands among the second reading's sums, and what its rows come in with, under these. */
const MARK = 'mark:';
const FOUND = 'found:';
const COMES_IN = 'comes in:';
const prefixed = (prefix: string, counts: Readonly<Record<string, number | ExactSum>>): Record<string, ExactSum> =>
	Object.fromEntries(Object.entries(counts).map(([code, count]) => [`${prefix}${code}`, String(count)]));
type Differs = Omit<FileImportTrouble, 'code'>;
/** A row as the file says it now, and as it waited: what was found in it, and where it stands in the file. */
function sameRow(now: FileImportRow, waited: FileImportRow): boolean {
	const asRead = ({ match: _match, found: _found, needs: _needs, answer: _answer, ...row }: FileImportRow) =>
		inOneOrder(row);
	return asRead(now) === asRead(waited);
}
/** Whether a person is shown a row in the list: something was marked in it, or it needs an answer. */
export const isListed = ({ marks, found, needs }: Pick<FileImportRow, 'marks' | 'found' | 'needs'>): boolean =>
	needs || marks.length > 0 || found.length > 0;
/** Where the rows begin, for a state that goes through them from the first one on. */
const firstPlace = ({ head }: Pick<FileImport, 'head'>): FileImport['at'] => ({
	byte: head?.byte ?? 0,
	line: head?.line ?? 1,
	number: head?.number ?? 1,
	row: 1,
});

/** What changes with every change of state, whoever makes it: the next round of work begins at the first row. */
export function enterState(file: FileImport, state: FileImportState, now: Date): Partial<FileImport> {
	return {
		state,
		run: file.run + 1,
		at: firstPlace(file),
		begun: 0,
		singlyTo: 0,
		waiting: null,
		movedAt: now.toISOString(),
		...(state === 'matching' ? { found: {}, open: 0, listed: 0 } : {}),
		...(state === 'checking' ? { check: {} } : {}),
		// What it wrote goes after an undo, also when its file and its waiting rows are long gone.
		...(state === 'undone' ? { tidied: false } : {}),
		...(['brought_in', 'given_up', 'undone'].includes(state) ? { endedAt: now.toISOString() } : {}),
	};
}

/**
 * The worker's part of bringing in a file of any size: reading it, looking its rows up, writing them, checking all of it
 * against the file, and taking away what was given up.
 *
 * One batch is one step: the import's record moves past its rows, only if it still stands where the batch began, and then
 * the rows are written. So a worker that stops anywhere loses nothing, one that was overtaken writes nothing, and the next
 * goes on from the record alone. The storage is never called inside a step.
 */
export class FileImportEngine {
	constructor(private readonly parts: ImportEngineParts) {}

	/** Works until `stop` says so or nothing is left to do; the imports under way take turns, batch by batch. */
	async round(stop: () => boolean): Promise<number> {
		const round = new Round(this.parts);
		try {
			return await round.run(stop);
		} finally {
			await round.close();
		}
	}
}

/** One round of the worker's job. All it holds in the memory (the open files, the pace) ends with it. */
class Round {
	private readonly open = new Map<string, OpenFile>();
	private readonly pace = new Map<string, ImportPace>();
	private readonly begun = new Set<string>();

	constructor(private readonly parts: ImportEngineParts) {}

	async run(stop: () => boolean): Promise<number> {
		let batches = 0;
		while (!stop()) {
			const looked = this.parts.now().getTime();
			const file = await this.parts.imports.nextForWork(this.parts.now().toISOString());
			if (!file) break;
			const before = this.parts.now().getTime();
			try {
				const ready = this.begun.has(file.id) ? file : await this.begin(file);
				if (!ready) continue;
				const rows = await this.batch(ready);
				batches += 1;
				if (rows) this.keepPace(file.id, rows, this.parts.now().getTime() - before, before - looked);
			} catch (error) {
				await this.close(file.id);
				await this.leaveNoPlace(file);
				if (error instanceof Overtaken) continue;
				if (error instanceof StorageAway) await this.wait(file, 'storage', null);
				else if (error instanceof StoredFileChangedError) await this.stopIt(file, trouble('file_changed'));
				else if (error instanceof RowsMissing) await this.stopIt(file, trouble('rows_missing'));
				else {
					this.parts.onFault(error, file);
					await this.wait(file, 'again', null);
				}
			}
			const { restMs } = this.paceOf(file.id);
			if (restMs) await this.parts.rest(restMs);
		}
		return batches;
	}

	async close(id?: string): Promise<void> {
		for (const key of id ? [id] : [...this.open.keys()]) {
			await this.open.get(key)?.close();
			this.open.delete(key);
		}
	}

	private paceOf(id: string): ImportPace {
		return this.pace.get(id) ?? FIRST_PACE;
	}

	private keepPace(id: string, rows: number, tookMs: number, lookMs: number): void {
		this.pace.set(id, afterBatch(this.paceOf(id), { rows, tookMs, lookMs }));
	}

	/** How many rows the next batch takes: one after the other where a batch has ended the worker before. */
	private size(file: FileImport): number {
		if (file.at.row <= file.singlyTo) return 1;
		return Math.min(this.paceOf(file.id).rows, this.parts.most ?? MOST_ROWS);
	}

	private get mostBytes(): number {
		return this.parts.mostBytes ?? BATCH_BYTES;
	}

	/** Changes the import if it still stands where this batch found it. */
	private async move(file: FileImport, to: Partial<FileImport>, context?: TransactionContext): Promise<FileImport> {
		const from = { state: file.state, run: file.run, row: file.at.row, byte: file.at.byte };
		const moved = await this.parts.imports.change(
			file.id,
			from,
			{ movedAt: this.parts.now().toISOString(), ...to },
			context,
		);
		if (!moved) throw new Overtaken();
		return moved;
	}

	/**
	 * The step of a batch whose end shows only once it is done. It takes the record first all the same: who was overtaken, or
	 * comes at the same moment as another, finds that out there, and not by rows that stand there already.
	 */
	private step<Done>(
		file: FileImport,
		work: (context: TransactionContext) => Promise<Done>,
		to: (done: Done) => Partial<FileImport>,
	): Promise<Done> {
		return this.parts.transactions.withTransaction(async (context) => {
			await this.move(file, {}, context);
			const done = await work(context);
			await this.move(file, to(done), context);
			return done;
		});
	}

	/**
	 * Whoever was overtaken in the first batch may have made the place for the rows again after the import was over and its
	 * own was gone: then nobody else would take it away. Its file may be gone by then too, so any failure may mean this.
	 */
	private async leaveNoPlace({ id, state, at }: FileImport): Promise<void> {
		if (state !== 'reading' || at.row !== 1) return;
		const now = await this.parts.imports.find(id);
		if (!now || now.tidied || ['removing', 'given_up', 'undone'].includes(now.state))
			await this.parts.rows.drop(id);
	}

	/** The change that follows from an event; a file that is right goes on, one that isn't stops and says why. */
	private entering(file: FileImport, event: FileImportEvent, more: Partial<FileImport> = {}): Partial<FileImport> {
		const state = afterEvent(file.state, event) as FileImportState;
		return { ...more, ...enterState({ ...file, ...more }, state, this.parts.now()) };
	}

	private async stopIt(file: FileImport, why: FileImportTrouble): Promise<void> {
		await this.move(file, this.entering(file, 'ended_wrong', { trouble: why })).catch((error: unknown) => {
			if (!(error instanceof Overtaken)) throw error;
		});
	}

	/**
	 * It is tried again in a while, at longer and longer intervals, without end: the storage didn't answer, the disk has no
	 * room, or a batch failed for a reason nobody knows. Only the last counts as a try of that batch.
	 */
	private async wait(
		file: FileImport,
		what: NonNullable<FileImport['waiting']>['for'],
		missingBytes: number | null,
	): Promise<void> {
		this.begun.delete(file.id);
		const before = file.waiting?.for === what ? file.waiting : null;
		const now = this.parts.now();
		const times = (before?.times ?? 0) + 1;
		const again = new Date(now.getTime() + nextTryMs(times)).toISOString();
		const waiting = { for: what, since: before?.since ?? now.toISOString(), missingBytes, again, times };
		await this.move(file, what === 'again' ? { waiting } : { waiting, begun: 0 }).catch((error: unknown) => {
			if (!(error instanceof Overtaken)) throw error;
		});
	}

	/**
	 * The first batch of an import in this round: it counts that it was begun, so a row that ends the worker each time is
	 * found, and looks whether the database's disk has room. Null when it waits or stopped.
	 */
	private async begin(file: FileImport): Promise<FileImport | null> {
		// What only takes away or tidies has nothing to stop for: it is tried again in every round.
		if (file.begun >= TRIES * 2 && afterEvent(file.state, 'ended_wrong') === 'stopped') {
			await this.stopIt(file, trouble('row_fails', {}, await this.numberAt(file)));
			return null;
		}
		const missing = await this.missingRoom(file);
		if (missing > 0) {
			await this.wait(file, 'room', missing);
			return null;
		}
		const begun = file.begun + 1;
		// The rows up to the end of the largest batch there can be are done one by one.
		const singlyTo = begun === TRIES ? file.at.row + MOST_ROWS : file.singlyTo;
		const begunFile = await this.move(file, { begun, singlyTo, waiting: null });
		this.begun.add(file.id);
		return begunFile;
	}

	/** The row the import stands at, as a spreadsheet shows it. */
	private async numberAt({ id, state, at }: FileImport): Promise<number | null> {
		if (state === 'reading' || state === 'checking') return at.number;
		const [row] = await this.parts.rows.range(id, at.row, at.row);
		return row?.number ?? null;
	}

	/** What the database's disk is short of for the rest of this import; taking away needs none. */
	private async missingRoom(file: FileImport): Promise<number> {
		if (!['reading', 'matching', 'bringing'].includes(file.state)) return 0;
		const disk = await this.parts.database.room();
		if (!disk) return 0;
		const { bytes } = file.file;
		const reading = file.state === 'reading';
		const kept = reading ? file.at.byte : bytes;
		// Written rows follow one another as the rows do: what part of them stands is known by their numbers.
		const standing = file.state === 'bringing' && file.rows ? (file.at.row - 1) / file.rows : 0;
		// Before the first row stands, nothing is known of how much room one takes.
		const fileBytes = reading && file.at.row === 1 ? 0 : kept;
		const taken = { roomBytes: await this.parts.rows.roomBytes(file.id), fileBytes };
		return roomMissing(disk, { toKeep: bytes - kept, toWrite: bytes * (1 - standing) }, taken);
	}

	/** One batch of whatever the import's state asks for; answers how many rows it went through. */
	private async batch(file: FileImport): Promise<number> {
		const work = this.parts.works.find(({ kind }) => kind === file.kind);
		if (!work) throw new Error(`No import of the kind ${file.kind} is known here`);
		if (file.state === 'columns' || (file.state === 'reading' && !file.head)) return this.head(file);
		if (file.state === 'reading') return this.reading(file, work);
		if (file.state === 'matching') return file.written ? this.takingAway(file, work) : this.matching(file, work);
		if (file.state === 'bringing') return this.bringing(file, work);
		if (file.state === 'checking') return this.checking(file, work);
		if (file.state === 'removing' || (file.state === 'undone' && file.written)) return this.takingAway(file, work);
		if (file.state === 'brought_in' && file.listed && file.rows && file.at.row <= file.rows)
			return this.keeping(file, file.rows);
		return this.tidying(file);
	}

	/** The next rows of the file, from where the import stands. */
	private async rowsOf(file: FileImport, most: number) {
		const { head, at } = file;
		const { key, etag, bytes } = file.file;
		if (!head || !key || !etag) throw new StoredFileChangedError(String(key));
		let open = this.open.get(file.id);
		if (open?.byte !== at.byte) {
			await this.close(file.id);
			const reader = new RowReader(head, this.parts.read, at);
			const pieces = this.parts.files.readFrom({ key, from: at.byte, etag });
			open = new OpenFile(pieces, at.byte, reader, bytes - at.byte);
			this.open.set(file.id, open);
		}
		return { ...(await open.take(most, this.mostBytes)), columns: head.heading.length };
	}

	/** What the start of the file says. Whoever brings it then says which heading holds what. */
	private async head(file: FileImport): Promise<number> {
		const { key, etag, bytes } = file.file;
		if (!key || !etag) throw new StoredFileChangedError(String(key));
		const start = new Uint8Array(Math.min(bytes, HEAD_BYTES));
		let filled = 0;
		try {
			for await (const piece of this.parts.files.readFrom({ key, from: 0, etag })) {
				const fits = piece.subarray(0, start.byteLength - filled);
				start.set(fits, filled);
				filled += fits.byteLength;
				if (filled === start.byteLength) break;
			}
		} catch (error) {
			throw error instanceof StoredFileChangedError ? error : new StorageAway(String(error));
		}
		if (filled < start.byteLength) throw new StorageAway('cut short');
		const head = readHead(start, bytes <= HEAD_BYTES, this.parts.read);
		if (typeof head === 'string') await this.stopIt(file, trouble(head));
		else await this.move(file, { head, at: firstPlace({ head }), begun: 0 });
		return 0;
	}

	/** What a raw row becomes: a row of the import, or null for a blank one. */
	private kept(raw: RawRow, row: number, file: FileImport, work: ImportWork): FileImportRow {
		const { key, values, marks, sums }: ReadRow = work.read(raw, file);
		const { line, lines, number, from, to } = raw;
		const all = [...marks, ...oddities(raw, file)];
		const place = { row, line, lines, number, from, to, key, values: { ...values }, marks: all };
		const needs = all.some(({ stops }) => stops);
		const own = sumsWith({}, { ...sums, [LINES]: BigInt(lines), [PRINT]: printOf(place) });
		return { ...place, sums: own, match: null, found: [], needs, answer: null };
	}

	/** A batch of the file, read: its rows, and where the import stands after it. */
	private async readBatch(file: FileImport, work: ImportWork, most: number) {
		const { rows: raw, last, columns } = await this.rowsOf(file, most);
		const rows: FileImportRow[] = [];
		let at = file.at;
		let sums: ExactSums = {};
		for (const one of raw) {
			if (isBlank(one)) sums = sumsWith(sums, { [BLANK]: BigInt(one.lines) });
			else {
				const row = this.kept(one, at.row, file, work);
				rows.push(row);
				sums = sumsWith(sums, row.sums);
			}
			const row = at.row + (isBlank(one) ? 0 : 1);
			at = { byte: one.to, line: one.line + one.lines, number: one.number + 1, row };
		}
		const broken = raw.find((one) => breaksOff(one, columns))?.number ?? null;
		return { rows, at, sums, last, broken, through: raw.length };
	}

	private async reading(file: FileImport, work: ImportWork): Promise<number> {
		if (file.at.row === 1) await this.parts.rows.open(file.id);
		const { rows, at, sums, last, broken, through } = await this.readBatch(file, work, this.size(file));
		if (broken !== null) {
			await this.stopIt(file, trouble('file_breaks_off', {}, broken));
			return through;
		}
		const marks = rows.flatMap((row) => row.marks);
		const read: Partial<FileImport> = {
			sums: sumsWith(file.sums, sums),
			marks: addMarks(file.marks, marks),
			open: file.open + rows.filter(({ needs }) => needs).length,
			listed: file.listed + rows.filter(isListed).length,
		};
		let to: Partial<FileImport> = { ...read, at, begun: 0 };
		if (last) {
			const whole = { ...file, ...read, at, rows: at.row - 1 };
			const wrong = whole.rows ? work.wrong(whole) : trouble('file_without_rows');
			to = this.entering(file, wrong ? 'ended_wrong' : 'ended_right', {
				...read,
				rows: whole.rows,
				trouble: wrong,
			});
		}
		await this.parts.transactions.withTransaction(async (context) => {
			await this.move(file, to, context);
			if (rows.length) await this.parts.rows.insert(file.id, rows, context);
		});
		return through;
	}

	/** The next waiting rows, no more bytes of them than are read from the file at once, and whether they are the last. */
	private async nextRows(file: FileImport): Promise<{ rows: FileImportRow[]; last: boolean }> {
		const from = file.at.row;
		const to = Math.min(from + this.size(file) - 1, file.rows ?? 0);
		const rows = await this.parts.rows.range(file.id, from, to, this.mostBytes);
		const bytes = rows.reduce((sum, row) => sum + row.to - row.from, 0);
		// Fewer than asked for only where they are as many bytes as a batch holds; and there is none missing between them.
		const until = from + rows.length - 1;
		if ((until !== to && bytes < this.mostBytes) || rows.at(-1)?.row !== until) throw new RowsMissing();
		return { rows, last: until === file.rows };
	}

	private pastThem(file: FileImport, rows: readonly FileImportRow[]): Partial<FileImport> {
		return { at: { ...file.at, row: file.at.row + rows.length }, begun: 0 };
	}

	private async matching(file: FileImport, work: ImportWork): Promise<number> {
		const { rows, last } = await this.nextRows(file);
		const basis = file.at.row === 1 ? await work.basis(file) : file.basis;
		const looked = await work.lookUp(rows, file, (keys) => this.parts.rows.lastWith(file.id, keys, file.at.row));
		const matches = rows.map(({ row, marks }, at) => {
			const { match, found, needs } = looked[at] as (typeof looked)[number];
			// A mark that stops needs its answer, whatever the row was matched to.
			return { row, marks, match, found, needs: needs || [...marks, ...found].some(({ stops }) => stops) };
		});
		const found: Partial<FileImport> = {
			basis,
			found: addMarks(
				file.found,
				matches.flatMap((match) => match.found),
			),
			open: file.open + matches.filter(({ needs }, at) => needs && !rows[at]?.answer).length,
			listed:
				file.listed +
				matches.filter((match, at) => isListed({ ...(rows[at] as FileImportRow), ...match })).length,
		};
		const to = last ? this.entering(file, 'ended_right', found) : { ...this.pastThem(file, rows), ...found };
		await this.parts.transactions.withTransaction(async (context) => {
			await this.move(file, to, context);
			await this.parts.rows.match(file.id, matches, context);
		});
		return rows.length;
	}

	private async bringing(file: FileImport, work: ImportWork): Promise<number> {
		const { rows, last } = await this.nextRows(file);
		const to = last ? this.entering(file, 'ended_right') : this.pastThem(file, rows);
		await this.parts.transactions.withTransaction(async (context) => {
			await this.move(file, { ...to, written: true }, context);
			await work.write(rows, file, context);
		});
		return rows.length;
	}

	/**
	 * The file is read a second time, its batches cut at other places, and each row is held against the row that waited and
	 * against what was written. The database itself adds both up, batch by batch. Any difference stops the import; nothing of
	 * it counts.
	 */
	private async checking(file: FileImport, work: ImportWork): Promise<number> {
		const size = this.size(file);
		const most = file.at.row === 1 && size > 1 ? Math.ceil(size / 2) : size;
		const batch = await this.readBatch(file, work, most);
		const check: Record<string, ExactSum> = sumsWith(file.check, batch.sums);
		const [first] = batch.rows;
		const found = first ? await this.differsInBatch(file, work, batch, check, first.number) : null;
		const at = batch.at;
		const what = found ?? (batch.last ? await this.differsInAll({ ...file, at, check }, work) : null);
		if (what) await this.stopIt(file, { ...what, code: 'check_differs' });
		else
			await this.move(file, batch.last ? this.entering(file, 'ended_right', { check }) : { at, check, begun: 0 });
		return batch.through;
	}

	/** What is wrong with the rows of a batch of the second reading; its marks are counted into `check`. */
	private async differsInBatch(
		file: FileImport,
		work: ImportWork,
		{ rows, sums }: { rows: readonly FileImportRow[]; sums: ExactSums },
		check: Record<string, ExactSum>,
		number: number,
	): Promise<Differs | null> {
		const [from, to] = [file.at.row, file.at.row + rows.length - 1];
		const waiting = await this.parts.rows.range(file.id, from, to);
		const written = await work.written(file, from, to);
		let due: ExactSums = {};
		for (const [place, row] of rows.entries()) {
			const waited = waiting[place];
			const stand = written.filter((one) => one.row === row.row);
			const isThere = waited && sameRow(row, waited) && stand.length === 1;
			if (!isThere || stand[0]?.text !== work.expected(waited, file))
				return { number: row.number, details: { what: 'row' } };
			due = sumsWith(due, work.comesIn(waited));
		}
		const { [BLANK]: _blank, ...ofRows } = sums;
		const kept = await this.parts.rows.totals(file.id, Object.keys(ofRows), from, to);
		if (kept.rows !== rows.length || kept.open || !sameSums(kept.sums, ofRows))
			return { number, details: { what: 'kept' } };
		const added = await work.writtenTotals(file, from, to);
		if (added.rows !== rows.length || !sameSums(added.sums, due)) return { number, details: { what: 'written' } };
		const counts = [
			...Object.entries(kept.marks).map(([code, count]) => [`${MARK}${code}`, BigInt(count)] as const),
			...Object.entries(kept.found).map(([code, count]) => [`${FOUND}${code}`, BigInt(count)] as const),
		];
		Object.assign(check, sumsWith(sumsWith(check, Object.fromEntries(counts)), prefixed(COMES_IN, due)));
		return null;
	}

	/**
	 * What doesn't agree over the whole file, once all of it was read again. What the rows come in with is what whoever pressed
	 * "Bring in" was shown: the file's own sums, and what the answers changed in them.
	 */
	private async differsInAll(file: FileImport, work: ImportWork): Promise<Differs | null> {
		const { rows, sums, answered, check, at, marks, found } = file;
		const differs = (what: string): Differs => ({ number: null, details: { what } });
		if (at.row - 1 !== rows || at.byte !== file.file.bytes) return differs('rows');
		const { [LINES]: _lines, [BLANK]: _blank, [PRINT]: _print, ...own } = sums;
		const counted = { ...prefixed(MARK, marks), ...prefixed(FOUND, found) };
		if (!sameSums(check, { ...sums, ...counted, ...prefixed(COMES_IN, sumsWith(own, answered)) }))
			return differs('sums');
		// Every line of the file is a heading's, a blank one or a row's.
		const above = BigInt(firstPlace(file).line - 1);
		const lines = [LINES, BLANK].reduce((sum, key) => sum + BigInt(sums[key] ?? 0), above);
		if (lines !== BigInt(at.line - 1)) return differs('lines');
		// Each row from the first to the last was looked at; so there is none too many when these are the ends.
		const ends = inOneOrder({ first: 1, last: rows });
		if (inOneOrder(await this.parts.rows.ends(file.id)) !== ends) return differs('kept');
		if (inOneOrder(await work.writtenEnds(file)) !== ends) return differs('written');
		return null;
	}

	/** The rows with something marked in them stay with an import that counts, so they can be looked at later as well. */
	private async keeping(file: FileImport, last: number): Promise<number> {
		const most = { rows: this.size(file), bytes: this.mostBytes };
		const kept = await this.step(
			file,
			(context) => this.parts.rows.keep(file.id, file.at.row, most, context),
			// Past the last row of the file when there is none left to keep.
			(numbers) => ({ at: { ...file.at, row: (numbers.at(-1) ?? last) + 1 }, begun: 0 }),
		);
		return kept.length;
	}

	/**
	 * Takes away what it wrote, before its rows are looked up again or because it was given up or undone; then the marked rows
	 * that stayed with it while it counted.
	 */
	private async takingAway(file: FileImport, work: ImportWork): Promise<number> {
		const most = Math.min(this.paceOf(file.id).rows, this.parts.most ?? MOST_ROWS);
		return this.step(
			file,
			async (context) => {
				const written = await work.takeAway(file, most, context);
				const marked = written < most ? await this.parts.rows.forget(file.id, most - written, context) : 0;
				return written + marked;
			},
			(gone) => {
				const all = gone < most;
				const over = all && file.state === 'removing';
				return { ...(over ? this.entering(file, 'ended_right') : { begun: 0 }), written: !all };
			},
		);
	}

	/** Its file and its waiting rows, once it is over. The storage is asked first, so a file is never forgotten. */
	private async tidying(file: FileImport): Promise<number> {
		const { key } = file.file;
		try {
			if (key) {
				// In this order: an upload being put together is either stopped, or stands before the file is deleted.
				await this.parts.files.stopUploads(key);
				await this.parts.files.delete(key);
			}
		} catch (error) {
			throw new StorageAway(String(error));
		}
		await this.parts.rows.drop(file.id);
		const listed = file.state === 'brought_in' ? file.listed : 0;
		await this.move(file, { tidied: true, listed, file: { ...file.file, key: null, uploadId: null } });
		return 0;
	}
}
