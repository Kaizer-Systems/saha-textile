import {
	ExactSum,
	FileImport,
	FileImportRow,
	type FileImportMark,
	type FileImportRowsShown,
} from '@saha-textile/contracts';
import {
	ImportUnderWayError,
	isListed,
	isUnderWay,
	NOTHING_ARRIVED,
	TO_TIDY,
	WORKER_STATES,
	type DatabaseRoomPort,
	type FileImportRepository,
	type FileImportRowRepository,
	type ImportRowTotals,
	type ImportStand,
	type TransactionContext,
} from '@saha-textile/core-domain';
import mongoose from 'mongoose';

import { FileImportModel, FileImportRowModel, IMPORT_ROWS_PREFIX } from '../models/file-import.model';
import type { AggregateDoc } from '../models/purchasing.model';
import { sessionFrom } from '../transaction-manager';

const DUPLICATE_KEY = 11000;
const COLLECTION_EXISTS = 48;

const fromDoc = ({ _id, ...rest }: AggregateDoc): FileImport => FileImport.parse({ ...rest, id: _id });
const placeOf = ({ kind, placeId }: Pick<FileImport, 'kind' | 'placeId'>) => `${kind}:${placeId}`;
/** What isn't waiting, or has waited long enough. */
const mayGoOn = (now: string) => ({ $or: [{ waiting: null }, { 'waiting.again': { $lte: now } }] });
const OLDEST_FIRST = { movedAt: 1, _id: 1 } as const;

/** The record of each file brought in, in MongoDB (`fileImports`). */
export class MongoFileImportRepository implements FileImportRepository {
	async insert(made: FileImport, context: TransactionContext): Promise<void> {
		const { id, ...rest } = made;
		const doc = { _id: id, ...rest, place: placeOf(made), underWay: isUnderWay(made.state) };
		try {
			await FileImportModel.create([doc], { session: sessionFrom(context) });
		} catch (error) {
			if ((error as { code?: number }).code === DUPLICATE_KEY) throw new ImportUnderWayError();
			throw error;
		}
	}

	async find(id: string, context?: TransactionContext): Promise<FileImport | null> {
		const doc = await FileImportModel.findById(id)
			.session(sessionFrom(context) ?? null)
			.lean<AggregateDoc>()
			.exec();
		return doc ? fromDoc(doc) : null;
	}

	async underWay(
		kind: FileImport['kind'],
		placeId: string,
		context?: TransactionContext,
	): Promise<FileImport | null> {
		const doc = await FileImportModel.findOne({ place: placeOf({ kind, placeId }), underWay: true })
			.session(sessionFrom(context) ?? null)
			.lean<AggregateDoc>()
			.exec();
		return doc ? fromDoc(doc) : null;
	}

	async change(
		id: string,
		{ state, run, row, byte, choices }: ImportStand,
		to: Partial<Omit<FileImport, 'id'>>,
		context?: TransactionContext,
	): Promise<FileImport | null> {
		const stands = {
			_id: id,
			state,
			run,
			...(row === undefined ? {} : { 'at.row': row }),
			...(byte === undefined ? {} : { 'at.byte': byte }),
			...(choices === undefined ? {} : { choices }),
		};
		const change = to.state ? { ...to, underWay: isUnderWay(to.state) } : to;
		const doc = await FileImportModel.findOneAndUpdate(
			stands,
			{ $set: change },
			{ returnDocument: 'after', session: sessionFrom(context) },
		)
			.lean<AggregateDoc>()
			.exec();
		return doc ? fromDoc(doc) : null;
	}

	async nextForWork(now: string): Promise<FileImport | null> {
		// The same as core's `hasWork`.
		const withWork = {
			$or: [
				{ state: { $in: WORKER_STATES.filter((state) => state !== 'columns') } },
				{ state: 'columns', head: null },
				{ state: { $in: [...TO_TIDY] } },
			],
		};
		const doc = await FileImportModel.findOne({ tidied: false, $and: [withWork, mayGoOn(now)] })
			.sort(OLDEST_FIRST)
			.lean<AggregateDoc>()
			.exec();
		return doc ? fromDoc(doc) : null;
	}

	async atLastStep(now: string): Promise<FileImport[]> {
		return this.oldest({ tidied: false, state: 'last_step', ...mayGoOn(now) });
	}

	async quietUploads(before: string): Promise<FileImport[]> {
		return this.oldest({ tidied: false, state: 'arriving', movedAt: { $lt: before } });
	}

	async toTell({
		by,
		since,
		room,
		most,
	}: {
		by: string;
		since: string;
		room: boolean;
		most: number;
	}): Promise<FileImport[]> {
		const own = [
			{ state: { $in: ['placing', 'needs_you', 'stopped'] } },
			{ state: 'columns', head: { $ne: null } },
			{ state: 'brought_in', endedAt: { $gte: since } },
			{ 'trouble.code': NOTHING_ARRIVED, movedAt: { $gte: since } },
		];
		const which = [{ startedBy: by, $or: own }, ...(room ? [{ tidied: false, 'waiting.for': 'room' }] : [])];
		const docs = await FileImportModel.find({ $or: which })
			.sort({ movedAt: -1, _id: -1 })
			.limit(most)
			.lean<AggregateDoc[]>()
			.exec();
		return docs.map(fromDoc);
	}

	private async oldest(which: Record<string, unknown>): Promise<FileImport[]> {
		const docs = await FileImportModel.find(which).sort(OLDEST_FIRST).lean<AggregateDoc[]>().exec();
		return docs.map(fromDoc);
	}
}

/**
 * One waiting row as it is kept: its number is its id, `list` its place among those a person is shown, and it has a `key` only
 * where its kind knows it by something.
 */
type RowDoc = Omit<FileImportRow, 'row' | 'key'> & { _id: number; key?: string; list?: 0 | 1 };
const LIST = { needs: 0, marked: 1 } as const;
const SHOWN = {
	all: { list: { $exists: true } },
	open: { list: LIST.needs, answer: null },
	answered: { list: LIST.needs, answer: { $ne: null } },
	marked: { list: LIST.marked },
} as const satisfies Record<FileImportRowsShown, unknown>;
const toRow = ({ _id, list: _list, ...rest }: RowDoc): FileImportRow =>
	FileImportRow.parse({ key: null, ...rest, row: _id });
const toKeptRow = ({ _id, importId: _importId, list: _list, ...row }: AggregateDoc): FileImportRow =>
	FileImportRow.parse({ key: null, ...row });
const placeInList = (row: Pick<FileImportRow, 'marks' | 'found' | 'needs'>) =>
	isListed(row) ? { list: row.needs ? LIST.needs : LIST.marked } : {};

/**
 * The waiting rows of each import, in a collection of its own (`importRows_<id>`): as large as the file, and gone at once
 * when the import is over, which deleting rows one by one wouldn't be.
 */
export class MongoFileImportRowRepository implements FileImportRowRepository {
	private of(importId: string) {
		return mongoose.connection.collection<RowDoc>(`${IMPORT_ROWS_PREFIX}${importId}`);
	}

	async open(importId: string): Promise<void> {
		try {
			await mongoose.connection.createCollection(`${IMPORT_ROWS_PREFIX}${importId}`);
		} catch (error) {
			if ((error as { code?: number }).code !== COLLECTION_EXISTS) throw error;
		}
		await this.of(importId).createIndex(
			{ list: 1, _id: 1 },
			{ partialFilterExpression: { list: { $exists: true } } },
		);
		// Of one key the last row first, so `lastWith` looks at one of each, however often it comes.
		await this.of(importId).createIndex(
			{ key: 1, _id: -1 },
			{ partialFilterExpression: { key: { $exists: true } } },
		);
	}

	async insert(importId: string, rows: readonly FileImportRow[], context: TransactionContext): Promise<void> {
		const docs = rows.map(({ row, key, ...rest }) => ({
			_id: row,
			...rest,
			...(key === null ? {} : { key }),
			...placeInList(rest),
		}));
		await this.of(importId).insertMany(docs, { session: sessionFrom(context) });
	}

	async range(importId: string, from: number, to: number, mostBytes = Infinity): Promise<FileImportRow[]> {
		const found = this.of(importId)
			.find({ _id: { $gte: from, $lte: to } })
			.sort({ _id: 1 });
		const rows: FileImportRow[] = [];
		let bytes = 0;
		// Leaving the loop closes the search.
		for await (const doc of found) {
			const row = toRow(doc);
			rows.push(row);
			bytes += row.to - row.from;
			if (bytes >= mostBytes) break;
		}
		return rows;
	}

	async lastWith(importId: string, keys: readonly string[], before: number) {
		const found = await this.of(importId)
			.aggregate<{ _id: string; row: number; match: FileImportRow['match'] }>([
				{ $match: { key: { $in: [...keys] }, _id: { $lt: before } } },
				{ $sort: { key: 1, _id: -1 } },
				{ $group: { _id: '$key', row: { $first: '$_id' }, match: { $first: '$match' } } },
			])
			.toArray();
		return found.map(({ _id: key, row, match }) => ({ row, key, match }));
	}

	async match(
		importId: string,
		rows: readonly Pick<FileImportRow, 'row' | 'marks' | 'match' | 'found' | 'needs'>[],
		context: TransactionContext,
	): Promise<void> {
		const changes = rows.map(({ row, marks, match, found, needs }) => {
			const place = placeInList({ marks, found, needs });
			const gone = place.list === undefined ? { $unset: { list: 1 as const } } : {};
			return {
				updateOne: { filter: { _id: row }, update: { $set: { match, found, needs, ...place }, ...gone } },
			};
		});
		await this.of(importId).bulkWrite(changes, { session: sessionFrom(context) });
	}

	async asked(importId: string, row: number, context: TransactionContext): Promise<FileImportRow | null> {
		const shown = { _id: row, list: { $exists: true } };
		const found = await this.of(importId).findOne(shown, { session: sessionFrom(context) });
		return found ? toRow(found) : null;
	}

	async answer(
		importId: string,
		row: number,
		answer: NonNullable<FileImportRow['answer']>,
		context: TransactionContext,
	): Promise<void> {
		await this.of(importId).updateOne({ _id: row }, { $set: { answer } }, { session: sessionFrom(context) });
	}

	async listed(
		importId: string,
		{ page, pageSize, show = 'all' }: { page: number; pageSize: number; show?: FileImportRowsShown },
	): Promise<FileImportRow[]> {
		const which = SHOWN[show];
		const docs = await this.of(importId)
			.find(which)
			.sort({ list: 1, _id: 1 })
			.skip((page - 1) * pageSize)
			.limit(pageSize)
			.toArray();
		if (docs.length) return docs.map(toRow);
		const kept = await FileImportRowModel.find({ importId, ...which })
			.sort({ list: 1, row: 1 })
			.skip((page - 1) * pageSize)
			.limit(pageSize)
			.lean<AggregateDoc[]>()
			.exec();
		return kept.map(toKeptRow);
	}

	async needed(importId: string): Promise<number> {
		const list = LIST.needs;
		const waiting = await this.of(importId).countDocuments({ list });
		return waiting || FileImportRowModel.countDocuments({ importId, list }).exec();
	}

	async keep(
		importId: string,
		from: number,
		most: { readonly rows: number; readonly bytes: number },
		context: TransactionContext,
	): Promise<number[]> {
		// Only the marked ones are looked through, by their own index, in the order of the file.
		const marked = this.of(importId)
			.find({ list: { $in: [LIST.needs, LIST.marked] }, _id: { $gte: from } })
			.sort({ _id: 1 })
			.hint({ list: 1, _id: 1 })
			.limit(most.rows);
		const docs: AggregateDoc[] = [];
		const numbers: number[] = [];
		let bytes = 0;
		for await (const { _id: row, ...rest } of marked) {
			docs.push({ _id: `${importId}:${row}`, importId, row, ...rest });
			numbers.push(row);
			bytes += rest.to - rest.from;
			if (bytes >= most.bytes) break;
		}
		if (docs.length) await FileImportRowModel.insertMany(docs, { session: sessionFrom(context) });
		return numbers;
	}

	async forget(importId: string, atMost: number, context: TransactionContext): Promise<number> {
		const session = sessionFrom(context);
		const some = await FileImportRowModel.find({ importId }, { _id: 1 }, { session })
			.limit(atMost)
			.lean<{ _id: string }[]>()
			.exec();
		if (some.length) await FileImportRowModel.deleteMany({ _id: { $in: some.map(({ _id }) => _id) } }, { session });
		return some.length;
	}

	async totals(importId: string, sums: readonly string[], from: number, to: number): Promise<ImportRowTotals> {
		const rows = this.of(importId);
		const some = { $match: { _id: { $gte: from, $lte: to } } };
		// Whole numbers of up to 34 digits, which no sum of a file comes near.
		const added = sums.map((key, at) => [`sum${at}`, { $sum: { $toDecimal: { $ifNull: [`$sums.${key}`, '0'] } } }]);
		const open = { $sum: { $cond: [{ $and: ['$needs', { $eq: ['$answer', null] }] }, 1, 0] } };
		const [all] = await rows
			.aggregate<Record<string, unknown> & { rows: number; open: number }>([
				some,
				{ $group: { _id: null, rows: { $sum: 1 }, open, ...Object.fromEntries(added) } },
			])
			.toArray();
		const count = async (field: 'marks' | 'found') => {
			const codes = await rows
				.aggregate<{ _id: FileImportMark['code']; count: number }>([
					some,
					{ $unwind: `$${field}` },
					{ $group: { _id: `$${field}.code`, count: { $sum: 1 } } },
				])
				.toArray();
			return Object.fromEntries(codes.map(({ _id, count: times }) => [_id, times]));
		};
		return {
			rows: all?.rows ?? 0,
			open: all?.open ?? 0,
			sums: Object.fromEntries(sums.map((key, at) => [key, ExactSum.parse(String(all?.[`sum${at}`] ?? '0'))])),
			marks: await count('marks'),
			found: await count('found'),
		};
	}

	async ends(importId: string): Promise<{ first: number | null; last: number | null }> {
		const rows = this.of(importId);
		const end = (way: 1 | -1) => rows.findOne({}, { sort: { _id: way }, projection: { _id: 1 } });
		const [first, last] = [await end(1), await end(-1)];
		return { first: first?._id ?? null, last: last?._id ?? null };
	}

	async roomBytes(importId: string): Promise<number> {
		// What the rows take before the store packs them: what they take on the disk is only known some time later.
		const [stats] = await this.of(importId)
			.aggregate<{ size: number; indexes: number }>([
				{ $collStats: { storageStats: {} } },
				{ $project: { size: '$storageStats.size', indexes: '$storageStats.totalIndexSize' } },
			])
			.toArray()
			.catch((error: unknown) => {
				// No rows yet, so no collection.
				if ((error as { codeName?: string }).codeName === 'NamespaceNotFound') return [];
				throw error;
			});
		return (stats?.size ?? 0) + (stats?.indexes ?? 0);
	}

	async drop(importId: string): Promise<void> {
		await this.of(importId).drop();
	}
}

/** How full the disk is on which the database stands. */
export class MongoDatabaseRoom implements DatabaseRoomPort {
	async room(): Promise<{ totalBytes: number; usedBytes: number } | null> {
		const stats = await mongoose.connection.db?.command({ dbStats: 1 });
		const { fsTotalSize: totalBytes, fsUsedSize: usedBytes } = (stats ?? {}) as Record<string, unknown>;
		return typeof totalBytes === 'number' && typeof usedBytes === 'number' ? { totalBytes, usedBytes } : null;
	}
}
