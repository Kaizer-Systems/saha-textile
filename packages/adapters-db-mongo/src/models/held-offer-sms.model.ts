import { HeldOfferSmsDrop, HeldOfferSmsStatus, MessageOutboxStatus } from '@saha-textile/contracts';
import { type Model, Schema, model, models } from 'mongoose';

import { COLLECTION_NAMES } from '../collection-names';

/**
 * One offer SMS batched for the opening of the person's own sending window (`heldOfferSms`; owner, 23 and 24 Dec 2026).
 * Stored in the shape of its contract with `_id` for `id`; times as dates, so the database's own clock can tell a stale
 * claim. It keeps no phone number: the send reads the person's record again. The event and record ids are references
 * (the key's two parts), never copies of anything that changes. The country and zones are copies kept as issued on
 * purpose: the window the row was batched for, rewritten only when the job batches the row again.
 */
export interface HeldOfferSmsDoc {
	_id: string;
	idempotencyKey: string;
	eventId: string;
	consentRecordId: string;
	dueAt: Date;
	/** The number's country when it was batched; absent on rows written before 24 Dec 2026. */
	country?: string | null;
	/** That country's zones when it was batched; absent on rows written before 24 Dec 2026. */
	timeZones?: string[];
	status: string;
	outcome: string | null;
	outboxEntryId: string | null;
	/** When a run took the row (database clock); a `sending` row older than the claim time may be taken over. */
	claimedAt: Date | null;
	createdAt: Date;
	doneAt: Date | null;
}

const HeldOfferSmsSchema = new Schema<HeldOfferSmsDoc>(
	{
		_id: { type: String, required: true },
		idempotencyKey: { type: String, required: true },
		eventId: { type: String, required: true },
		consentRecordId: { type: String, required: true },
		dueAt: { type: Date, required: true },
		country: { type: String, default: null },
		timeZones: { type: [String], default: [] },
		status: { type: String, enum: HeldOfferSmsStatus.options, required: true },
		outcome: { type: String, enum: [...MessageOutboxStatus.options, ...HeldOfferSmsDrop.options], default: null },
		outboxEntryId: { type: String, default: null },
		claimedAt: { type: Date, default: null },
		createdAt: { type: Date, required: true },
		doneAt: { type: Date, default: null },
	},
	{ collection: COLLECTION_NAMES.HeldOfferSms, versionKey: false },
);

/** Once per: one held SMS per send key, so an SMS is held once and sent at most once (`once-per.ts`). */
export const HELD_OFFER_SMS_KEY = { idempotencyKey: 1 } as const;
HeldOfferSmsSchema.index(HELD_OFFER_SMS_KEY, { unique: true });
/** The timed job's walk: rows waiting or being sent, oldest due first. */
HeldOfferSmsSchema.index({ status: 1, dueAt: 1 });

export const HeldOfferSmsModel: Model<HeldOfferSmsDoc> =
	(models.HeldOfferSms as Model<HeldOfferSmsDoc>) ?? model<HeldOfferSmsDoc>('HeldOfferSms', HeldOfferSmsSchema);
