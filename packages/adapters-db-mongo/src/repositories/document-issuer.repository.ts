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

	async keep(key: string, issuer: DocumentIssuer, at: string): Promise<IssuedDetails> {
		await DocumentIssuerModel.updateOne(
			{ _id: key },
			{ $setOnInsert: { issuer: DocumentIssuer.parse(issuer), keptAt: at } },
			{ upsert: true },
		).exec();
		const kept = await DocumentIssuerModel.findById(key).lean<AggregateDoc>().exec();
		return toDetails(kept as AggregateDoc);
	}
}
