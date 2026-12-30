import { randomUUID } from 'node:crypto';

import {
	searchRetryDelayMs,
	type SearchCheckResult,
	type SearchCopiesTaken,
	type SearchCopyLag,
	type SearchOutboxEntry,
	type SearchOutboxKey,
	type SearchOutboxRepository,
	type SearchOutboxStats,
	type StockMovedEntry,
	type StockMovedQueue,
	type TransactionContext,
} from '@saha-textile/core-domain';

import { SearchCheckModel, SearchOutboxModel, type SearchOutboxDoc } from '../models/search-outbox.model';
import { sessionFrom } from '../transaction-manager';

const toEntry = (row: SearchOutboxDoc): SearchOutboxEntry => ({
	productId: row._id,
	changedAt: row.changedAt,
	attempts: row.attempts ?? 0,
	nextAttemptAt: row.nextAttemptAt,
	lastError: row.lastError ?? null,
	doneAt: row.doneAt ?? null,
	copiesDone: row.copiesDone ?? [],
});

/** Waiting rows one copy has not taken (a row from before copies were counted has been taken by none). */
const waitingFor = (copy: string) => ({ doneAt: null, copiesDone: { $ne: copy } });

/** The search change queue in Mongo. A request inside a save's transaction joins it. */
export class MongoSearchOutboxRepository implements SearchOutboxRepository, StockMovedQueue {
	async request(productIds: readonly string[], at: Date): Promise<void> {
		await this.write(productIds, at, {});
	}

	/** The same request, with a mark no other move shares, so ending one move never ends another. */
	async requestStockMoved(
		productIds: readonly string[],
		at: Date,
		context?: TransactionContext,
		leftCategoryIds: readonly string[] = [],
	): Promise<void> {
		await this.write(productIds, at, { stockMovedMark: randomUUID() }, context, leftCategoryIds);
	}

	async stockMoved(limit: number, afterProductId?: string): Promise<StockMovedEntry[]> {
		const rows = await SearchOutboxModel.find({
			stockMovedMark: { $type: 'string' },
			...(afterProductId === undefined ? {} : { _id: { $gt: afterProductId } }),
		})
			.sort({ _id: 1 })
			.limit(limit)
			.lean<Array<{ _id: string; stockMovedMark: string; leftCategoryIds?: string[] }>>()
			.exec();
		return rows.map((row) => ({
			productId: row._id,
			mark: row.stockMovedMark,
			leftCategoryIds: row.leftCategoryIds ?? [],
		}));
	}

	async endStockMoved({ productId, mark }: Pick<StockMovedEntry, 'productId' | 'mark'>): Promise<void> {
		await SearchOutboxModel.updateOne(
			{ _id: productId, stockMovedMark: mark },
			{ $set: { stockMovedMark: null }, $unset: { leftCategoryIds: 1 } },
		).exec();
	}

	/** One row per product: a newer request replaces an older one. */
	private async write(
		productIds: readonly string[],
		at: Date,
		more: { stockMovedMark?: string },
		context?: TransactionContext,
		leftCategoryIds: readonly string[] = [],
	): Promise<void> {
		if (!productIds.length) return;
		await SearchOutboxModel.bulkWrite(
			productIds.map((id) => ({
				updateOne: {
					filter: { _id: id },
					update: {
						$set: {
							changedAt: at,
							attempts: 0,
							nextAttemptAt: at,
							lastError: null,
							doneAt: null,
							copiesDone: [],
							...more,
						},
						// Added to those of an earlier request that still waits.
						...(leftCategoryIds.length
							? { $addToSet: { leftCategoryIds: { $each: [...leftCategoryIds] } } }
							: {}),
					},
					upsert: true,
				},
			})),
			{ session: sessionFrom(context) },
		);
	}

	async due(now: Date, limit: number, copy?: string): Promise<SearchOutboxEntry[]> {
		const rows = await SearchOutboxModel.find({
			...(copy ? waitingFor(copy) : { doneAt: null }),
			nextAttemptAt: { $lte: now },
		})
			.sort({ changedAt: 1 })
			.limit(limit)
			.lean<SearchOutboxDoc[]>()
			.exec();
		return rows.map(toEntry);
	}

	async changedSince(since: Date, limit: number, afterProductId?: string): Promise<SearchOutboxEntry[]> {
		const rows = await SearchOutboxModel.find({
			changedAt: { $gte: since },
			...(afterProductId ? { _id: { $gt: afterProductId } } : {}),
		})
			.sort({ _id: 1 })
			.limit(limit)
			.lean<SearchOutboxDoc[]>()
			.exec();
		return rows.map(toEntry);
	}

	async markDone(entries: readonly SearchOutboxKey[], at: Date, copies?: SearchCopiesTaken): Promise<void> {
		if (!entries.length) return;
		if (!copies) {
			await SearchOutboxModel.bulkWrite(
				entries.map((entry) => ({
					updateOne: {
						filter: { _id: entry.productId, changedAt: entry.changedAt },
						update: { $set: { doneAt: at, lastError: null } },
					},
				})),
			);
			return;
		}
		if (copies.took.length) {
			await SearchOutboxModel.bulkWrite(
				entries.map((entry) => ({
					updateOne: {
						filter: { _id: entry.productId, changedAt: entry.changedAt },
						update: { $addToSet: { copiesDone: { $each: [...copies.took] } } },
					},
				})),
			);
		}
		await SearchOutboxModel.updateMany(
			{
				$or: entries.map((entry) => ({ _id: entry.productId, changedAt: entry.changedAt })),
				doneAt: null,
				copiesDone: { $all: [...copies.all] },
			},
			{ $set: { doneAt: at, lastError: null } },
		).exec();
	}

	async copyLag(copies: readonly string[]): Promise<Record<string, SearchCopyLag>> {
		const lag: Record<string, SearchCopyLag> = {};
		for (const copy of copies) {
			const [waiting, oldest] = await Promise.all([
				SearchOutboxModel.countDocuments(waitingFor(copy)).exec(),
				SearchOutboxModel.findOne(waitingFor(copy)).sort({ changedAt: 1 }).lean<SearchOutboxDoc>().exec(),
			]);
			lag[copy] = { waiting, oldestWaitingAt: oldest?.changedAt ?? null };
		}
		return lag;
	}

	async markCopyRebuilt(copy: string, before: Date, all: readonly string[], at: Date): Promise<void> {
		await SearchOutboxModel.updateMany(
			{ doneAt: null, changedAt: { $lt: before } },
			{ $addToSet: { copiesDone: copy } },
		).exec();
		await this.settleCopies(all, at);
	}

	async settleCopies(all: readonly string[], at: Date): Promise<number> {
		const result = await SearchOutboxModel.updateMany(
			{ doneAt: null, copiesDone: { $all: [...all] } },
			{ $set: { doneAt: at, lastError: null } },
		).exec();
		return result.modifiedCount;
	}

	async markFailed(entries: readonly SearchOutboxKey[], error: string, now: Date): Promise<void> {
		for (const entry of entries) {
			const row = await SearchOutboxModel.findOneAndUpdate(
				{ _id: entry.productId, changedAt: entry.changedAt, doneAt: null },
				{ $inc: { attempts: 1 }, $set: { lastError: error.slice(0, 500) } },
				{ new: true },
			)
				.lean<SearchOutboxDoc>()
				.exec();
			if (!row) continue;
			await SearchOutboxModel.updateOne(
				{ _id: row._id, changedAt: row.changedAt },
				{ $set: { nextAttemptAt: new Date(now.getTime() + searchRetryDelayMs(row.attempts)) } },
			).exec();
		}
	}

	async stats(): Promise<SearchOutboxStats> {
		const [waiting, failing, oldest] = await Promise.all([
			SearchOutboxModel.countDocuments({ doneAt: null }).exec(),
			SearchOutboxModel.countDocuments({ doneAt: null, attempts: { $gt: 0 } }).exec(),
			SearchOutboxModel.findOne({ doneAt: null }).sort({ changedAt: 1 }).lean<SearchOutboxDoc>().exec(),
		]);
		return { waiting, failing, oldestWaitingAt: oldest?.changedAt ?? null };
	}

	async recordCheck(result: SearchCheckResult): Promise<void> {
		await SearchCheckModel.create({ _id: `check_${randomUUID()}`, ...result });
	}

	async lastCheck(): Promise<SearchCheckResult | null> {
		const row = await SearchCheckModel.findOne().sort({ checkedAt: -1 }).lean<SearchCheckResult>().exec();
		if (!row) return null;
		const { checkedAt, live, indexed, missing, extra, recent, requested } = row;
		return { checkedAt, live, indexed, missing, extra, recent, requested };
	}
}
