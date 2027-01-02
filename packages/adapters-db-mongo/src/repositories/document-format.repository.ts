import type { DocumentFormat, DocumentKind, DocumentOutput } from '@saha-textile/contracts';
import type { DocumentFormatRepository, TransactionContext } from '@saha-textile/core-domain';

import { DocumentFormatModel, type DocumentFormatDoc } from '../models/index';
import { MongoTransactionManager, sessionFrom } from '../transaction-manager';

/** A read or write joins a transaction only when the caller hands its context over (see `role.repository.ts`). */
const within = (context?: TransactionContext) => (context ? sessionFrom(context) : undefined);
const reading = (context?: TransactionContext) => within(context) ?? null;

const toFormat = (doc: DocumentFormatDoc): DocumentFormat =>
	({
		id: doc._id,
		doc: doc.doc,
		name: doc.name,
		about: doc.about ?? '',
		paper: doc.paper ?? 'a4',
		output: doc.output ?? 'pdf',
		blocks: doc.blocks ?? [],
		active: doc.active === true,
		seeded: doc.seeded === true,
		version: doc.version ?? 1,
		updatedAt: doc.updatedAt ? new Date(doc.updatedAt).toISOString() : null,
		updatedBy: doc.updatedBy ?? null,
	}) as DocumentFormat;

/** Settings › Document formats (bundle builder brief F): exactly one active format per document and output (§9). */
export class MongoDocumentFormatRepository implements DocumentFormatRepository {
	async list(context?: TransactionContext): Promise<DocumentFormat[]> {
		const docs = await DocumentFormatModel.find({})
			.sort({ doc: 1, seeded: -1, createdAt: 1, _id: 1 })
			.session(reading(context))
			.lean()
			.exec();
		return docs.map((doc) => toFormat(doc as DocumentFormatDoc));
	}

	async findById(id: string, context?: TransactionContext): Promise<DocumentFormat | null> {
		const doc = await DocumentFormatModel.findById(id).session(reading(context)).lean().exec();
		return doc ? toFormat(doc as DocumentFormatDoc) : null;
	}

	async findActive(doc: DocumentKind, output: DocumentOutput = 'pdf'): Promise<DocumentFormat | null> {
		// A format saved before §9 has no output: it makes a PDF.
		const made = output === 'pdf' ? { output: { $in: ['pdf', null] } } : { output };
		const found = await DocumentFormatModel.findOne({ doc, active: true, ...made })
			.lean()
			.exec();
		return found ? toFormat(found as DocumentFormatDoc) : null;
	}

	async create(format: DocumentFormat, context?: TransactionContext): Promise<DocumentFormat> {
		const { id, updatedAt: _u, ...rest } = format;
		const [created] = await DocumentFormatModel.create([{ _id: id, ...rest }], { session: within(context) });
		return toFormat((created as NonNullable<typeof created>).toObject() as DocumentFormatDoc);
	}

	async update(
		format: DocumentFormat,
		expectedVersion: number,
		context?: TransactionContext,
	): Promise<DocumentFormat | null> {
		const { id, updatedAt: _u, active: _a, seeded: _s, doc: _d, output: _o, ...rest } = format;
		const saved = await DocumentFormatModel.findOneAndUpdate(
			{ _id: id, version: expectedVersion },
			{ $set: { ...rest, version: expectedVersion + 1 } },
			{ new: true, session: within(context) },
		)
			.lean()
			.exec();
		return saved ? toFormat(saved as DocumentFormatDoc) : null;
	}

	async switchOn(
		id: string,
		by: string,
		context?: TransactionContext,
	): Promise<{ on: DocumentFormat; off: DocumentFormat | null } | null> {
		if (!context) return new MongoTransactionManager().withTransaction((own) => this.switchOn(id, by, own));
		const session = within(context);
		const chosen = await DocumentFormatModel.findById(id).session(reading(context)).lean().exec();
		if (!chosen) return null;
		// §9: only the format of the same output goes off (a statement keeps its PDF and its Excel on).
		const output = chosen.output ?? 'pdf';
		const previous = await DocumentFormatModel.findOne({
			doc: chosen.doc,
			active: true,
			_id: { $ne: id },
			output: output === 'pdf' ? { $in: ['pdf', null] } : output,
		})
			.session(reading(context))
			.lean()
			.exec();
		// Off first: the partial unique index allows one active format per document at any moment.
		if (previous) {
			await DocumentFormatModel.updateOne(
				{ _id: previous._id },
				{ $set: { active: false, updatedBy: by } },
				{ session },
			).exec();
		}
		const on = await DocumentFormatModel.findOneAndUpdate(
			{ _id: id },
			{ $set: { active: true, updatedBy: by } },
			{ new: true, session },
		)
			.lean()
			.exec();
		return {
			on: toFormat(on as DocumentFormatDoc),
			off: previous ? toFormat({ ...(previous as DocumentFormatDoc), active: false }) : null,
		};
	}

	async remove(id: string, context?: TransactionContext): Promise<void> {
		await DocumentFormatModel.deleteOne({ _id: id }, { session: within(context) }).exec();
	}
}
