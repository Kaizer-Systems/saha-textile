import type { SourceUnits, StockEventsPort } from '@saha-textile/core-domain';
import type { QueryFilter } from 'mongoose';

import { InventoryLedgerModel } from '../models/inventory.model';

/** When a move happened: the start of its document's India day, else the moment it was recorded. */
const EVENT_AT = {
	$ifNull: [
		{
			$dateFromString: {
				dateString: { $concat: ['$docDate', 'T00:00:00+05:30'] },
				onNull: null,
				onError: null,
			},
		},
		'$createdAt',
	],
};

/**
 * Stock movements by the day they happened (A-27), from `inventoryLedger`: a row's `docDate` (the start of that India
 * day) when it has one, else the moment it was recorded.
 */
export class MongoStockEventsRepository implements StockEventsPort {
	async movedBetween(input: {
		variantIds: readonly string[];
		after: string;
		until: string | ReadonlyMap<string, string> | null;
		locationId: string | null;
		excludeReferenceId: string | null;
		sources?: { only?: readonly string[]; except?: readonly string[] };
	}): Promise<Map<string, number>> {
		const match: QueryFilter<Record<string, unknown>> = { variantId: { $in: [...input.variantIds] } };
		if (input.locationId) match['locationId'] = input.locationId;
		if (input.excludeReferenceId) match['referenceId'] = { $ne: input.excludeReferenceId };
		if (input.sources?.only) match['source'] = { $in: [...input.sources.only] };
		else if (input.sources?.except) match['source'] = { $nin: [...input.sources.except] };
		const rows = await InventoryLedgerModel.aggregate<{ variantId: string; quantityDelta: number; at: Date }>([
			{ $match: match },
			{
				$project: {
					variantId: 1,
					quantityDelta: 1,
					at: EVENT_AT,
				},
			},
			{ $match: { at: { $gt: new Date(input.after) } } },
		]).exec();
		const until = input.until;
		const end = (variantId: string): number | null => {
			const instant = typeof until === 'string' ? until : (until?.get(variantId) ?? null);
			return instant === null ? null : new Date(instant).getTime();
		};
		const units = new Map<string, number>();
		for (const row of rows) {
			const last = end(row.variantId);
			if (last !== null && new Date(row.at).getTime() > last) continue;
			units.set(row.variantId, (units.get(row.variantId) ?? 0) + row.quantityDelta);
		}
		return units;
	}

	async movedBySource(input: { after: string; until: string }): Promise<SourceUnits[]> {
		return InventoryLedgerModel.aggregate<SourceUnits>([
			{ $project: { variantId: 1, source: 1, quantityDelta: 1, at: EVENT_AT } },
			{ $match: { at: { $gt: new Date(input.after), $lte: new Date(input.until) } } },
			{
				$group: {
					_id: { variantId: '$variantId', source: '$source' },
					inUnits: { $sum: { $cond: [{ $gt: ['$quantityDelta', 0] }, '$quantityDelta', 0] } },
					outUnits: {
						$sum: { $cond: [{ $lt: ['$quantityDelta', 0] }, { $multiply: ['$quantityDelta', -1] }, 0] },
					},
				},
			},
			{ $project: { _id: 0, variantId: '$_id.variantId', source: '$_id.source', inUnits: 1, outUnits: 1 } },
			{ $sort: { variantId: 1, source: 1 } },
		]).exec();
	}
}
