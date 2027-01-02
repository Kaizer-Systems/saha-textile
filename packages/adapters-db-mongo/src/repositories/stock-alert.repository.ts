import { randomUUID } from 'node:crypto';

import type { ProductInsightSet, StockAlert } from '@saha-textile/contracts';
import type { ProductInsightSetRepository, StockAlertCursor, StockAlertRepository } from '@saha-textile/core-domain';

import { ProductInsightSetModel, SentStockAlertModel, StockAlertModel, type StockAlertDoc } from '../models/index';
import { sessionFrom } from '../transaction-manager';

const toAlert = (doc: StockAlertDoc): StockAlert => ({
	id: doc._id,
	customerId: doc.customerId,
	productId: doc.productId,
	variantId: doc.variantId,
	createdAt: doc.createdAt.toISOString(),
	lastError: doc.lastError ?? null,
});

/**
 * Waiting back-in-stock requests (owner, 23 Dec 2026). No list of who was told is kept: once its email goes a request
 * is removed, and the notification outbox already records each sent email under its key. Only what Business Insights
 * counts moves on, to `sentStockAlerts`, without the customer.
 */
export class MongoStockAlertRepository implements StockAlertRepository {
	async save(input: { customerId: string; productId: string; variantId: string; now: string }): Promise<void> {
		const { customerId, productId, variantId, now } = input;
		// Each request gets an id of its own: the email's key is `stock:<id>`, and a key an earlier request used would make
		// the outbox take this one for a repeat of that email. The unique pair keeps a repeat tap while one waits to one row
		// (the server retries an upsert that loses that race, so it matches instead).
		await StockAlertModel.updateOne(
			{ customerId, variantId },
			{ $setOnInsert: { _id: `ntf_${randomUUID()}`, productId, createdAt: new Date(now) } },
			{ upsert: true },
		).exec();
	}

	async listPending(limit: number, cursor?: StockAlertCursor): Promise<StockAlert[]> {
		const after = cursor
			? {
					$or: [
						{ createdAt: { $gt: new Date(cursor.createdAt) } },
						{ createdAt: new Date(cursor.createdAt), _id: { $gt: cursor.id } },
					],
				}
			: {};
		const docs = await StockAlertModel.find(after)
			.sort({ createdAt: 1, _id: 1 })
			.limit(limit)
			.lean<StockAlertDoc[]>()
			.exec();
		return docs.map(toAlert);
	}

	async markSent(alert: StockAlert, at: string): Promise<void> {
		// The sent row first, under the request's id, then the removal: a failure between the two leaves the request
		// waiting, the next run's send gets the outbox's earlier answer, and this runs again (the copy is kept as it
		// was, the removal finishes). Run in the other order, a failure would lose the request from Insights' count.
		await SentStockAlertModel.updateOne(
			{ _id: alert.id },
			{
				$setOnInsert: {
					productId: alert.productId,
					variantId: alert.variantId,
					askedAt: new Date(alert.createdAt),
					sentAt: new Date(at),
				},
			},
			{ upsert: true },
		).exec();
		await StockAlertModel.deleteOne({ _id: alert.id }).exec();
	}

	async markFailed(alertId: string, error: string): Promise<void> {
		await StockAlertModel.updateOne({ _id: alertId }, { $set: { lastError: error } }).exec();
	}
}

export class MongoProductInsightSetRepository implements ProductInsightSetRepository {
	async save(set: ProductInsightSet): Promise<ProductInsightSet> {
		const { id, generatedAt, ...rest } = set;
		await ProductInsightSetModel.updateOne(
			{ _id: id },
			{ $set: { ...rest, generatedAt: new Date(generatedAt) } },
			{ upsert: true, session: sessionFrom() },
		).exec();
		return set;
	}
}
