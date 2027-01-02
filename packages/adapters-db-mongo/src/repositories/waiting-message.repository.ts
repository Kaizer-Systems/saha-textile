import type {
	JobRow,
	StuckWork,
	TransactionContext,
	WaitingMessage,
	WaitingMessageKind,
	WaitingMessageRepository,
} from '@saha-textile/core-domain';

import { WaitingMessageModel, type WaitingMessageDoc } from '../models/index';
import { sessionFrom } from '../transaction-manager';

/** `ms` from now, on the database's clock: copies with clocks apart still agree on who holds a message. */
const inMs = (ms: number) => ({ $add: ['$$NOW', ms] });
/** For a row without an end: the last day there is. */
const NO_END = new Date(8_640_000_000_000_000);
const MAY_STILL_GO = { $gt: [{ $ifNull: ['$sendBy', NO_END] }, '$$NOW'] };

/** The row, while it stands for this request. */
const rowOf = (id: string, request?: string) => ({ _id: id, ...(request ? { request } : {}) });

const messageOf = ({ _id: id, kind, recordId, about, files, request }: WaitingMessageDoc): WaitingMessage => ({
	id,
	kind,
	recordId,
	about,
	...(files ? { files } : {}),
	...(request ? { request } : {}),
});

export class MongoWaitingMessageRepository implements WaitingMessageRepository {
	/** Over a row of the same place, should there be one: the change it follows was made again. */
	async add(
		message: WaitingMessage,
		times: { sendWithinMs: number | null; holdMs: number },
		context: TransactionContext,
	): Promise<void> {
		await WaitingMessageModel.updateOne(
			{ _id: message.id },
			[
				{
					$set: {
						kind: { $literal: message.kind },
						recordId: { $literal: message.recordId },
						about: { $literal: message.about },
						...(message.files ? { files: { $literal: message.files } } : {}),
						...(message.request ? { request: { $literal: message.request } } : {}),
						sendBy: times.sendWithinMs === null ? '$$REMOVE' : inMs(times.sendWithinMs),
						heldUntil: inMs(times.holdMs),
						stops: 0,
						// A new request: whatever became of the one before it, nobody has this one yet.
						seen: '$$REMOVE',
						stuck: '$$REMOVE',
					},
				},
			],
			{ upsert: true, session: sessionFrom(context), updatePipeline: true },
		).exec();
	}

	async claimNext(
		kinds: readonly WaitingMessageKind[],
		holdMs: number,
		{ seen }: { seen: boolean } = { seen: false },
	): Promise<WaitingMessage | null> {
		const doc = await WaitingMessageModel.findOneAndUpdate(
			{
				// Null: the field isn't there, as on every row nobody has handed over.
				seen: seen || null,
				kind: { $in: [...kinds] },
				$expr: { $and: [{ $lte: ['$heldUntil', '$$NOW'] }, MAY_STILL_GO] },
			},
			[{ $set: { heldUntil: inMs(holdMs) } }],
			{ sort: { heldUntil: 1 }, returnDocument: 'after', updatePipeline: true },
		)
			.lean<WaitingMessageDoc>()
			.exec();
		return doc && messageOf(doc);
	}

	async putOff(
		id: string,
		ms: number,
		{ sendWithinMs, request }: { sendWithinMs?: number; request?: string } = {},
	): Promise<void> {
		// Never earlier than it was: a row of an older release may have longer.
		const later = sendWithinMs === undefined ? {} : { sendBy: { $max: ['$sendBy', inMs(sendWithinMs)] } };
		await this.set(rowOf(id, request), ms, later);
	}

	async couldNot(id: string, request?: string): Promise<number> {
		const doc = await WaitingMessageModel.findOneAndUpdate(
			rowOf(id, request),
			{ $inc: { stops: 1 } },
			{ returnDocument: 'after' },
		)
			.lean<WaitingMessageDoc>()
			.exec();
		return doc?.stops ?? 0;
	}

	async lookAgain({ id, request }: JobRow, ms: number): Promise<void> {
		await this.set(rowOf(id, request), ms, { seen: true });
	}

	/** Stuck since the first time: tried again every day, it stays one story until the work is done. */
	async stuck({ id, request }: { id: string; request?: string }, reason: string, ms: number): Promise<void> {
		const at = { $ifNull: ['$stuck.at', '$$NOW'] };
		await this.set(rowOf(id, request), ms, { seen: true, stuck: { at, reason: { $literal: reason } } });
	}

	async stuckWork(kind: WaitingMessageKind, named: number): Promise<StuckWork[]> {
		const sorts = await WaitingMessageModel.aggregate<{
			_id: { type: string; reason?: string };
			records: number;
			since: Date;
			first: { recordId: string; since: Date }[];
		}>([
			{ $match: { 'stuck.at': { $exists: true }, kind } },
			{
				$group: {
					_id: { type: '$about.type', reason: '$about.reason', recordId: '$recordId' },
					since: { $min: '$stuck.at' },
				},
			},
			{ $sort: { since: 1, _id: 1 } },
			{
				$group: {
					_id: { type: '$_id.type', reason: '$_id.reason' },
					records: { $sum: 1 },
					since: { $first: '$since' },
					first: { $firstN: { n: named, input: { recordId: '$_id.recordId', since: '$since' } } },
				},
			},
			{ $sort: { since: 1, _id: 1 } },
		]).exec();
		return sorts.map(({ _id: { type, reason }, records, since, first }) => ({
			type,
			reason: reason ?? null,
			records,
			since: since.toISOString(),
			first: first.map((one) => ({ recordId: one.recordId, since: one.since.toISOString() })),
		}));
	}

	async stuckMessages(
		kind: WaitingMessageKind,
		limit: number,
	): Promise<{ message: WaitingMessage; since: string }[]> {
		const docs = await WaitingMessageModel.find({ 'stuck.at': { $exists: true }, kind, $expr: MAY_STILL_GO })
			.sort({ 'stuck.at': 1 })
			.limit(limit)
			.lean<(WaitingMessageDoc & { stuck: { at: Date } })[]>()
			.exec();
		return docs.map((doc) => ({ message: messageOf(doc), since: doc.stuck.at.toISOString() }));
	}

	async remove(id: string, request?: string): Promise<void> {
		await WaitingMessageModel.deleteOne(rowOf(id, request)).exec();
	}

	private async set(row: { _id: string }, ms: number, more: Record<string, unknown>): Promise<void> {
		await WaitingMessageModel.updateOne(row, [{ $set: { ...more, heldUntil: inMs(ms) } }], {
			updatePipeline: true,
		}).exec();
	}

	/** One past its time to be sent waits no more: MongoDB takes it off within a minute or so. */
	async stillWaiting(ids: readonly string[]): Promise<string[]> {
		const rows = await WaitingMessageModel.find({ _id: { $in: [...ids] }, $expr: MAY_STILL_GO }, { _id: 1 })
			.lean<Pick<WaitingMessageDoc, '_id'>[]>()
			.exec();
		return rows.map(({ _id }) => _id);
	}
}
