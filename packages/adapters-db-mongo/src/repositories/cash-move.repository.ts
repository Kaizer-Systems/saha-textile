import { CashMoveRequest } from '@saha-textile/contracts';
import type { CashMoveRepository, TransactionContext } from '@saha-textile/core-domain';

import { CashMoveRequestModel } from '../models/cash.model';
import type { AggregateDoc } from '../models/purchasing.model';
import { sessionFrom } from '../transaction-manager';

const requestOf = (doc: AggregateDoc): CashMoveRequest => {
	const { _id, ...rest } = doc;
	return CashMoveRequest.parse({ ...rest, id: _id });
};
const docOf = (request: CashMoveRequest) => {
	const { id, ...rest } = request;
	return { _id: id, ...rest };
};

/** Brief 26 B5: deposits and cash moves waiting for a second person, in MongoDB (`cashMoveRequests`). */
export class MongoCashMoveRepository implements CashMoveRepository {
	async insert(request: CashMoveRequest, context?: TransactionContext): Promise<void> {
		await CashMoveRequestModel.create([docOf(request)], { session: sessionFrom(context) });
	}

	async get(id: string, context?: TransactionContext): Promise<CashMoveRequest | null> {
		const doc = await CashMoveRequestModel.findById(id)
			.session(sessionFrom(context) ?? null)
			.lean<AggregateDoc>()
			.exec();
		return doc ? requestOf(doc) : null;
	}

	async save(
		request: CashMoveRequest,
		expectedVersion: number,
		context?: TransactionContext,
	): Promise<CashMoveRequest> {
		const next = { ...request, version: expectedVersion + 1 };
		const result = await CashMoveRequestModel.replaceOne(
			{ _id: request.id, version: expectedVersion },
			docOf(next),
			{
				session: sessionFrom(context),
			},
		).exec();
		if (result.matchedCount === 0) throw new Error('cash_move_changed');
		return next;
	}

	async list(query: Parameters<CashMoveRepository['list']>[0]): Promise<CashMoveRequest[]> {
		const filter: Record<string, unknown> = { status: { $in: [...query.statuses] } };
		if (query.boxIds) filter['$or'] = [{ boxId: { $in: [...query.boxIds] } }, { toId: { $in: [...query.boxIds] } }];
		const docs = await CashMoveRequestModel.find(filter).sort({ madeAt: -1 }).lean<AggregateDoc[]>().exec();
		return docs.map(requestOf);
	}
}
