import { BillParcels, DeliveryListColumns, ExactSum, KeptParcelRow, ParcelRowReason } from '@saha-textile/contracts';
import type {
	BillParcelRowRepository,
	BillParcelsRepository,
	GivenReasons,
	ParcelCharge,
	ParcelSums,
	PlainParcelRow,
	StandingParcels,
	TransactionContext,
} from '@saha-textile/core-domain';

import { BillParcelRowModel, BillParcelsModel, DeliveryListColumnsModel } from '../models/bill-parcels.model';
import type { AggregateDoc } from '../models/purchasing.model';
import { sessionFrom } from '../transaction-manager';

const linkOf = (doc: AggregateDoc): BillParcels => {
	const { _id, ...rest } = doc;
	return BillParcels.parse({ ...rest, id: _id });
};

/** Delivery partners' bills linked to parcels (DB1–DB2), and each partner's remembered list headings. */
export class MongoBillParcelsRepository implements BillParcelsRepository {
	async forBill(expenseBillId: string, context?: TransactionContext): Promise<BillParcels | null> {
		const doc = await BillParcelsModel.findOne({ expenseBillId })
			.session(sessionFrom(context) ?? null)
			.lean<AggregateDoc>()
			.exec();
		return doc ? linkOf(doc) : null;
	}

	async save(link: BillParcels, expectedVersion: number | null, context: TransactionContext): Promise<BillParcels> {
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
		// A link the release before saved, whose rows aren't records yet (steps 0152 and 0153), is never saved over.
		const moved = { listId: { $exists: true }, rowsAt: { $in: [null, expectedVersion] } };
		const done = await BillParcelsModel.updateOne(
			{ _id: id, version: expectedVersion, ...moved },
			{ $set: rest, $unset: { rowsAt: '' } },
			{ session },
		).exec();
		if (done.matchedCount === 0) throw new Error('bill_parcels_changed');
		return parsed;
	}

	async columnsFor(supplierId: string): Promise<DeliveryListColumns | null> {
		const doc = await DeliveryListColumnsModel.findById(supplierId).lean<AggregateDoc>().exec();
		if (!doc) return null;
		const { _id, ...rest } = doc;
		return DeliveryListColumns.parse({ ...rest, supplierId: _id });
	}

	async saveColumns(columns: DeliveryListColumns, context: TransactionContext): Promise<void> {
		const { supplierId, ...rest } = DeliveryListColumns.parse(columns);
		await DeliveryListColumnsModel.updateOne(
			{ _id: supplierId },
			{ $set: rest },
			{ upsert: true, session: sessionFrom(context) },
		).exec();
	}
}

const rowOf = ({ _id, ...rest }: AggregateDoc): KeptParcelRow => KeptParcelRow.parse({ ...rest, id: _id });
const docOf = (row: KeptParcelRow): AggregateDoc => {
	const { id, ...rest } = KeptParcelRow.parse(row);
	return { _id: id, ...rest };
};
/** The rows that stand: of the list that counts, and picked by hand. */
const standing = ({ expenseBillId, listId }: StandingParcels) => ({
	expenseBillId,
	listId: { $in: listId === null ? [null] : [listId, null] },
});
/** A list's rows in their own order, then those picked by hand. */
const IN_ORDER = { place: 1, _id: 1 } as const;
/** Whole paise of any sum: as whole numbers first, since a large one is kept with a fraction part a sum would show. */
const PAISE_ADDED = { $sum: { $toDecimal: { $toLong: { $ifNull: ['$amountPaise', 0] } } } };
const PLAIN = { shipmentId: { $ne: null }, reason: null } as const;

/** The rows of the bills' links, each a record of its own, in MongoDB (`billParcelRows`). */
export class MongoBillParcelRowRepository implements BillParcelRowRepository {
	async add(rows: readonly KeptParcelRow[], context: TransactionContext): Promise<void> {
		await BillParcelRowModel.insertMany(rows.map(docOf), { session: sessionFrom(context) });
	}

	async between(listId: string, from: number, to: number): Promise<KeptParcelRow[]> {
		const docs = await BillParcelRowModel.find({ listId, place: { $gte: from, $lte: to } })
			.sort({ place: 1 })
			.lean<AggregateDoc[]>()
			.exec();
		return docs.map(rowOf);
	}

	async totalsBetween(listId: string, from: number, to: number): Promise<{ rows: number; paise: ExactSum }> {
		const [all] = await BillParcelRowModel.aggregate<{ rows: number; paise: unknown }>([
			{ $match: { listId, place: { $gte: from, $lte: to } } },
			{ $group: { _id: null, rows: { $sum: 1 }, paise: PAISE_ADDED } },
		]).exec();
		return { rows: all?.rows ?? 0, paise: ExactSum.parse(String(all?.paise ?? '0')) };
	}

	async ends(listId: string): Promise<{ first: number | null; last: number | null }> {
		const end = (way: 1 | -1) =>
			BillParcelRowModel.findOne({ listId }, { place: 1 }).sort({ place: way }).lean<{ place: number }>().exec();
		const [first, last] = [await end(1), await end(-1)];
		return { first: first?.place ?? null, last: last?.place ?? null };
	}

	async takeAway(listId: string, atMost: number, context: TransactionContext): Promise<number> {
		const session = sessionFrom(context);
		const some = await BillParcelRowModel.find({ listId }, { _id: 1 }, { session })
			.limit(atMost)
			.lean<{ _id: string }[]>()
			.exec();
		if (some.length) await BillParcelRowModel.deleteMany({ _id: { $in: some.map(({ _id }) => _id) } }, { session });
		return some.length;
	}

	async page(of: StandingParcels, { page, pageSize }: { page: number; pageSize: number }): Promise<KeptParcelRow[]> {
		const docs = await BillParcelRowModel.find(standing(of))
			.sort(IN_ORDER)
			.skip((page - 1) * pageSize)
			.limit(pageSize)
			.lean<AggregateDoc[]>()
			.exec();
		return docs.map(rowOf);
	}

	async sums(of: StandingParcels): Promise<ParcelSums> {
		const groups = await BillParcelRowModel.aggregate<{
			_id: { reason: unknown; matched: boolean };
			rows: number;
			paise: unknown;
		}>([
			{ $match: standing(of) },
			{
				$group: {
					_id: { reason: '$reason', matched: { $ne: ['$shipmentId', null] } },
					rows: { $sum: 1 },
					paise: PAISE_ADDED,
				},
			},
		]).exec();
		const all = { rows: 0, plain: 0, paise: 0n };
		const reasons = new Map<ParcelRowReason, { rows: number; paise: bigint }>();
		for (const { _id: by, rows, paise } of groups) {
			const sum = BigInt(String(paise));
			all.rows += rows;
			all.paise += sum;
			const reason = ParcelRowReason.nullable().parse(by.reason);
			if (reason) {
				const before = reasons.get(reason) ?? { rows: 0, paise: 0n };
				reasons.set(reason, { rows: before.rows + rows, paise: before.paise + sum });
			} else if (by.matched) all.plain += rows;
		}
		return {
			...all,
			paise: String(all.paise),
			reasons: ParcelRowReason.options.flatMap((reason) => {
				const given = reasons.get(reason);
				return given ? [{ reason, rows: given.rows, paise: String(given.paise) }] : [];
			}),
		};
	}

	async plainAfter(
		of: StandingParcels,
		after: Pick<KeptParcelRow, 'id' | 'place'> | undefined,
		limit: number,
	): Promise<PlainParcelRow[]> {
		// The place bounds the search in the index; two picked at the same moment are told apart by their ids.
		const next = after && {
			place: { $gte: after.place },
			$or: [{ place: { $gt: after.place } }, { _id: { $gt: after.id } }],
		};
		const docs = await BillParcelRowModel.find({ ...standing(of), ...PLAIN, ...next }, { place: 1, shipmentId: 1 })
			.sort(IN_ORDER)
			.limit(limit)
			.lean<{ _id: string; place: number; shipmentId: string }[]>()
			.exec();
		return docs.map(({ _id: id, place, shipmentId }) => ({ id, place, shipmentId }));
	}

	async charges(shipmentIds: readonly string[], context?: TransactionContext): Promise<ParcelCharge[]> {
		const session = sessionFrom(context) ?? null;
		const groups = await BillParcelRowModel.aggregate<{
			_id: { shipmentId: string; expenseBillId: string; listId: string | null };
			plain: number;
			paise: number;
		}>([
			{ $match: { shipmentId: { $in: [...shipmentIds] } } },
			{
				$group: {
					_id: { shipmentId: '$shipmentId', expenseBillId: '$expenseBillId', listId: '$listId' },
					plain: { $sum: { $cond: [{ $eq: ['$reason', null] }, 1, 0] } },
					paise: { $sum: '$amountPaise' },
				},
			},
			{ $sort: { _id: 1 } },
		])
			.session(session)
			.exec();
		if (!groups.length) return [];
		const bills = [...new Set(groups.map(({ _id }) => _id.expenseBillId))];
		const links = await BillParcelsModel.find({ expenseBillId: { $in: bills }, mode: 'itemised' })
			.session(session)
			.lean<AggregateDoc[]>()
			.exec();
		const linkTo = new Map(links.map(linkOf).map((link) => [link.expenseBillId, link]));
		const charges = new Map<string, ParcelCharge>();
		for (const { _id: by, plain, paise } of groups) {
			const link = linkTo.get(by.expenseBillId);
			// A list that was brought in again, given up or isn't checked yet doesn't stand.
			if (!link || (by.listId !== null && by.listId !== link.listId)) continue;
			const key = `${by.shipmentId} ${by.expenseBillId}`;
			const before = charges.get(key) ?? { plain: 0, paise: 0 };
			charges.set(key, {
				shipmentId: by.shipmentId,
				expenseBillId: by.expenseBillId,
				supplierId: link.supplierId,
				plain: before.plain + plain,
				paise: before.paise + paise,
			});
		}
		return [...charges.values()];
	}

	async given(of: StandingParcels, keys: readonly string[]): Promise<GivenReasons[]> {
		const which = { ...standing(of), key: { $in: [...keys] }, reason: { $ne: null } };
		const last = await BillParcelRowModel.aggregate<{ _id: string; row: AggregateDoc }>([
			{ $match: which },
			{ $sort: IN_ORDER },
			{ $group: { _id: '$key', row: { $last: '$$ROOT' } } },
		]).exec();
		if (!last.length) return [];
		const again = (
			await BillParcelRowModel.find({ ...which, shipmentId: { $ne: null } })
				.sort(IN_ORDER)
				.lean<AggregateDoc[]>()
				.exec()
		).map(rowOf);
		return last.map(({ _id: key, row }) => {
			const { reason, note } = rowOf(row);
			return { key, last: { reason, note }, again: again.filter((one) => one.key === key) };
		});
	}

	async find(of: StandingParcels, id: string, context: TransactionContext): Promise<KeptParcelRow | null> {
		const session = sessionFrom(context);
		const doc = await BillParcelRowModel.findOne({ _id: id, ...standing(of) }, null, { session })
			.lean<AggregateDoc>()
			.exec();
		return doc ? rowOf(doc) : null;
	}

	async firstOf(
		of: StandingParcels,
		shipmentIds: readonly string[],
		context: TransactionContext,
	): Promise<KeptParcelRow[]> {
		const first = await BillParcelRowModel.aggregate<{ row: AggregateDoc }>(
			[
				{ $match: { ...standing(of), shipmentId: { $in: [...shipmentIds] } } },
				{ $sort: IN_ORDER },
				{ $group: { _id: '$shipmentId', row: { $first: '$$ROOT' } } },
			],
			{ session: sessionFrom(context) },
		).exec();
		return first.map(({ row }) => rowOf(row));
	}

	async replace(rows: readonly KeptParcelRow[], context: TransactionContext): Promise<void> {
		const changes = rows.map(docOf).map(({ _id, ...rest }) => ({
			updateOne: { filter: { _id }, update: { $set: rest } },
		}));
		if (changes.length) await BillParcelRowModel.bulkWrite(changes, { session: sessionFrom(context) });
	}

	async giveReason(
		of: StandingParcels,
		which: { id: string } | { key: string },
		{ reason, note }: Pick<KeptParcelRow, 'reason' | 'note'>,
		context: TransactionContext,
	): Promise<number> {
		const rows = 'id' in which ? { _id: which.id } : { key: which.key, shipmentId: null };
		const { matchedCount } = await BillParcelRowModel.updateMany(
			{ ...standing(of), ...rows },
			{ $set: { reason, note } },
			{ session: sessionFrom(context) },
		).exec();
		return matchedCount;
	}

	async dropPicked(expenseBillId: string, onList: string | null, context: TransactionContext): Promise<void> {
		const session = sessionFrom(context);
		const picked = { expenseBillId, listId: null };
		if (onList === null) {
			await BillParcelRowModel.deleteMany(picked, { session }).exec();
			return;
		}
		// `distinct` counts a row without a parcel as one more value, and two rows without one aren't the same parcel.
		const withParcel = { ...picked, shipmentId: { $ne: null } };
		const parcels = await BillParcelRowModel.distinct('shipmentId', withParcel, { session }).exec();
		const onBoth = { expenseBillId, listId: onList, shipmentId: { $in: parcels } };
		const listed = await BillParcelRowModel.distinct('shipmentId', onBoth, { session }).exec();
		await BillParcelRowModel.deleteMany({ ...picked, shipmentId: { $in: listed } }, { session }).exec();
	}
}
