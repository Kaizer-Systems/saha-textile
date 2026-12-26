import { PartyOpening } from '@saha-textile/contracts';
import {
	normalizeBillNumber,
	OpeningEnteredError,
	type PartyOpeningRepository,
	type TransactionContext,
} from '@saha-textile/core-domain';

import { PartyOpeningModel } from '../models/party-openings.model';
import type { AggregateDoc } from '../models/purchasing.model';
import { sessionFrom } from '../transaction-manager';

const openingOf = ({ _id, ...rest }: AggregateDoc): PartyOpening => PartyOpening.parse({ ...rest, id: _id });

/**
 * How it is stored: with its number as the unique index compares it. Copied value: written again with the number at
 * every save, in the same document.
 */
const docOf = ({ id, ...rest }: PartyOpening) => ({
	_id: id,
	...rest,
	numberKey: normalizeBillNumber(rest.number) || rest.number,
});

/** Opening balances of customers and suppliers, one document a bill or an advance. */
export class MongoPartyOpeningRepository implements PartyOpeningRepository {
	private async found(filter: Record<string, unknown>, context?: TransactionContext): Promise<PartyOpening[]> {
		const docs = await PartyOpeningModel.find(filter)
			.sort({ date: 1, numberKey: 1, _id: 1 })
			.session(sessionFrom(context) ?? null)
			.lean<AggregateDoc[]>()
			.exec();
		return docs.map(openingOf);
	}

	async get(id: string, context?: TransactionContext): Promise<PartyOpening | null> {
		const [opening] = await this.found({ _id: id }, context);
		return opening ?? null;
	}

	async insert(opening: PartyOpening, context: TransactionContext): Promise<void> {
		await PartyOpeningModel.create([docOf(opening)], { session: sessionFrom(context) }).catch((error: unknown) => {
			if ((error as { code?: number }).code === 11000) throw new OpeningEnteredError();
			throw error;
		});
	}

	async save(opening: PartyOpening, expectedVersion: number, context: TransactionContext): Promise<PartyOpening> {
		const next = { ...opening, version: expectedVersion + 1 };
		const result = await PartyOpeningModel.replaceOne({ _id: opening.id, version: expectedVersion }, docOf(next), {
			session: sessionFrom(context),
		}).exec();
		if (result.matchedCount !== 1) throw new Error('opening_changed');
		return next;
	}

	forBusiness(businessId: string, context?: TransactionContext): Promise<PartyOpening[]> {
		return this.found({ businessId }, context);
	}

	standingPayables(): Promise<PartyOpening[]> {
		return this.found({ side: 'payable', kind: 'bill', status: 'standing' });
	}

	fromImports(context?: TransactionContext): Promise<PartyOpening[]> {
		return this.found({ status: 'standing', broughtIn: { $ne: null } }, context);
	}
}
