import { DateLateKind, type KeyedLateStatus } from '@saha-textile/contracts';
import {
	LEFT_BEFORE_INVOICE,
	type KeyedLateEntry,
	type KeyedLateFilter,
	type KeyedLateRepository,
	type KeyedLateScope,
	type TransactionContext,
} from '@saha-textile/core-domain';
import type { PipelineStage, QueryFilter } from 'mongoose';

import { COLLECTION_NAMES } from '../collection-names';
import { AdminUserModel, AuditLogModel, type AuditLogDoc, KeyedLateMarkModel } from '../models/index';
import { sessionFrom } from '../transaction-manager';

const escapeRegex = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The lines keyed later than the levels allow for, of the locations the person sees. */
const listed = ({ levels, places }: KeyedLateScope): QueryFilter<Record<string, unknown>>[] => [
	// Named as the partial index names it, so only the lines that are on the list are read.
	{ 'metadata.late': { $exists: true }, 'metadata.lateKind': { $in: DateLateKind.options } },
	{
		$or: [
			{ action: LEFT_BEFORE_INVOICE },
			...DateLateKind.options.map((kind) => ({
				'metadata.lateKind': kind,
				'metadata.keyedLate': { $gt: levels[kind] },
			})),
		],
	},
	...(places.every ? [] : [{ 'metadata.late.locationId': { $in: places.ids.length ? [...places.ids, null] : [] } }]),
];

/** A voucher's true day: its document's own where the books took it on a later one. */
const dayOf = (voucher: string) => ({ $ifNull: [`${voucher}.ownDate`, `${voucher}.date`] });

/**
 * What became of each entry since: the version of its voucher that stands (an edit makes the next version of the same
 * number), whether that was reversed or put on another day, and who has seen the line.
 */
const withStatus: PipelineStage[] = [
	{
		$lookup: {
			from: COLLECTION_NAMES.JournalVoucher,
			localField: 'metadata.late.voucherId',
			foreignField: '_id',
			as: 'voucher',
		},
	},
	{
		$graphLookup: {
			from: COLLECTION_NAMES.JournalVoucher,
			startWith: '$voucher.supersededById',
			connectFromField: 'supersededById',
			connectToField: '_id',
			as: 'later',
		},
	},
	{ $lookup: { from: COLLECTION_NAMES.KeyedLateMark, localField: '_id', foreignField: '_id', as: 'mark' } },
	{
		$addFields: {
			keyed: { $first: '$voucher' },
			seen: { $first: '$mark' },
			standing: {
				$first: {
					$filter: {
						input: { $concatArrays: ['$voucher', '$later'] },
						as: 'version',
						cond: { $eq: [{ $ifNull: ['$$version.supersededById', null] }, null] },
					},
				},
			},
		},
	},
	{
		$addFields: {
			status: {
				$switch: {
					branches: [
						{ case: { $gt: ['$standing.reversedById', null] }, then: 'undone' },
						{ case: { $ne: [dayOf('$standing'), dayOf('$keyed')] }, then: 'undone' },
						{ case: { $gt: ['$seen._id', null] }, then: 'seen' },
					],
					default: 'to_look_at',
				},
			},
		},
	},
];

interface LateDoc extends AuditLogDoc {
	metadata: {
		date: string;
		keyedLate: number;
		lateKind: DateLateKind;
		late: Pick<
			KeyedLateEntry,
			'what' | 'documentId' | 'number' | 'party' | 'amountPaise' | 'locationId' | 'voucherId' | 'reason'
		>;
		later?: { number: string; date: string }[];
		taxINR?: number;
	};
	standing?: { _id: string; date: string };
	seen?: { by: string | null; at: string };
	status: KeyedLateStatus;
}

const entryOf = ({ _id, metadata, standing, seen, ...line }: LateDoc): KeyedLateEntry => ({
	...metadata.late,
	id: _id,
	kind: metadata.lateKind,
	keyedAt: line.createdAt.toISOString(),
	happenedOn: metadata.date,
	daysLate: metadata.keyedLate,
	byUserId: line.actorUserId,
	// The version that stands is the one to look at.
	voucherId: standing?._id ?? null,
	bookedOn: standing?.date ?? null,
	laterInvoices: metadata.later ?? [],
	laterTaxINR: metadata.taxINR ?? 0,
	status: line.status,
	seenBy: seen?.by ?? null,
	seenAt: seen?.at ?? null,
});

/**
 * Accounts › Keyed late: read from the audit log's own lines (each says what was keyed, for which day and how late), with
 * the marks of who has seen them in `keyedLateMarks`, one a line. Nothing on the entries themselves is kept or changed.
 */
export class MongoKeyedLateRepository implements KeyedLateRepository {
	async page(filter: KeyedLateFilter) {
		const words = filter.search ? new RegExp(escapeRegex(filter.search), 'i') : null;
		const keyers = words
			? await AdminUserModel.distinct('_id', {
					$or: [{ displayName: words }, { email: words }, { username: words }],
				}).exec()
			: [];
		const chosen: Record<string, unknown> =
			filter.chip === 'all'
				? {}
				: filter.chip === 'seen' || filter.chip === 'to_look_at'
					? { status: filter.chip }
					: { status: 'to_look_at', 'metadata.lateKind': filter.chip };
		const [answer] = await AuditLogModel.aggregate<{
			items: LateDoc[];
			total: { n: number }[];
			groups: { _id: { kind: DateLateKind; status: KeyedLateStatus }; count: number }[];
		}>([
			{
				$match: {
					createdAt: { $gte: new Date(filter.from), $lt: new Date(filter.before) },
					$and: [
						...listed(filter),
						...(words
							? [
									{
										$or: [
											{ 'metadata.late.number': words },
											{ 'metadata.late.party': words },
											{ actorUserId: { $in: keyers } },
										],
									},
								]
							: []),
					],
				},
			},
			...withStatus,
			{
				$facet: {
					items: [
						{ $match: chosen },
						{ $sort: { createdAt: -1, _id: -1 } },
						{ $skip: (filter.page - 1) * filter.pageSize },
						{ $limit: filter.pageSize },
						{ $unset: ['voucher', 'later', 'keyed', 'mark'] },
					],
					total: [{ $match: chosen }, { $count: 'n' }],
					groups: [
						{ $group: { _id: { kind: '$metadata.lateKind', status: '$status' }, count: { $sum: 1 } } },
					],
				},
			},
		]).exec();
		// A $facet stage always answers exactly one document.
		const { items, total, groups } = answer as NonNullable<typeof answer>;
		return {
			items: items.map(entryOf),
			total: total[0]?.n ?? 0,
			groups: groups.map(({ _id, count }) => ({ ..._id, count })),
		};
	}

	async waiting(scope: KeyedLateScope & { ids?: readonly string[] }): Promise<{ id: string; number: string }[]> {
		const rows = await AuditLogModel.aggregate<{ _id: string; number: string }>([
			...this.toLookAt(scope),
			{ $project: { number: '$metadata.late.number' } },
		]).exec();
		return rows.map(({ _id, number }) => ({ id: _id, number }));
	}

	async countWaiting(scope: KeyedLateScope): Promise<number> {
		const [row] = await AuditLogModel.aggregate<{ n: number }>([...this.toLookAt(scope), { $count: 'n' }]).exec();
		return row?.n ?? 0;
	}

	async markSeen(
		ids: readonly string[],
		seen: { by: string | null; at: string },
		context: TransactionContext,
	): Promise<string[]> {
		const session = sessionFrom(context);
		const before = await KeyedLateMarkModel.find({ _id: { $in: [...ids] } }, { _id: 1 }, { session })
			.lean()
			.exec();
		const marked = new Set(before.map(({ _id }) => _id));
		const now = ids.filter((id) => !marked.has(id));
		if (now.length)
			await KeyedLateMarkModel.insertMany(
				now.map((id) => ({ _id: id, ...seen })),
				{ session },
			);
		return now;
	}

	private toLookAt({ ids, ...scope }: KeyedLateScope & { ids?: readonly string[] }): PipelineStage[] {
		return [
			{ $match: { ...(ids ? { _id: { $in: [...ids] } } : {}), $and: listed(scope) } },
			...withStatus,
			{ $match: { status: 'to_look_at' } },
		];
	}
}
