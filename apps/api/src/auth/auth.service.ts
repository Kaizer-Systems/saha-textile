import { createHmac, randomInt, randomUUID } from 'node:crypto';

import { Inject, Injectable, Logger, Optional, UnauthorizedException } from '@nestjs/common';
import type {
	AdminUser,
	AdminUserAuthState,
	Customer,
	CustomerAuthState,
	OtpChannel,
	OtpPurpose,
	SessionAudience,
	SignInRefusal,
} from '@saha-textile/contracts';
import {
	AUTH_RATE_LIMIT_POLICY,
	type AuthRateLimitAction,
	type RateLimitDecision,
	type RateLimitRule,
	type RateLimitScope,
	codeDestinationKey,
	decideRateLimit,
	rateLimitClientScope,
} from '@saha-textile/core-domain';
import type {
	AuditLogRepository,
	AdminUserAuthRepository,
	AdminUserRepository,
	AuthPort,
	AuthRateLimitRepository,
	AuthSessionRepository,
	CustomerAuthRepository,
	CustomerRepository,
	EmailVerificationTokenRepository,
	NotificationPort,
	NotificationReadiness,
	NotificationResult,
	OtpChallengeRepository,
	PasswordResetTokenRepository,
	PendingAccountMessage,
	PendingAccountMessageKind,
	PendingAccountMessageRepository,
	PhoneReadingPort,
	TransactionManagerPort,
} from '@saha-textile/core-domain';

import { purposeKeys, seal, unseal } from '../common/sealing';
import { APP_CONFIG, type AppConfig } from '../config/app-config';
import { accountLink, type AccountPage } from './account-links';
import { phoneToSave } from './account-phone';
import { TokenHasher } from './token-hasher';
import {
	AUDIT_LOG_REPOSITORY,
	ADMIN_USER_AUTH_REPOSITORY,
	ADMIN_USER_REPOSITORY,
	AUTH_PORT,
	AUTH_RATE_LIMIT_REPOSITORY,
	AUTH_SESSION_REPOSITORY,
	CUSTOMER_AUTH_REPOSITORY,
	CUSTOMER_REPOSITORY,
	EMAIL_VERIFICATION_TOKEN_REPOSITORY,
	NOTIFICATION_PORT,
	OTP_CHALLENGE_REPOSITORY,
	PASSWORD_RESET_TOKEN_REPOSITORY,
	PENDING_ACCOUNT_MESSAGE_REPOSITORY,
	PHONE_NUMBERS_PORT,
	TRANSACTION_MANAGER,
} from '../infra/tokens';
import { domainRefusal } from './domain-refusal';
import { assertPasswordAcceptable } from './password-policy';
import { triesSpent } from './rate-limit-response';

/**
 * How long an account link's row is kept after it stops working (consent brief, 23 Dec 2026): long enough for a late tap
 * to be told "This link has expired." rather than "This link no longer works."
 */
export const LINK_ROW_KEPT_MS = 30 * 24 * 60 * 60 * 1000;

/** How long a reset link works. */
const RESET_LINK_MS = 30 * 60 * 1000;

/**
 * How long one API copy holds a code or a reset link it is sending, before the timed job may take it over. Longer than
 * MSG91 is waited for (15 seconds); a copy that is slower still sends nothing twice, because the message goes out under
 * its own send key.
 */
export const ACCOUNT_MESSAGE_HOLD_MS = 30_000;

/** Owner lock: five failed PIN attempts lock PIN use for fifteen minutes. */
export const PIN_MAX_ATTEMPTS = 5;
export const PIN_LOCK_MINUTES = 15;

/**
 * A real argon2id hash, used only to spend comparable time when an account does not
 * exist. Without it, "no such user" returns measurably faster than "wrong password" and
 * leaks which addresses are registered — timing is an enumeration channel too.
 */
const DUMMY_ARGON2_HASH =
	'$argon2id$v=19$m=65536,t=3,p=4$c2FoYXRleHRpbGVkdW1teQ$2ZBQm5oWLMlqmZ0PBnVQAvUyEO0Zx8vJZ0Gz0k1p9dI';

/** The two keys an auth action is counted against. `identifier` is absent where none exists. */
export interface RateLimitScopes {
	identifier?: string;
	ip: string;
}

/** What one code is counted against before it is sent (`AuthService.reserveCodeSend`). */
export interface CodeSendRequest {
	/** The address or number the code goes to, as typed: it is counted under one name however it is written (`countedName`). */
	destination: string;
	ip: string;
	/** The signed-in account that asks, which then has a budget of its own as well. */
	accountId?: string;
	/** Set for a code sent by a sign-up: those also count towards the shop's own ceiling. */
	signUpChannel?: OtpChannel;
}

export interface CodeSendReservation {
	decision: RateLimitDecision;
	/** Gives every count back, once. Only when nothing was sent. */
	giveBack: () => Promise<void>;
}

/**
 * What became of a code. `sent`: the provider took it. `refused`: the provider was asked and refused it, or gave no
 * answer, so it may have cost something and may even arrive. `notTried`: it never left (switched off, no template), so
 * nothing was spent.
 */
export type CodeSendOutcome = 'sent' | 'refused' | 'notTried';

/** The channel a code to a typed address or number goes by: what the person typed, never another one on the account. */
export const codeChannelOf = (identifier: string): OtpChannel => (identifier.includes('@') ? 'email' : 'sms');

@Injectable()
export class AuthService {
	private readonly logger = new Logger(AuthService.name);

	constructor(
		@Inject(APP_CONFIG) private readonly config: AppConfig,
		@Inject(AUTH_PORT) private readonly auth: AuthPort,
		@Inject(CUSTOMER_AUTH_REPOSITORY) private readonly customerAuth: CustomerAuthRepository,
		@Inject(ADMIN_USER_AUTH_REPOSITORY) private readonly adminAuth: AdminUserAuthRepository,
		@Inject(CUSTOMER_REPOSITORY) private readonly customers: CustomerRepository,
		@Inject(ADMIN_USER_REPOSITORY) private readonly adminUsers: AdminUserRepository,
		@Inject(OTP_CHALLENGE_REPOSITORY) private readonly otps: OtpChallengeRepository,
		@Inject(PASSWORD_RESET_TOKEN_REPOSITORY) private readonly resets: PasswordResetTokenRepository,
		@Inject(EMAIL_VERIFICATION_TOKEN_REPOSITORY) private readonly verifications: EmailVerificationTokenRepository,
		@Inject(AUTH_RATE_LIMIT_REPOSITORY) private readonly rateLimits: AuthRateLimitRepository,
		@Inject(NOTIFICATION_PORT)
		private readonly notifications: NotificationPort & Partial<NotificationReadiness>,
		@Inject(PENDING_ACCOUNT_MESSAGE_REPOSITORY)
		private readonly pendingMessages: PendingAccountMessageRepository,
		@Inject(TRANSACTION_MANAGER) private readonly transactions: TransactionManagerPort,
		/** Ended by a password reset, in its step. Sessions live in the database only: no copy keeps one of its own. */
		@Inject(AUTH_SESSION_REPOSITORY) private readonly sessions: AuthSessionRepository,
		@Inject(PHONE_NUMBERS_PORT) private readonly phones: PhoneReadingPort,
		/** Refused proofs of a signed-in shopper (optional for setups that keep no audit log). */
		@Optional() @Inject(AUDIT_LOG_REPOSITORY) private readonly audit: AuditLogRepository | null = null,
	) {}

	/** Emails match case-insensitively; storing the normalized form keeps lookups exact. */
	normalizeEmail(email: string): string {
		return email.trim().toLowerCase();
	}

	/** The phone of an account, read from what was typed; refused at the box it was typed in when it can't be read. */
	phoneToSave(typed: string, path: string): string {
		return phoneToSave(this.phones, typed, path);
	}

	/**
	 * The one name a customer's address or number goes by, however it was typed: an email in small letters, a phone as
	 * the number read from it. Codes are kept, sent and tried under it, accounts are looked for by it, and it is what the
	 * limits count (`countedName`), so writing a phone in another way gives nobody more tries, codes or links. A text
	 * that can't be read as a number stays as it was typed and takes the same steps: the answer never says which it was.
	 */
	private nameOf(typed: string): string {
		return typed.includes('@') ? this.normalizeEmail(typed) : (this.phones.numberOf(typed) ?? typed.trim());
	}

	/** What a limit counts for an address or number that no account was found for, or that may have none. */
	countedName(typed: string): string {
		return codeDestinationKey(this.nameOf(typed));
	}

	private tokenHasher?: TokenHasher;

	/** The current token key, and the previous one for 30 days after a planned change. */
	private get tokens(): TokenHasher {
		return (this.tokenHasher ??= new TokenHasher(this.config));
	}

	/** HMAC with the server's token key — a database dump alone cannot verify guesses offline. */
	hash(value: string): string {
		return this.tokens.hash(value);
	}

	/** A lookup by hash under the current token key, then the previous one (see `TokenHasher`). */
	async findByHash<T>(value: string, lookup: (hash: string) => Promise<T | null>): Promise<T | null> {
		return (await this.tokens.find(value, lookup))?.found ?? null;
	}

	/** Whether a stored hash belongs to the value under either token key, in constant time. */
	hashMatches(value: string, stored: string | null | undefined): boolean {
		return this.tokens.matches(value, stored);
	}

	/**
	 * Reads the current standing WITHOUT consuming anything.
	 *
	 * For failure-counted actions: the decision to refuse has to be made before a credential
	 * is verified, while the counter may only advance once that check has actually failed.
	 * Consuming here is what made every successful login spend budget — and behind
	 * carrier-grade NAT, where thousands of Indian subscribers share one IPv4 address, the
	 * honest majority exhausted it long before an attacker would have.
	 */
	async checkRateLimit(action: AuthRateLimitAction, scopes: RateLimitScopes): Promise<RateLimitDecision> {
		const policy = AUTH_RATE_LIMIT_POLICY[action];
		const now = new Date().toISOString();

		return decideRateLimit(policy, {
			identifier:
				policy.identifier && scopes.identifier !== undefined
					? await this.rateLimits.peek(this.rateLimitKey('identifier', action, scopes.identifier), now)
					: undefined,
			ip: policy.ip ? await this.rateLimits.peek(this.rateLimitKey('ip', action, scopes.ip), now) : undefined,
		});
	}

	/**
	 * Checks and consumes in ONE atomic step per scope, for actions that spend a real resource on success — an email
	 * sent, an account created. Failure counting cannot protect those, because the cost lands whether or not the
	 * caller was honest.
	 *
	 * Each scope is one `take` on the counter store: the count goes up only while it is below the limit, and the same
	 * write says whether this call got one (audit B-20). The older peek-then-count let a burst sent together all pass
	 * the check before any was counted, and each one sent a paid message. The identifier is taken first, as it is the
	 * sharp control; a call refused on the address has still used one of the identifier's, which only errs on the
	 * strict side.
	 */
	async consumeRateLimit(action: AuthRateLimitAction, scopes: RateLimitScopes): Promise<RateLimitDecision> {
		const policy = AUTH_RATE_LIMIT_POLICY[action];
		const now = new Date().toISOString();
		if (policy.identifier && scopes.identifier !== undefined) {
			const taken = await this.rateLimits.take(
				this.rateLimitKey('identifier', action, scopes.identifier),
				policy.identifier.max,
				policy.identifier.windowSeconds,
				now,
			);
			if (!taken.allowed)
				return { allowed: false, scope: 'identifier', retryAfterSeconds: policy.identifier.windowSeconds };
		}
		if (policy.ip) {
			const taken = await this.rateLimits.take(
				this.rateLimitKey('ip', action, scopes.ip),
				policy.ip.max,
				policy.ip.windowSeconds,
				now,
			);
			if (!taken.allowed) return { allowed: false, scope: 'ip', retryAfterSeconds: policy.ip.windowSeconds };
		}
		return { allowed: true };
	}

	/**
	 * Reserves one attempt against an identifier BEFORE a credential is checked, in one atomic step, for an action
	 * that counts failures (admin password sign-in). A success gives the budget back whole
	 * (`clearRateLimitIdentifier`), so an honest sign-in costs nothing; guesses sent together get exactly the limit
	 * between them, and no more password hashes run for one account than the limit allows. False when the budget is
	 * spent. The address scope keeps counting failures after the check, as before: behind a shared address the honest
	 * majority must not spend it.
	 */
	async reserveRateLimitAttempt(action: AuthRateLimitAction, identifier: string): Promise<boolean> {
		return (await this.takeAttempt(action, identifier)) !== null;
	}

	/** Which attempt of the window this one is, or null when the budget is spent. */
	private async takeAttempt(action: AuthRateLimitAction, identifier: string): Promise<number | null> {
		const rule = AUTH_RATE_LIMIT_POLICY[action].identifier;
		if (!rule) return 0;
		const taken = await this.rateLimits.take(
			this.rateLimitKey('identifier', action, identifier),
			rule.max,
			rule.windowSeconds,
			new Date().toISOString(),
		);
		return taken.allowed ? taken.count : null;
	}

	/**
	 * Whether this refusal is the first of its kind in the window for a person or a network, so the audit log gets one
	 * row for a run of tries past a limit and not one for each. One atomic step, so it holds on any number of copies.
	 */
	firstRefusalOf(what: string): Promise<boolean> {
		return this.reserveRateLimitAttempt('refusal_record', what);
	}

	/**
	 * Gives back the one attempt `reserveRateLimitAttempt` took, in one atomic step, when the check it was reserved for
	 * passed. For a secret many people share (a share link's password), where `clearRateLimitIdentifier` would be
	 * wrong: one person opening the link with the right password would wipe every wrong guess counted against it.
	 */
	async returnRateLimitAttempt(action: AuthRateLimitAction, identifier: string): Promise<void> {
		if (!AUTH_RATE_LIMIT_POLICY[action].identifier) return;
		await this.rateLimits.giveBack(this.rateLimitKey('identifier', action, identifier), new Date().toISOString());
	}

	/**
	 * Takes everything one code costs BEFORE it is sent: one of the address's budget, one of the asking account's,
	 * one of the caller's and, for a sign-up, one of the shop's. Each is one atomic step on the shared counter store,
	 * so presses sent together, on any number of API copies, get the limit between them.
	 *
	 * A code refused by one of them was not sent, so what the others took is given back: a caller over their own limit
	 * never uses up the budget of the address they typed.
	 */
	async reserveCodeSend(input: CodeSendRequest): Promise<CodeSendReservation> {
		const { identifier, ip } = AUTH_RATE_LIMIT_POLICY.otp_request;
		const { shop } = AUTH_RATE_LIMIT_POLICY.signup_code;
		const now = new Date().toISOString();
		const wanted: { scope: RateLimitScope; rule: RateLimitRule | undefined; key: string }[] = [
			{
				scope: 'identifier',
				rule: identifier,
				key: this.rateLimitKey('identifier', 'otp_request', this.countedName(input.destination)),
			},
		];
		if (input.accountId)
			wanted.push({
				scope: 'identifier',
				rule: identifier,
				key: this.rateLimitKey('identifier', 'otp_request', input.accountId),
			});
		wanted.push({ scope: 'ip', rule: ip, key: this.rateLimitKey('ip', 'otp_request', input.ip) });
		if (input.signUpChannel)
			wanted.push({
				scope: 'shop',
				rule: shop,
				key: this.rateLimitKey('shop', 'signup_code', input.signUpChannel),
			});

		const taken: string[] = [];
		const giveBack = async (): Promise<void> => {
			for (const key of taken.splice(0)) await this.rateLimits.giveBack(key, now);
		};
		for (const { scope, rule, key } of wanted) {
			if (!rule) continue;
			if (!(await this.rateLimits.take(key, rule.max, rule.windowSeconds, now)).allowed) {
				await giveBack();
				if (scope === 'shop')
					this.logger.warn(
						`Sign-up codes by ${input.signUpChannel} are refused: the shop's limit of ${rule.max} in ${rule.windowSeconds / 60} minutes is reached`,
					);
				return { decision: { allowed: false, scope, retryAfterSeconds: rule.windowSeconds }, giveBack };
			}
			taken.push(key);
		}
		return { decision: { allowed: true }, giveBack };
	}

	/** Records a refused credential attempt against both scopes. */
	async recordRateLimitFailure(action: AuthRateLimitAction, scopes: RateLimitScopes): Promise<void> {
		await this.recordRateLimitEvent(action, scopes);
	}

	/**
	 * Clears the identifier's budget after a successful authentication.
	 *
	 * Deliberately NOT the address budget. Resetting that on success would let an attacker
	 * interleave one login to an account they control and wipe the failure history they had
	 * just accumulated against everyone else's.
	 */
	async clearRateLimitIdentifier(action: AuthRateLimitAction, identifier: string): Promise<void> {
		if (!AUTH_RATE_LIMIT_POLICY[action].identifier) return;
		await this.rateLimits.reset(this.rateLimitKey('identifier', action, identifier));
	}

	private async recordRateLimitEvent(action: AuthRateLimitAction, scopes: RateLimitScopes): Promise<void> {
		const policy = AUTH_RATE_LIMIT_POLICY[action];
		const now = new Date().toISOString();

		if (policy.identifier && scopes.identifier !== undefined) {
			await this.rateLimits.hit(
				this.rateLimitKey('identifier', action, scopes.identifier),
				policy.identifier.windowSeconds,
				now,
			);
		}
		if (policy.ip) {
			await this.rateLimits.hit(this.rateLimitKey('ip', action, scopes.ip), policy.ip.windowSeconds, now);
		}
	}

	/**
	 * Keyed by a HASHED value so the counter collection never becomes a list of who tried to
	 * sign in. The address is first reduced to its rate-limit scope, which collapses an IPv6
	 * address to the /64 its subscriber owns.
	 */
	private rateLimitKey(scope: RateLimitScope, action: AuthRateLimitAction, value: string): string {
		return `${scope}:${action}:${this.hash(scope === 'ip' ? rateLimitClientScope(value) : value)}`;
	}

	/** Verifies a password, spending equivalent time when the account has none. */
	async verifyPassword(user: CustomerAuthState | AdminUserAuthState | null, plain: string): Promise<boolean> {
		if (!user?.passwordHash) {
			await this.auth.verifyPassword(plain, DUMMY_ARGON2_HASH).catch(() => false);
			return false;
		}
		return this.auth.verifyPassword(plain, user.passwordHash);
	}

	hashPassword(plain: string): Promise<string> {
		return this.auth.hashPassword(plain);
	}

	/**
	 * Issues an OTP challenge and dispatches it.
	 *
	 * Owner lock: WE generate, store and verify the code — no provider OTP widget. The
	 * code is CSPRNG, persisted only as an HMAC, and never logged or returned in a body.
	 *
	 * Answers what became of the message (`CodeSendOutcome`), so nobody is told a code was sent when it was not.
	 */
	async issueOtp(input: {
		identifier: string;
		purpose: OtpPurpose;
		channel: OtpChannel;
		userId?: string | null;
	}): Promise<CodeSendOutcome> {
		// The fixed code exists only in local development, and config refuses to boot with it
		// anywhere a real provider could deliver it.
		const code = this.config.otp.localFixedCode ?? String(randomInt(0, 1_000_000)).padStart(6, '0');
		await this.keepCode(input, code, new Date());
		const { status, providerAsked } = await this.sendCode(input, code);
		if (status !== 'failed' && !status.startsWith('suppressed_')) return 'sent';
		return providerAsked ? 'refused' : 'notTried';
	}

	/**
	 * Makes `code` the one open code of an address and purpose, asked for at `askedAt`. Only its keyed hash is kept, and it
	 * is kept under the address's one name (`nameOf`), where a try of it looks. The message itself goes to the address as
	 * the caller has it.
	 */
	private async keepCode(
		input: { identifier: string; purpose: OtpPurpose; channel: OtpChannel; userId?: string | null },
		code: string,
		askedAt: Date,
	): Promise<void> {
		const nowMs = Date.now();
		await this.otps.upsertActive({
			id: `otp_${randomUUID()}`,
			identifier: this.hash(this.nameOf(input.identifier)),
			purpose: input.purpose,
			channel: input.channel,
			codeHash: this.hash(code),
			userId: input.userId ?? null,
			attempts: 0,
			maxAttempts: this.config.otp.maxAttempts,
			resendCount: 0,
			lastSentAt: new Date(nowMs).toISOString(),
			ipHash: null,
			userAgentHash: null,
			createdAt: askedAt.toISOString(),
			expiresAt: new Date(nowMs + this.config.otp.ttlSeconds * 1000).toISOString(),
			consumedAt: null,
			blockedAt: null,
		});
	}

	private sendCode(
		input: { identifier: string; purpose: OtpPurpose; channel: OtpChannel },
		code: string,
		idempotencyKey?: string,
	): Promise<NotificationResult> {
		return this.notifications.send({
			channel: input.channel,
			category: 'transactional',
			templateKey: `otp_${input.purpose}`,
			destination: input.identifier,
			variables: { code },
			...(idempotencyKey ? { idempotencyKey } : {}),
		});
	}

	/**
	 * Whether a security message can go at all: its channel and the message are on, and its template has an id. Asked by
	 * a page that is about to promise a code or a link, before anything is looked up, so the answer is the same for an
	 * address with an account and one without.
	 */
	async canSend(templateKey: string, channel: OtpChannel): Promise<boolean> {
		const kind = { channel, category: 'transactional', templateKey } as const;
		return (await this.notifications.canGo?.(kind)) ?? true;
	}

	/**
	 * Tries a code that somebody typed. The try is reserved against the address or number before the code is looked at,
	 * in one atomic step: tries sent together get the limit between them across every code sent to it and every screen
	 * that takes one, on any number of API copies. A right code gives the budget back; a spent budget answers as a
	 * wrong code does, and the code is not tried. A wrong one also counts against the caller, whose own limit the route
	 * looks at first (`checkRateLimit`).
	 */
	async tryOtp(input: {
		identifier: string;
		purpose: OtpPurpose;
		code: string;
		ip: string;
	}): Promise<{ userId: string | null } | null> {
		const counted = this.countedName(input.identifier);
		const reserved = await this.reserveRateLimitAttempt('otp_verify', counted);
		const result = reserved ? await this.verifyOtp(input) : null;
		if (!result) {
			await this.recordRateLimitFailure('otp_verify', { ip: input.ip });
			return null;
		}
		await this.clearRateLimitIdentifier('otp_verify', counted);
		return result;
	}

	/**
	 * Verifies an OTP: single active challenge, attempt-capped, atomically consumed.
	 * Returns null on ANY failure so the caller can answer generically. It limits tries per code only; every route goes
	 * through `tryOtp`, which limits them per address.
	 */
	async verifyOtp(input: {
		identifier: string;
		purpose: OtpPurpose;
		code: string;
	}): Promise<{ userId: string | null } | null> {
		const name = this.nameOf(input.identifier);
		const challenge = await this.findByHash(name, (hash) => this.otps.findActive(hash, input.purpose));
		if (!challenge || challenge.attempts >= challenge.maxAttempts) return null;

		const attempts = await this.otps.incrementAttempts(challenge.id);
		if (attempts > challenge.maxAttempts) return null;
		if (!this.hashMatches(input.code, challenge.codeHash)) return null;

		// Spent as the code that was just checked: a newer one sent meanwhile is another code.
		const consumed = await this.otps.consume(challenge.id, challenge.codeHash, new Date().toISOString());
		if (!consumed) return null;

		return { userId: challenge.userId };
	}

	/**
	 * Asks for a sign-in code, sent after the request has been answered.
	 *
	 * The request does the same work for every address: it takes from the limiter, writes the ask down and answers.
	 * Whether an account answers to the address is looked up afterwards, with the code's making and its sending, so
	 * neither the answer nor how long it took says whether the address has an account. The code goes only to an account
	 * that may sign in.
	 *
	 * The code follows what the person typed: an email gets an email, a number gets an SMS. Sending an email code to
	 * somebody who typed a phone number would tell them an address exists on the account.
	 */
	queueSignInCode(identifier: string): Promise<void> {
		return this.queue('signin_code', identifier);
	}

	/**
	 * Asks for a password reset from an email OR phone, started after the request has been answered (audit N-1; see
	 * `queueSignInCode` for why). Looking the account up, writing the token and sending the email all happen
	 * afterwards.
	 *
	 * The identifier only LOOKS THE ACCOUNT UP. Delivery always goes to the address recorded on
	 * that account, never to whatever was typed, so a reset can never be steered somewhere the
	 * account does not already own. Under `DEC-SIGNUP-VERIFICATION` every customer has a
	 * verified address, but the guard stays: a row without one has no recovery channel, and
	 * inventing one is not something an unauthenticated request may do.
	 */
	queuePasswordReset(identifier: string): Promise<void> {
		return this.queue('password_reset', identifier);
	}

	/**
	 * Asks for admin recovery from an email, a staff ID or an older username, mirroring admin login, started after the
	 * request has been answered (see `queueSignInCode`: an admin sign-in name is the more valuable thing to learn).
	 *
	 * Deliberately NOT an OTP challenge: the owner lock marks admin OTP login
	 * `DO NOT BUILD AS LOGIN`, so recovery issues a single-use, short-lived, hash-only
	 * token delivered by email and nothing else. A customer-only address finds nothing because the lookup
	 * is population-scoped to `adminUsers` (D1).
	 */
	queueAdminPasswordReset(identifier: string): Promise<void> {
		return this.queue('admin_password_reset', identifier);
	}

	/** The keys of the messages still to send: one seals the address, the other makes the code or link. */
	private messageKeys(use: 'address sealing' | 'codes and links'): readonly Buffer[] {
		return purposeKeys(this.config, 'saha-textile-account-message', use);
	}

	/**
	 * Writes down that a message was asked for, the same write for every address, and sends it once the request has been
	 * answered. The row is what makes it safe to answer first: a copy that stops now leaves it for another
	 * (`sendPendingMessages`). An ask that cannot be written down fails the request, for every address alike.
	 */
	private async queue(kind: PendingAccountMessageKind, identifier: string): Promise<void> {
		const lifeMs = kind === 'signin_code' ? this.config.otp.ttlSeconds * 1000 : RESET_LINK_MS;
		const message = await this.pendingMessages.add(
			{
				id: `pam_${randomUUID()}`,
				kind,
				sealedIdentifier: seal(this.messageKeys('address sealing'), identifier),
			},
			{ sendWithinMs: lifeMs / 2, holdMs: ACCOUNT_MESSAGE_HOLD_MS },
		);
		setImmediate(() => void this.sendPending(message));
	}

	/**
	 * Sends the codes and reset links that a stopped copy left, oldest first; answers how many it finished. Each is held
	 * by one copy at a time and goes out under its own send key, so any number of copies may run this at once.
	 */
	async sendPendingMessages(stopped: () => boolean = () => false): Promise<number> {
		let finished = 0;
		while (!stopped()) {
			const message = await this.pendingMessages.claimNext(ACCOUNT_MESSAGE_HOLD_MS);
			if (!message) break;
			if (await this.sendPending(message)) finished += 1;
		}
		return finished;
	}

	/**
	 * Sends one message and takes it off the list, whatever the provider said: somebody whose code did not come asks
	 * again. It stays on the list, and is tried again until its `sendBy`, only when this copy could not finish (the
	 * database did not answer), or while another copy is sending it.
	 */
	private async sendPending(message: PendingAccountMessage): Promise<boolean> {
		try {
			const identifier = unseal(this.messageKeys('address sealing'), message.sealedIdentifier);
			const result = identifier === null ? null : await this.sendAsked(message, identifier);
			if (result?.status === 'queued') return false;
			if (result?.status === 'failed') this.logger.warn(`A message (${message.kind}) could not be sent`);
			await this.pendingMessages.remove(message.id);
			return true;
		} catch (error) {
			this.logger.error(
				`A message (${message.kind}) could not be finished; it is tried again`,
				error instanceof Error ? error.stack : String(error),
			);
			return false;
		}
	}

	/** Looks the account up, then sends; null when there is nothing to send. */
	private async sendAsked(message: PendingAccountMessage, identifier: string): Promise<NotificationResult | null> {
		if (message.kind === 'signin_code') {
			const user = await this.findCustomerByIdentifier(identifier);
			if (user?.status !== 'active') return null;
			const sentTo = await this.signInCodeGoesTo(identifier, user.id);
			return sentTo ? this.sendSignInCode(message, sentTo, user.id) : null;
		}
		const admin = message.kind === 'admin_password_reset';
		const user = admin
			? await this.adminAuth.findAuthStateByIdentifier(identifier.trim().toLowerCase())
			: await this.findCustomerByIdentifier(identifier);
		// The link travels by email. An account without a recorded address has no recovery channel, and inventing one is
		// not something an unauthenticated request may do.
		if (user?.status !== 'active' || !user.email) return null;
		const audience = admin ? 'admin' : 'storefront';
		return this.issueResetToken(user.id, this.normalizeEmail(user.email), audience, {
			token: this.messageSecrets(message.id)[0],
			sendKey: message.id,
		});
	}

	/**
	 * Where a sign-in code goes: the email that was typed, or the mobile as the account holds it, which is the one its
	 * owner proved (an account saved before numbers were read may hold it as it was typed then). Null when the account
	 * moved to another number since it was found.
	 */
	private async signInCodeGoesTo(typed: string, userId: string): Promise<string | null> {
		if (codeChannelOf(typed) === 'email') return typed;
		const { phone } = await this.publicCustomer(userId);
		return phone && this.nameOf(phone) === this.nameOf(typed) ? phone : null;
	}

	private async sendSignInCode(
		message: PendingAccountMessage,
		identifier: string,
		userId: string,
	): Promise<NotificationResult | null> {
		const digits = BigInt(`0x${this.messageSecrets(message.id)[0].slice(0, 16)}`) % 1_000_000n;
		const code = this.config.otp.localFixedCode ?? String(digits).padStart(6, '0');
		const input = { identifier, purpose: 'login', channel: codeChannelOf(identifier), userId } as const;
		const open = await this.findByHash(this.nameOf(identifier), (hash) => this.otps.findActive(hash, 'login'));
		if (message.preparedAt) {
			// A copy got as far as sending: the code still counts unless it was used, or a newer one replaced it.
			if (!open || !this.hashMatches(code, open.codeHash)) return null;
		} else {
			// Somebody who asked again since has that newer code already.
			if (open && open.createdAt > message.askedAt) return null;
			await this.keepCode(input, code, new Date(message.askedAt));
			await this.pendingMessages.markPrepared(message.id);
		}
		return this.sendCode(input, code, message.id);
	}

	/**
	 * What a message carries, made from its id with a key only the server holds: the same whenever and wherever it is
	 * made, so a copy that takes a message over sends the very code or link the first one wrote down, and neither is
	 * stored anywhere. Today's secret first; then, for the 30 days after a planned key change, the one made with the key
	 * before it, for a link that was sent with that one.
	 */
	messageSecrets(messageId: string): readonly [string, ...string[]] {
		return this.messageKeys('codes and links').map((key) =>
			createHmac('sha256', key).update(messageId).digest('hex'),
		) as [string, ...string[]];
	}

	/**
	 * Keeps a reset link's hash and sends the link, once under its send key. A copy that takes the message over finds the
	 * hash there already: it sends the same link, or nothing when the link was used meanwhile.
	 */
	private async issueResetToken(
		userId: string,
		destination: string,
		audience: SessionAudience,
		{ token, sendKey }: { token: string; sendKey: string },
	): Promise<NotificationResult | null> {
		const kept = await this.findByHash(token, (hash) => this.resets.findByHash(hash));
		if (kept?.consumedAt) return null;
		if (!kept) {
			const nowMs = Date.now();
			await this.resets.create({
				id: `prt_${randomUUID()}`,
				userId,
				tokenHash: this.hash(token),
				audience,
				ipHash: null,
				userAgentHash: null,
				createdAt: new Date(nowMs).toISOString(),
				expiresAt: new Date(nowMs + RESET_LINK_MS).toISOString(),
				consumedAt: null,
				purpose: 'password_reset',
				channel: null,
				sentTo: destination,
				usableUntil: null,
			});
		}

		// The staff's reset page is the admin's; a customer's is the shop's. `token` alone is for the MSG91 version that
		// built the link itself, until the one with `reset_url` is approved.
		return this.notifications.send({
			channel: 'email',
			category: 'transactional',
			templateKey: 'password_reset',
			destination,
			variables: { reset_url: this.accountLink(audience, '/auth/update-password', token), token },
			idempotencyKey: sendKey,
		});
	}

	/** The whole link an account email opens, on this deployment's shop or admin (see `accountLink`). */
	accountLink(audience: SessionAudience, page: AccountPage, token: string): string {
		return accountLink(this.config, audience, page, token);
	}

	/**
	 * Completes a password reset in one step: the link is used up, the new password is set (which bumps
	 * `tokenVersion`) and every session ends. A reset is the response to a suspected compromise, so nobody else may
	 * stay signed in with the new password in force, and a server that stops half way leaves the link usable and the
	 * account as it was. An operator's PIN use is suspended with it: a PIN somebody else knows would still open the
	 * account the reset was meant to secure. The PIN's hash is kept, so it can be used again after a sign-in with the
	 * new password.
	 */
	async completePasswordReset(
		token: string,
		newPassword: string,
		expectedAudience: SessionAudience,
	): Promise<{ userId: string } | null> {
		/**
		 * Strength BEFORE the token is consumed.
		 *
		 * `consume` is atomic and single-use. Refusing a weak password afterwards would spend
		 * the recovery token on a request that failed, leaving somebody who cannot sign in
		 * with no way back and a fresh email to request — the same trap the admin invite
		 * flow has, and for the same reason.
		 *
		 * Safe to check first: the verdict is a fact about the string the caller just typed
		 * and says nothing about whether the token was valid.
		 */
		assertPasswordAcceptable(newPassword);

		// The slow hash is worked out before the step, and only for a link that exists.
		if (!(await this.findByHash(token, (hash) => this.resets.findByHash(hash)))) return null;
		const at = new Date().toISOString();
		const passwordHash = await this.auth.hashPassword(newPassword);

		return this.transactions.withTransaction(async (context) => {
			const consumed = await this.findByHash(token, (hash) => this.resets.consume(hash, at));
			if (!consumed) return null;

			// A storefront recovery token must not reset an admin password, or vice versa. The
			// token is consumed either way — it is single-use by construction, and returning it
			// to the pool after an audience mismatch would let it be retried against the right
			// surface.
			if (consumed.audience !== expectedAudience) return null;

			// The link proves the mailbox it was sent to. Once the account's email is another one, whoever reads the
			// old mailbox may not set its password.
			if (consumed.sentTo) {
				const accounts = consumed.audience === 'admin' ? this.adminAuth : this.customerAuth;
				const holder = await accounts.findAuthStateById(consumed.userId);
				if (!holder?.email || this.normalizeEmail(holder.email) !== consumed.sentTo) return null;
			}

			const { userId } = consumed;
			if (consumed.audience === 'admin') {
				await this.adminAuth.setPasswordHash(userId, passwordHash, context);
				await this.adminAuth.setPinRevalidationRequired(userId, at);
			} else {
				await this.customerAuth.setPasswordHash(userId, passwordHash);
			}
			await this.sessions.revokeAllForUser(userId, 'password_changed', at);
			return { userId };
		});
	}

	/**
	 * Completes admin-minted customer activation (CRM).
	 *
	 * Reuses `passwordResetTokens` (same hash/TTL/consume path as password reset), then
	 * promotes `pending` → `active` and marks email verified when an address is present. An account the shop
	 * switched off, locked or deleted is refused: a link is no way round that.
	 */
	activateCustomer(token: string, newPassword: string): Promise<{ userId: string } | null> {
		return this.transactions.withTransaction(async () => {
			const result = await this.completePasswordReset(token, newPassword, 'storefront');
			if (!result) return null;

			const state = await this.customerAuth.findAuthStateById(result.userId);
			if (!state || (state.status !== 'pending' && state.status !== 'active')) return null;

			if (state.status === 'pending') {
				await this.customerAuth.activatePending(result.userId, new Date().toISOString());
			}
			if (state.email) {
				await this.customerAuth.markEmailVerified(result.userId, this.normalizeEmail(state.email));
			}
			return result;
		});
	}

	async issueEmailVerification(userId: string, email: string): Promise<void> {
		const normalized = this.normalizeEmail(email);
		const token = `${randomUUID()}${randomUUID()}`.replace(/-/g, '');
		const nowMs = Date.now();

		// Works for a day; the row stays 30 days more, so a late tap is told "expired" rather than "not valid".
		const usableUntil = nowMs + 24 * 60 * 60 * 1000;
		await this.verifications.create({
			id: `evt_${randomUUID()}`,
			userId,
			emailNormalized: normalized,
			tokenHash: this.hash(token),
			createdAt: new Date(nowMs).toISOString(),
			expiresAt: new Date(usableUntil + LINK_ROW_KEPT_MS).toISOString(),
			consumedAt: null,
			usableUntil: new Date(usableUntil).toISOString(),
		});

		await this.notifications.send({
			channel: 'email',
			category: 'transactional',
			templateKey: 'verify_email',
			destination: normalized,
			// `token` alone is for the MSG91 version that built the link itself, until the one with `verify_url` is approved.
			variables: { verify_url: this.accountLink('storefront', '/auth/verify-email', token), token },
		});
	}

	/**
	 * Spends a "verify your email" link. `used` when it was already spent, `not_held` when the account's email is no
	 * longer the address the link was sent to: the link proves that address only, so the account is left as it is. The
	 * link and the mark are one step: a server that stops in between leaves the link to be opened again.
	 */
	completeEmailVerification(token: string): Promise<'verified' | 'used' | 'not_held'> {
		return this.transactions.withTransaction(async () => {
			const consumed = await this.findByHash(token, (hash) =>
				this.verifications.consume(hash, new Date().toISOString()),
			);
			if (!consumed) return 'used';
			// Storefront-only: tokens are issued at customer registration. Fail closed if a row
			// ever points at an operator id — email verification has no audience field.
			if (consumed.userId.startsWith('adm_')) return 'not_held';
			const marked = await this.customerAuth.markEmailVerified(consumed.userId, consumed.emailNormalized);
			return marked ? 'verified' : 'not_held';
		});
	}

	/**
	 * Ends everything already sent for this customer's account: unused reset and "verify your email" links, and open
	 * codes. Called in the transaction that moves the account to another email or mobile, so nothing in the old
	 * mailbox or on the old number still opens or changes the account.
	 */
	async endLinksAndCodes(customerId: string, at: string): Promise<void> {
		await this.resets.revokeAllForUser(customerId, at);
		await this.verifications.revokeAllForUser(customerId, at);
		await this.otps.revokeOpenFor({ userId: customerId, identifiers: [] }, at);
	}

	/**
	 * Verifies an admin PIN under the locked policy: five failures lock PIN use for fifteen
	 * minutes. Password login stays available throughout — the lock is on the METHOD, not
	 * the account.
	 *
	 * ## The attempt is reserved before the PIN is looked at (audit B-20)
	 *
	 * One atomic write on the PIN's record counts this attempt, only while PIN use is not locked, and locks it in the
	 * same write when this is the attempt that reaches the limit. Before, the lock was read from the account as
	 * loaded earlier, the hash was checked, and the failure was counted afterwards: forty guesses sent together were
	 * all checked. Now they get five checks between them, on any number of API copies. A correct PIN clears the count.
	 *
	 * ## Every call does the same work
	 *
	 * Exactly one PIN hash is computed whatever happens: the real one when an attempt was reserved, a stand-in when
	 * there is no such account, no PIN, a lock, or the caller says the PIN may not be used here (`mayUsePin` false).
	 * So how long the answer takes says nothing about whether a sign-in name exists or its PIN is locked.
	 *
	 * ## A browser the person has signed in on is counted apart
	 *
	 * With `device` (the browser's id for this person, see `known-device.ts`) the attempt is reserved from that
	 * browser's own five, with a fifteen-minute lock of its own, never from the shared count, and a lock made by a
	 * stranger's guesses does not hold there. A correct PIN clears that browser's count only.
	 *
	 * `revalidation_required` is only ever returned for a CORRECT PIN: a password reset suspended PIN use, and the
	 * person who proves they know the PIN may be told why it did not sign them in. `locked` is returned when PIN use
	 * is locked (the PIN is then not checked at all) or when this wrong guess is the one that locked it.
	 */
	async verifyAdminPin(
		user: AdminUserAuthState | null,
		pin: string,
		mayUsePin = true,
		device: string | null = null,
	): Promise<'ok' | 'locked' | 'revalidation_required' | 'invalid'> {
		const spendTheSameTime = async () => {
			await this.auth.verifyPassword(pin, DUMMY_ARGON2_HASH).catch(() => false);
		};
		if (!user?.pinHash || !mayUsePin) {
			await spendTheSameTime();
			return 'invalid';
		}
		const now = Date.now();
		const attempts = device
			? await this.takeDevicePinTry(user.id, device)
			: await this.adminAuth.reservePinAttempt({
					adminUserId: user.id,
					maxAttempts: PIN_MAX_ATTEMPTS,
					lockUntil: new Date(now + PIN_LOCK_MINUTES * 60 * 1000).toISOString(),
					now: new Date(now).toISOString(),
				});
		if (attempts === null) {
			await spendTheSameTime();
			return 'locked';
		}
		if (await this.auth.verifyPassword(pin, user.pinHash)) {
			if (device) await this.clearDevicePinTries(user.id, device);
			else await this.adminAuth.clearPinLock(user.id);
			return user.pinRevalidationRequiredAt ? 'revalidation_required' : 'ok';
		}
		if (attempts >= PIN_MAX_ATTEMPTS) {
			this.logger.warn(`PIN locked for operator ${user.id} after ${attempts} failed attempts`);
			return 'locked';
		}
		return 'invalid';
	}

	/**
	 * Which of the browser's own five this PIN try is, or null while PIN use is locked there. The fifth starts the
	 * lock before the PIN is checked, so the fifteen minutes run from that try however long ago the first one was.
	 */
	private async takeDevicePinTry(adminUserId: string, device: string): Promise<number | null> {
		const counted = `${adminUserId}:${device}`;
		const lock = this.rateLimitKey('identifier', 'admin_known_device_pin_lock', counted);
		if ((await this.rateLimits.peek(lock, new Date().toISOString())) > 0) return null;
		const attempt = await this.takeAttempt('admin_known_device_pin', counted);
		if (attempt !== null && attempt >= PIN_MAX_ATTEMPTS)
			await this.reserveRateLimitAttempt('admin_known_device_pin_lock', counted);
		return attempt;
	}

	/** Ends a browser's own PIN count and lock: a right PIN, a new PIN or the right password was given there. */
	async clearDevicePinTries(adminUserId: string, device: string): Promise<void> {
		const counted = `${adminUserId}:${device}`;
		await this.clearRateLimitIdentifier('admin_known_device_pin', counted);
		await this.clearRateLimitIdentifier('admin_known_device_pin_lock', counted);
	}

	findAuthUserByEmail(email: string): Promise<CustomerAuthState | null> {
		return this.customerAuth.findAuthStateByEmail(this.normalizeEmail(email));
	}

	/**
	 * Resolves a CUSTOMER by email or phone.
	 *
	 * Both are login credentials under `DEC-SIGNUP-VERIFICATION`, so the storefront login paths
	 * take whatever the person typed rather than insisting on an address.
	 *
	 * A phone is looked for as the number read from it and, in the same look-up, as it was typed: an account saved
	 * before numbers were read may hold the text. That account is found and left as it is; when another account holds
	 * the number itself, that one is opened.
	 *
	 * Named for its population rather than sharing `findAuthUserByIdentifier` with the operator
	 * lookup below. One name serving two populations is precisely the ambiguity
	 * `DEC-ACCOUNT-SEPARATION` existed to remove, and the two return different shapes.
	 */
	findCustomerByIdentifier(identifier: string): Promise<CustomerAuthState | null> {
		return this.customerAuth.findAuthStateByIdentifier(this.nameOf(identifier), identifier.trim());
	}

	/** Resolves an OPERATOR by email, staff ID or an older username. */
	findAuthUserByIdentifier(identifier: string): Promise<AdminUserAuthState | null> {
		return this.adminAuth.findAuthStateByIdentifier(identifier.trim().toLowerCase());
	}

	findAuthUserById(userId: string): Promise<CustomerAuthState | AdminUserAuthState | null> {
		if (userId.startsWith('adm_')) return this.adminAuth.findAuthStateById(userId);
		return this.customerAuth.findAuthStateById(userId);
	}

	/** Loads the public customer projection for a storefront response body. */
	async publicCustomer(userId: string): Promise<Customer> {
		const user = await this.customers.findById(userId);
		if (!user) throw new UnauthorizedException('Account not found');
		return user;
	}

	/**
	 * Proves the person at the keyboard is still the account holder.
	 *
	 * Password when one is set — free, and stronger than a code delivered to a channel whoever
	 * holds the session may already be reading. OTP only for accounts that have no password yet,
	 * which is every social signup until they set one. WHICH proof applies is decided here, from
	 * account state, so a caller cannot pick the weaker one by offering it.
	 *
	 * Lives on the service rather than on a controller because three surfaces need it — connect,
	 * disconnect and set-password on the auth controller, and now the contact-change routes in
	 * another module. A second copy of a step-up check is how one of them ends up subtly weaker
	 * than the others.
	 */
	async assertStepUp(customerId: string, proof: { password?: string; otpCode?: string }): Promise<void> {
		const state = await this.customerAuth.findAuthStateById(customerId);
		const stepUpFailed = domainRefusal('step_up_required', 'Confirm it is you');
		const usesPassword = !!state?.passwordHash;
		// Nothing was offered to check, so nothing is counted: this is how a screen learns what to ask for.
		if (!(usesPassword ? proof.password : proof.otpCode)) throw stepUpFailed;

		// One of the account's tries, taken before anything is looked at: a session left open is no way to guess the
		// password or a code, however many guesses are sent together. Only somebody signed in here can use the count up,
		// so a stranger never keeps the shopper from their own settings, and a spent one is said in words.
		if (!(await this.reserveRateLimitAttempt('step_up', customerId))) {
			if (await this.firstRefusalOf(`step-up:${customerId}`))
				await this.recordStepUpRefusal(customerId, 'too_many_attempts');
			throw triesSpent();
		}
		const proved = await (usesPassword
			? this.verifyPassword(state, proof.password as string)
			: this.stepUpCodeFits(customerId, proof.otpCode as string));
		if (!proved) {
			await this.recordStepUpRefusal(customerId, usesPassword ? 'wrong_password' : 'wrong_code');
			throw stepUpFailed;
		}
		await this.clearRateLimitIdentifier('step_up', customerId);
	}

	/** Whether a code sent for THIS account fits: an address that moved here may still have one of its last holder. */
	private async stepUpCodeFits(customerId: string, code: string): Promise<boolean> {
		const customer = await this.publicCustomer(customerId);
		for (const identifier of [customer.email, customer.phone]) {
			if (!identifier) continue;
			const verified = await this.verifyOtp({ identifier, purpose: 'step_up', code });
			if (verified?.userId === customerId) return true;
		}
		return false;
	}

	/** Somebody signed in to a shopper's account could not prove it is theirs: kept with the account's other security events. */
	private async recordStepUpRefusal(customerId: string, reason: SignInRefusal): Promise<void> {
		await this.audit?.append({
			id: `aud_${randomUUID()}`,
			actorUserId: customerId,
			targetUserId: customerId,
			audience: 'storefront',
			action: 'customer.step_up.refused',
			entityType: 'customer',
			entityId: customerId,
			severity: 'warn',
			retentionTier: 'financial_security',
			diffs: [],
			metadata: { reason },
			requestId: null,
			ipHash: null,
			userAgentHash: null,
			createdAt: new Date().toISOString(),
		});
	}

	/** Loads the public operator projection for an admin response body. */
	async publicAdminUser(userId: string): Promise<AdminUser> {
		const user = await this.adminUsers.findById(userId);
		if (!user) throw new UnauthorizedException('Account not found');
		return user;
	}

	/** Population-aware loader retained for callers that already know the id prefix. */
	async publicUser(userId: string): Promise<Customer | AdminUser> {
		return userId.startsWith('adm_') ? this.publicAdminUser(userId) : this.publicCustomer(userId);
	}

	get customerRepository(): CustomerRepository {
		return this.customers;
	}

	get customerAuthRepository(): CustomerAuthRepository {
		return this.customerAuth;
	}

	get adminAuthRepository(): AdminUserAuthRepository {
		return this.adminAuth;
	}

	get adminUserRepository(): AdminUserRepository {
		return this.adminUsers;
	}
}
