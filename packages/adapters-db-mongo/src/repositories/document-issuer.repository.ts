import { DocumentIssuer, IssuedDetails } from '@saha-textile/contracts';
import type { DocumentIssuerRepository } from '@saha-textile/core-domain';

import { DocumentIssuerModel } from '../models/locations.model';
import type { AggregateDoc } from '../models/purchasing.model';

const toDetails = (doc: AggregateDoc): IssuedDetails =>
	IssuedDetails.parse({
		key: doc._id,
		issuer: (doc as { issuer?: unknown }).issuer,
		keptAt: (doc as { keptAt?: unknown }).keptAt,
	});

/** Locations brief §9b: issued documents' seller details, each kept once and never changed. */
export class MongoDocumentIssuerRepository implements DocumentIssuerRepository {
	async find(key: string): Promise<IssuedDetails | null> {
		const doc = await DocumentIssuerModel.findById(key).lean<AggregateDoc>().exec();
		return doc ? toDetails(doc) : null;
	}

	async keep(key: string, issuer: DocumentIssuer, when: { at: string; issuedAt: string }): Promise<IssuedDetails> {
		// One statement decides and writes, so of two first prints at the same moment one copy is kept for both.
		const fromDraft = { $lt: [{ $ifNull: ['$keptAt', ''] }, when.issuedAt] };
		await DocumentIssuerModel.updateOne(
			{ _id: key },
			[
				{
					$set: {
						issuer: { $cond: [fromDraft, { $literal: DocumentIssuer.parse(issuer) }, '$issuer'] },
						keptAt: { $cond: [fromDraft, when.at, '$keptAt'] },
					},
				},
			],
			{ upsert: true, updatePipeline: true },
		).exec();
		const kept = await DocumentIssuerModel.findById(key).lean<AggregateDoc>().exec();
		return toDetails(kept as AggregateDoc);
	}
}
