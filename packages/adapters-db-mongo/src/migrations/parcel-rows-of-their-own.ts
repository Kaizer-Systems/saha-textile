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
	version: z.number(),
	updatedAt: z.string(),
});

const paise = (rupees: number) => Math.round(rupees * 100);
/** What its list is called: it was brought in before lists were files of their own, so no import has this id. */
const listOf = ({ _id }: { _id: string }) => `${_id}:list`;

/** The rows of one link as records: a list's in their order, each parcel picked by hand after them. */
export function rowsOfTheirOwn(link: z.infer<typeof LinkWithRows>): { listId: string | null; rows: KeptParcelRow[] } {
	const list = listOf(link);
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
 * Links whose rows stand in them still: those no step has looked at, and those the release before saved once more after one
 * had. Such a save raises the version and doesn't know of `rowsAt`, the version the rows were moved at; a save of this
 * release takes `rowsAt` off.
 */
const IN_LINKS = {
	$or: [{ listId: { $exists: false } }, { rowsAt: { $exists: true }, $expr: { $ne: ['$rowsAt', '$version'] } }],
};

/**
 * Migrations 0152 and 0153. The rows of a courier's bill stood inside the bill's link, 5,000 at most. Each is a record of its
 * own now, so a bill takes a list of any length. The step writes the rows of every link as records and names the list that
 * counts on the link, both in one step for each bill. The rows inside the link stay as they are, for a rollback; nothing
 * reads them.
 *
 * It runs before the new release serves, and once more when the one before has stopped: what that saved in between stands
 * inside its link again, and takes the place of what was moved first. Safe to run twice, and at the same moment.
 */
export async function giveParcelRowsRecords(): Promise<string> {
	const links = BillParcelsModel.find(IN_LINKS, { _id: 1 }).lean<{ _id: string }[]>();
	let [bills, moved] = [0, 0];
	for (const { _id } of await links.exec()) {
		const rowsMoved = await new MongoTransactionManager().withTransaction(async (context) => {
			const session = sessionFrom(context);
			const doc = await BillParcelsModel.findOne({ _id, ...IN_LINKS })
				.session(session ?? null)
				.lean()
				.exec();
			if (!doc) return 0;
			const link = LinkWithRows.parse(doc);
			const { listId, rows } = rowsOfTheirOwn(link);
			await BillParcelsModel.updateOne({ _id }, { $set: { listId, rowsAt: link.version } }, { session }).exec();
			const before = { expenseBillId: link.expenseBillId, listId: { $in: [listOf(link), null] } };
			await BillParcelRowModel.deleteMany(before, { session }).exec();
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
