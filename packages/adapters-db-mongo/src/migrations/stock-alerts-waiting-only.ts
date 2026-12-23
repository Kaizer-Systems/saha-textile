import { SentStockAlertModel, StockAlertModel } from '../models/index';

/**
 * Migration 0032 (owner, 23 Dec 2026): `stockAlerts` keeps only waiting back-in-stock requests ("once that check is met
 * and reminder is sent, the entry is removed from that list"). Each request whose email already went (`notifiedAt`
 * set, the old way of marking one) moves to `sentStockAlerts` with its product, variant, when it was asked and when it
 * was sent, for Business Insights' demand count, and leaves `stockAlerts`, so its customer can ask for the item again.
 * The empty `notifiedAt` the waiting requests still carry is removed. Who was emailed and when stays in the notification
 * outbox, under each email's key.
 *
 * Safe to run twice: a request already in the sent list keeps its row as it was (copied values kept as issued on
 * purpose, as the job writes them), and the removal and the clean-up then find nothing. A run stopped between the copy
 * and the removal finishes both when it runs again. Old code still reads what is left (a missing `notifiedAt` is
 * "waiting" to it), so it is an expand step.
 *
 * The removal and the clean-up go through the driver: `notifiedAt` is no longer on the model, and a filter on a field
 * the model does not know must reach the database as written.
 */
export async function keepOnlyWaitingStockAlerts(): Promise<string> {
	const sent = { notifiedAt: { $type: 'date' } };
	await StockAlertModel.aggregate([
		{ $match: sent },
		{ $project: { productId: 1, variantId: 1, askedAt: '$createdAt', sentAt: '$notifiedAt' } },
		{
			$merge: {
				into: SentStockAlertModel.collection.collectionName,
				on: '_id',
				whenMatched: 'keepExisting',
				whenNotMatched: 'insert',
			},
		},
	]).exec();
	const moved = (await StockAlertModel.collection.deleteMany(sent)).deletedCount;
	const tidied = (
		await StockAlertModel.collection.updateMany({ notifiedAt: { $exists: true } }, { $unset: { notifiedAt: '' } })
	).modifiedCount;
	const requests = (n: number) => `${n} back-in-stock request${n === 1 ? '' : 's'}`;
	return `${requests(moved)} already emailed moved to the sent list, ${requests(tidied)} still waiting tidied`;
}
