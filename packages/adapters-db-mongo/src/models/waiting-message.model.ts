import type { WaitingMessageKind } from '@saha-textile/core-domain';
import { type Model, Schema, model, models } from 'mongoose';

import { COLLECTION_NAMES } from '../collection-names';

/**
 * A message that follows a change, until it is sent (`waitingMessages`). Written in the change's own transaction. Every
 * time is the database's own.
 */
export interface WaitingMessageDoc {
	_id: string;
	kind: WaitingMessageKind;
	recordId: string;
	/** Ids and names only: never an address, an amount or a text. */
	about: Record<string, string>;
	/** Stored files and public addresses a save left behind (`media_job`), as they were in its step (`WaitingFiles`). */
	files?: { keys: string[]; urls: string[] };
	sendBy: Date;
	/** Until then the copy that is sending it holds it; past it, the timed job may take it over. */
	heldUntil: Date;
	/** How often a copy could not finish it (the database did not answer), never what MSG91 said. */
	stops: number;
}

const KINDS: readonly WaitingMessageKind[] = [
	'order',
	'business_receipt',
	'admin_invite',
	'customer_activation',
	'contact_change',
	'newsletter_confirm',
	'question_answer',
	'payment_request',
	'gift_card',
	'invoice',
	'media_job',
];

const WaitingMessageSchema = new Schema<WaitingMessageDoc>(
	{
		_id: { type: String, required: true },
		kind: { type: String, enum: KINDS, required: true },
		recordId: { type: String, required: true },
		about: { type: Schema.Types.Mixed, required: true },
		files: { type: new Schema({ keys: [String], urls: [String] }, { _id: false }), required: false },
		sendBy: { type: Date, required: true },
		heldUntil: { type: Date, required: true },
		stops: { type: Number, required: true },
	},
	{ collection: COLLECTION_NAMES.WaitingMessage, versionKey: false },
);

/** The timed job's walk: the message that waited longest and that no copy holds. */
WaitingMessageSchema.index({ heldUntil: 1 });
/** Too late to be of use after this moment, so MongoDB removes it. */
WaitingMessageSchema.index({ sendBy: 1 }, { expireAfterSeconds: 0 });

export const WaitingMessageModel: Model<WaitingMessageDoc> =
	(models.WaitingMessage as Model<WaitingMessageDoc>) ??
	model<WaitingMessageDoc>('WaitingMessage', WaitingMessageSchema);
