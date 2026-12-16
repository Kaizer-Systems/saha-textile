import { randomUUID } from 'node:crypto';

import type { SandboxOutboxEntry } from '@saha-textile/contracts';
import type {
	SandboxExportOptions,
	SandboxOutboxRecord,
	SandboxSnapshot,
	SandboxStore,
} from '@saha-textile/core-domain';
import type mongoose from 'mongoose';

import { COLLECTION_NAMES } from '../collection-names';
import { getMongoose } from '../connection';

/** The outbox's collection. Machinery, like `mailboxOutbox`: it exists only in a sandbox database. */
export const SANDBOX_OUTBOX_COLLECTION = 'sandboxOutbox';

/** A sandbox database's name: `saha_textile_sandbox`, or a test database such as `saha_textile_it_sandbox`. */
export const SANDBOX_DATABASE_NAME = /_sandbox$/;

type Db = mongoose.mongo.Db;

/**
 * The cluster's machinery (droplet brief round 3). Timed-job leases and their run records outlive a reset: the nightly
 * reset itself runs under one of those leases. None of the three is ever saved into a copy or written back from one,
 * where its times would be stale (a stale lease row would make the reset due again at once). Change records are
 * emptied with the data, so every copy drops what it held about the old data.
 */
const KEPT_THROUGH_RESET: ReadonlySet<string> = new Set([COLLECTION_NAMES.JobLease, COLLECTION_NAMES.JobRun]);
const NEVER_COPIED: ReadonlySet<string> = new Set([...KEPT_THROUGH_RESET, COLLECTION_NAMES.ChangeSignal]);

/** Documents written back per round trip on restore. */
const RESTORE_BATCH = 500;

interface OutboxDocument {
	_id: string;
	kind: SandboxOutboxEntry['kind'];
	to: string;
	subject: string;
	details: Record<string, unknown>;
	createdAt: Date;
}

const toEntry = (document: OutboxDocument): SandboxOutboxEntry => ({
	id: document._id,
	kind: document.kind,
	to: document.to,
	subject: document.subject,
	details: document.details,
	createdAt: document.createdAt.toISOString(),
});

/**
 * The sandbox's store on MongoDB (sandbox brief S2–S4). Every method first checks that the
 * connection's database is a sandbox one, so neither the outbox nor a restore can ever touch the
 * shop's database, whatever configuration reached it.
 */
export class MongoSandboxStore implements SandboxStore {
	private db(): Db {
		const db = getMongoose().connection.db as Db | undefined;
		if (!db) throw new Error('The sandbox store needs a MongoDB connection.');
		if (!SANDBOX_DATABASE_NAME.test(db.databaseName)) {
			throw new Error(`Refused: ${db.databaseName} is not a sandbox database (its name must end in _sandbox).`);
		}
		return db;
	}

	databaseName(): string {
		return this.db().databaseName;
	}

	async recordOutbox(record: SandboxOutboxRecord): Promise<SandboxOutboxEntry> {
		const document: OutboxDocument = { _id: `sbx_${randomUUID()}`, ...record, createdAt: new Date() };
		await this.db().collection<OutboxDocument>(SANDBOX_OUTBOX_COLLECTION).insertOne(document);
		return toEntry(document);
	}

	async listOutbox(limit: number): Promise<{ entries: SandboxOutboxEntry[]; total: number }> {
		const collection = this.db().collection<OutboxDocument>(SANDBOX_OUTBOX_COLLECTION);
		const [documents, total] = await Promise.all([
			collection.find({}).sort({ createdAt: -1, _id: -1 }).limit(limit).toArray(),
			collection.countDocuments(),
		]);
		return { entries: documents.map((document) => toEntry(document as OutboxDocument)), total };
	}

	private async collectionNames(db: Db): Promise<string[]> {
		const infos = await db.listCollections({}, { nameOnly: true }).toArray();
		return infos
			.map((info) => info.name)
			.filter((name) => !name.startsWith('system.'))
			.sort();
	}

	async exportCollections(options: SandboxExportOptions = {}): Promise<SandboxSnapshot> {
		const db = this.db();
		const { EJSON } = getMongoose().mongo.BSON;
		const leftOut = new Set(options.exclude ?? []);
		const collections: Record<string, unknown[]> = {};
		for (const name of await this.collectionNames(db)) {
			if (leftOut.has(name) || NEVER_COPIED.has(name)) continue;
			const cursor = db.collection(name).find({}).sort({ _id: 1 });
			if (options.perCollection !== undefined) cursor.limit(options.perCollection);
			const documents = await cursor.toArray();
			collections[name] = documents.map((document) =>
				EJSON.serialize(document, { relaxed: options.relaxed ?? false }),
			);
		}
		return { database: db.databaseName, takenAt: new Date().toISOString(), collections };
	}

	async restore(snapshot: SandboxSnapshot): Promise<{ collections: number; documents: number }> {
		const db = this.db();
		const { EJSON } = getMongoose().mongo.BSON;
		// Emptied rather than dropped, so every index the API built stays in place.
		for (const name of await this.collectionNames(db))
			if (!KEPT_THROUGH_RESET.has(name)) await db.collection(name).deleteMany({});
		let documents = 0;
		const copied = Object.entries(snapshot.collections).filter(([name]) => !NEVER_COPIED.has(name));
		for (const [name, rows] of copied) {
			for (let start = 0; start < rows.length; start += RESTORE_BATCH) {
				const batch = rows
					.slice(start, start + RESTORE_BATCH)
					.map((row) => EJSON.deserialize(row as Record<string, unknown>, { relaxed: false }));
				await db.collection(name).insertMany(batch, { ordered: false });
				documents += batch.length;
			}
		}
		return { collections: copied.length, documents };
	}
}
