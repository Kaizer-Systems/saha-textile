import { KeptParcelRow, ParcelRowReason } from '@saha-textile/contracts';
import { trackingKey } from '@saha-textile/core-domain';
import { z } from 'zod';

import { BillParcelRowModel, BillParcelsModel } from '../models/bill-parcels.model';
import { MongoTransactionManager, sessionFrom } from '../transaction-manager';

/** A row as it stood inside its bill's link until the rows became records of their own. */
export const RowInLink = z.object({
	trackingNumber: z.string(),
	amountINR: z.number(),
	shipmentId: z.string().nullable().default(null),
	orderId: z.string().nullable().default(null),
	parcelNumber: z.string().nullable().default(null),
	sentOn: z.string().nullable().default(null),
	chargedINR: z.number().nullable().default(null),
	reason: ParcelRowReason.nullable().default(null),
	note: z.string().nullable().default(null),
	matchedBy: z.enum(['tracking', 'hand']).nullable().default(null),
});
/** A link as it was then. */
export const LinkWithRows = z.object({
	_id: z.string(),
	expenseBillId: z.string(),
	mode: z.enum(['itemised', 'one_sum']),
	rows: z.array(RowInLink).default([]),
	updatedAt: z.string(),
});

const paise = (rupees: number) => Math.round(rupees * 100);

/** The rows of one link as records: a list's in their order, each parcel picked by hand after them. */
export function rowsOfTheirOwn(link: z.infer<typeof LinkWithRows>): { listId: string | null; rows: KeptParcelRow[] } {
	const list = `${link._id}:list`;
	const times = new Map<string, number>();
	let listed = 0;
	const rows = link.rows.map(({ amountINR, chargedINR, ...row }, at): KeptParcelRow => {
		const byHand = row.matchedBy === 'hand' && row.shipmentId !== null;
		const key = trackingKey(row.trackingNumber) || null;
		const time = byHand || key === null ? 1 : (times.get(key) ?? 0) + 1;
		if (!byHand) {
			listed += 1;
			if (key !== null) times.set(key, time);
		}
		return KeptParcelRow.parse({
			...row,
			id: byHand ? `${link.expenseBillId}:${row.shipmentId}` : `${list}:${listed}`,
			expenseBillId: link.expenseBillId,
			listId: byHand ? null : list,
			place: byHand ? Date.parse(link.updatedAt) + at : listed,
			key,
			time,
			amountPaise: paise(amountINR),
			chargedPaise: chargedINR === null ? null : paise(chargedINR),
		});
	});
	return { listId: listed ? list : null, rows };
}

/**
 * Migration 0152. The rows of a courier's bill stood inside the bill's link, 5,000 at most. Each is a record of its own now,
 * so a bill takes a list of any length. This step writes the rows of every link as records and names the list that counts on
 * the link, both in one step for each bill. The rows inside the link stay as they are, for a rollback; nothing reads them.
 *
 * Safe to run twice, and at the same moment: a link that names its list, or that it has none, is left alone.
 */
export async function giveParcelRowsRecords(): Promise<string> {
	const links = BillParcelsModel.find({ listId: { $exists: false } }, { _id: 1 }).lean<{ _id: string }[]>();
	let [bills, moved] = [0, 0];
	for (const { _id } of await links.exec()) {
		const rowsMoved = await new MongoTransactionManager().withTransaction(async (context) => {
			const session = sessionFrom(context);
			const doc = await BillParcelsModel.findOne({ _id, listId: { $exists: false } })
				.session(session ?? null)
				.lean()
				.exec();
			if (!doc) return 0;
			const { listId, rows } = rowsOfTheirOwn(LinkWithRows.parse(doc));
			await BillParcelsModel.updateOne({ _id }, { $set: { listId } }, { session }).exec();
			await BillParcelRowModel.insertMany(
				rows.map(({ id, ...row }) => ({ _id: id, ...row })),
				{ session },
			);
			return rows.length;
		});
		if (rowsMoved) bills += 1;
		moved += rowsMoved;
	}
	if (!moved) return 'every row of a courier’s bill is a record of its own already';
	return `${moved} rows of ${bills} courier bills are records of their own now`;
}
