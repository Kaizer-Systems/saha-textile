import type {
	FileImport,
	FileImportAnswer,
	FileImportKind,
	FileImportState,
	FileImportTrouble,
} from '@saha-textile/contracts';

import {
	ImportUnderWayError,
	type FileImportRepository,
	type FileImportRowRepository,
	type StoragePort,
	type TransactionContext,
	type TransactionManagerPort,
} from '../ports/index';

import { enterState } from './import-engine';
import { afterEvent, type FileImportEvent } from './import-table';
import { nextTryMs } from './import-pace';
import { inOneOrder, sumsBetween, sumsWith } from './import-sums';
import type { ImportCounting, ImportKind } from './import-work';

/** Why something a person asked for isn't done, as a code; its words are the API's. */
export type ImportRefusal =
	| 'import_under_way'
	| 'import_not_found'
	| 'import_not_now'
	| 'import_changed'
	| 'import_row_not_asked'
	| 'import_answer_unfit'
	| 'import_rows_open'
	| 'import_file_incomplete'
	| 'import_columns_needed';

export class ImportRefusedError extends Error {
	constructor(
		readonly code: ImportRefusal,
		/** The import it is about, where the person should see how it stands. */
		readonly file: FileImport | null = null,
	) {
		super(code);
		this.name = 'ImportRefusedError';
	}
}

/** Parts of an upload: as large as Media's, and larger for a file so large that it would take more than 10,000 of them. */
const PART_BYTES = 16 * 1024 * 1024;
const MOST_PARTS = 10_000;
export const importPartBytes = (bytes: number): number => Math.max(PART_BYTES, Math.ceil(bytes / MOST_PARTS));
/** How long a signed address for one part holds. */
const PART_SECONDS = 3_600;
/** An upload nobody goes on with is given up after this. */
const NOTHING_ARRIVED_MS = 24 * 3_600_000;
/** What its record says then, so that the person who began it is told. */
export const NOTHING_ARRIVED = 'nothing_arrived';

/** Now, and in any case later than the answer before it: two answers to one row are never taken for the same one. */
const after = (before: string | undefined, now: Date): string =>
	new Date(Math.max(now.getTime(), before ? Date.parse(before) + 1 : 0)).toISOString();

export interface ImportDeskParts {
	readonly imports: FileImportRepository;
	readonly rows: Pick<FileImportRowRepository, 'asked' | 'answer'>;
	readonly files: Pick<
		StoragePort,
		| 'startMultipartUpload'
		| 'createSignedPartUrl'
		| 'listUploadedParts'
		| 'completeMultipartUpload'
		| 'abortMultipartUpload'
		| 'look'
	>;
	readonly transactions: TransactionManagerPort;
	readonly countings: readonly ImportCounting[];
	readonly kinds: readonly ImportKind[];
	readonly now: () => Date;
	/** A new id, and a key nobody can guess. */
	readonly newId: () => string;
}

/** A step the kind refused: thrown so that nothing of the step stays. */
class RefusedStep extends Error {
	why: FileImportTrouble | null = null;
}

/** A file somebody wants to bring in. */
export interface ImportAsked {
	readonly kind: FileImportKind;
	readonly placeId: string;
	readonly name: string;
	readonly bytes: number;
	readonly sameness: string;
	readonly by: string | null;
}

/**
 * What people do with an import, and its last step: everything a request or the API's own job asks for. Each is one step
 * that counts once, whoever presses twice; what may follow in which state is the table's alone.
 */
export class FileImportDesk {
	constructor(private readonly parts: ImportDeskParts) {}

	/**
	 * A file to be brought in. The same file for the same place goes on where its upload stopped; another one waits until the
	 * first has ended, or takes the place of one that stopped.
	 */
	async start(asked: ImportAsked): Promise<FileImport> {
		const { kind, placeId, sameness } = asked;
		const standing = await this.parts.imports.underWay(kind, placeId);
		// By the table it goes on, or says how it stands, in every state that is under way.
		if (standing?.file.sameness === sameness && standing.file.bytes === asked.bytes)
			return this.withUpload(standing);
		if (standing && afterEvent(standing.state, 'another_file') === 'no')
			throw new ImportRefusedError('import_under_way', standing);
		const made = this.made(asked);
		try {
			await this.parts.transactions.withTransaction(async (context) => {
				if (standing && !(await this.move(standing, 'removing', {}, context)))
					throw new ImportRefusedError('import_changed', standing);
				await this.parts.imports.insert(made, context);
			});
		} catch (error) {
			if (!(error instanceof ImportUnderWayError)) throw error;
			const other = await this.parts.imports.underWay(kind, placeId);
			if (other?.file.sameness === sameness) return this.withUpload(other);
			throw new ImportRefusedError('import_under_way', other);
		}
		return this.withUpload(made);
	}

	private made({ kind, placeId, name, bytes, sameness, by }: ImportAsked): FileImport {
		const now = this.parts.now().toISOString();
		const id = `imp_${this.parts.newId()}`;
		return {
			id,
			kind,
			placeId,
			state: 'arriving',
			run: 1,
			file: {
				name,
				bytes,
				sameness,
				key: `imports/${id}/${this.parts.newId()}`,
				uploadId: null,
				parts: 0,
				etag: null,
			},
			head: null,
			columns: null,
			at: { byte: 0, line: 1, number: 1, row: 1 },
			rows: null,
			sums: {},
			answered: {},
			marks: {},
			found: {},
			open: 0,
			listed: 0,
			basis: null,
			check: {},
			choices: 0,
			begun: 0,
			singlyTo: 0,
			written: false,
			tidied: false,
			waiting: null,
			trouble: null,
			startedBy: by,
			broughtInBy: null,
			startedAt: now,
			movedAt: now,
			endedAt: null,
		};
	}

	/** The import with its upload begun: the storage is asked after the record stands, and one upload of two is kept. */
	private async withUpload(file: FileImport): Promise<FileImport> {
		const { key } = file.file;
		if (file.state !== 'arriving' || file.file.uploadId || !key) return file;
		const { uploadId } = await this.parts.files.startMultipartUpload({
			key,
			contentType: 'application/octet-stream',
		});
		// Its `run` grows with it: of two that begin one at the same moment, the first stands.
		const from = { state: file.state, run: file.run };
		const to = { file: { ...file.file, uploadId }, run: file.run + 1, movedAt: this.parts.now().toISOString() };
		const kept = await this.parts.imports.change(file.id, from, to);
		if (kept) return kept;
		await this.parts.files.abortMultipartUpload({ key, uploadId });
		return this.found(file.id);
	}

	private async found(id: string): Promise<FileImport> {
		const file = await this.parts.imports.find(id);
		if (!file) throw new ImportRefusedError('import_not_found');
		return file;
	}

	/** Changes the import to a state, if it still stands as it was read; null when it moved meanwhile. */
	private move(
		file: FileImport,
		state: FileImportState,
		more: Partial<FileImport>,
		context?: TransactionContext,
	): Promise<FileImport | null> {
		const from = { state: file.state, run: file.run, choices: file.choices };
		const to = { ...more, ...enterState({ ...file, ...more }, state, this.parts.now()) };
		return this.parts.imports.change(file.id, from, to, context);
	}

	/**
	 * One press: what follows from it, or how the import stands where nothing does. Whoever presses at the same moment as
	 * somebody else is answered by what the other one's press has made of it.
	 */
	private async press(
		id: string,
		event: FileImportEvent,
		more: (file: FileImport) => Partial<FileImport> | Promise<Partial<FileImport>>,
	): Promise<FileImport> {
		for (;;) {
			const file = await this.found(id);
			const next = this.follows(file, event);
			if (!next) return file;
			let changes;
			try {
				changes = await more(file);
			} catch (error) {
				// Refused by what somebody else did meanwhile: their press has the answer, not this one's.
				const { run, choices } = await this.found(id);
				if (run === file.run && choices === file.choices) throw error;
				continue;
			}
			const moved = await this.move(file, next, changes);
			if (moved) return moved;
		}
	}

	/** What follows from an event; null when the import stays as it is, as after a second press. */
	private follows(file: FileImport, event: FileImportEvent): FileImportState | null {
		const answer = afterEvent(file.state, event, this.kindOf(file).asksForColumns);
		if (answer === 'same' || answer === 'stays') return null;
		if (answer === 'no' || answer === 'late' || answer === 'new' || answer === 'row')
			throw new ImportRefusedError('import_not_now', file);
		return answer;
	}

	/** The parts that arrived already, and a signed address for each of these parts. */
	async uploadParts(id: string, numbers: readonly number[]) {
		const file = await this.found(id);
		const { key, uploadId, bytes } = file.file;
		if (file.state !== 'arriving' || !key || !uploadId) throw new ImportRefusedError('import_not_now', file);
		const arrived = await this.parts.files.listUploadedParts({ key, uploadId });
		const urls = [];
		for (const partNumber of numbers) {
			const expiresInSeconds = PART_SECONDS;
			const url = await this.parts.files.createSignedPartUrl({ key, uploadId, partNumber, expiresInSeconds });
			urls.push({ partNumber, url });
		}
		return {
			partBytes: importPartBytes(bytes),
			arrived: arrived.map(({ partNumber, size }) => ({ partNumber, size })),
			urls,
		};
	}

	/** All of the file has arrived: it is put together in the storage, looked at, and read from then on. */
	async fileFinished(id: string): Promise<FileImport> {
		return this.press(id, 'file_finished', async (file) => {
			const { key, uploadId, bytes } = file.file;
			const incomplete = new ImportRefusedError('import_file_incomplete', file);
			if (!key || !uploadId) throw incomplete;
			const putTogether = async () => {
				const arrived = await this.parts.files.listUploadedParts({ key, uploadId });
				if (arrived.reduce((sum, { size }) => sum + size, 0) !== bytes) throw incomplete;
				await this.parts.files.completeMultipartUpload({ key, uploadId });
			};
			// Put together already when the answer to a first press got lost: then it stands there whole. Two who press at
			// once may both get past this look: the storage does it for one, and the other finds it done.
			if (!(await this.parts.files.look(key)))
				await putTogether().catch(async (error: unknown) => {
					if (!(await this.parts.files.look(key))) throw error;
				});
			const stored = await this.parts.files.look(key);
			if (stored?.bytes !== bytes) throw incomplete;
			return { file: { ...file.file, uploadId: null, etag: stored.etag } };
		});
	}

	/** Which heading holds what. Every column named is one of the heading's. */
	async pickColumns(id: string, columns: Readonly<Record<string, number>>): Promise<FileImport> {
		return this.press(id, 'columns_picked', (file) => {
			if (!file.head || !this.kindOf(file).columnsFit(columns, file.head.heading))
				throw new ImportRefusedError('import_columns_needed', file);
			return { columns: { ...columns } };
		});
	}

	/**
	 * What a person says to a marked row, whether it needs an answer or not. Everybody's other answers stay, and one that
	 * somebody gave to this row after the person looked is never written over. What comes in is counted on by what the row
	 * comes in with now, less what it came in with before.
	 */
	async answer(
		id: string,
		row: number,
		{ says, expectedUpdatedAt }: FileImportAnswer,
		by: string | null,
	): Promise<FileImport> {
		return this.parts.transactions.withTransaction(async (context) => {
			const file = await this.parts.imports.find(id, context);
			if (!file) throw new ImportRefusedError('import_not_found');
			if (afterEvent(file.state, 'row_answered') !== 'stays')
				throw new ImportRefusedError('import_not_now', file);
			const kind = this.kindOf(file);
			if (!kind.answerFits(says)) throw new ImportRefusedError('import_answer_unfit', file);
			const before = await this.parts.rows.asked(id, row, context);
			if (!before) throw new ImportRefusedError('import_row_not_asked', file);
			const stands = before.answer;
			// Pressed again after its answer got lost, or two people say the same: it stands there already.
			if (stands && inOneOrder(stands.says) === inOneOrder(says)) return file;
			if ((stands?.at ?? null) !== expectedUpdatedAt) throw new ImportRefusedError('import_changed', file);
			const at = after(stands?.at, this.parts.now());
			const answer = { says, by, at };
			await this.parts.rows.answer(id, row, answer, context);
			const from = { state: file.state, run: file.run, choices: file.choices };
			const more = sumsBetween(kind.comesIn(before), kind.comesIn({ ...before, answer }));
			const to = {
				open: file.open - (before.needs && before.answer === null ? 1 : 0),
				answered: sumsWith(file.answered, more),
				choices: file.choices + 1,
				movedAt: at,
			};
			const moved = await this.parts.imports.change(id, from, to, context);
			if (!moved) throw new ImportRefusedError('import_changed', file);
			return moved;
		});
	}

	/** "Bring in", for the choices the person looked at; also "Try again" after a refused last step. */
	async bringIn(id: string, choices: number, by: string | null): Promise<FileImport> {
		return this.press(id, 'bring_in', (file) => {
			if (file.open) throw new ImportRefusedError('import_rows_open', file);
			if (file.choices !== choices) throw new ImportRefusedError('import_changed', file);
			return { trouble: null, broughtInBy: by };
		});
	}

	/** Back to the choices after a refused last step: what was written is taken away first, the answers stay. */
	async chooseAgain(id: string): Promise<FileImport> {
		return this.press(id, 'choose_again', () => ({ trouble: null }));
	}

	async giveUp(id: string): Promise<FileImport> {
		return this.press(id, 'give_up', () => ({}));
	}

	private kindOf({ kind }: Pick<FileImport, 'kind'>): ImportKind {
		const known = this.parts.kinds.find((one) => one.kind === kind);
		if (!known) throw new Error(`No import of the kind ${kind} is known here`);
		return known;
	}

	private counting({ kind }: Pick<FileImport, 'kind'>): ImportCounting {
		const counting = this.parts.countings.find((one) => one.kind === kind);
		if (!counting) throw new Error(`No import of the kind ${kind} counts here`);
		return counting;
	}

	/**
	 * The last step, asked for by the API's job and by nobody else: all of the import counts from this one moment on. When
	 * the kind refuses, nothing is written and the import says why. Null when somebody else moved it meanwhile.
	 */
	async lastStep(file: FileImport): Promise<FileImport | null> {
		const done = await this.inOneStep(file, 'brought_in', (context) => this.counting(file).count(file, context));
		return done && 'code' in done ? this.move(file, 'needs_you', { trouble: done }) : done;
	}

	/** The last step failed for a reason nobody knows: it is asked for again in a while, at longer and longer intervals. */
	async lastStepFailed(file: FileImport): Promise<void> {
		const now = this.parts.now();
		const times = (file.waiting?.times ?? 0) + 1;
		const again = new Date(now.getTime() + nextTryMs(times)).toISOString();
		const since = file.waiting?.since ?? now.toISOString();
		const from = { state: file.state, run: file.run };
		await this.parts.imports.change(file.id, from, {
			waiting: { for: 'again', since, missingBytes: null, again, times },
			movedAt: now.toISOString(),
		});
	}

	/** Takes back an import that counts: every reader answers as before it. A second press does nothing. */
	async undo(id: string, by: string | null): Promise<FileImport | FileImportTrouble> {
		for (;;) {
			const file = await this.found(id);
			const next = this.follows(file, 'undo');
			if (!next) return file;
			const done = await this.inOneStep(file, next, (context) => this.counting(file).uncount(file, by, context));
			if (done) return done;
		}
	}

	/**
	 * The import's change of state and what goes with it, in one step. The reason, with nothing changed, when that is
	 * refused; null when the import moved meanwhile.
	 */
	private async inOneStep(
		file: FileImport,
		state: FileImportState,
		work: (context: TransactionContext) => Promise<FileImportTrouble | null>,
	): Promise<FileImport | FileImportTrouble | null> {
		const refusal = new RefusedStep();
		return this.parts.transactions
			.withTransaction(async (context) => {
				const moved = await this.move(file, state, { trouble: null }, context);
				if (!moved) return null;
				refusal.why = await work(context);
				if (refusal.why) throw refusal;
				return moved;
			})
			.catch((error: unknown) => {
				if (error === refusal && refusal.why) return refusal.why;
				throw error;
			});
	}

	/** An upload nobody went on with for a day is given up; true when this one is. */
	async giveUpForgotten(file: FileImport): Promise<boolean> {
		const { key, uploadId, parts } = file.file;
		const quietMs = this.parts.now().getTime() - new Date(file.movedAt).getTime();
		if (file.state !== 'arriving' || quietMs < NOTHING_ARRIVED_MS) return false;
		// Parts go straight to the storage, so only it knows whether any came since it was last asked.
		const asked = key && uploadId ? this.parts.files.listUploadedParts({ key, uploadId }) : [];
		let arrived;
		try {
			arrived = (await asked).length;
		} catch (error) {
			// It may not know the upload any more. An hourly look that had no answer for another day waits for none.
			if (quietMs < 2 * NOTHING_ARRIVED_MS) throw error;
			arrived = parts;
		}
		if (arrived === parts) {
			const trouble = { code: NOTHING_ARRIVED, number: null, details: {} };
			return !!(await this.move(file, 'removing', { trouble }));
		}
		const movedAt = this.parts.now().toISOString();
		const from = { state: file.state, run: file.run };
		await this.parts.imports.change(file.id, from, { file: { ...file.file, parts: arrived }, movedAt });
		return false;
	}
}
