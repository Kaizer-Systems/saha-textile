import { BillParcels, DeliveryListColumns } from '@saha-textile/contracts';
import type { BillParcelsRepository, TransactionContext } from '@saha-textile/core-domain';

import { BillParcelsModel, DeliveryListColumnsModel } from '../models/bill-parcels.model';
import type { AggregateDoc } from '../models/purchasing.model';
import { sessionFrom } from '../transaction-manager';

const linkOf = (doc: AggregateDoc): BillParcels => {
	const { _id, ...rest } = doc;
	return BillParcels.parse({ ...rest, id: _id });
};

/** Delivery partners' bills linked to parcels (DB1–DB2), and each partner's remembered list headings. */
export class MongoBillParcelsRepository implements BillParcelsRepository {
	async forBill(expenseBillId: string): Promise<BillParcels | null> {
		const doc = await BillParcelsModel.findOne({ expenseBillId }).lean<AggregateDoc>().exec();
		return doc ? linkOf(doc) : null;
	}

	async save(link: BillParcels, expectedVersion: number | null, context?: TransactionContext): Promise<BillParcels> {
		const session = sessionFrom(context);
		const parsed = BillParcels.parse(link);
		const { id, ...rest } = parsed;
		if (expectedVersion === null) {
			// The bill's first link: written only when the bill has none yet (one per bill, unique by expenseBillId).
			const made = await BillParcelsModel.updateOne(
				{ expenseBillId: rest.expenseBillId },
				{ $setOnInsert: { _id: id, ...rest } },
				{ upsert: true, session },
			).exec();
			if (!made.upsertedCount) throw new Error('bill_parcels_changed');
			return parsed;
		}
		const done = await BillParcelsModel.updateOne(
			{ _id: id, version: expectedVersion },
			{ $set: rest },
			{ session },
		).exec();
		if (done.matchedCount === 0) throw new Error('bill_parcels_changed');
		return parsed;
	}

	async listForMonths(months: readonly string[]): Promise<BillParcels[]> {
		if (!months.length) return [];
		const docs = await BillParcelsModel.find({ month: { $in: [...months] } })
			.lean<AggregateDoc[]>()
			.exec();
		return docs.map(linkOf);
	}

	async listCovering(shipmentIds: readonly string[]): Promise<BillParcels[]> {
		if (!shipmentIds.length) return [];
		const docs = await BillParcelsModel.find({ 'rows.shipmentId': { $in: [...shipmentIds] } })
			.lean<AggregateDoc[]>()
			.exec();
		return docs.map(linkOf);
	}

	async columnsFor(supplierId: string): Promise<DeliveryListColumns | null> {
		const doc = await DeliveryListColumnsModel.findById(supplierId).lean<AggregateDoc>().exec();
		if (!doc) return null;
		const { _id, ...rest } = doc;
		return DeliveryListColumns.parse({ ...rest, supplierId: _id });
	}

	async saveColumns(columns: DeliveryListColumns): Promise<void> {
		const { supplierId, ...rest } = DeliveryListColumns.parse(columns);
		await DeliveryListColumnsModel.updateOne({ _id: supplierId }, { $set: rest }, { upsert: true }).exec();
	}
}
