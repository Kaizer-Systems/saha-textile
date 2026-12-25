/** MongoDB's answers for "no such index" and "no such collection": nothing to drop on a database that never had it. */
const NOTHING_TO_DROP: ReadonlySet<number> = new Set([26, 27]);

/** A collection as far as dropping one index goes. */
interface IndexedCollection {
	indexes(): Promise<Array<{ name?: string }>>;
	dropIndex(name: string): Promise<unknown>;
}

/**
 * Drops an index by name and answers 1, or 0 when it is not there. The index is looked for first: some servers answer
 * a drop of a missing index without an error, so the drop's own answer cannot say whether anything was dropped.
 */
export async function dropIndexByName(collection: IndexedCollection, name: string): Promise<number> {
	try {
		if (!(await collection.indexes()).some((index) => index.name === name)) return 0;
		await collection.dropIndex(name);
		return 1;
	} catch (error) {
		if (!NOTHING_TO_DROP.has((error as { code?: number }).code ?? 0)) throw error;
		return 0;
	}
}
