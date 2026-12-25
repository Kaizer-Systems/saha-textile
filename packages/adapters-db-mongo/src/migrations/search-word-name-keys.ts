import { searchTermNameKey } from '@saha-textile/core-domain';

import { SearchTermModel, type SearchTermDoc } from '../models/index';

const words = (count: number) => `${count} ${count === 1 ? 'search word' : 'search words'}`;

/**
 * Migration 0121 (audit B-26, 24 Dec 2026): a search word keeps its English name as a key, and a unique index lets one
 * word have it. Words saved before get the key here, oldest first. When two already share a name the older keeps it;
 * the newer stays as it is, still finding its products, and is named for a person: its next save is refused until it is
 * renamed, or they merge the two and delete it. Only the key is written, and only while the word has none, so running
 * it again, or beside a save of the same word, changes nothing more. The rows keep their last-changed time.
 */
export async function fillSearchWordNameKeys(): Promise<string> {
	const docs = await SearchTermModel.find({ nameKey: null }, { name: 1 })
		.sort({ createdAt: 1, _id: 1 })
		.lean<Pick<SearchTermDoc, '_id' | 'name'>[]>()
		.exec();
	let filled = 0;
	const shared: string[] = [];
	for (const doc of docs) {
		const nameKey = searchTermNameKey({ name: doc.name ?? {} });
		if (!nameKey) continue;
		// Asked as well as left to the index, which a first release may build after this step.
		const taken = await SearchTermModel.exists({ nameKey, _id: { $ne: doc._id } }).exec();
		const written = taken ? 'name_taken' : await writeKey(doc._id, nameKey);
		if (written === 'written') filled += 1;
		else if (written === 'name_taken') shared.push(`${nameKey} (${doc._id})`);
	}
	return shared.length
		? `gave ${words(filled)} its name key; ${words(shared.length)} share a name with an older one, for a person to merge or rename: ${shared.join(', ')}`
		: `gave ${words(filled)} its name key`;
}

/** What came of one word: its key written here, already there from a save in the same moment, or the name another's. */
async function writeKey(id: string, nameKey: string): Promise<'written' | 'has_key' | 'name_taken'> {
	try {
		const result = await SearchTermModel.collection.updateOne(
			{ _id: id as never, nameKey: null },
			{ $set: { nameKey } },
		);
		return result.modifiedCount ? 'written' : 'has_key';
	} catch (error) {
		if ((error as { code?: number }).code !== 11000) throw error;
		return 'name_taken';
	}
}
