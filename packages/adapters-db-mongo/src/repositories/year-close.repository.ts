import { StaleRevisionError } from '@saha-textile/core-domain';
import type { TransactionContext, YearCloseRecord, YearCloseRepository } from '@saha-textile/core-domain';

import { YearCloseModel } from '../models/bank.model';
import type { AggregateDoc } from '../models/purchasing.model';
import { sessionFrom } from '../transaction-manager';

function toRecord(doc: AggregateDoc): YearCloseRecord {
	const { _id, ...rest } = doc;
	return { ...(rest as unknown as Omit<YearCloseRecord, 'year'>), year: String(_id) };
}

/** Year closes in MongoDB (`yearCloses`, keyed by the year's label, e.g. `2026-27`). */
export class MongoYearCloseRepository implements YearCloseRepository {
	async get(year: string, context?: TransactionContext): Promise<YearCloseRecord | null> {
		const doc = await YearCloseModel.findById(year, null, { session: sessionFrom(context) })
			.lean<AggregateDoc>()
			.exec();
		return doc ? toRecord(doc) : null;
	}

	async list(context?: TransactionContext): Promise<YearCloseRecord[]> {
		const docs = await YearCloseModel.find({}, null, { session: sessionFrom(context) })
			.sort({ _id: 1 })
			.lean<AggregateDoc[]>()
			.exec();
		return docs.map(toRecord);
	}

	/**
	 * NB-30: the record is saved as its next revision only while the stored one is still the revision read. A record
	 * saved before revisions existed has none, which reads as 0; a year with no record yet is put in at revision 1,
	 * and two first saves at once collide on the year's id.
	 */
	async save(record: YearCloseRecord, context?: TransactionContext): Promise<YearCloseRecord> {
		const { year, ...rest } = record;
		const read = record.revision ?? 0;
		const next = { ...rest, revision: read + 1 };
		try {
			const result = await YearCloseModel.updateOne(
				{ _id: year, ...(read === 0 ? { revision: { $in: [0, null] } } : { revision: read }) },
				{ $set: next },
				{ upsert: read === 0, session: sessionFrom(context) },
			).exec();
			if (result.matchedCount !== 1 && result.upsertedCount !== 1)
				throw new StaleRevisionError('yearClose', year);
		} catch (error) {
			if ((error as { code?: number }).code === 11000) throw new StaleRevisionError('yearClose', year);
			throw error;
		}
		return { ...next, year };
	}
}
