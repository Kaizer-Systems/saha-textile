import { DocumentSignature } from '@saha-textile/contracts';
import type { DocumentSignatureRepository, TransactionContext } from '@saha-textile/core-domain';

import { DocumentSignatureModel } from '../models/bank.model';
import type { AggregateDoc } from '../models/purchasing.model';
import { sessionFrom } from '../transaction-manager';

/** PD6 (payroll documents brief, approved 2 Dec 2026): signatures saved for document formats, newest first. */
export class MongoDocumentSignatureRepository implements DocumentSignatureRepository {
	async list(): Promise<DocumentSignature[]> {
		const docs = await DocumentSignatureModel.find({}).sort({ savedAt: -1, _id: 1 }).lean<AggregateDoc[]>().exec();
		return docs.map(({ _id, ...rest }) => DocumentSignature.parse({ ...rest, id: _id }));
	}

	async findById(id: string): Promise<DocumentSignature | null> {
		const doc = await DocumentSignatureModel.findById(id).lean<AggregateDoc>().exec();
		if (!doc) return null;
		const { _id, ...rest } = doc;
		return DocumentSignature.parse({ ...rest, id: _id });
	}

	async create(signature: DocumentSignature, context?: TransactionContext): Promise<DocumentSignature> {
		const { id, ...rest } = signature;
		await DocumentSignatureModel.create([{ _id: id, ...rest }], { session: sessionFrom(context) });
		return signature;
	}
}
