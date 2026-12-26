import type { PendingAccountMessage, PendingAccountMessageRepository } from '@saha-textile/core-domain';

import { PendingAccountMessageModel, type PendingAccountMessageDoc } from '../models/index';

const toMessage = (doc: PendingAccountMessageDoc): PendingAccountMessage => ({
	id: doc._id,
	kind: doc.kind,
	sealedIdentifier: doc.sealedIdentifier,
	askedAt: doc.askedAt.toISOString(),
	sendBy: doc.sendBy.toISOString(),
	preparedAt: doc.preparedAt ? doc.preparedAt.toISOString() : null,
});

/** `ms` from now, on the database's clock: copies with clocks apart still agree on who holds a message. */
const inMs = (ms: number) => ({ $add: ['$$NOW', ms] });

export class MongoPendingAccountMessageRepository implements PendingAccountMessageRepository {
	async add(
		message: Pick<PendingAccountMessage, 'id' | 'kind' | 'sealedIdentifier'>,
		times: { sendWithinMs: number; holdMs: number },
	): Promise<PendingAccountMessage> {
		const doc = await PendingAccountMessageModel.findOneAndUpdate(
			{ _id: message.id },
			[
				{
					$set: {
						kind: { $literal: message.kind },
						sealedIdentifier: { $literal: message.sealedIdentifier },
						askedAt: '$$NOW',
						sendBy: inMs(times.sendWithinMs),
						heldUntil: inMs(times.holdMs),
						preparedAt: null,
					},
				},
			],
			{ upsert: true, returnDocument: 'after', updatePipeline: true },
		)
			.lean<PendingAccountMessageDoc>()
			.exec();
		return toMessage(doc as PendingAccountMessageDoc);
	}

	async claimNext(holdMs: number): Promise<PendingAccountMessage | null> {
		const doc = await PendingAccountMessageModel.findOneAndUpdate(
			{ $expr: { $and: [{ $lte: ['$heldUntil', '$$NOW'] }, { $gt: ['$sendBy', '$$NOW'] }] } },
			[{ $set: { heldUntil: inMs(holdMs) } }],
			{ sort: { heldUntil: 1 }, returnDocument: 'after', updatePipeline: true },
		)
			.lean<PendingAccountMessageDoc>()
			.exec();
		return doc ? toMessage(doc) : null;
	}

	async markPrepared(id: string): Promise<void> {
		await PendingAccountMessageModel.updateOne({ _id: id }, { $currentDate: { preparedAt: true } }).exec();
	}

	async remove(id: string): Promise<void> {
		await PendingAccountMessageModel.deleteOne({ _id: id }).exec();
	}
}
