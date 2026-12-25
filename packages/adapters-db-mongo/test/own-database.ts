import mongoose from 'mongoose';
import { afterAll, beforeAll, beforeEach } from 'vitest';

import { buildMongoConfig } from '../src/config';
import { connectMongo, disconnectMongo } from '../src/connection';

/** Any model, as far as writing and reading a row straight in its collection goes. */
interface Rows {
	collection: {
		insertMany: (docs: never[]) => Promise<unknown>;
		findOne: (filter: never) => Promise<unknown>;
		find: (filter: never) => { sort: (order: never) => { toArray: () => Promise<unknown[]> } };
	};
}
export type Doc = Record<string, unknown>;

/**
 * A database of one test file's own (`<test database>_<name>`), for release steps that read or write whole collections:
 * no other suite's rows are in it and none of its rows are left behind. Each test starts with every collection empty;
 * an index a test builds stays, unless the test drops the database itself (`dropOwnDatabase`).
 */
export function ownDatabase(name: string): void {
	beforeAll(async () => {
		await connectMongo({ dbName: `${buildMongoConfig().dbName}_${name}`, autoIndex: false });
		await dropOwnDatabase();
	}, 120_000);
	beforeEach(async () => {
		for (const collection of (await mongoose.connection.db?.collections()) ?? []) await collection.deleteMany({});
	});
	afterAll(async () => {
		await dropOwnDatabase();
		await disconnectMongo();
	}, 120_000);
}

/** A new database: no collection, no index. */
export async function dropOwnDatabase(): Promise<void> {
	await mongoose.connection.db?.dropDatabase();
}

/** The row without the fields given as undefined: a field an older row lacks is absent, never null. */
function bare(value: unknown): unknown {
	if (Array.isArray(value)) return value.map(bare);
	if (!value || Object.getPrototypeOf(value) !== Object.prototype) return value;
	return Object.fromEntries(
		Object.entries(value)
			.filter(([, field]) => field !== undefined)
			.map(([name, field]) => [name, bare(field)]),
	);
}

/** Writes rows straight to the collection, as an older release may have left them. */
export async function put(model: Rows, ...docs: Doc[]): Promise<void> {
	await model.collection.insertMany(docs.map(bare) as never[]);
}

/** One row as stored. */
export const stored = async (model: Rows, _id: string): Promise<Doc | null> =>
	(await model.collection.findOne({ _id } as never)) as Doc | null;

/** Every row that matches, by id, as stored. */
export const allStored = async (model: Rows, filter: Doc = {}): Promise<Doc[]> =>
	(await model.collection
		.find(filter as never)
		.sort({ _id: 1 } as never)
		.toArray()) as Doc[];

/** Every collection's rows, by collection: what a step that only reads must leave as it was. */
export async function everything(): Promise<Record<string, unknown[]>> {
	const rows: Record<string, unknown[]> = {};
	for (const collection of (await mongoose.connection.db?.collections()) ?? [])
		rows[collection.collectionName] = await collection.find({}).sort({ _id: 1 }).toArray();
	return rows;
}
