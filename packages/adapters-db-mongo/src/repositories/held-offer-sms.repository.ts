import type { HeldOfferSms, SmsPlace } from '@saha-textile/contracts';
import type { HeldOfferSmsEnd, HeldOfferSmsRepository, NewHeldOfferSms } from '@saha-textile/core-domain';

import { HeldOfferSmsModel, type HeldOfferSmsDoc } from '../models/index';

const toHeld = (doc: HeldOfferSmsDoc): HeldOfferSms => ({
	id: doc._id,
	idempotencyKey: doc.idempotencyKey,
	eventId: doc.eventId,
	consentRecordId: doc.consentRecordId,
	dueAt: doc.dueAt.toISOString(),
	// A row written before 24 Dec 2026 has neither: its window is worked out from the number at the send.
	country: doc.country ?? null,
	timeZones: doc.timeZones ?? [],
	status: doc.status as HeldOfferSms['status'],
	outcome: doc.outcome as HeldOfferSms['outcome'],
	outboxEntryId: doc.outboxEntryId,
	createdAt: doc.createdAt.toISOString(),
	doneAt: doc.doneAt ? doc.doneAt.toISOString() : null,
});

/**
 * Offer SMS batched for each person's own sending window. Each row is held once (unique send key) and taken by one run
 * at a time (a conditional write); a row a stopped copy left `sending` is taken over on the database's clock.
 */
export class MongoHeldOfferSmsRepository implements HeldOfferSmsRepository {
	async hold(rows: readonly NewHeldOfferSms[]): Promise<number> {
		if (!rows.length) return 0;
		// Written only where the key is not held yet (the server retries an upsert that meets the unique key), so a
		// second run or a second copy holding the same SMS changes nothing.
		const result = await HeldOfferSmsModel.bulkWrite(
			rows.map((row) => ({
				updateOne: {
					filter: { idempotencyKey: row.idempotencyKey },
					update: {
						$setOnInsert: {
							_id: row.id,
							eventId: row.eventId,
							consentRecordId: row.consentRecordId,
							dueAt: new Date(row.dueAt),
							country: row.country,
							timeZones: row.timeZones,
							// A row with no window to wait for is recorded as dropped at once, with the reason.
							status: row.dropped ? 'dropped' : 'held',
							outcome: row.dropped ?? null,
							outboxEntryId: null,
							claimedAt: null,
							createdAt: new Date(row.createdAt),
							doneAt: row.dropped ? new Date(row.createdAt) : null,
						},
					},
					upsert: true,
				},
			})),
			{ ordered: false },
		);
		return result.upsertedCount;
	}

	async claimDue(now: Date, staleMs: number): Promise<HeldOfferSms | null> {
		const doc = await HeldOfferSmsModel.findOneAndUpdate(
			{
				$or: [
					{ status: 'held', dueAt: { $lte: now } },
					{ status: 'sending', $expr: { $lt: [{ $add: ['$claimedAt', staleMs] }, '$$NOW'] } },
				],
			},
			{ $set: { status: 'sending' }, $currentDate: { claimedAt: true } },
			{ sort: { dueAt: 1, _id: 1 }, returnDocument: 'after' },
		)
			.lean<HeldOfferSmsDoc>()
			.exec();
		return doc ? toHeld(doc) : null;
	}

	async defer(id: string, next: { dueAt: string } & SmsPlace): Promise<void> {
		await HeldOfferSmsModel.updateOne(
			{ _id: id, status: 'sending' },
			{
				$set: {
					status: 'held',
					dueAt: new Date(next.dueAt),
					country: next.country,
					timeZones: next.timeZones,
					claimedAt: null,
				},
			},
		).exec();
	}

	async finish(id: string, end: HeldOfferSmsEnd): Promise<void> {
		await HeldOfferSmsModel.updateOne(
			{ _id: id, status: 'sending' },
			{
				$set: {
					status: end.status,
					outcome: end.outcome,
					outboxEntryId: end.outboxEntryId,
					doneAt: new Date(end.doneAt),
				},
			},
		).exec();
	}
}
