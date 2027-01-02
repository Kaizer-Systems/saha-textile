import { AsyncLocalStorage } from 'node:async_hooks';

import type { ExactSum, FileImport, FileImportRow, FileImportTrouble } from '@saha-textile/contracts';

import {
	hasWork,
	ImportUnderWayError,
	inOneOrder,
	isUnderWay,
	StoredFileChangedError,
	type FileImportRepository,
	type FileImportRowRepository,
	type ImportCounting,
	type ImportStand,
	type ImportWork,
	type RawRow,
	type ReadRow,
	type TransactionContext,
	type TransactionManagerPort,
} from '../src/index';
import { brokenRules } from './file-import-rules';
import type { MadeFile } from './file-import-made-files';

/** Whether whoever calls is inside a step of its own: others may be in one at the same moment. */
const inStep = new AsyncLocalStorage<boolean>();
/** Does something as part of a step; or, with false, as somebody else would in the middle of it. */
export const asStep = <T>(inside: boolean, work: () => T): T => inStep.run(inside, work);

/** What ends a worker in the middle of something: from then on nothing it asks for is answered. */
export class EndedHere extends Error {}

/** What the made kind writes for each row where it will count. */
export interface WrittenThing {
	readonly importId: string;
	readonly row: number;
	readonly name: string;
	readonly amount: ExactSum;
}

/** Where the made kind writes: a row each, which nobody sees before its import counts. */
export interface WrittenThings {
	put(things: readonly WrittenThing[], context: TransactionContext): Promise<void>;
	/** Each with its key. */
	of(importId: string, context?: TransactionContext): Promise<[string, WrittenThing][]>;
	takeAway(keys: readonly string[], context: TransactionContext): Promise<void>;
	count(importId: string, counts: boolean, context: TransactionContext): Promise<void>;
}

const keyOf = (kind: 'import' | 'row' | 'kept' | 'written' | 'counts' | 'place', id: string, row?: number) =>
	`${kind}|${id}${row === undefined ? '' : `|${String(row).padStart(9, '0')}`}`;
const copyOf = <T>(value: T): T => structuredClone(value);

/** One step: its own writes, which nobody else sees before it ends, and the version of each document it first saw. */
interface Step {
	readonly writes: Map<string, unknown>;
	readonly seen: Map<string, number>;
}

/**
 * A database for the tests, with what the import rests on: steps that count whole or not at all, two writers of one document
 * (the later one begins its step again), one unique rule. After every single change the rules are checked.
 */
export class MadeDatabase {
	private readonly documents = new Map<string, unknown>();
	private readonly versions = new Map<string, number>();
	/** What was broken, and when. */
	readonly broken: string[] = [];
	/** Each change of a record, for the order of the batches. */
	readonly moves: { id: string; state: string; row: number }[] = [];
	readonly truth = new Map<string, MadeFile>();
	asksForColumns = false;
	disk: { totalBytes: number; usedBytes: number } | null = null;
	now = new Date('2027-01-02T04:00:00.000Z');

	constructor(readonly storage: MadeStorage) {}

	read<T>(key: string, step?: Step): T | null {
		const own = step?.writes.has(key) ? step.writes.get(key) : this.documents.get(key);
		return own === undefined ? null : (copyOf(own) as T);
	}

	all<T>(prefix: string, step?: Step): [string, T][] {
		const keys = new Set([...this.documents.keys(), ...(step?.writes.keys() ?? [])]);
		return [...keys]
			.filter((key) => key.startsWith(prefix))
			.sort()
			.flatMap((key) => {
				const value = this.read<T>(key, step);
				return value === null ? [] : [[key, value] as [string, T]];
			});
	}

	put(key: string, value: unknown, step?: Step): void {
		if (step) {
			if (!step.seen.has(key)) step.seen.set(key, this.versions.get(key) ?? 0);
			step.writes.set(key, value === undefined ? undefined : copyOf(value));
		} else this.apply(new Map([[key, value]]));
	}

	/** Somebody else changed a document that the step writes: MongoDB says so at that write or at its end, whichever is first. */
	isBehind(step: Step): boolean {
		return [...step.seen].some(([key, version]) => (this.versions.get(key) ?? 0) !== version);
	}

	/**
	 * False when somebody else changed a document of the step meanwhile, or began an import for the same place: then it
	 * begins again, and finds what the other one wrote.
	 */
	end(step: Step): boolean {
		if (this.isBehind(step)) return false;
		const places = this.all<FileImport>('import|', step)
			.filter(([, { state }]) => isUnderWay(state))
			.map(([, { kind, placeId }]) => `${kind} ${placeId}`);
		if (new Set(places).size !== places.length) return false;
		this.apply(step.writes);
		return true;
	}

	private apply(writes: ReadonlyMap<string, unknown>): void {
		const before = this.imports();
		for (const [key, value] of writes) {
			if (value === undefined) this.documents.delete(key);
			else this.documents.set(key, copyOf(value));
			this.versions.set(key, (this.versions.get(key) ?? 0) + 1);
		}
		const underWay = this.imports().filter(({ state }) => isUnderWay(state));
		if (new Set(underWay.map(({ kind, placeId }) => `${kind} ${placeId}`)).size !== underWay.length)
			this.broken.push('R8: two under way for one place');
		for (const file of this.imports()) {
			const was = before.find(({ id }) => id === file.id) ?? null;
			if (inOneOrder(was) !== inOneOrder(file))
				this.moves.push({ id: file.id, state: file.state, row: file.at.row });
			this.broken.push(...brokenRules(this, this.storage, file, was, [...writes.keys()]));
		}
	}

	imports(): FileImport[] {
		return this.all<FileImport>('import|').map(([, file]) => file);
	}
	rowsOf(id: string): FileImportRow[] {
		return this.all<FileImportRow>(`${keyOf('row', id)}|`).map(([, row]) => row);
	}
	/** The rows that stay with an import that counts. */
	keptOf(id: string): FileImportRow[] {
		return this.all<FileImportRow>(`${keyOf('kept', id)}|`).map(([, row]) => row);
	}
	writtenOf(id: string): WrittenThing[] {
		return this.all<WrittenThing>(`${keyOf('written', id)}|`).map(([, thing]) => thing);
	}
	/** What a reader of the books sees: what belongs to an import that counts. */
	seen(): WrittenThing[] {
		return this.all<{ id: string }>('counts|').flatMap(([, { id }]) => this.writtenOf(id));
	}
	/** Changes something by another way than the import does, as a fault would. */
	tamper(key: string, value: unknown): void {
		if (value === undefined) this.documents.delete(key);
		else this.documents.set(key, copyOf(value));
	}
}

/** A storage for the tests: files and uploads in parts, and it refuses whoever calls it from inside a step. */
export class MadeStorage {
	readonly files = new Map<string, { bytes: Uint8Array; etag: string }>();
	readonly uploads = new Map<string, { key: string; parts: Uint8Array[] }>();
	/** Every call of it, in order. */
	readonly calls: string[] = [];
	open = 0;
	private readonly streams = new Map<string, number>();
	/** How far the last stream of each file was read, and how large its pieces are. */
	readonly given = new Map<string, number>();
	pieceBytes = 16;
	/** It doesn't answer to these calls, counted from 1. */
	away: (call: number) => boolean = () => false;
	/** The line breaks off after so many bytes of a stream, without a word. */
	cutAfter: number | null = null;
	/** What others do at that moment, just before a call to do with an upload is answered. */
	beside: (call: string) => Promise<void> = async () => undefined;
	private made = 0;

	private reach(what: string): void {
		this.calls.push(what);
		if (inStep.getStore()) throw new Error(`C3: ${what} inside a step`);
		if (this.away(this.calls.length)) throw new Error('the storage does not answer');
	}

	async startMultipartUpload({ key }: { key: string }): Promise<{ uploadId: string }> {
		this.reach('start');
		await this.beside('start');
		const uploadId = `up_${(this.made += 1)}`;
		this.uploads.set(uploadId, { key, parts: [] });
		return { uploadId };
	}
	async createSignedPartUrl({ uploadId, partNumber }: { uploadId: string; partNumber: number }): Promise<string> {
		this.reach('sign');
		return `https://storage.test/${uploadId}/${partNumber}`;
	}
	async listUploadedParts({ uploadId }: { uploadId: string }) {
		this.reach('parts');
		await this.beside('parts');
		const upload = this.uploads.get(uploadId);
		if (!upload) throw new Error('no such upload');
		return upload.parts.map((part, at) => ({ partNumber: at + 1, etag: `part_${at}`, size: part.byteLength }));
	}
	async completeMultipartUpload({ key, uploadId }: { key: string; uploadId: string }): Promise<void> {
		this.reach('complete');
		await this.beside('complete');
		const upload = this.uploads.get(uploadId);
		if (!upload) throw new Error('no such upload');
		this.uploads.delete(uploadId);
		this.put(key, upload.parts);
	}
	async abortMultipartUpload({ uploadId }: { uploadId: string }): Promise<void> {
		this.reach('abort');
		this.uploads.delete(uploadId);
	}
	async stopUploads(key: string): Promise<void> {
		this.reach('stop uploads');
		for (const [id, upload] of this.uploads) if (upload.key === key) this.uploads.delete(id);
	}
	async look(key: string): Promise<{ bytes: number; etag: string } | null> {
		this.reach('look');
		await this.beside('look');
		const file = this.files.get(key);
		return file ? { bytes: file.bytes.byteLength, etag: file.etag } : null;
	}
	async delete(key: string): Promise<void> {
		this.reach('delete');
		this.files.delete(key);
	}
	async *readFrom({ key, from, etag }: { key: string; from: number; etag: string }): AsyncGenerator<Uint8Array> {
		this.reach('read');
		this.open += 1;
		this.streams.set(key, this.streamsOf(key) + 1);
		this.given.set(key, from);
		try {
			for (let at = from; ; at += this.pieceBytes) {
				const file = this.files.get(key);
				if (file?.etag !== etag) throw new StoredFileChangedError(key);
				if (at >= file.bytes.byteLength) return;
				if (this.cutAfter !== null && at - from >= this.cutAfter) return;
				if (at > from) this.reach('piece');
				const piece = file.bytes.slice(at, at + this.pieceBytes);
				this.given.set(key, at + piece.byteLength);
				yield piece;
			}
		} finally {
			this.open -= 1;
			this.streams.set(key, this.streamsOf(key) - 1);
		}
	}

	streamsOf(key: string): number {
		return this.streams.get(key) ?? 0;
	}

	put(key: string, parts: readonly Uint8Array[]): void {
		const bytes = new Uint8Array(parts.reduce((sum, part) => sum + part.byteLength, 0));
		let at = 0;
		for (const part of parts) {
			bytes.set(part, at);
			at += part.byteLength;
		}
		this.files.set(key, { bytes, etag: `etag_${(this.made += 1)}` });
	}
}

/**
 * One worker's or one request's hands on the database: each write is counted, and the test may do something right before or
 * right after it: end the worker, let it sleep, press something.
 */
export class Hands implements TransactionManagerPort {
	writes = 0;
	ended = false;

	constructor(
		readonly database: MadeDatabase,
		private readonly moment: (write: number, when: 'before' | 'after', hands: Hands) => void | Promise<void> = () =>
			undefined,
	) {}

	private async write(act: () => void): Promise<void> {
		this.alive();
		this.writes += 1;
		const write = this.writes;
		await asStep(false, () => this.moment(write, 'before', this));
		this.alive();
		act();
		await asStep(false, () => this.moment(write, 'after', this));
		this.alive();
	}
	private alive(): void {
		if (this.ended) throw new EndedHere();
	}

	async withTransaction<T>(work: (context: TransactionContext) => Promise<T>): Promise<T> {
		for (;;) {
			this.alive();
			const step: Step = { writes: new Map(), seen: new Map() };
			let done = false;
			try {
				const answer = await asStep(true, () => work(step as unknown as TransactionContext));
				await this.write(() => {
					done = this.database.end(step);
				});
				if (done) return answer;
			} catch (error) {
				// What it met there is somebody else's work of meanwhile: it begins again.
				if (this.ended || !this.database.isBehind(step)) throw error;
			}
		}
	}

	private stepOf = (context?: TransactionContext) => context as unknown as Step | undefined;

	readonly imports: FileImportRepository = {
		insert: async (made, context) => {
			const step = this.stepOf(context);
			const others = this.database
				.all<FileImport>('import|', step)
				.some(([, one]) => isUnderWay(one.state) && one.kind === made.kind && one.placeId === made.placeId);
			if (others) throw new ImportUnderWayError();
			await this.write(() => this.database.put(keyOf('import', made.id), made, step));
		},
		find: async (id, context) => {
			this.alive();
			return this.database.read<FileImport>(keyOf('import', id), this.stepOf(context));
		},
		underWay: async (kind, placeId) => {
			this.alive();
			const all = this.database.imports();
			return all.find((one) => isUnderWay(one.state) && one.kind === kind && one.placeId === placeId) ?? null;
		},
		change: async (id, from, to, context) => {
			const step = this.stepOf(context);
			let changed: FileImport | null = null;
			await this.write(() => {
				const file = this.database.read<FileImport>(keyOf('import', id), step);
				if (!file || !standsAt(file, from)) return;
				changed = { ...file, ...to };
				this.database.put(keyOf('import', id), changed, step);
			});
			return changed;
		},
		nextForWork: async (now) => {
			this.alive();
			return this.oldest((file) => hasWork(file) && (!file.waiting || file.waiting.again <= now))[0] ?? null;
		},
		atLastStep: async (now) => {
			this.alive();
			return this.oldest((file) => file.state === 'last_step' && (!file.waiting || file.waiting.again <= now));
		},
		quietUploads: async (before) => {
			this.alive();
			return this.oldest((file) => file.state === 'arriving' && file.movedAt < before);
		},
		// The bell is the API's and the database's: nothing in core asks for it.
		toTell: async () => [],
	};

	/** The rows a person is shown: where they wait, or where they stay. */
	private shown(id: string): FileImportRow[] {
		const waiting = this.database.rowsOf(id).filter(isShown);
		return waiting.length ? waiting : this.database.keptOf(id);
	}

	private oldest(which: (file: FileImport) => boolean): FileImport[] {
		return this.database
			.imports()
			.filter(which)
			.sort((one, other) => (`${one.movedAt}${one.id}` < `${other.movedAt}${other.id}` ? -1 : 1));
	}

	readonly rows: FileImportRowRepository = {
		open: async (id) => this.write(() => this.database.put(keyOf('place', id), { id })),
		insert: async (id, rows, context) =>
			this.write(() => {
				for (const row of rows) {
					const key = keyOf('row', id, row.row);
					if (this.database.read(key, this.stepOf(context))) throw new Error(`row ${row.row} is there`);
					this.database.put(key, row, this.stepOf(context));
				}
			}),
		range: async (id, from, to, mostBytes = Infinity) => {
			this.alive();
			const rows = this.database.rowsOf(id).filter(({ row }) => row >= from && row <= to);
			let bytes = 0;
			const enough = rows.findIndex((row) => (bytes += row.to - row.from) >= mostBytes);
			return enough < 0 ? rows : rows.slice(0, enough + 1);
		},
		lastWith: async (id, keys, before) => {
			this.alive();
			const rows = this.database.rowsOf(id).filter(({ row }) => row < before);
			return keys.flatMap((key) => rows.filter((row) => row.key === key).slice(-1));
		},
		match: async (id, rows, context) =>
			this.write(() => {
				for (const { row, match, found, needs } of rows) {
					const key = keyOf('row', id, row);
					const stands = this.database.read<FileImportRow>(key, this.stepOf(context));
					this.database.put(key, { ...stands, match, found, needs }, this.stepOf(context));
				}
			}),
		asked: async (id, row, context) => {
			this.alive();
			const stands = this.database.read<FileImportRow>(keyOf('row', id, row), this.stepOf(context));
			return stands && isShown(stands) ? stands : null;
		},
		answer: async (id, row, answer, context) =>
			this.write(() => {
				const key = keyOf('row', id, row);
				const stands = this.database.read<FileImportRow>(key, this.stepOf(context));
				this.database.put(key, { ...stands, answer }, this.stepOf(context));
			}),
		listed: async (id, { page, pageSize, show = 'all' }) => {
			const all = this.shown(id);
			const needed = all.filter(({ needs }) => needs);
			const open = needed.filter(({ answer }) => answer === null);
			const answered = needed.filter(({ answer }) => answer !== null);
			const marked = all.filter(({ needs }) => !needs);
			const asked = { all: [...needed, ...marked], open, answered, marked }[show];
			return asked.slice((page - 1) * pageSize, page * pageSize);
		},
		needed: async (id) => this.shown(id).filter(({ needs }) => needs).length,
		ends: async (id) => {
			this.alive();
			const rows = this.database.rowsOf(id);
			return { first: rows[0]?.row ?? null, last: rows.at(-1)?.row ?? null };
		},
		totals: async (id, sums, from, to) => {
			this.alive();
			const rows = this.database.rowsOf(id).filter(({ row }) => row >= from && row <= to);
			const count = (marks: readonly { code: string }[]) => {
				const counts: Record<string, number> = {};
				for (const { code } of marks) counts[code] = (counts[code] ?? 0) + 1;
				return counts;
			};
			return {
				rows: rows.length,
				sums: Object.fromEntries(
					sums.map((key) => [key, String(rows.reduce((sum, row) => sum + BigInt(row.sums[key] ?? 0), 0n))]),
				),
				marks: count(rows.flatMap(({ marks }) => marks)),
				found: count(rows.flatMap(({ found }) => found)),
				open: rows.filter(({ needs, answer }) => needs && !answer).length,
			};
		},
		keep: async (id, from, most, context) => {
			const shown = this.database.rowsOf(id).filter((row) => isShown(row) && row.row >= from);
			let bytes = 0;
			const enough = shown.findIndex((row) => (bytes += row.to - row.from) >= most.bytes);
			const kept = shown.slice(0, Math.min(most.rows, enough < 0 ? shown.length : enough + 1));
			await this.write(() => {
				for (const row of kept) {
					const key = keyOf('kept', id, row.row);
					if (this.database.read(key, this.stepOf(context))) throw new Error(`kept ${row.row} is there`);
					this.database.put(key, row, this.stepOf(context));
				}
			});
			return kept.map(({ row }) => row);
		},
		forget: async (id, atMost, context) => {
			const step = this.stepOf(context);
			const keys = this.database.all(`${keyOf('kept', id)}|`, step).map(([key]) => key);
			await this.write(() => {
				for (const key of keys.slice(0, atMost)) this.database.put(key, undefined, step);
			});
			return Math.min(atMost, keys.length);
		},
		roomBytes: async (id) => {
			this.alive();
			return this.database.rowsOf(id).length * 300;
		},
		drop: async (id) => {
			await this.write(() => {
				for (const { row } of this.database.rowsOf(id)) this.database.tamper(keyOf('row', id, row), undefined);
				this.database.put(keyOf('place', id), undefined);
			});
		},
	};

	readonly written: WrittenThings = {
		put: async (things, context) =>
			this.write(() => {
				for (const thing of things) {
					const key = keyOf('written', thing.importId, thing.row);
					if (this.database.read(key, this.stepOf(context))) throw new Error(`written ${thing.row} is there`);
					this.database.put(key, thing, this.stepOf(context));
				}
			}),
		of: async (id, context) => {
			this.alive();
			return this.database.all<WrittenThing>(`${keyOf('written', id)}|`, this.stepOf(context));
		},
		takeAway: async (keys, context) =>
			this.write(() => {
				for (const key of keys) this.database.put(key, undefined, this.stepOf(context));
			}),
		count: async (id, counts, context) =>
			this.write(() => {
				this.database.put(keyOf('counts', id), counts ? { id } : undefined, this.stepOf(context));
			}),
	};
}

/** Something was marked in it, or it needs an answer. */
const isShown = (row: FileImportRow) => row.needs || row.marks.length > 0 || row.found.length > 0;

function standsAt(file: FileImport, from: ImportStand): boolean {
	return (
		file.state === from.state &&
		file.run === from.run &&
		(from.row === undefined || file.at.row === from.row) &&
		(from.byte === undefined || file.at.byte === from.byte) &&
		(from.choices === undefined || file.choices === from.choices)
	);
}

/** The amount of a made file's cell in paise; null when it isn't one. */
const paiseOf = (text: string): bigint | null => {
	const [, minus, rupees, paise] = /^(-?)(\d+)\.(\d\d)$/.exec(text.trim()) ?? [];
	if (rupees === undefined) return null;
	const sum = BigInt(rupees) * 100n + BigInt(paise as string);
	return minus ? -sum : sum;
};

/** A made kind whose last step can be refused, and the names its rows are matched against, as one mark. */
export type MadeKind = ImportWork & ImportCounting & { refuse: FileImportTrouble | null; names: string };

/**
 * The made kind: a name and an amount in each row. An amount that isn't one has to be answered, and so has a name that
 * begins with "Ask"; a name that begins with "New" comes up when the rows are looked up, and of a name that comes more than
 * once each row knows which time it is. `{ leaveOut: true }` leaves a row out: it is written with nothing in it; `name` and
 * `amount` (in paise) stand in the place of what was read.
 */
export function madeKind(
	hands: { readonly written: WrittenThings },
	over: { asksForColumns?: boolean; failsAt?: (rows: readonly number[], what: string) => void } = {},
): MadeKind {
	const { failsAt = () => undefined } = over;
	const thingOf = ({ row, values, answer }: FileImportRow, importId: string): WrittenThing => {
		const out = answer?.says.leaveOut === true;
		const name = typeof answer?.says.name === 'string' ? answer.says.name : String(values.name);
		return { importId, row, name: out ? '' : name, amount: String(amountOf({ values, answer })) };
	};
	const amountOf = ({ values, answer }: Pick<FileImportRow, 'values' | 'answer'>): bigint => {
		if (answer?.says.leaveOut === true) return 0n;
		return BigInt(String(answer?.says.amount ?? values.amount ?? 0));
	};
	const textOf = ({ name, amount }: WrittenThing) => `${name} ${amount}`;
	const kind: MadeKind = {
		kind: 'parcels',
		refuse: null,
		names: 'of today',
		asksForColumns: over.asksForColumns ?? false,
		columnsFit: (columns, heading) =>
			Object.keys(columns).sort().join() === 'amount,name' &&
			Object.values(columns).every((column) => column >= 0 && column < heading.length),
		answerFits: ({ name, amount, leaveOut }) =>
			leaveOut === true || typeof name === 'string' || typeof amount === 'string',
		comesIn: (row) => ({ amount: amountOf(row) }),
		read(raw: RawRow, file): ReadRow {
			failsAt([file.at.row], 'read');
			const { name = 0, amount = 1 } = file.columns ?? {};
			// The common part says what is wrong with it.
			if (raw.fault) return { key: null, values: { name: '', amount: null }, marks: [], sums: {} };
			const said = raw.cells[amount] ?? '';
			const paise = paiseOf(said);
			return {
				key: raw.cells[name] || null,
				values: { name: raw.cells[name] ?? '', amount: paise === null ? null : String(paise) },
				marks: paise === null ? [{ code: 'amount_unreadable', said, made: null, stops: true }] : [],
				sums: { amount: paise ?? 0n },
			};
		},
		wrong: ({ marks, rows }) =>
			marks.amount_unreadable === rows ? { code: 'no_amounts', number: null, details: {} } : null,
		basis: async () => kind.names,
		async lookUp(rows, _file, earlier) {
			failsAt(
				rows.map(({ row }) => row),
				'look up',
			);
			const keys = new Set(rows.flatMap(({ key }) => key ?? []));
			const times = new Map((await earlier([...keys])).map(({ key, match }) => [key, Number(match?.time)]));
			return rows.map(({ key, values }) => {
				const name = String(values.name);
				const isNew = name.startsWith('New');
				const time = (times.get(key) ?? 0) + 1;
				if (key !== null) times.set(key, time);
				return {
					match: { name: isNew ? null : name, time },
					found: isNew ? [{ code: 'new_name', said: name, made: null, stops: false }] : [],
					needs: name.startsWith('Ask'),
				};
			});
		},
		async write(rows, file, context) {
			failsAt(
				rows.map(({ row }) => row),
				'write',
			);
			await hands.written.put(
				rows.map((row) => thingOf(row, file.id)),
				context,
			);
		},
		expected(row, file) {
			return textOf(thingOf(row, file.id));
		},
		async written(file, from, to) {
			const things = (await hands.written.of(file.id)).map(([, thing]) => thing);
			return things
				.filter(({ row }) => row >= from && row <= to)
				.map((thing) => ({ row: thing.row, text: textOf(thing) }));
		},
		async writtenEnds(file) {
			const rows = (await hands.written.of(file.id)).map(([, { row }]) => row).sort((one, other) => one - other);
			return { first: rows[0] ?? null, last: rows.at(-1) ?? null };
		},
		async writtenTotals(file, from, to) {
			const all = (await hands.written.of(file.id)).map(([, thing]) => thing);
			const things = all.filter(({ row }) => row >= from && row <= to);
			const amount = things.reduce((sum, thing) => sum + BigInt(thing.amount), 0n);
			return { rows: things.length, sums: { amount: String(amount) } };
		},
		async takeAway({ id }, atMost, context) {
			const keys = (await hands.written.of(id, context)).slice(0, atMost).map(([key]) => key);
			await hands.written.takeAway(keys, context);
			return keys.length;
		},
		async count(file, context) {
			failsAt([], 'count');
			if (kind.refuse) return kind.refuse;
			if (file.basis !== kind.names) return { code: 'names_changed', number: null, details: {} };
			await hands.written.count(file.id, true, context);
			return null;
		},
		async uncount(file, _by, context) {
			if (kind.refuse) return kind.refuse;
			await hands.written.count(file.id, false, context);
			return null;
		},
	};
	return kind;
}
