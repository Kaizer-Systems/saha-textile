import {
	AuditLogModel,
	CashTurnModel,
	ChangeSignalModel,
	getMongoose,
	MongoAuditLogRepository,
} from '@saha-textile/adapters-db-mongo';
import type { AuditLog } from '@saha-textile/contracts';
import { expect, vi } from 'vitest';

/** The real save, taken before any test stands in for it: a stand-in a stopped test left behind is never called as the real one. */
const append = MongoAuditLogRepository.prototype.append;

/**
 * Every document of the database but the edit log's, by collection and id, each as text. The change signals are left out
 * as well: they keep nothing, they only tell the other copies to read a list again, and one raised for a step that is then
 * refused makes them read what they had. So are the turns of the cash days: a row of a day long past runs out by itself,
 * at any moment.
 */
async function everything(): Promise<Map<string, string>> {
	const apart = [AuditLogModel, CashTurnModel, ChangeSignalModel].map((model) => model.collection.collectionName);
	const kept = new Map<string, string>();
	for (const collection of (await getMongoose().connection.db?.collections()) ?? []) {
		if (apart.includes(collection.collectionName)) continue;
		for await (const doc of collection.find({}))
			kept.set(`${collection.collectionName}:${String(doc._id)}`, JSON.stringify(doc));
	}
	return kept;
}

/** Which documents were added, taken out or changed between two readings. */
const changed = (before: Map<string, string>, after: Map<string, string>) =>
	[...new Set([...before.keys(), ...after.keys()])].filter((id) => before.get(id) !== after.get(id)).sort();

/**
 * A step the server stops half way through is not begun at all. `at` names the save it stops at, as a store and its
 * method; `step` is refused there and not one document of the database is changed, but in the collections of `apart`
 * (counts of tries, a code spent before the step). The same step sent again is then the caller's to make.
 */
export async function nothingOfItStays<Store extends object>(
	at: [store: Store, method: keyof Store & string],
	step: () => Promise<unknown>,
	apart: readonly { collection: { collectionName: string } }[] = [],
): Promise<void> {
	const [store, method] = at;
	const stop = vi.spyOn(store as Record<string, () => Promise<unknown>>, method).mockImplementation(async () => {
		throw new Error(`the server stopped at ${method}`);
	});
	try {
		const before = await everything();
		await expect(step()).rejects.toThrow(`the server stopped at ${method}`);
		const left = changed(before, await everything());
		expect(
			left.filter((id) => !apart.some(({ collection }) => id.startsWith(`${collection.collectionName}:`))),
		).toEqual([]);
	} finally {
		stop.mockRestore();
	}
}

/** What MongoDB answers when another transaction changed the same document first: the driver runs the step again. */
function writeConflict(): Error {
	const conflict = new (getMongoose().mongo.MongoServerError)({ message: 'WriteConflict', code: 112 });
	conflict.addErrorLabel('TransientTransactionError');
	return conflict;
}

/**
 * A step and its line in the edit log are one, on the real replica set. `step` is sent the same way each time:
 *
 * - the line's save fails: the step is refused with that fault, and not one document of the database is changed;
 * - its first run is thrown away at the end, as a write conflict is, and the driver runs it again: it is saved, with
 *   one line and not two.
 *
 * The line is always given the step's own transaction. Returns the step's answer and its line.
 */
export async function oneWithItsLine<T>(action: string, step: () => Promise<T>): Promise<{ done: T; line: AuditLog }> {
	const lines = () => AuditLogModel.countDocuments({ action });
	const had = await lines();
	let runs = 0;
	let fault: 'refused' | 'conflict' = 'refused';
	const written: AuditLog[] = [];
	const spy = vi.spyOn(MongoAuditLogRepository.prototype, 'append').mockImplementation(async function (
		this: MongoAuditLogRepository,
		entry,
		context,
	) {
		if (entry.action !== action) return append.call(this, entry, context);
		runs += 1;
		if (!context) throw new Error(`${action} is not given its step's transaction`);
		if (fault === 'refused') throw new Error('the line is refused');
		written.push(await append.call(this, entry, context));
		if (runs === 1) throw writeConflict();
		return entry;
	});
	try {
		const before = await everything();
		await expect(step()).rejects.toThrow('the line is refused');
		expect(changed(before, await everything())).toEqual([]);
		expect(await lines()).toBe(had);
		[runs, fault] = [0, 'conflict'];
		const done = await step();
		expect(runs).toBe(2);
		expect(await lines()).toBe(had + 1);
		return { done, line: written.at(-1) as AuditLog };
	} finally {
		spy.mockRestore();
	}
}
