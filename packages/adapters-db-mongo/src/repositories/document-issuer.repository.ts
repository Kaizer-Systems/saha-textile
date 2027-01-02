import { DocumentIssuer, IssuedDetails } from '@saha-textile/contracts';
import type { DocumentIssuerRepository } from '@saha-textile/core-domain';

import { DocumentIssuerModel } from '../models/locations.model';
import type { AggregateDoc } from '../models/purchasing.model';

/** A row holds the copy, or so far only the count of slips that put the paper right. */
type KeptDoc = AggregateDoc & { issuer?: unknown; keptAt?: unknown; slips?: number };

const toDetails = ({ _id: key, issuer, keptAt }: KeptDoc): IssuedDetails =>
	IssuedDetails.parse({ key, issuer, keptAt });

/** Locations brief §9b: issued documents' seller details, each kept once and never changed. */
export class MongoDocumentIssuerRepository implements DocumentIssuerRepository {
	async find(key: string): Promise<{ kept: IssuedDetails | null; slips: number }> {
		const doc = await DocumentIssuerModel.findById(key).lean<KeptDoc>().exec();
		return { kept: doc?.issuer ? toDetails(doc) : null, slips: doc?.slips ?? 0 };
	}

	async keep(
		key: string,
		issuer: DocumentIssuer,
		when: { at: string; issuedAt: string; slips: number },
	): Promise<IssuedDetails | null> {
		// One statement decides and writes, so of two first prints at the same moment one copy is kept for both.
		const fromDraft = {
			$and: [
				{ $lt: [{ $ifNull: ['$keptAt', ''] }, when.issuedAt] },
				{ $eq: [{ $ifNull: ['$slips', 0] }, when.slips] },
			],
		};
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
		return (await this.find(key)).kept;
	}
}
