import type {
	TransactionContext,
	WaitingMessage,
	WaitingMessageKind,
	WaitingMessageRepository,
} from '@saha-textile/core-domain';

import { WaitingMessageModel, type WaitingMessageDoc } from '../models/index';
import { sessionFrom } from '../transaction-manager';

/** `ms` from now, on the database's clock: copies with clocks apart still agree on who holds a message. */
const inMs = (ms: number) => ({ $add: ['$$NOW', ms] });

export class MongoWaitingMessageRepository implements WaitingMessageRepository {
	/** Over a row of the same place, should there be one: the change it follows was made again. */
	async add(
		message: WaitingMessage,
		times: { sendWithinMs: number; holdMs: number },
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
						sendBy: inMs(times.sendWithinMs),
						heldUntil: inMs(times.holdMs),
						stops: 0,
					},
				},
			],
			{ upsert: true, session: sessionFrom(context), updatePipeline: true },
		).exec();
	}

	async claimNext(kinds: readonly WaitingMessageKind[], holdMs: number): Promise<WaitingMessage | null> {
		const doc = await WaitingMessageModel.findOneAndUpdate(
			{
				kind: { $in: [...kinds] },
				$expr: { $and: [{ $lte: ['$heldUntil', '$$NOW'] }, { $gt: ['$sendBy', '$$NOW'] }] },
			},
			[{ $set: { heldUntil: inMs(holdMs) } }],
			{ sort: { heldUntil: 1 }, returnDocument: 'after', updatePipeline: true },
		)
			.lean<WaitingMessageDoc>()
			.exec();
		if (!doc) return null;
		const { _id: id, kind, recordId, about, files } = doc;
		return { id, kind, recordId, about, ...(files ? { files } : {}) };
	}

	async putOff(id: string, ms: number): Promise<void> {
		await WaitingMessageModel.updateOne({ _id: id }, [{ $set: { heldUntil: inMs(ms) } }], {
			updatePipeline: true,
		}).exec();
	}

	async couldNot(id: string): Promise<number> {
		const doc = await WaitingMessageModel.findByIdAndUpdate(id, { $inc: { stops: 1 } }, { returnDocument: 'after' })
			.lean<WaitingMessageDoc>()
			.exec();
		return doc?.stops ?? 0;
	}

	async remove(id: string): Promise<void> {
		await WaitingMessageModel.deleteOne({ _id: id }).exec();
	}

	/** One past its time to be sent waits no more: MongoDB takes it off within a minute or so. */
	async stillWaiting(ids: readonly string[]): Promise<string[]> {
		const rows = await WaitingMessageModel.find(
			{ _id: { $in: [...ids] }, $expr: { $gt: ['$sendBy', '$$NOW'] } },
			{ _id: 1 },
		)
			.lean<Pick<WaitingMessageDoc, '_id'>[]>()
			.exec();
		return rows.map(({ _id }) => _id);
	}
}
