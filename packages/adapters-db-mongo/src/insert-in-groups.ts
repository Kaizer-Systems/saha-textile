import type { ClientSession, Model } from 'mongoose';

/** How many rows are made into documents and sent at a time. */
export const ROWS_AT_A_TIME = 500;

/**
 * Saves many rows, a group after the other. `insertMany` makes a Mongoose document of every row it is given and a copy of
 * that, and keeps them all until the last row is saved: some 4 KB a row, so twenty thousand rows at once take more than a
 * copy of the API has left. Here `rowOf` makes a row only when its group's turn comes. Given the step's session, all the
 * groups are saved with that step or none.
 */
export async function insertInGroups<Item, Doc>(
	model: Model<Doc>,
	items: readonly Item[],
	rowOf: (item: Item, index: number) => Partial<Doc>,
	session: ClientSession | undefined,
): Promise<void> {
	for (let from = 0; from < items.length; from += ROWS_AT_A_TIME) {
		const rows = items.slice(from, from + ROWS_AT_A_TIME).map((item, index) => rowOf(item, from + index));
		await model.insertMany(rows, { session, ordered: true });
	}
}
