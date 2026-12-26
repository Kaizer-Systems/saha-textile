import type { PendingAccountMessageKind } from '@saha-textile/core-domain';
import { type Model, Schema, model, models } from 'mongoose';

import { COLLECTION_NAMES } from '../collection-names';

/**
 * A sign-in code or a password-reset link somebody asked for, until it is sent (`pendingAccountMessages`). Written the
 * same way for every address, before the request is answered. Every time is the database's own.
 */
export interface PendingAccountMessageDoc {
	_id: string;
	kind: PendingAccountMessageKind;
	/** The address as typed, under a key only the server holds. */
	sealedIdentifier: string;
	askedAt: Date;
	sendBy: Date;
	/** Until then the copy that is sending it holds it; past it, the timed job may take it over. */
	heldUntil: Date;
	preparedAt: Date | null;
}

const KINDS: readonly PendingAccountMessageKind[] = ['signin_code', 'password_reset', 'admin_password_reset'];

const PendingAccountMessageSchema = new Schema<PendingAccountMessageDoc>(
	{
		_id: { type: String, required: true },
		kind: { type: String, enum: KINDS, required: true },
		sealedIdentifier: { type: String, required: true },
		askedAt: { type: Date, required: true },
		sendBy: { type: Date, required: true },
		heldUntil: { type: Date, required: true },
		preparedAt: { type: Date, default: null },
	},
	{ collection: COLLECTION_NAMES.PendingAccountMessage, versionKey: false },
);

/** The timed job's walk: the oldest message no copy holds. */
PendingAccountMessageSchema.index({ heldUntil: 1 });
/** Never sent after this moment, so MongoDB removes it: an address is not kept for longer than its message matters. */
PendingAccountMessageSchema.index({ sendBy: 1 }, { expireAfterSeconds: 0 });

export const PendingAccountMessageModel: Model<PendingAccountMessageDoc> =
	(models.PendingAccountMessage as Model<PendingAccountMessageDoc>) ??
	model<PendingAccountMessageDoc>('PendingAccountMessage', PendingAccountMessageSchema);
