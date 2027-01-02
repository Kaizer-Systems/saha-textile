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

import type { TransactionContext } from './transaction-manager.port';

/** An operator's level and status, with the names a grant's audit row and checks need, and when it last changed. */
export interface AdminUserStanding {
	id: string;
	role: AdminUserAuthState['role'];
	status: AdminUserStatus;
	email: string | null;
	staffId: string | null;
	displayName: string | null;
	firstName: string | null;
	surname: string | null;
	/** The account's last change; signing in is none. Null on an account nobody has changed since it was brought in. */
	updatedAt: string | null;
}

/**
 * Server-side session store (`authSessions`).
 *
 * Every lookup is by HASH, never by the token itself — opaque refresh tokens are stored
 * hashed, so a database read cannot reveal a usable credential.
 *
 * `findByRefreshTokenHash` is what makes reuse detection possible: if a presented token
 * matches a session's PREVIOUS hash, the whole refresh family is compromised and
 * `revokeFamily` must revoke every session sharing `refreshFamilyId`.
 *
 * `userId` may be a `cus_…` or `adm_…` id; audience on the session disambiguates the
 * population (`DEC-ACCOUNT-SEPARATION`).
 */
export interface AuthSessionRepository {
	findById(sessionId: string): Promise<AuthSession | null>;
	findByRefreshTokenHash(hash: string): Promise<AuthSession | null>;
	/** Matches the token a session was rotated AWAY from — a hit means replay. */
	findByPreviousRefreshTokenHash(hash: string): Promise<AuthSession | null>;
	listActiveForUser(userId: string, audience?: SessionAudience): Promise<AuthSession[]>;
	/** Joins the caller's transaction. */
	create(session: AuthSession): Promise<AuthSession>;
	/**
	 * Atomic rotation: consume the current token, issue the next one in the family, and
	 * rotate the session-bound CSRF secret in the SAME update.
	 *
	 * The CSRF secret must move with the token: re-issuing a CSRF cookie without updating
	 * the stored hash leaves the two permanently out of step, and every subsequent
	 * state-changing request fails validation.
	 */
	rotate(input: {
		sessionId: string;
		nextRefreshTokenHash: string;
		previousRefreshTokenHash: string;
		nextCsrfSecretHash: string;
		expiresAt: string;
		lastSeenAt: string;
	}): Promise<AuthSession | null>;
	revoke(sessionId: string, reason: SessionRevokeReason, at: string): Promise<void>;
	/** Reuse detection and password/role changes revoke a whole family at once. */
	revokeFamily(refreshFamilyId: string, reason: SessionRevokeReason, at: string): Promise<number>;
	revokeAllForUser(userId: string, reason: SessionRevokeReason, at: string): Promise<number>;
	/**
	 * Ends every other session of the same person in the same app, in one write, and answers how many. Joins the
	 * caller's transaction.
	 */
	revokeOthers(
		keep: Pick<AuthSession, 'id' | 'userId' | 'audience'>,
		reason: SessionRevokeReason,
		at: string,
	): Promise<number>;
	touch(sessionId: string, lastSeenAt: string): Promise<void>;
	/**
	 * Admin presence: the operator was active at `at` (typing or clicking in the admin). Only the
	 * admin's activity signal calls this; background reads never do, so they cannot keep an
	 * unattended session unlocked.
	 */
	markActive(sessionId: string, at: string): Promise<void>;
	/**
	 * Admin lock: `lockedAt` is set when the 15-minute lock comes up and set back to null only after
	 * the PIN or password. `lastActiveAt`, when given, is written in the same update.
	 */
	setLock(sessionId: string, lockedAt: string | null, lastActiveAt?: string): Promise<void>;
	/**
	 * Persists a UA-derived device label (establish / refresh backfill).
	 *
	 * Does not invent hardware IDs — callers pass the output of `labelFromUserAgent`, which lives
	 * in the API app (`apps/api/src/auth/device-label.ts`). Named in prose rather than as a
	 * `{@link}`: the symbol is not reachable from this package, so the tag resolved to nothing and
	 * was the sole remaining TypeDoc warning. A cross-boundary reference core cannot import is a
	 * note for the reader, not a link.
	 */
	updateDeviceLabel(sessionId: string, label: string): Promise<void>;
	/**
	 * Rotates only the session-bound CSRF secret (recovery / explicit re-issue).
	 * Returns null when the session is missing or already revoked.
	 */
	updateCsrfSecretHash(sessionId: string, nextCsrfSecretHash: string): Promise<AuthSession | null>;
}

/**
 * OTP challenge store (`otpChallenges`).
 *
 * Owner locks this port must make possible: a SINGLE active challenge per
 * (identifier × purpose), atomic attempt counting, and atomic consume — so two parallel
 * verifies cannot both succeed. Codes are stored as HMAC hashes and never logged.
 */
export interface OtpChallengeRepository {
	findActive(identifierHash: string, purpose: OtpPurpose): Promise<OtpChallenge | null>;
	/**
	 * Replaces any existing active challenge for the same (identifier × purpose), in ONE write: two
	 * requests at the same moment leave one active challenge, the later one's, and neither fails.
	 * Answers the challenge as stored; a replaced one keeps its id and gets everything else anew.
	 */
	upsertActive(challenge: OtpChallenge): Promise<OtpChallenge>;
	/** Atomically increments attempts and returns the new count (for lockout decisions). */
	incrementAttempts(challengeId: string): Promise<number>;
	/**
	 * Atomically marks consumed, only while the challenge still holds the code that was checked
	 * (`provenCodeHash`). False when another request won the race, or a newer code replaced this
	 * one between the check and this write.
	 */
	consume(challengeId: string, provenCodeHash: string, at: string): Promise<boolean>;
	/**
	 * Ends every open challenge that belongs to a subject — addressed to one of its identifiers
	 * (as stored: the hash) or issued for its id — so a code already in somebody's inbox stops working.
	 * Used when a customer is soft-deleted or their sign-in address changes. Joins the caller's
	 * transaction. Returns how many were ended.
	 */
	revokeOpenFor(input: { userId: string; identifiers: string[] }, at: string): Promise<number>;
	deleteExpired(now: string): Promise<number>;
}

/** Short-lived OAuth state/nonce store guarding the provider round-trip against CSRF. */
export interface OAuthStateRepository {
	create(state: OAuthState): Promise<OAuthState>;
	/** Single-use: returns the state and deletes it in one atomic step. */
	consume(stateValue: string): Promise<OAuthState | null>;
	deleteExpired(now: string): Promise<number>;
}

/**
 * Single-use token stores for password reset and email verification.
 *
 * Tokens are persisted hashed; `consume` is atomic so a link cannot be replayed, and a
 * successful password reset revokes every session for that user.
 */
export interface PasswordResetTokenRepository {
	/** Joins the caller's transaction when there is one. */
	create(token: PasswordResetToken): Promise<PasswordResetToken>;
	/** Spends a password-reset link once (never an activation link). Joins the caller's transaction. */
	consume(tokenHash: string, at: string): Promise<PasswordResetToken | null>;
	/** Reads a link by its hash without spending it: what the activation page shows, and why a link did nothing. */
	findByHash(tokenHash: string): Promise<PasswordResetToken | null>;
	/** Claims an activation link once, while unused and usable; inside the caller's transaction. */
	claimActivation(tokenHash: string, at: string): Promise<PasswordResetToken | null>;
	/**
	 * Ends a customer's other usable activation links (consent brief, 23 Dec 2026): `used` after activating (the copy
	 * sent by the other channel then reads "already used"), `expired` when staff send a newer link.
	 */
	endActivations(userId: string, at: string, how: 'used' | 'expired', exceptId?: string): Promise<number>;
	/**
	 * Ends the usable time of every link still open for a user, password-reset and activation alike, as staff disable or
	 * lock the account: each reads "expired" from then on. Joins the caller's transaction. Returns how many were ended.
	 */
	expireAllForUser(userId: string, at: string): Promise<number>;
	/**
	 * Spends every unused token for a user — password-reset and customer-activation links alike,
	 * since activation reuses this store. Joins the caller's transaction. Returns how many were spent.
	 */
	revokeAllForUser(userId: string, at: string): Promise<number>;
	deleteExpired(now: string): Promise<number>;
}

export interface EmailVerificationTokenRepository {
	create(token: EmailVerificationToken): Promise<EmailVerificationToken>;
	/** Spends a "verify your email" link once. Joins the caller's transaction. */
	consume(tokenHash: string, at: string): Promise<EmailVerificationToken | null>;
	/** Reads a link by its hash without spending it, to tell the toast why it did nothing. */
	findByHash(tokenHash: string): Promise<EmailVerificationToken | null>;
	/** As the password-reset store's: every link still open for a user reads "expired" from then on. */
	expireAllForUser(userId: string, at: string): Promise<number>;
	/** Spends every unused verification link for a user. Joins the caller's transaction. Returns how many were spent. */
	revokeAllForUser(userId: string, at: string): Promise<number>;
	deleteExpired(now: string): Promise<number>;
}

/**
 * Admin invites — there is no admin self-registration (auth plan lock). A method given a transaction context runs
 * inside it, so an invitation, the account it makes and their audit rows commit together.
 */
export interface AdminInviteRepository {
	findById(inviteId: string, context?: TransactionContext): Promise<AdminInvite | null>;
	findByTokenHash(tokenHash: string): Promise<AdminInvite | null>;
	listPending(context?: TransactionContext): Promise<AdminInvite[]>;
	/**
	 * One invitation waits per address at a time: the database's rule (a unique index on waiting rows), so two people
	 * inviting the same address at the same moment end with one invitation and the other gets `InvitePendingError`.
	 */
	create(invite: AdminInvite, context?: TransactionContext): Promise<AdminInvite>;
	consume(tokenHash: string, at: string, context?: TransactionContext): Promise<AdminInvite | null>;
	/**
	 * Withdraws an invitation still waiting. False when it was already accepted or withdrawn, so the caller writes one
	 * audit row for one withdrawal however many times the button is pressed.
	 */
	revoke(inviteId: string, at: string, context?: TransactionContext): Promise<boolean>;
}

/** An invitation already waits for that address. */
export class InvitePendingError extends Error {
	constructor(readonly emailNormalized: string) {
		super('An invitation is already pending for that address');
		this.name = 'InvitePendingError';
	}
}

/**
 * Rate-limit counter store for auth-sensitive actions (login, OTP request/verify, reset).
 *
 * `hit` must be atomic — a counter that can be raced is not a rate limit. Keys are hashed
 * identifiers or IP hashes, never raw addresses.
 */
export interface AuthRateLimitRepository {
	/** Increments the window counter and returns the count after this hit. */
	hit(key: string, windowSeconds: number, now: string): Promise<number>;
	/**
	 * Current count in the window WITHOUT incrementing it, or 0 when nothing is recorded.
	 *
	 * Needed for failure counting: the decision to refuse has to be made before a credential
	 * is checked, while the counter may only advance once that check has actually failed.
	 * Using `hit` for the decision is what made every successful login spend budget it should
	 * never have touched.
	 */
	peek(key: string, now: string): Promise<number>;
	reset(key: string): Promise<void>;
	/**
	 * Takes one from the window's budget in ONE atomic step: the count goes up only while it is below `max`, and the
	 * answer says whether this call got one (audit B-20). Checking with `peek` and counting with `hit` are two steps,
	 * so a burst sent together all passed the check before any was counted; a burst through `take` gets exactly
	 * `max`, on any number of API copies. A window that has run out starts again with this call.
	 */
	take(key: string, max: number, windowSeconds: number, now: string): Promise<{ allowed: boolean; count: number }>;
	/**
	 * Gives back one that `take` counted, in ONE atomic step, for a limit that counts wrong tries on something many
	 * people share (a share link's password). The try is taken before the password is looked at, so tries sent together
	 * get the limit between them; a right password then gives its one back, and no more, so a person who knows the
	 * password never wipes what a guesser has used (`reset` would). Nothing is given back once the window has run out,
	 * and the count never goes below nought.
	 */
	giveBack(key: string, now: string): Promise<void>;
}

/**
 * Auth-facing view of a storefront customer (`DEC-ACCOUNT-SEPARATION`).
 *
 * Deliberately separate from `CustomerRepository`, which deals in the PUBLIC `Customer`
 * shape. Credential material and version counters are only reachable through this port.
 * Operator credentials live on `AdminUserAuthRepository`.
 */
export interface CustomerAuthRepository {
	findAuthStateById(customerId: string): Promise<CustomerAuthState | null>;
	/** Normalized email lookup for storefront login/reset. Population-scoped (D1). */
	findAuthStateByEmail(emailNormalized: string): Promise<CustomerAuthState | null>;
	/**
	 * Resolves a customer by an email OR a phone number.
	 *
	 * Both are login credentials under `DEC-SIGNUP-VERIFICATION`, and both are verified before
	 * an account exists — so either identifies its owner exactly as well as the other. The
	 * shape of the value decides which column is read.
	 *
	 * A phone is passed as it was read (`PhoneReadingPort`), and `typed` as the person typed it, for an account saved
	 * before numbers were read. With both there, the account of `identifier` is the one. It is one look-up whichever of
	 * them exists, so its time says nothing.
	 */
	findAuthStateByIdentifier(identifier: string, typed?: string): Promise<CustomerAuthState | null>;
	setPasswordHash(customerId: string, passwordHash: string): Promise<void>;
	/**
	 * Marks the account's email as proved, only while the account still holds exactly the address that
	 * was proved. The proof belongs to that ADDRESS, never to the account: a link or code sent to an
	 * address the account has since left marks nothing and changes nothing. False when it holds another.
	 */
	markEmailVerified(customerId: string, provenEmail: string): Promise<boolean>;
	/** The same for the mobile: marked only while the account still holds exactly `provenPhone`. */
	markPhoneVerified(customerId: string, provenPhone: string): Promise<boolean>;
	/**
	 * Moves the account to an email that was just proved, value and flag in ONE write (a value set in one
	 * statement and flagged in another leaves a moment when an unproved address signs somebody in), and
	 * only while the account still holds `from`. False when it has moved meanwhile: nothing is written.
	 * Joins the caller's transaction. Throws `DuplicateIdentifierError` when another account holds it.
	 */
	moveToProvenEmail(customerId: string, move: { from: string | null; to: string }): Promise<boolean>;
	/** The same for the mobile. */
	moveToProvenPhone(customerId: string, move: { from: string | null; to: string }): Promise<boolean>;
	/**
	 * Sets the account lifecycle status.
	 *
	 * Offboarding is a status change to `disabled`, never a delete: an audit trail that can
	 * lose its subject is not an audit trail, and a deleted row would also free the email for
	 * re-registration by somebody else.
	 */
	setStatus(customerId: string, status: CustomerStatus): Promise<void>;
	/**
	 * Activation (consent brief, 23 Dec 2026): `pending` → `active` in one conditional write, joining the caller's
	 * transaction. The same write keeps `at` as the moment the customer finished (`Customer.activatedAt`). False when the
	 * account is not waiting for activation: an account staff blocked stays blocked.
	 */
	activatePending(customerId: string, at: string): Promise<boolean>;
	/**
	 * First command of the step that opens a session: true while the account is still active and its token version is
	 * the one the sign-in was proved against. It also writes the account's own row, so a new password, a block or a
	 * deletion saved in the same moment meets this step: one of the two runs again and sees the other.
	 */
	holdForSignIn(customerId: string, tokenVersion: number, context?: TransactionContext): Promise<boolean>;

	/** Invalidates every existing access token for this customer. */
	bumpTokenVersion(customerId: string): Promise<number>;
	recordSuccessfulLogin(customerId: string, at: string): Promise<void>;
}

/**
 * Auth-facing view of a back-office operator (`DEC-ACCOUNT-SEPARATION`).
 *
 * PIN, preferred login method, and permissions-version invalidation are operator-only.
 * Identifier lookup is email OR username (admin login).
 */
export interface AdminUserAuthRepository {
	findAuthStateById(adminUserId: string): Promise<AdminUserAuthState | null>;
	/** Admin login accepts email, staff ID or an older username in one field. Population-scoped (D1). */
	findAuthStateByIdentifier(identifier: string): Promise<AdminUserAuthState | null>;
	/**
	 * The account's level and status in one read, inside the caller's transaction when its context is passed: what a
	 * grant re-reads inside its transaction, without the credential joins of `findAuthStateById`.
	 */
	findStanding(adminUserId: string, context?: TransactionContext): Promise<AdminUserStanding | null>;
	/** Of these accounts, the ones that are active; read inside the transaction of the last-Administrator count. */
	activeAmong(adminUserIds: readonly string[], context?: TransactionContext): Promise<string[]>;
	/**
	 * Writes the account's level from its role and bumps its permission version, in one write inside the caller's
	 * transaction (Users and Roles Q4: the level comes from the role).
	 */
	setLevel(adminUserId: string, level: AdminUserAuthState['role'], context?: TransactionContext): Promise<void>;
	/**
	 * The same as a customer's `holdForSignIn`; answers with the level and the permission version of that moment, which
	 * are the ones the session gets. Null when the account was switched off or got a new password meanwhile.
	 */
	holdForSignIn(
		adminUserId: string,
		tokenVersion: number,
		context?: TransactionContext,
	): Promise<Pick<AdminUserAuthState, 'role' | 'permissionsVersion'> | null>;
	/**
	 * Changes the status only while it is still `from`. False when it changed meanwhile, so two requests switching the
	 * same person write one change and one audit row.
	 */
	changeStatus(
		adminUserId: string,
		from: AdminUserStatus,
		to: AdminUserStatus,
		context?: TransactionContext,
	): Promise<boolean>;
	/** Bumps the permission version of several people in one write (everyone holding a role that changed). */
	bumpPermissionsVersions(adminUserIds: readonly string[], context?: TransactionContext): Promise<number>;
	/**
	 * Reserves one PIN attempt BEFORE the PIN is checked, in one atomic write (audit B-20): the failed-attempt count
	 * goes up only while PIN use is not locked, and the attempt that reaches `maxAttempts` locks it until `lockUntil`
	 * in the same write. Null when PIN use is locked (or the account has no PIN): the PIN is then not checked at all.
	 * Guesses sent together therefore get `maxAttempts` checks between them, on any number of API copies. A correct
	 * PIN clears the count with `clearPinLock`.
	 */
	reservePinAttempt(input: {
		adminUserId: string;
		maxAttempts: number;
		lockUntil: string;
		now: string;
	}): Promise<number | null>;
	setPasswordHash(adminUserId: string, passwordHash: string, context?: TransactionContext): Promise<void>;
	setPinHash(adminUserId: string, pinHash: string | null, context?: TransactionContext): Promise<void>;
	setPreferredLoginMethod(
		adminUserId: string,
		method: 'password' | 'pin',
		context?: TransactionContext,
	): Promise<void>;
	markEmailVerified(adminUserId: string, emailNormalized: string): Promise<void>;
	setStatus(adminUserId: string, status: AdminUserStatus): Promise<void>;
	bumpTokenVersion(adminUserId: string, context?: TransactionContext): Promise<number>;
	/** Invalidates every existing token's cached permission set. */
	bumpPermissionsVersion(adminUserId: string, context?: TransactionContext): Promise<number>;
	/**
	 * Records the sign-in. A PASSWORD sign-in also ends a PIN lock and a suspended PIN: it is the proof both wait
	 * for. A PIN sign-in ends neither: it may come from a browser counted apart, while the lock holds off somebody
	 * else's guesses.
	 */
	recordSuccessfulLogin(adminUserId: string, at: string, by: 'password' | 'pin'): Promise<void>;
	/** Returns the new failure count so the caller can apply lockout policy. */
	recordFailedPinAttempt(adminUserId: string): Promise<number>;
	lockPinUntil(adminUserId: string, until: string): Promise<void>;
	clearPinLock(adminUserId: string): Promise<void>;
	/**
	 * Suspends PIN use after a privileged password reset, and clears that suspension.
	 *
	 * Kept separate from `lockPinUntil`/`clearPinLock` on purpose: the brute-force lock is
	 * time-bounded and self-healing, while this one persists until the administrator proves
	 * the NEW password. Collapsing them would let a fifteen-minute timer silently restore a
	 * credential that a suspected compromise had suspended.
	 */
	setPinRevalidationRequired(adminUserId: string, at: string | null): Promise<void>;
}
