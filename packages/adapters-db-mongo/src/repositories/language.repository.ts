import { LanguageRecord } from '@saha-textile/contracts';
import type { LanguageRepository } from '@saha-textile/core-domain';

import { LanguageModel, type LanguageDoc } from '../models/index';
import { MongoTransactionManager, sessionFrom } from '../transaction-manager';

const iso = (value: Date | null | undefined): string | null => (value ? new Date(value).toISOString() : null);
const date = (value: string | null): Date | null => (value ? new Date(value) : null);

const toRecord = (doc: LanguageDoc): LanguageRecord =>
	LanguageRecord.parse({
		code: doc._id,
		admin: !!doc.admin,
		shop: doc.shop,
		everOn: !!doc.everOn,
		addedAt: iso(doc.addedAt),
		addedBy: doc.addedBy ?? null,
		changedAt: iso(doc.changedAt),
		changedBy: doc.changedBy ?? null,
		deletedAt: iso(doc.deletedAt),
		deletedBy: doc.deletedBy ?? null,
		remindedAt: iso(doc.remindedAt),
		erasedAt: iso(doc.erasedAt),
	});

const toDoc = (record: LanguageRecord): Omit<LanguageDoc, '_id'> => ({
	admin: record.admin,
	shop: record.shop,
	everOn: record.everOn,
	addedAt: date(record.addedAt),
	addedBy: record.addedBy,
	changedAt: date(record.changedAt),
	changedBy: record.changedBy,
	deletedAt: date(record.deletedAt),
	deletedBy: record.deletedBy,
	remindedAt: date(record.remindedAt),
	erasedAt: date(record.erasedAt),
});

export class MongoLanguageRepository implements LanguageRepository {
	async list(): Promise<LanguageRecord[]> {
		const docs = await LanguageModel.find().sort({ addedAt: 1, _id: 1 }).lean<LanguageDoc[]>().exec();
		return docs.map(toRecord);
	}

	async find(code: string): Promise<LanguageRecord | null> {
		const doc = await LanguageModel.findById(code)
			.session(sessionFrom() ?? null)
			.lean<LanguageDoc>()
			.exec();
		return doc ? toRecord(doc) : null;
	}

	async save(record: LanguageRecord): Promise<LanguageRecord> {
		const parsed = LanguageRecord.parse(record);
		await LanguageModel.updateOne(
			{ _id: parsed.code },
			{ $set: toDoc(parsed) },
			{ upsert: true, session: sessionFrom() },
		).exec();
		return (await this.find(parsed.code)) as LanguageRecord;
	}

	/**
	 * All of them in one transaction, so a server that stops at its first start leaves no list with a language missing:
	 * one that holds rows (deleted ones included) is never touched again. Two API processes starting together may both
	 * find it empty: the database runs the later one again, which then finds the rows. Apart from any step that asks for
	 * the list, which may be undone while the rows stay.
	 */
	async seedIfEmpty(records: readonly LanguageRecord[]): Promise<boolean> {
		return new MongoTransactionManager().withTransaction(
			async (context) => {
				const session = sessionFrom(context);
				if (await LanguageModel.findOne({}, { _id: 1 }, { session }).lean()) return false;
				const rows = records.map((record) => LanguageRecord.parse(record));
				await LanguageModel.insertMany(
					rows.map((row) => ({ _id: row.code, ...toDoc(row) })),
					{ session },
				);
				return rows.length > 0;
			},
			{ apart: true },
		);
	}
}
