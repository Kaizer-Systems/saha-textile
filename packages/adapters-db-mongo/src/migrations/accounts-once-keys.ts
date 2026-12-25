import { challanCinKey } from '@saha-textile/core-domain';

import { BooksImportModel } from '../models/bank.model';
import { TdsChallanModel } from '../models/cash.model';
import { TDS_CHALLAN_KEY } from '../models/guarded-indexes';

/**
 * Migration 0056 (24 Dec 2026). Two records of the accounts are made once only, each by a unique key
 * (`once-per.ts`), so a second click, a retry or a second copy of the API makes nothing more:
 *
 * 1. A TDS challan stands once for its month, section, line, payees and CIN. The CIN is compared as `cinKey` (letters and digits,
 *    capitals), which a challan recorded before the key was kept does not carry: each gets it here, from its own CIN.
 *    A unique key cannot be built over rows that already break it, so the standing challans are read first. Where a
 *    month and section holds a CIN twice, each was recorded twice and paid TDS payable from the bank twice: they are
 *    named in the answer for a person, who undoes the extra one on Accounts › TDS payable (its entry is turned round
 *    there), and the key waits. Nothing is undone or changed here. Where none does, the key is built by name.
 * 2. The same opening balances are brought in once. Imports saved before carry no name for what they brought in, so
 *    the standing ones are read: those with the same start day, location and total are listed for a person, who
 *    undoes the extra one on Accounts › Import. Nothing is changed.
 *
 * Safe to run twice: a challan that has its `cinKey` is left alone, a key in place is left alone, a key that waited is
 * tried again, and the listing only reads.
 */

interface ChallanRow {
	_id: string;
	cin?: unknown;
}

interface Twice {
	_id: { month: string; code: string; cinKey: string };
	ids: string[];
}

interface ImportTwice {
	_id: { startOn: string; locationId: string; debitPaise: number };
	ids: string[];
}

/** How many repeats the answer names. */
const NAMED = 10;

const more = (count: number) => (count > NAMED ? `; and ${count - NAMED} more` : '');

async function fillCinKeys(): Promise<number> {
	const rows = await TdsChallanModel.collection
		.find<ChallanRow>({ cinKey: { $exists: false } }, { projection: { cin: 1 } })
		.toArray();
	let filled = 0;
	for (const row of rows) {
		// Follows its source by being written once from the challan's own CIN, which is never edited afterwards. Only
		// a row still without the key takes it, so a challan the release before this one records meanwhile keeps its own.
		const done = await TdsChallanModel.collection.updateOne({ _id: row._id, cinKey: { $exists: false } } as never, {
			$set: { cinKey: challanCinKey(String(row.cin ?? '')) },
		});
		filled += done.modifiedCount;
	}
	return filled;
}

async function keepChallansOnce(): Promise<string> {
	const rows = TdsChallanModel.collection;
	const live = await rows.indexes().catch((error: unknown) => {
		// A database with no challan yet has no collection to ask.
		if ((error as { code?: number }).code === 26) return [];
		throw error;
	});
	const filled = await fillCinKeys();
	const said = filled ? `${filled} ${filled === 1 ? 'challan' : 'challans'} took the CIN key; ` : '';
	if (live.some((index) => index.name === TDS_CHALLAN_KEY.name)) return `TDS challans: ${said}the key is in place`;
	const twice = await rows
		.aggregate<Twice>([
			{ $match: TDS_CHALLAN_KEY.partialFilterExpression },
			{
				$group: {
					_id: {
						month: '$month',
						code: '$code',
						// Absent on a challan recorded for the section as a whole: read as the key reads it.
						line: { $ifNull: ['$line', null] },
						payee: { $ifNull: ['$payee', null] },
						cinKey: '$cinKey',
					},
					ids: { $push: '$_id' },
				},
			},
			{ $match: { 'ids.1': { $exists: true } } },
			{ $sort: { '_id.month': 1, '_id.code': 1 } },
		])
		.toArray();
	if (twice.length)
		return `FOR A PERSON: TDS challans: ${said}${twice.length} ${twice.length === 1 ? 'challan was' : 'challans were'} recorded more than once for the same month and section, each paying TDS payable from the bank again, so the key waits. Undo the extra one of each on Accounts › TDS payable (${twice
			.slice(0, NAMED)
			.map((row) => `${row._id.month} ${row._id.code} ${row._id.cinKey}: ${row.ids.join(', ')}`)
			.join('; ')}${more(twice.length)})`;
	try {
		await rows.createIndex(TDS_CHALLAN_KEY.key, {
			name: TDS_CHALLAN_KEY.name,
			unique: true,
			partialFilterExpression: TDS_CHALLAN_KEY.partialFilterExpression,
		});
	} catch (error) {
		// The release before this one still serves meanwhile and may have recorded a repeat after the read above.
		if ((error as { code?: number }).code !== 11000) throw error;
		return `FOR A PERSON: TDS challans: ${said}a challan was recorded twice while the key was being built, so the key waits; run the step again`;
	}
	return `TDS challans: ${said}the key was built`;
}

async function listImportsTwice(): Promise<string> {
	const twice = await BooksImportModel.collection
		.aggregate<ImportTwice>([
			{ $match: { undoneAt: null } },
			{
				$group: {
					_id: { startOn: '$startOn', locationId: '$locationId', debitPaise: '$debitPaise' },
					ids: { $push: '$_id' },
				},
			},
			{ $match: { 'ids.1': { $exists: true } } },
			{ $sort: { '_id.startOn': 1 } },
		])
		.toArray();
	if (!twice.length) return 'books imports: no opening balances stand twice';
	return `FOR A PERSON: books imports: ${twice.length} ${twice.length === 1 ? 'set of opening balances stands' : 'sets of opening balances stand'} more than once (same start day, location and total). Undo the extra one of each on Accounts › Import; nothing was changed (${twice
		.slice(0, NAMED)
		.map((row) => `${row._id.startOn} at ${row._id.locationId}: ${row.ids.join(', ')}`)
		.join('; ')}${more(twice.length)})`;
}

export async function keepChallansAndImportsOnce(): Promise<string> {
	return [await keepChallansOnce(), await listImportsTwice()].join('; ');
}
