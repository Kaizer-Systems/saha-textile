import type {
	AdminInvite,
	AdminUserAuthState,
	AuthSession,
	CustomerAuthState,
	EmailVerificationToken,
	OAuthState,
	OtpChallenge,
	OtpPurpose,
	PasswordResetToken,
	SessionAudience,
	SessionRevokeReason,
	AdminUserStatus,
	CustomerStatus,
} from '@saha-textile/contracts';
import type {
	AdminInviteRepository,
	AdminUserAuthRepository,
	AuthRateLimitRepository,
	AuthSessionRepository,
	CustomerAuthRepository,
	EmailVerificationTokenRepository,
	OAuthStateRepository,
	OtpChallengeRepository,
	PasswordResetTokenRepository,
	AdminUserStanding,
	TransactionContext,
} from '@saha-textile/core-domain';

import { InvitePendingError } from '@saha-textile/core-domain';

import { asDuplicateIdentifier } from '../duplicate-key';
import { sessionFrom } from '../transaction-manager';
import {
	AdminInviteModel,
	AdminUserModel,
	AuthRateLimitModel,
	AuthSessionModel,
	type AuthSessionDoc,
	CustomerModel,
	EmailVerificationTokenModel,
	heldAs,
	loadPasswordHash,
	OAuthStateModel,
	type OAuthStateDoc,
	OtpChallengeModel,
	type OtpChallengeDoc,
	PasswordResetTokenModel,
	PinCredentialModel,
	pinCredentialId,
	UNIQUENESS_HOLDING_STATUSES,
	upsertPasswordCredential,
} from '../models/index';

/** A read or write joins a transaction only when the caller hands its context over (see `role.repository.ts`). */
const within = (context?: TransactionContext) => (context ? sessionFrom(context) : undefined);

const iso = (value?: Date | null): string | null => (value ? new Date(value).toISOString() : null);
const isoRequired = (value: Date): string => new Date(value).toISOString();

/**
 * Fields that are `select: false` on the schema must be requested explicitly. Sessions
 * are only ever loaded WITH their hashes by the rotation/reuse paths that need them.
 */
const SESSION_SECRETS = '+refreshTokenHash +previousRefreshTokenHash +csrfSecretHash';

function toSession(doc: AuthSessionDoc): AuthSession {
	const roleAtLogin = doc.roleAtLogin === 'customer' || doc.roleAtLogin == null ? null : doc.roleAtLogin;
	return {
		id: doc._id,
		userId: doc.userId,
		audience: doc.audience,
		roleAtLogin,
		refreshTokenHash: doc.refreshTokenHash,
		refreshFamilyId: doc.refreshFamilyId,
		rotationCounter: doc.rotationCounter ?? 0,
		previousRefreshTokenHash: doc.previousRefreshTokenHash ?? null,
		replacedBySessionId: doc.replacedBySessionId ?? null,
		csrfSecretHash: doc.csrfSecretHash,
		device: doc.device ?? { userAgentHash: null, ipHash: null, country: null, label: null },
		// Rows predating "remember me" were all persistent; absent must not read as false.
		persistent: doc.persistent ?? true,
		createdAt: isoRequired(doc.createdAt),
		lastSeenAt: isoRequired(doc.lastSeenAt),
		expiresAt: isoRequired(doc.expiresAt),
		absoluteExpiresAt: isoRequired(doc.absoluteExpiresAt),
		revokedAt: iso(doc.revokedAt),
		revokeReason: (doc.revokeReason as AuthSession['revokeReason']) ?? null,
		lastActiveAt: iso(doc.lastActiveAt ?? null),
		lockedAt: iso(doc.lockedAt ?? null),
	};
}

export class MongoAuthSessionRepository implements AuthSessionRepository {
	async findById(sessionId: string): Promise<AuthSession | null> {
		const doc = await AuthSessionModel.findById(sessionId).select(SESSION_SECRETS).lean<AuthSessionDoc>().exec();
		return doc ? toSession(doc) : null;
	}

	async findByRefreshTokenHash(hash: string): Promise<AuthSession | null> {
		const doc = await AuthSessionModel.findOne({ refreshTokenHash: hash })
			.select(SESSION_SECRETS)
			.session(sessionFrom() ?? null)
			.lean<AuthSessionDoc>()
			.exec();
		return doc ? toSession(doc) : null;
	}

	/**
	 * A hit here means a token that was ALREADY rotated away is being presented — the
	 * signature of a stolen refresh token. The caller revokes the whole family.
	 */
	async findByPreviousRefreshTokenHash(hash: string): Promise<AuthSession | null> {
		const doc = await AuthSessionModel.findOne({ previousRefreshTokenHash: hash })
			.select(SESSION_SECRETS)
			.lean<AuthSessionDoc>()
			.exec();
		return doc ? toSession(doc) : null;
	}

	async listActiveForUser(userId: string, audience?: SessionAudience): Promise<AuthSession[]> {
		const docs = await AuthSessionModel.find({ userId, revokedAt: null, ...(audience ? { audience } : {}) }, null, {
			session: sessionFrom(),
		})
			.select(SESSION_SECRETS)
			.sort({ lastSeenAt: -1 })
			.lean<AuthSessionDoc[]>()
			.exec();
		return docs.map(toSession);
	}

	async create(session: AuthSession): Promise<AuthSession> {
		const { id, createdAt, lastSeenAt, expiresAt, absoluteExpiresAt, revokedAt, lastActiveAt, lockedAt, ...rest } =
			session;
		await AuthSessionModel.create(
			[
				{
					_id: id,
					...rest,
					createdAt: new Date(createdAt),
					lastSeenAt: new Date(lastSeenAt),
					expiresAt: new Date(expiresAt),
					absoluteExpiresAt: new Date(absoluteExpiresAt),
					revokedAt: revokedAt ? new Date(revokedAt) : null,
					lastActiveAt: lastActiveAt ? new Date(lastActiveAt) : null,
					lockedAt: lockedAt ? new Date(lockedAt) : null,
				},
			],
			{ session: sessionFrom() },
		);
		return session;
	}

	/**
	 * Rotation is a single conditional update: it only matches a session that is still
	 * live and still holding the token being replaced. Two concurrent refreshes with the
	 * same token therefore cannot both succeed — the loser gets `null` and is treated as
	 * a reuse attempt.
	 */
	async rotate(input: {
		sessionId: string;
		nextRefreshTokenHash: string;
		previousRefreshTokenHash: string;
		nextCsrfSecretHash: string;
		expiresAt: string;
		lastSeenAt: string;
	}): Promise<AuthSession | null> {
		const doc = await AuthSessionModel.findOneAndUpdate(
			{
				_id: input.sessionId,
				refreshTokenHash: input.previousRefreshTokenHash,
				revokedAt: null,
			},
			{
				$set: {
					refreshTokenHash: input.nextRefreshTokenHash,
					previousRefreshTokenHash: input.previousRefreshTokenHash,
					csrfSecretHash: input.nextCsrfSecretHash,
					expiresAt: new Date(input.expiresAt),
					lastSeenAt: new Date(input.lastSeenAt),
				},
				$inc: { rotationCounter: 1 },
			},
			{ returnDocument: 'after' },
		)
			.select(SESSION_SECRETS)
			.lean<AuthSessionDoc>()
			.exec();

		return doc ? toSession(doc) : null;
	}

	async revoke(sessionId: string, reason: SessionRevokeReason, at: string): Promise<void> {
		await AuthSessionModel.updateOne(
			{ _id: sessionId, revokedAt: null },
			{ $set: { revokedAt: new Date(at), revokeReason: reason } },
			{ session: sessionFrom() },
		).exec();
	}

	async revokeFamily(refreshFamilyId: string, reason: SessionRevokeReason, at: string): Promise<number> {
		const result = await AuthSessionModel.updateMany(
			{ refreshFamilyId, revokedAt: null },
			{ $set: { revokedAt: new Date(at), revokeReason: reason } },
		).exec();
		return result.modifiedCount;
	}

	async revokeAllForUser(userId: string, reason: SessionRevokeReason, at: string): Promise<number> {
		// In the running step, if there is one: a new password and the end of every sign-in are one save.
		const result = await AuthSessionModel.updateMany(
			{ userId, revokedAt: null },
			{ $set: { revokedAt: new Date(at), revokeReason: reason } },
			{ session: sessionFrom() },
		).exec();
		return result.modifiedCount;
	}

	async revokeOthers(
		keep: Pick<AuthSession, 'id' | 'userId' | 'audience'>,
		reason: SessionRevokeReason,
		at: string,
	): Promise<number> {
		const { userId, audience } = keep;
		const result = await AuthSessionModel.updateMany(
			{ _id: { $ne: keep.id }, userId, audience, revokedAt: null },
			{ $set: { revokedAt: new Date(at), revokeReason: reason } },
			{ session: sessionFrom() },
		).exec();
		return result.modifiedCount;
	}

	async touch(sessionId: string, lastSeenAt: string): Promise<void> {
		await AuthSessionModel.updateOne({ _id: sessionId }, { $set: { lastSeenAt: new Date(lastSeenAt) } }).exec();
	}

	async markActive(sessionId: string, at: string): Promise<void> {
		await AuthSessionModel.updateOne({ _id: sessionId }, { $set: { lastActiveAt: new Date(at) } }).exec();
	}

	async setLock(sessionId: string, lockedAt: string | null, lastActiveAt?: string): Promise<void> {
		await AuthSessionModel.updateOne(
			{ _id: sessionId },
			{
				$set: {
					lockedAt: lockedAt ? new Date(lockedAt) : null,
					...(lastActiveAt ? { lastActiveAt: new Date(lastActiveAt) } : {}),
				},
			},
		).exec();
	}

	async updateDeviceLabel(sessionId: string, label: string): Promise<void> {
		await AuthSessionModel.updateOne({ _id: sessionId }, { $set: { 'device.label': label } }).exec();
	}

	async updateCsrfSecretHash(sessionId: string, nextCsrfSecretHash: string): Promise<AuthSession | null> {
		const doc = await AuthSessionModel.findOneAndUpdate(
			{ _id: sessionId, revokedAt: null },
			{ $set: { csrfSecretHash: nextCsrfSecretHash } },
			{ returnDocument: 'after' },
		)
			.select(SESSION_SECRETS)
			.lean<AuthSessionDoc>()
			.exec();
		return doc ? toSession(doc) : null;
	}
}

function toChallenge(doc: OtpChallengeDoc): OtpChallenge {
	return {
		id: doc._id,
		identifier: doc.identifier,
		purpose: doc.purpose as OtpChallenge['purpose'],
		channel: doc.channel as OtpChallenge['channel'],
		codeHash: doc.codeHash,
		userId: doc.userId ?? null,
		attempts: doc.attempts ?? 0,
		maxAttempts: doc.maxAttempts ?? 5,
		resendCount: doc.resendCount ?? 0,
		lastSentAt: iso(doc.lastSentAt),
		ipHash: doc.ipHash ?? null,
		userAgentHash: doc.userAgentHash ?? null,
		createdAt: isoRequired(doc.createdAt),
		expiresAt: isoRequired(doc.expiresAt),
		consumedAt: iso(doc.consumedAt),
		blockedAt: iso(doc.blockedAt),
	};
}

export class MongoOtpChallengeRepository implements OtpChallengeRepository {
	async findActive(identifierHash: string, purpose: OtpPurpose): Promise<OtpChallenge | null> {
		const doc = await OtpChallengeModel.findOne({
			identifier: identifierHash,
			purpose,
			consumedAt: null,
			expiresAt: { $gt: new Date() },
		})
			.select('+codeHash')
			.lean<OtpChallengeDoc>()
			.exec();
		return doc ? toChallenge(doc) : null;
	}

	/**
	 * Replaces any existing ACTIVE challenge for the same (identifier × purpose) with one upsert: the
	 * partial unique index makes two live challenges impossible, so a resend writes over the old one
	 * instead of deleting it and racing another resend to create the next.
	 *
	 * Two first requests at the same moment both find nothing and both insert; the index lets one in,
	 * and the other runs once more, now finding a row to write over.
	 */
	async upsertActive(challenge: OtpChallenge): Promise<OtpChallenge> {
		const { id, createdAt, expiresAt, lastSentAt, consumedAt, blockedAt, ...rest } = challenge;
		const write = async (): Promise<OtpChallenge> => {
			const doc = await OtpChallengeModel.findOneAndUpdate(
				{ identifier: challenge.identifier, purpose: challenge.purpose, consumedAt: null },
				{
					$set: {
						...rest,
						createdAt: new Date(createdAt),
						expiresAt: new Date(expiresAt),
						lastSentAt: lastSentAt ? new Date(lastSentAt) : null,
						consumedAt: consumedAt ? new Date(consumedAt) : null,
						blockedAt: blockedAt ? new Date(blockedAt) : null,
					},
					$setOnInsert: { _id: id },
				},
				// The row begins again with each code, so its creation time is written too (Mongoose keeps it otherwise).
				{ upsert: true, returnDocument: 'after', timestamps: false, overwriteImmutable: true },
			)
				.select('+codeHash')
				.lean<OtpChallengeDoc>()
				.exec();
			return toChallenge(doc as OtpChallengeDoc);
		};
		try {
			return await write();
		} catch (error) {
			if ((error as { code?: number }).code !== 11000) throw error;
			return write();
		}
	}

	async incrementAttempts(challengeId: string): Promise<number> {
		const doc = await OtpChallengeModel.findOneAndUpdate(
			{ _id: challengeId },
			{ $inc: { attempts: 1 } },
			{ returnDocument: 'after' },
		)
			.lean<OtpChallengeDoc>()
			.exec();
		return doc?.attempts ?? 0;
	}

	/**
	 * Atomic single-use consumption. The `consumedAt: null` condition is what makes two
	 * concurrent verifications of the same code impossible — the second matches nothing
	 * and gets `false`. The code's hash is matched too, so an older code is never spent as the newer
	 * one that replaced it.
	 */
	async consume(challengeId: string, provenCodeHash: string, at: string): Promise<boolean> {
		const result = await OtpChallengeModel.updateOne(
			{ _id: challengeId, codeHash: provenCodeHash, consumedAt: null },
			{ $set: { consumedAt: new Date(at) } },
		).exec();
		return result.modifiedCount === 1;
	}

	/**
	 * Marks the challenges blocked AND consumed: blocked says why for whoever reads the row later,
	 * and consumed is what every verify path already refuses — and what releases the one-active
	 * slot, so the address's next owner can be sent a code at once.
	 */
	async revokeOpenFor(input: { userId: string; identifiers: string[] }, at: string): Promise<number> {
		const when = new Date(at);
		const result = await OtpChallengeModel.updateMany(
			{ consumedAt: null, $or: [{ userId: input.userId }, { identifier: { $in: input.identifiers } }] },
			{ $set: { consumedAt: when, blockedAt: when } },
			{ session: sessionFrom() },
		).exec();
		return result.modifiedCount;
	}

	async deleteExpired(now: string): Promise<number> {
		const result = await OtpChallengeModel.deleteMany({ expiresAt: { $lte: new Date(now) } }).exec();
		return result.deletedCount ?? 0;
	}
}

function toOAuthState(doc: OAuthStateDoc): OAuthState {
	return {
		id: doc._id,
		provider: doc.provider as OAuthState['provider'],
		audience: doc.audience as OAuthState['audience'],
		stateHash: doc.stateHash,
		nonceHash: doc.nonceHash ?? null,
		codeVerifierHash: doc.codeVerifierHash ?? null,
		redirectAfterLogin: doc.redirectAfterLogin ?? null,
		guestCartId: doc.guestCartId ?? null,
		ipHash: doc.ipHash ?? null,
		userAgentHash: doc.userAgentHash ?? null,
		createdAt: isoRequired(doc.createdAt),
		expiresAt: isoRequired(doc.expiresAt),
		consumedAt: iso(doc.consumedAt),
	};
}

export class MongoOAuthStateRepository implements OAuthStateRepository {
	async create(state: OAuthState): Promise<OAuthState> {
		const { id, createdAt, expiresAt, consumedAt, ...rest } = state;
		await OAuthStateModel.create([
			{
				_id: id,
				...rest,
				createdAt: new Date(createdAt),
				expiresAt: new Date(expiresAt),
				consumedAt: consumedAt ? new Date(consumedAt) : null,
			},
		]);
		return state;
	}

	/** Single-use: the state is returned and marked consumed in one atomic step. */
	async consume(stateValue: string): Promise<OAuthState | null> {
		const doc = await OAuthStateModel.findOneAndUpdate(
			{ stateHash: stateValue, consumedAt: null, expiresAt: { $gt: new Date() } },
			{ $set: { consumedAt: new Date() } },
			{ returnDocument: 'after' },
		)
			.select('+stateHash +nonceHash +codeVerifierHash')
			.lean<OAuthStateDoc>()
			.exec();
		return doc ? toOAuthState(doc) : null;
	}

	async deleteExpired(now: string): Promise<number> {
		const result = await OAuthStateModel.deleteMany({ expiresAt: { $lte: new Date(now) } }).exec();
		return result.deletedCount ?? 0;
	}
}

type ResetTokenLean = {
	_id: string;
	userId: string;
	tokenHash: string;
	audience: string;
	ipHash: string | null;
	userAgentHash: string | null;
	createdAt: Date;
	expiresAt: Date;
	consumedAt: Date | null;
	purpose?: string | null;
	channel?: string | null;
	sentTo?: string | null;
	usableUntil?: Date | null;
};

const toResetToken = (doc: ResetTokenLean): PasswordResetToken => ({
	id: doc._id,
	userId: doc.userId,
	tokenHash: doc.tokenHash,
	audience: doc.audience as PasswordResetToken['audience'],
	ipHash: doc.ipHash ?? null,
	userAgentHash: doc.userAgentHash ?? null,
	createdAt: isoRequired(doc.createdAt),
	expiresAt: isoRequired(doc.expiresAt),
	consumedAt: iso(doc.consumedAt),
	// Rows written before 23 Dec 2026 have neither: they are reset links usable until their TTL.
	purpose: (doc.purpose ?? 'password_reset') as PasswordResetToken['purpose'],
	channel: (doc.channel ?? null) as PasswordResetToken['channel'],
	sentTo: doc.sentTo ?? null,
	usableUntil: iso(doc.usableUntil ?? null),
});

/**
 * Still usable at `at`: before its own usable time, or (a row with none) before its TTL. `usableUntil: null` also
 * matches rows written before the field existed.
 */
const usableAt = (at: Date) => ({
	$or: [{ usableUntil: { $gt: at } }, { usableUntil: null, expiresAt: { $gt: at } }],
});

export class MongoPasswordResetTokenRepository implements PasswordResetTokenRepository {
	async create(token: PasswordResetToken): Promise<PasswordResetToken> {
		const { id, createdAt, expiresAt, consumedAt, usableUntil, ...rest } = token;
		await PasswordResetTokenModel.create(
			[
				{
					_id: id,
					...rest,
					createdAt: new Date(createdAt),
					expiresAt: new Date(expiresAt),
					consumedAt: consumedAt ? new Date(consumedAt) : null,
					usableUntil: usableUntil ? new Date(usableUntil) : null,
				},
			],
			{ session: sessionFrom() },
		);
		return token;
	}

	/** Spends a password-reset link once; an activation link never resets a password. */
	async consume(tokenHash: string, at: string): Promise<PasswordResetToken | null> {
		const when = new Date(at);
		const doc = await PasswordResetTokenModel.findOneAndUpdate(
			{ tokenHash, consumedAt: null, purpose: { $ne: 'activation' }, ...usableAt(when) },
			{ $set: { consumedAt: when } },
			{ returnDocument: 'after', session: sessionFrom() },
		)
			.select('+tokenHash')
			.lean<ResetTokenLean>()
			.exec();
		return doc ? toResetToken(doc) : null;
	}

	async findByHash(tokenHash: string): Promise<PasswordResetToken | null> {
		const doc = await PasswordResetTokenModel.findOne({ tokenHash }, null, { session: sessionFrom() })
			.select('+tokenHash')
			.lean<ResetTokenLean>()
			.exec();
		return doc ? toResetToken(doc) : null;
	}

	/**
	 * Claims an activation link in one conditional write (inside the caller's transaction): only while unused and
	 * usable, so two presses, two devices or two servers end with one claim.
	 */
	async claimActivation(tokenHash: string, at: string): Promise<PasswordResetToken | null> {
		const when = new Date(at);
		const doc = await PasswordResetTokenModel.findOneAndUpdate(
			{ tokenHash, purpose: 'activation', consumedAt: null, ...usableAt(when) },
			{ $set: { consumedAt: when } },
			{ returnDocument: 'after', session: sessionFrom() },
		)
			.select('+tokenHash')
			.lean<ResetTokenLean>()
			.exec();
		return doc ? toResetToken(doc) : null;
	}

	/**
	 * Ends a customer's other activation links still usable: `used` spends them (activating ends the copy sent by the
	 * other channel, which then reads "already used"), `expired` ends their usable time (a newer link was sent, so the
	 * older one reads "expired"). The rows stay until their TTL.
	 */
	async endActivations(userId: string, at: string, how: 'used' | 'expired', exceptId?: string): Promise<number> {
		const when = new Date(at);
		const result = await PasswordResetTokenModel.updateMany(
			{
				userId,
				purpose: 'activation',
				consumedAt: null,
				...usableAt(when),
				...(exceptId ? { _id: { $ne: exceptId } } : {}),
			},
			{ $set: how === 'used' ? { consumedAt: when } : { usableUntil: when } },
			{ session: sessionFrom() },
		).exec();
		return result.modifiedCount;
	}

	async expireAllForUser(userId: string, at: string): Promise<number> {
		const when = new Date(at);
		const result = await PasswordResetTokenModel.updateMany(
			{ userId, consumedAt: null, ...usableAt(when) },
			{ $set: { usableUntil: when } },
			{ session: sessionFrom() },
		).exec();
		return result.modifiedCount;
	}

	/** Spent rather than deleted, so the row still shows what existed until its TTL removes it. */
	async revokeAllForUser(userId: string, at: string): Promise<number> {
		const result = await PasswordResetTokenModel.updateMany(
			{ userId, consumedAt: null },
			{ $set: { consumedAt: new Date(at) } },
			{ session: sessionFrom() },
		).exec();
		return result.modifiedCount;
	}

	async deleteExpired(now: string): Promise<number> {
		const result = await PasswordResetTokenModel.deleteMany({ expiresAt: { $lte: new Date(now) } }).exec();
		return result.deletedCount ?? 0;
	}
}

type VerificationTokenLean = {
	_id: string;
	userId: string;
	emailNormalized: string;
	tokenHash: string;
	createdAt: Date;
	expiresAt: Date;
	consumedAt: Date | null;
	usableUntil?: Date | null;
};

const toVerificationToken = (doc: VerificationTokenLean): EmailVerificationToken => ({
	id: doc._id,
	userId: doc.userId,
	emailNormalized: doc.emailNormalized,
	tokenHash: doc.tokenHash,
	createdAt: isoRequired(doc.createdAt),
	expiresAt: isoRequired(doc.expiresAt),
	consumedAt: iso(doc.consumedAt),
	usableUntil: iso(doc.usableUntil ?? null),
});

export class MongoEmailVerificationTokenRepository implements EmailVerificationTokenRepository {
	async create(token: EmailVerificationToken): Promise<EmailVerificationToken> {
		const { id, createdAt, expiresAt, consumedAt, usableUntil, ...rest } = token;
		await EmailVerificationTokenModel.create([
			{
				_id: id,
				...rest,
				createdAt: new Date(createdAt),
				expiresAt: new Date(expiresAt),
				consumedAt: consumedAt ? new Date(consumedAt) : null,
				usableUntil: usableUntil ? new Date(usableUntil) : null,
			},
		]);
		return token;
	}

	async consume(tokenHash: string, at: string): Promise<EmailVerificationToken | null> {
		const when = new Date(at);
		const doc = await EmailVerificationTokenModel.findOneAndUpdate(
			{ tokenHash, consumedAt: null, ...usableAt(when) },
			{ $set: { consumedAt: when } },
			{ returnDocument: 'after', session: sessionFrom() },
		)
			.select('+tokenHash')
			.lean<VerificationTokenLean>()
			.exec();
		return doc ? toVerificationToken(doc) : null;
	}

	async findByHash(tokenHash: string): Promise<EmailVerificationToken | null> {
		const doc = await EmailVerificationTokenModel.findOne({ tokenHash })
			.select('+tokenHash')
			.lean<VerificationTokenLean>()
			.exec();
		return doc ? toVerificationToken(doc) : null;
	}

	async expireAllForUser(userId: string, at: string): Promise<number> {
		const when = new Date(at);
		const result = await EmailVerificationTokenModel.updateMany(
			{ userId, consumedAt: null, ...usableAt(when) },
			{ $set: { usableUntil: when } },
			{ session: sessionFrom() },
		).exec();
		return result.modifiedCount;
	}

	/** Spent rather than deleted, so the row still shows what existed until its TTL removes it. */
	async revokeAllForUser(userId: string, at: string): Promise<number> {
		const result = await EmailVerificationTokenModel.updateMany(
			{ userId, consumedAt: null },
			{ $set: { consumedAt: new Date(at) } },
			{ session: sessionFrom() },
		).exec();
		return result.modifiedCount;
	}

	async deleteExpired(now: string): Promise<number> {
		const result = await EmailVerificationTokenModel.deleteMany({ expiresAt: { $lte: new Date(now) } }).exec();
		return result.deletedCount ?? 0;
	}
}

type AdminInviteLean = {
	_id: string;
	emailNormalized: string;
	role: string;
	permissions: string[];
	roleId?: string | null;
	extras?: string[];
	places?: AdminInvite['places'];
	firstName?: string | null;
	surname?: string | null;
	staffId?: string | null;
	invitedByUserId: string;
	tokenHash: string;
	createdAt: Date;
	expiresAt: Date;
	acceptedAt: Date | null;
	revokedAt: Date | null;
};

const toInvite = (doc: AdminInviteLean): AdminInvite => ({
	id: doc._id,
	emailNormalized: doc.emailNormalized,
	role: doc.role as AdminInvite['role'],
	permissions: doc.permissions ?? [],
	// Rows from before the Users and Roles build carry none of these.
	roleId: doc.roleId ?? null,
	extras: doc.extras ?? [],
	places: doc.places ?? null,
	firstName: doc.firstName ?? null,
	surname: doc.surname ?? null,
	staffId: doc.staffId ?? null,
	invitedByUserId: doc.invitedByUserId,
	tokenHash: doc.tokenHash,
	createdAt: isoRequired(doc.createdAt),
	expiresAt: isoRequired(doc.expiresAt),
	acceptedAt: iso(doc.acceptedAt),
	revokedAt: iso(doc.revokedAt),
});

export class MongoAdminInviteRepository implements AdminInviteRepository {
	async findById(inviteId: string, context?: TransactionContext): Promise<AdminInvite | null> {
		const doc = await AdminInviteModel.findById(inviteId)
			.select('+tokenHash')
			.session(within(context) ?? null)
			.lean<AdminInviteLean>()
			.exec();
		return doc ? toInvite(doc) : null;
	}

	async findByTokenHash(tokenHash: string): Promise<AdminInvite | null> {
		const doc = await AdminInviteModel.findOne({ tokenHash }).select('+tokenHash').lean<AdminInviteLean>().exec();
		return doc ? toInvite(doc) : null;
	}

	async listPending(context?: TransactionContext): Promise<AdminInvite[]> {
		const docs = await AdminInviteModel.find({ acceptedAt: null, revokedAt: null })
			.select('+tokenHash')
			.session(within(context) ?? null)
			.lean<AdminInviteLean[]>()
			.exec();
		return docs.map(toInvite);
	}

	async create(invite: AdminInvite, context?: TransactionContext): Promise<AdminInvite> {
		const { id, createdAt, expiresAt, acceptedAt, revokedAt, ...rest } = invite;
		try {
			await AdminInviteModel.create(
				[
					{
						_id: id,
						...rest,
						createdAt: new Date(createdAt),
						expiresAt: new Date(expiresAt),
						acceptedAt: acceptedAt ? new Date(acceptedAt) : null,
						revokedAt: revokedAt ? new Date(revokedAt) : null,
					},
				],
				{ session: within(context) },
			);
		} catch (error) {
			// The unique index on waiting rows per address: the only collision this insert can meet besides its own id.
			if (isDuplicateKeyError(error)) throw new InvitePendingError(invite.emailNormalized);
			throw error;
		}
		return invite;
	}

	async consume(tokenHash: string, at: string, context?: TransactionContext): Promise<AdminInvite | null> {
		const doc = await AdminInviteModel.findOneAndUpdate(
			{ tokenHash, acceptedAt: null, revokedAt: null, expiresAt: { $gt: new Date(at) } },
			{ $set: { acceptedAt: new Date(at) } },
			{ returnDocument: 'after', session: within(context) },
		)
			.select('+tokenHash')
			.lean<AdminInviteLean>()
			.exec();
		return doc ? toInvite(doc) : null;
	}

	/** Only an invitation still waiting: a second press, or a press after acceptance, changes nothing. */
	async revoke(inviteId: string, at: string, context?: TransactionContext): Promise<boolean> {
		const result = await AdminInviteModel.updateOne(
			{ _id: inviteId, acceptedAt: null, revokedAt: null },
			{ $set: { revokedAt: new Date(at) } },
			{ session: within(context) },
		).exec();
		return result.modifiedCount === 1;
	}
}

/** MongoDB duplicate-key error. */
const DUPLICATE_KEY = 11000;

function isDuplicateKeyError(error: unknown): boolean {
	return typeof error === 'object' && error !== null && (error as { code?: number }).code === DUPLICATE_KEY;
}

export class MongoAuthRateLimitRepository implements AuthRateLimitRepository {
	/**
	 * One atomic upsert: increment the counter and, only on insert, stamp the window.
	 * Read-then-write here would let two parallel attempts each see the old count and
	 * both slip under the limit.
	 *
	 * The retry is NOT optional. Concurrent upserts that all miss the document race to
	 * insert it, and MongoDB raises E11000 for the losers rather than converting them to
	 * updates — documented driver behaviour that the application must handle. Without
	 * this, five simultaneous login attempts would surface as 500s instead of being rate
	 * limited, which is precisely the moment the limiter is supposed to work. The retry
	 * always succeeds because the row now exists, so the second call takes the update path.
	 */
	async hit(key: string, windowSeconds: number, now: string): Promise<number> {
		const at = new Date(now);
		const [scope = 'ip', action = 'login'] = key.split(':');

		const increment = (allowUpsert: boolean) =>
			AuthRateLimitModel.findOneAndUpdate(
				{ _id: key },
				{
					$inc: { count: 1 },
					$set: { lastSeenAt: at },
					...(allowUpsert
						? {
								$setOnInsert: {
									key,
									firstSeenAt: at,
									expiresAt: new Date(at.getTime() + windowSeconds * 1000),
									// Key layout is `<scope>:<action>:<hash>`; parsed back for reporting.
									scope,
									action,
									blockedUntil: null,
								},
							}
						: {}),
				},
				{ upsert: allowUpsert, returnDocument: 'after' },
			)
				.lean<{ count: number }>()
				.exec();

		try {
			const doc = await increment(true);
			return doc?.count ?? 1;
		} catch (error) {
			if (!isDuplicateKeyError(error)) throw error;
			const doc = await increment(false);
			return doc?.count ?? 1;
		}
	}

	/**
	 * Reads the window counter without advancing it.
	 *
	 * The expiry is checked in application code as well as by the TTL index, because TTL
	 * deletion is asynchronous — Mongo sweeps roughly once a minute — and a counter that
	 * lingers past its window would keep refusing a caller whose budget has already reset.
	 */
	async peek(key: string, now: string): Promise<number> {
		const doc = await AuthRateLimitModel.findById(key).lean<{ count: number; expiresAt: Date | null }>().exec();
		if (!doc) return 0;
		if (doc.expiresAt && doc.expiresAt.getTime() <= new Date(now).getTime()) return 0;
		return doc.count;
	}

	async reset(key: string): Promise<void> {
		await AuthRateLimitModel.deleteOne({ key }).exec();
	}

	/**
	 * One conditional write: the row is matched only while its window still has room (or has run out, which starts a
	 * new one), and the same write counts this call. A row that is full does not match, so the upsert tries to insert
	 * a second row under the same `_id` and the database refuses it: that duplicate-key answer IS "the budget is
	 * spent". No read comes before the write, so a burst gets exactly `max`.
	 *
	 * The update is a pipeline so the count and the window are worked out from the row as it is at the moment of the
	 * write. On insert the row does not exist yet and every `$ifNull` falls to its start value.
	 */
	async take(
		key: string,
		max: number,
		windowSeconds: number,
		now: string,
	): Promise<{ allowed: boolean; count: number }> {
		const at = new Date(now);
		const until = new Date(at.getTime() + windowSeconds * 1000);
		const [scope = 'ip', action = 'login'] = key.split(':');
		// The window in the row is over (the TTL sweep is about a minute behind), or there is no row yet.
		const expired = { $lte: [{ $ifNull: ['$expiresAt', at] }, at] };
		// The row it wrote, always: an upsert that asks for the row after the write has one to give.
		const attempt = async () => {
			const written = await AuthRateLimitModel.findOneAndUpdate(
				{ _id: key, $or: [{ count: { $lt: max } }, { expiresAt: { $lte: at } }] },
				[
					{
						$set: {
							key,
							scope: { $ifNull: ['$scope', scope] },
							action: { $ifNull: ['$action', action] },
							blockedUntil: { $ifNull: ['$blockedUntil', null] },
							count: { $cond: [expired, 1, { $add: [{ $ifNull: ['$count', 0] }, 1] }] },
							firstSeenAt: { $cond: [expired, at, '$firstSeenAt'] },
							lastSeenAt: at,
							expiresAt: { $cond: [expired, until, '$expiresAt'] },
						},
					},
				],
				{ upsert: true, returnDocument: 'after', updatePipeline: true },
			)
				.lean<{ count: number }>()
				.exec();
			return (written as { count: number }).count;
		};

		try {
			return { allowed: true, count: await attempt() };
		} catch (error) {
			if (!isDuplicateKeyError(error)) throw error;
		}
		// Refused by the duplicate key. Either the budget is spent, or this call lost the race to insert the first row
		// of the window: one more try tells the two apart, and it can only take if there is room.
		try {
			return { allowed: true, count: await attempt() };
		} catch (error) {
			if (!isDuplicateKeyError(error)) throw error;
			return { allowed: false, count: max };
		}
	}

	/**
	 * One conditional write: the row is matched only while its window is still running and it holds a count, and the
	 * same write takes one off. A window that has run out is left for the next `take` to start again.
	 */
	async giveBack(key: string, now: string): Promise<void> {
		await AuthRateLimitModel.updateOne(
			{ _id: key, count: { $gt: 0 }, expiresAt: { $gt: new Date(now) } },
			{ $inc: { count: -1 } },
		).exec();
	}
}

type CustomerAuthLean = {
	_id: string;
	email: string | null;
	phone: string | null;
	emailVerified: boolean;
	status: string;
	tokenVersion: number;
	failedLoginAttempts: number;
};

type AdminUserAuthLean = {
	_id: string;
	email: string | null;
	emailVerified: boolean;
	username: string | null;
	staffId?: string | null;
	displayName?: string;
	firstName?: string | null;
	surname?: string | null;
	updatedAt?: Date;
	role: string;
	status: string;
	preferredLoginMethod: string;
	permissions: string[];
	tokenVersion: number;
	permissionsVersion: number;
	failedLoginAttempts: number;
};

type PinCredentialLean = {
	pinHash: string | null;
	failedPinAttempts: number;
	pinLockedUntil: Date | null;
	pinRevalidationRequiredAt: Date | null;
};

const toCustomerAuthState = (doc: CustomerAuthLean, passwordHash: string | null): CustomerAuthState => ({
	id: doc._id,
	email: doc.email ?? null,
	emailVerified: doc.emailVerified ?? false,
	status: doc.status as CustomerAuthState['status'],
	passwordHash,
	tokenVersion: doc.tokenVersion ?? 0,
	failedLoginAttempts: doc.failedLoginAttempts ?? 0,
});

const toAdminUserAuthState = (
	doc: AdminUserAuthLean,
	passwordHash: string | null,
	pin: PinCredentialLean | null,
): AdminUserAuthState => ({
	id: doc._id,
	email: doc.email ?? null,
	emailVerified: doc.emailVerified ?? false,
	username: doc.username ?? null,
	staffId: doc.staffId ?? null,
	role: doc.role as AdminUserAuthState['role'],
	status: doc.status as AdminUserAuthState['status'],
	passwordHash,
	pinHash: pin?.pinHash ?? null,
	// Same rule as `toAdminUser`: without a PIN the only method left is the password.
	preferredLoginMethod: pin?.pinHash
		? ((doc.preferredLoginMethod as AdminUserAuthState['preferredLoginMethod']) ?? 'password')
		: 'password',
	permissions: doc.permissions ?? [],
	tokenVersion: doc.tokenVersion ?? 0,
	permissionsVersion: doc.permissionsVersion ?? 0,
	failedLoginAttempts: doc.failedLoginAttempts ?? 0,
	failedPinAttempts: pin?.failedPinAttempts ?? 0,
	pinLockedUntil: pin?.pinLockedUntil ? new Date(pin.pinLockedUntil).toISOString() : null,
	pinRevalidationRequiredAt: pin?.pinRevalidationRequiredAt
		? new Date(pin.pinRevalidationRequiredAt).toISOString()
		: null,
});

async function loadPinCredential(adminUserId: string): Promise<PinCredentialLean | null> {
	const doc = await PinCredentialModel.findById(pinCredentialId(adminUserId), null, { session: sessionFrom() })
		.select('+pinHash')
		.lean<PinCredentialLean>()
		.exec();
	return doc ?? null;
}

/**
 * What `holdForSignIn` finds and writes. The row's own save counter goes up: a write that changes nothing would not be
 * noticed by a password change or a switch-off running beside it. The day the row was last changed stays as it was.
 */
const provedAgainst = (id: string, tokenVersion: number) => ({
	_id: id,
	status: 'active',
	// An account saved before the version was kept counts as version 0.
	tokenVersion: tokenVersion === 0 ? { $in: [0, null] } : tokenVersion,
});
const HOLD = { $inc: { __v: 1 } };

export class MongoCustomerAuthRepository implements CustomerAuthRepository {
	async findAuthStateById(customerId: string): Promise<CustomerAuthState | null> {
		const doc = await CustomerModel.findById(customerId, null, { session: sessionFrom() })
			.lean<CustomerAuthLean>()
			.exec();
		if (!doc) return null;
		return toCustomerAuthState(doc, await loadPasswordHash('customer', customerId));
	}

	/**
	 * One query against whichever column the identifier is shaped like.
	 *
	 * An `@` decides it. Querying BOTH columns for every attempt would let somebody discover
	 * that a string is a registered phone by typing it into the email box — a small leak, and
	 * an entirely avoidable one. A phone's two spellings are in that one query too, never in a
	 * second one that only some numbers need.
	 */
	async findAuthStateByIdentifier(identifier: string, typed = identifier): Promise<CustomerAuthState | null> {
		const trimmed = identifier.trim();
		const address = trimmed.includes('@')
			? { email: trimmed.toLowerCase() }
			: { phone: { $in: [trimmed, typed.trim()] } };
		const filter = { ...address, status: { $in: UNIQUENESS_HOLDING_STATUSES } };

		const doc = heldAs(trimmed, await CustomerModel.find(filter).lean<CustomerAuthLean[]>().exec());
		if (!doc) return null;
		return toCustomerAuthState(doc, await loadPasswordHash('customer', doc._id));
	}

	async findAuthStateByEmail(emailNormalized: string): Promise<CustomerAuthState | null> {
		const doc = await CustomerModel.findOne({
			email: emailNormalized,
			status: { $in: UNIQUENESS_HOLDING_STATUSES },
		})
			.session(sessionFrom() ?? null)
			.lean<CustomerAuthLean>()
			.exec();
		if (!doc) return null;
		return toCustomerAuthState(doc, await loadPasswordHash('customer', doc._id));
	}

	async setPasswordHash(customerId: string, passwordHash: string): Promise<void> {
		await upsertPasswordCredential('customer', customerId, passwordHash);
		await CustomerModel.updateOne(
			{ _id: customerId },
			{ $set: { failedLoginAttempts: 0 }, $inc: { tokenVersion: 1 } },
			{ session: sessionFrom() },
		).exec();
	}

	/** The proved address is part of the match, so an account that has moved on is left as it is. */
	async markEmailVerified(customerId: string, provenEmail: string): Promise<boolean> {
		const result = await CustomerModel.updateOne(
			{ _id: customerId, email: provenEmail },
			{ $set: { emailVerified: true } },
			{ session: sessionFrom() },
		).exec();
		return result.matchedCount === 1;
	}

	async markPhoneVerified(customerId: string, provenPhone: string): Promise<boolean> {
		const result = await CustomerModel.updateOne(
			{ _id: customerId, phone: provenPhone },
			{ $set: { phoneVerified: true } },
			{ session: sessionFrom() },
		).exec();
		return result.matchedCount === 1;
	}

	/**
	 * Joins an open transaction through the async context, and translates a lost race.
	 *
	 * `sessionFrom()` is called with no argument on purpose. The port takes no `context`, because
	 * no caller has one to give: the contact-change flow opens its transaction around this call
	 * and the audit row that must commit WITH it, and `AsyncLocalStorage` carries the session
	 * down. Adding a parameter nothing passes would be surface invented for symmetry — it can be
	 * added without breaking anything the day a caller genuinely holds a context.
	 */
	async moveToProvenEmail(customerId: string, move: { from: string | null; to: string }): Promise<boolean> {
		try {
			const result = await CustomerModel.updateOne(
				{ _id: customerId, email: move.from },
				{ $set: { email: move.to, emailVerified: true } },
				{ session: sessionFrom() },
			).exec();
			return result.matchedCount === 1;
		} catch (error) {
			throw asDuplicateIdentifier(error) ?? error;
		}
	}

	/** Transaction-joining and race-translating for the same reasons as its email counterpart. */
	async moveToProvenPhone(customerId: string, move: { from: string | null; to: string }): Promise<boolean> {
		try {
			const result = await CustomerModel.updateOne(
				{ _id: customerId, phone: move.from },
				{ $set: { phone: move.to, phoneVerified: true } },
				{ session: sessionFrom() },
			).exec();
			return result.matchedCount === 1;
		} catch (error) {
			throw asDuplicateIdentifier(error) ?? error;
		}
	}

	async setStatus(customerId: string, status: CustomerStatus): Promise<void> {
		await CustomerModel.updateOne({ _id: customerId }, { $set: { status } }, { session: sessionFrom() }).exec();
	}

	async holdForSignIn(customerId: string, tokenVersion: number, context?: TransactionContext): Promise<boolean> {
		const result = await CustomerModel.updateOne(provedAgainst(customerId, tokenVersion), HOLD, {
			session: sessionFrom(context),
			timestamps: false,
		}).exec();
		return result.matchedCount === 1;
	}

	async activatePending(customerId: string, at: string): Promise<boolean> {
		const result = await CustomerModel.updateOne(
			{ _id: customerId, status: 'pending' },
			{ $set: { status: 'active', activatedAt: new Date(at) } },
			{ session: sessionFrom() },
		).exec();
		return result.modifiedCount === 1;
	}

	async bumpTokenVersion(customerId: string): Promise<number> {
		const doc = await CustomerModel.findOneAndUpdate(
			{ _id: customerId },
			{ $inc: { tokenVersion: 1 } },
			{ returnDocument: 'after' },
		)
			.lean<{ tokenVersion: number }>()
			.exec();
		return doc?.tokenVersion ?? 0;
	}

	/** Signing in changes nothing of what staff edit, so `updatedAt` stays: their open form is not an older copy by it. */
	async recordSuccessfulLogin(customerId: string, at: string): Promise<void> {
		await CustomerModel.updateOne(
			{ _id: customerId },
			{ $set: { lastLoginAt: new Date(at), failedLoginAttempts: 0 } },
			{ session: sessionFrom(), timestamps: false },
		).exec();
	}
}

export class MongoAdminUserAuthRepository implements AdminUserAuthRepository {
	async findAuthStateById(adminUserId: string): Promise<AdminUserAuthState | null> {
		const doc = await AdminUserModel.findById(adminUserId, null, { session: sessionFrom() })
			.lean<AdminUserAuthLean>()
			.exec();
		if (!doc) return null;
		// One after the other: read inside a step, which takes one command at a time.
		const passwordHash = await loadPasswordHash('admin_user', adminUserId);
		return toAdminUserAuthState(doc, passwordHash, await loadPinCredential(adminUserId));
	}

	/**
	 * Admin login sends one field that may be an email, a staff ID or an older username. A staff ID is never given
	 * equal to another account's username or email (`MongoStaffIdReservationRepository.signInNameTaken`), and no new
	 * usernames are taken, so at most one account answers; the sort only makes the answer the same every time for
	 * accounts made before that held.
	 */
	async findAuthStateByIdentifier(identifier: string): Promise<AdminUserAuthState | null> {
		const doc = await AdminUserModel.findOne({
			$or: [{ email: identifier }, { staffId: identifier }, { username: identifier }],
		})
			.sort({ _id: 1 })
			.lean<AdminUserAuthLean>()
			.exec();
		if (!doc) return null;
		const [passwordHash, pin] = await Promise.all([
			loadPasswordHash('admin_user', doc._id),
			loadPinCredential(doc._id),
		]);
		return toAdminUserAuthState(doc, passwordHash, pin);
	}

	/**
	 * Changing a password invalidates every existing access token in the same write —
	 * a stolen token must not outlive the credential it was minted from.
	 */
	async setPasswordHash(adminUserId: string, passwordHash: string, context?: TransactionContext): Promise<void> {
		// The credential write joins an open transaction by itself (`upsertPasswordCredential`); the account's own row
		// joins it when the caller hands the context over, as accepting an invitation does for an account it has just
		// made in that transaction.
		await upsertPasswordCredential('admin_user', adminUserId, passwordHash);
		await AdminUserModel.updateOne(
			{ _id: adminUserId },
			{ $set: { failedLoginAttempts: 0 }, $inc: { tokenVersion: 1 } },
			{ session: within(context) },
		).exec();
	}

	async findStanding(adminUserId: string, context?: TransactionContext): Promise<AdminUserStanding | null> {
		const doc = await AdminUserModel.findById(adminUserId)
			.select({
				email: 1,
				role: 1,
				status: 1,
				staffId: 1,
				displayName: 1,
				firstName: 1,
				surname: 1,
				updatedAt: 1,
			})
			.session(within(context) ?? null)
			.lean<AdminUserAuthLean>()
			.exec();
		if (!doc) return null;
		return {
			id: doc._id,
			role: doc.role as AdminUserStanding['role'],
			status: doc.status as AdminUserStatus,
			email: doc.email ?? null,
			staffId: doc.staffId ?? null,
			displayName: doc.displayName?.trim() || null,
			firstName: doc.firstName ?? null,
			surname: doc.surname ?? null,
			updatedAt: doc.updatedAt?.toISOString() ?? null,
		};
	}

	async activeAmong(adminUserIds: readonly string[], context?: TransactionContext): Promise<string[]> {
		if (!adminUserIds.length) return [];
		const docs = await AdminUserModel.find({ _id: { $in: [...adminUserIds] }, status: 'active' })
			.select({ _id: 1 })
			.session(within(context) ?? null)
			.lean<{ _id: string }[]>()
			.exec();
		return docs.map((doc) => doc._id);
	}

	/** The level and the permission version in one write, so no token minted for the old level survives it. */
	async setLevel(
		adminUserId: string,
		level: AdminUserAuthState['role'],
		context?: TransactionContext,
	): Promise<void> {
		await AdminUserModel.updateOne(
			{ _id: adminUserId },
			{ $set: { role: level }, $inc: { permissionsVersion: 1 } },
			{ session: within(context) },
		).exec();
	}

	async holdForSignIn(
		adminUserId: string,
		tokenVersion: number,
		context?: TransactionContext,
	): Promise<Pick<AdminUserAuthState, 'role' | 'permissionsVersion'> | null> {
		const doc = await AdminUserModel.findOneAndUpdate(provedAgainst(adminUserId, tokenVersion), HOLD, {
			returnDocument: 'after',
			session: sessionFrom(context),
			timestamps: false,
		})
			.lean<AdminUserAuthLean>()
			.exec();
		return doc && { role: doc.role as AdminUserAuthState['role'], permissionsVersion: doc.permissionsVersion ?? 0 };
	}

	async changeStatus(
		adminUserId: string,
		from: AdminUserStatus,
		to: AdminUserStatus,
		context?: TransactionContext,
	): Promise<boolean> {
		const result = await AdminUserModel.updateOne(
			{ _id: adminUserId, status: from },
			{ $set: { status: to } },
			{ session: within(context) },
		).exec();
		return result.modifiedCount === 1;
	}

	async bumpPermissionsVersions(adminUserIds: readonly string[], context?: TransactionContext): Promise<number> {
		if (!adminUserIds.length) return 0;
		const result = await AdminUserModel.updateMany(
			{ _id: { $in: [...adminUserIds] } },
			{ $inc: { permissionsVersion: 1 } },
			{ session: within(context) },
		).exec();
		return result.modifiedCount;
	}

	/**
	 * One pipeline write on the PIN's own record. It matches only while PIN use is not locked (no lock, or a lock that
	 * has run out, which also starts the count again), adds this attempt, and sets the lock in the same write when the
	 * attempt is the one that reaches `maxAttempts`. No read comes first, so guesses sent together on any number of
	 * API copies are let through to the check exactly `maxAttempts` times between them.
	 */
	async reservePinAttempt(input: {
		adminUserId: string;
		maxAttempts: number;
		lockUntil: string;
		now: string;
	}): Promise<number | null> {
		const now = new Date(input.now);
		const lockRanOut = {
			$and: [{ $ne: [{ $ifNull: ['$pinLockedUntil', null] }, null] }, { $lte: ['$pinLockedUntil', now] }],
		};
		const next = { $cond: [lockRanOut, 1, { $add: [{ $ifNull: ['$failedPinAttempts', 0] }, 1] }] };
		const doc = await PinCredentialModel.findOneAndUpdate(
			{
				_id: pinCredentialId(input.adminUserId),
				$or: [{ pinLockedUntil: null }, { pinLockedUntil: { $lte: now } }],
			},
			[
				{ $set: { failedPinAttempts: next } },
				{
					$set: {
						pinLockedUntil: {
							$cond: [
								{ $gte: ['$failedPinAttempts', input.maxAttempts] },
								new Date(input.lockUntil),
								null,
							],
						},
					},
				},
			],
			{ returnDocument: 'after', updatePipeline: true },
		)
			.lean<{ failedPinAttempts: number }>()
			.exec();
		return doc ? doc.failedPinAttempts : null;
	}

	async setPinHash(adminUserId: string, pinHash: string | null, context?: TransactionContext): Promise<void> {
		const id = pinCredentialId(adminUserId);
		if (pinHash === null) {
			await PinCredentialModel.deleteOne({ _id: id }, { session: within(context) }).exec();
			return;
		}
		await PinCredentialModel.updateOne(
			{ _id: id },
			{
				$set: {
					adminUserId,
					pinHash,
					failedPinAttempts: 0,
					pinLockedUntil: null,
				},
				$setOnInsert: { _id: id, pinRevalidationRequiredAt: null },
			},
			{ upsert: true, session: within(context) },
		).exec();
	}

	async setPreferredLoginMethod(
		adminUserId: string,
		method: 'password' | 'pin',
		context?: TransactionContext,
	): Promise<void> {
		await AdminUserModel.updateOne(
			{ _id: adminUserId },
			{ $set: { preferredLoginMethod: method } },
			{ session: within(context) },
		).exec();
	}

	async markEmailVerified(adminUserId: string, emailNormalized: string): Promise<void> {
		await AdminUserModel.updateOne(
			{ _id: adminUserId },
			{ $set: { emailVerified: true, email: emailNormalized } },
		).exec();
	}

	async setStatus(adminUserId: string, status: AdminUserStatus): Promise<void> {
		await AdminUserModel.updateOne({ _id: adminUserId }, { $set: { status } }).exec();
	}

	async bumpTokenVersion(adminUserId: string, context?: TransactionContext): Promise<number> {
		const doc = await AdminUserModel.findOneAndUpdate(
			{ _id: adminUserId },
			{ $inc: { tokenVersion: 1 } },
			{ returnDocument: 'after', session: within(context) },
		)
			.lean<{ tokenVersion: number }>()
			.exec();
		return doc?.tokenVersion ?? 0;
	}

	async bumpPermissionsVersion(adminUserId: string, context?: TransactionContext): Promise<number> {
		const doc = await AdminUserModel.findOneAndUpdate(
			{ _id: adminUserId },
			{ $inc: { permissionsVersion: 1 } },
			{ returnDocument: 'after', session: within(context) },
		)
			.lean<{ permissionsVersion: number }>()
			.exec();
		return doc?.permissionsVersion ?? 0;
	}

	/** Signing in changes nothing of what others edit, so `updatedAt` stays: their open form is not an older copy by it. */
	async recordSuccessfulLogin(adminUserId: string, at: string, by: 'password' | 'pin'): Promise<void> {
		await AdminUserModel.updateOne(
			{ _id: adminUserId },
			{ $set: { lastLoginAt: new Date(at), failedLoginAttempts: 0 } },
			{ session: sessionFrom(), timestamps: false },
		).exec();
		if (by === 'pin') return;
		// A successful password login is exactly the proof a post-reset PIN suspension waits for.
		await PinCredentialModel.updateOne(
			{ _id: pinCredentialId(adminUserId) },
			{ $set: { failedPinAttempts: 0, pinLockedUntil: null, pinRevalidationRequiredAt: null } },
			{ session: sessionFrom() },
		).exec();
	}

	async recordFailedPinAttempt(adminUserId: string): Promise<number> {
		const doc = await PinCredentialModel.findOneAndUpdate(
			{ _id: pinCredentialId(adminUserId) },
			{ $inc: { failedPinAttempts: 1 } },
			{ returnDocument: 'after' },
		)
			.lean<{ failedPinAttempts: number }>()
			.exec();
		return doc?.failedPinAttempts ?? 0;
	}

	async lockPinUntil(adminUserId: string, until: string): Promise<void> {
		await PinCredentialModel.updateOne(
			{ _id: pinCredentialId(adminUserId) },
			{ $set: { pinLockedUntil: new Date(until) } },
		).exec();
	}

	async clearPinLock(adminUserId: string): Promise<void> {
		await PinCredentialModel.updateOne(
			{ _id: pinCredentialId(adminUserId) },
			{ $set: { pinLockedUntil: null, failedPinAttempts: 0 } },
		).exec();
	}

	async setPinRevalidationRequired(adminUserId: string, at: string | null): Promise<void> {
		await PinCredentialModel.updateOne(
			{ _id: pinCredentialId(adminUserId) },
			{ $set: { pinRevalidationRequiredAt: at ? new Date(at) : null } },
			{ session: sessionFrom() },
		).exec();
	}
}
