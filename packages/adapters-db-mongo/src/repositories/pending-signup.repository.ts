import type {
	PendingSignup,
	PendingSignupField,
	PendingSignupFieldName,
	PendingSignupRepository,
	ProvenSignupValues,
} from '@saha-textile/core-domain';

import {
	PendingSignupModel,
	type PendingSignupDoc,
	type PendingSignupFieldState,
} from '../models/pending-signup.model';

/**
 * Mongo-backed pending signups (`DEC-SIGNUP-VERIFICATION`).
 *
 * Every mutation is a single atomic `findOneAndUpdate`. Read-modify-write would let two tabs
 * interleave — one recording a send while the other records a verification — and lose whichever
 * update landed first. The document is small and short-lived, so there is no reason to take
 * that risk for a marginal saving.
 *
 * A write that depends on a proof, or that counts a send, matches the VALUE it is about as well as
 * the id (the port's rule): the id alone stays the same while the values change.
 */
export class MongoPendingSignupRepository implements PendingSignupRepository {
	async start(pending: PendingSignup): Promise<PendingSignup> {
		// Upsert on the session: starting over replaces the abandoned attempt rather than
		// colliding with it. Someone who walked away should not be refused by their own ghost.
		//
		// `_id` goes in `$setOnInsert`, never `$set`: Mongo rejects any update that touches the
		// immutable id, so including it would make every RESTART fail while a first attempt
		// succeeded — a bug that only appears for the returning user.
		const { _id, ...mutable } = toDoc(pending);
		const doc = await PendingSignupModel.findOneAndUpdate(
			{ sessionKey: pending.sessionKey },
			{ $set: mutable, $setOnInsert: { _id } },
			{ upsert: true, returnDocument: 'after', setDefaultsOnInsert: true },
		)
			.lean<PendingSignupDoc>()
			.exec();
		return toDomain(doc);
	}

	async findBySessionKey(sessionKey: string): Promise<PendingSignup | null> {
		const doc = await PendingSignupModel.findOne({ sessionKey }).lean<PendingSignupDoc>().exec();
		return doc ? toDomain(doc) : null;
	}

	async setFieldValue(id: string, field: PendingSignupFieldName, value: string): Promise<PendingSignup | null> {
		// Verified is cleared in the SAME update as the value. Two writes would leave a window in
		// which a new address wore the old address's proof. A locked field does not match.
		return this.update(
			{ _id: id, [`${field}.locked`]: { $ne: true } },
			{ [`${field}.value`]: value, [`${field}.verified`]: false },
		);
	}

	/** The count seen before is part of the match, so of several presses that read the same count one gets the send. */
	async claimSend(
		id: string,
		field: PendingSignupFieldName,
		claim: { value: string; sendsBefore: number; sentAt: string; expiresAt: string },
	): Promise<PendingSignup | null> {
		return this.update(
			{ _id: id, [`${field}.value`]: claim.value, [`${field}.sends`]: claim.sendsBefore },
			{
				[`${field}.sends`]: claim.sendsBefore + 1,
				[`${field}.lastSentAt`]: new Date(claim.sentAt),
				expiresAt: new Date(claim.expiresAt),
			},
		);
	}

	async returnSend(
		id: string,
		field: PendingSignupFieldName,
		claim: { value: string; sendsBefore: number; lastSentBefore: string | null },
	): Promise<void> {
		await this.update(
			{ _id: id, [`${field}.value`]: claim.value, [`${field}.sends`]: claim.sendsBefore + 1 },
			{
				[`${field}.sends`]: claim.sendsBefore,
				[`${field}.lastSentAt`]: claim.lastSentBefore ? new Date(claim.lastSentBefore) : null,
			},
		);
	}

	async markVerified(
		id: string,
		field: PendingSignupFieldName,
		provenValue: string,
		expiresAt: string,
	): Promise<PendingSignup | null> {
		return this.update(
			{ _id: id, [`${field}.value`]: provenValue },
			{ [`${field}.verified`]: true, expiresAt: new Date(expiresAt) },
		);
	}

	/**
	 * Reads and deletes in one step.
	 *
	 * The single-use guarantee. Two finalise requests racing the same proof would otherwise both
	 * read a live record and both mint an account; here the loser gets `null` and is told the
	 * signup expired — which is the truth from its point of view. The proved values are part of the
	 * match, so a value changed at the same moment leaves the record where it is.
	 */
	async consume(id: string, proven: ProvenSignupValues): Promise<PendingSignup | null> {
		const doc = await PendingSignupModel.findOneAndDelete({
			_id: id,
			...(proven.email === undefined ? {} : { 'email.value': proven.email, 'email.verified': true }),
			...(proven.phone === undefined ? {} : { 'phone.value': proven.phone, 'phone.verified': true }),
		})
			.lean<PendingSignupDoc>()
			.exec();
		return doc ? toDomain(doc) : null;
	}

	async deleteBySessionKey(sessionKey: string): Promise<boolean> {
		const result = await PendingSignupModel.deleteOne({ sessionKey }).exec();
		return (result.deletedCount ?? 0) > 0;
	}

	private async update(
		match: { _id: string; [path: string]: unknown },
		set: Record<string, unknown>,
	): Promise<PendingSignup | null> {
		const doc = await PendingSignupModel.findOneAndUpdate(match, { $set: set }, { returnDocument: 'after' })
			.lean<PendingSignupDoc>()
			.exec();
		return doc ? toDomain(doc) : null;
	}
}

function toDocField(field: PendingSignupField): PendingSignupFieldState {
	return {
		value: field.value,
		verified: field.verified,
		locked: field.locked,
		sends: field.sends,
		lastSentAt: field.lastSentAt ? new Date(field.lastSentAt) : null,
	};
}

function toDomainField(state: PendingSignupFieldState): PendingSignupField {
	return {
		value: state.value,
		verified: state.verified,
		locked: state.locked,
		sends: state.sends,
		lastSentAt: state.lastSentAt ? state.lastSentAt.toISOString() : null,
	};
}

function toDoc(pending: PendingSignup): Omit<PendingSignupDoc, 'createdAt'> {
	return {
		_id: pending.id,
		sessionKey: pending.sessionKey,
		origin: pending.origin,
		email: toDocField(pending.email),
		phone: toDocField(pending.phone),
		displayName: pending.displayName,
		marketingOptIn: pending.marketingOptIn,
		guestCartId: pending.guestCartId,
		provider: pending.provider,
		providerSubject: pending.providerSubject,
		expiresAt: new Date(pending.expiresAt),
		absoluteExpiresAt: new Date(pending.absoluteExpiresAt),
	};
}

/** Mongoose documents never escape the adapter; ISO strings cross the port. */
function toDomain(doc: PendingSignupDoc): PendingSignup {
	return {
		id: doc._id,
		sessionKey: doc.sessionKey,
		origin: doc.origin as PendingSignup['origin'],
		email: toDomainField(doc.email),
		phone: toDomainField(doc.phone),
		displayName: doc.displayName,
		marketingOptIn: doc.marketingOptIn,
		guestCartId: doc.guestCartId,
		provider: doc.provider as PendingSignup['provider'],
		providerSubject: doc.providerSubject,
		createdAt: doc.createdAt.toISOString(),
		expiresAt: doc.expiresAt.toISOString(),
		absoluteExpiresAt: doc.absoluteExpiresAt.toISOString(),
	};
}
