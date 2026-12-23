import { HeldOfferSmsDrop, HeldOfferSmsStatus, MessageOutboxStatus } from '@saha-textile/contracts';
import { type Model, Schema, model, models } from 'mongoose';

import { COLLECTION_NAMES } from '../collection-names';

/**
 * One offer SMS held until the promotional hours open (`heldOfferSms`; owner, 23 Dec 2026). Stored in the shape of its
 * contract with `_id` for `id`; times as dates, so the database's own clock can tell a stale claim. It keeps no phone
 * number: the send reads the person's record again. The event and record ids are references (the key's two parts),
 * never copies of anything that changes.
 */
export interface HeldOfferSmsDoc {
	_id: string;
	idempotencyKey: string;
	eventId: string;
	consentRecordId: string;
	dueAt: Date;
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
