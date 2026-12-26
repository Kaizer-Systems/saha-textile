import mongoose from 'mongoose';
import { afterAll, beforeAll, beforeEach, vi } from 'vitest';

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

interface Running {
	exec: () => Promise<unknown>;
}

/**
 * Another person, or another copy of the same step, acts just before (or after) the next query a model runs with one
 * of its methods, or every such query: the moment two of them meet, on the real database.
 */
export function meanwhile(
	model: unknown,
	method: string,
	act: { before?: () => Promise<unknown>; after?: () => Promise<unknown>; everyTime?: true },
): void {
	const target = model as Record<string, (...args: unknown[]) => Running>;
	const run = target[method]!.bind(model);
	const spy = vi.spyOn(target, method);
	const queryBesideAnother = (...args: unknown[]) => {
		const query = run(...args);
		const exec = query.exec.bind(query);
		query.exec = async () => {
			await act.before?.();
			const answer = await exec();
			await act.after?.();
			return answer;
		};
		return query;
	};
	if (act.everyTime) spy.mockImplementation(queryBesideAnother);
	else spy.mockImplementationOnce(queryBesideAnother);
}

/** The server refuses the next query or insert a model runs with one of its methods, with this error code. */
export function refuseNext(model: unknown, method: string, code: number, message = 'refused by the server'): void {
	const target = model as Record<string, (...args: unknown[]) => unknown>;
	const refusal = () => Promise.reject<unknown>(Object.assign(new Error(message), { code }));
	// Awaited as it is (`create`), or built up and run (`find … exec`).
	const query: Record<string, unknown> = {
		exec: refusal,
		then: (done: never, failed: never) => refusal().then(done, failed),
		catch: (failed: never) => refusal().catch(failed),
	};
	for (const step of ['select', 'sort', 'limit', 'session', 'lean']) query[step] = () => query;
	vi.spyOn(target, method).mockImplementationOnce(() => query);
}
