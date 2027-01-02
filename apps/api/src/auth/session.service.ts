import { randomBytes, randomUUID } from 'node:crypto';

import { Inject, Injectable, Logger, NotFoundException, UnauthorizedException } from '@nestjs/common';
import {
	type AccessTokenClaims,
	type AdminRole,
	type AuthSession,
	type SessionAudience,
	type SessionListResponse,
	type SessionRevokeReason,
	toSessionSummary,
} from '@saha-textile/contracts';
import type {
	AdminUserAuthRepository,
	AuthPort,
	AuthSessionRepository,
	CustomerAuthRepository,
	TransactionContext,
	TransactionManagerPort,
} from '@saha-textile/core-domain';
import type { FastifyReply, FastifyRequest } from 'fastify';

import { cookieNames, csrfCookieOptions, requestCookieAudience, sessionCookieOptions } from '../common/cookies';
import { APP_CONFIG, type AppConfig } from '../config/app-config';
import { recentSessionReset } from './session-notice';
import { TokenHasher } from './token-hasher';
import { labelFromUserAgent, shouldBackfillDeviceLabel } from './device-label';
import type { AuthenticatedPrincipal } from './session.guard';
import {
	ADMIN_USER_AUTH_REPOSITORY,
	AUTH_PORT,
	AUTH_SESSION_REPOSITORY,
	CUSTOMER_AUTH_REPOSITORY,
	TRANSACTION_MANAGER,
} from '../infra/tokens';

/** Result of establishing or refreshing a session. Tokens go to COOKIES, never a body. */
export interface EstablishedSession {
	session: AuthSession;
	csrfToken: string;
}

/**
 * How many seconds a browser keeps the cookies of a session. `undefined` rather than a number makes them SESSION
 * cookies — no `Max-Age`, no `Expires` — so the browser drops them when it closes. That is the visible half of
 * "remember me"; the server-side idle TTL is the half that actually matters.
 */
export function sessionCookieSeconds(session: Pick<AuthSession, 'persistent' | 'expiresAt'>): number | undefined {
	if (!session.persistent) return undefined;
	return Math.max(1, Math.floor((new Date(session.expiresAt).getTime() - Date.now()) / 1000));
}

interface SessionUser {
	id: string;
	role: AdminRole | null;
	tokenVersion: number;
	permissionsVersion: number;
}

export interface LiveSessionExpectation {
	userId?: string;
	audience?: SessionAudience;
}

/**
 * Session lifetimes. Admin idles out faster than storefront because an unattended admin
 * tab is a materially worse exposure; the absolute cap bounds a stolen refresh token
 * even if it is used continuously.
 *
 * Admin idle must outlive the 15-minute soft-lock UI window so PIN resume can still call
 * `refresh` on a live session (owner lock: soft lock preserves mounted route/form state).
 * Soft-lock = presence proof; this idle TTL = hard kill.
 */
export const ADMIN_IDLE_TTL_SECONDS = 60 * 60;

/**
 * The admin's 15-minute lock, held by the server (owner, 2026-11-20: a reload must not skip it).
 *
 * The admin app sends an activity signal at most once a minute while the operator types, clicks or
 * scrolls, and locks itself after 15 minutes without one. The server treats a session as locked
 * when the lock was set, or when no activity has come for 15 minutes plus a short grace (the
 * signal's own one-minute step and clock drift), so a closed tab, a sleeping laptop or a reload
 * comes back to the lock too. Only the PIN or password clears it.
 */
export const ADMIN_LOCK_AFTER_SECONDS = 15 * 60;
export const ADMIN_LOCK_GRACE_SECONDS = 2 * 60;

/** Whether an admin session is behind the lock at `nowMs`. Storefront sessions never are. */
export function isAdminSessionLocked(session: AuthSession, nowMs: number = Date.now()): boolean {
	if (session.audience !== 'admin') return false;
	if (session.lockedAt) return true;
	const lastActive = Date.parse(session.lastActiveAt ?? session.lastSeenAt ?? session.createdAt);
	if (!Number.isFinite(lastActive)) return false;
	return nowMs - lastActive > (ADMIN_LOCK_AFTER_SECONDS + ADMIN_LOCK_GRACE_SECONDS) * 1000;
}
export const STOREFRONT_IDLE_TTL_SECONDS = 60 * 60 * 24 * 30;

/**
 * Idle TTL for a storefront session the person did NOT ask to be remembered.
 *
 * Long enough to survive a reload, a lunch break or a checkout detour; short enough that a
 * refresh token captured from a shared machine is worth far less than one from a remembered
 * session. Admin has no "remember me" — it keeps its own hour either way.
 */
export const STOREFRONT_TRANSIENT_IDLE_TTL_SECONDS = 60 * 60 * 24;

const IDLE_TTL_SECONDS: Record<SessionAudience, number> = {
	storefront: STOREFRONT_IDLE_TTL_SECONDS,
	admin: ADMIN_IDLE_TTL_SECONDS,
};

/**
 * The idle TTL a session actually gets, honouring "remember me".
 *
 * Both halves of the promise move together. Shortening only the cookie would be theatre: the
 * browser would forget the session, but a refresh token lifted off the wire would still be
 * accepted for the full thirty days.
 */
function idleTtlSeconds(audience: SessionAudience, persistent: boolean): number {
	if (audience === 'admin' || persistent) return IDLE_TTL_SECONDS[audience];
	return STOREFRONT_TRANSIENT_IDLE_TTL_SECONDS;
}
const ABSOLUTE_TTL_SECONDS: Record<SessionAudience, number> = {
	storefront: 60 * 60 * 24 * 90,
	admin: 60 * 60 * 12,
};

@Injectable()
export class SessionService {
	private readonly logger = new Logger(SessionService.name);

	constructor(
		@Inject(APP_CONFIG) private readonly config: AppConfig,
		@Inject(AUTH_PORT) private readonly auth: AuthPort,
		@Inject(AUTH_SESSION_REPOSITORY) private readonly sessions: AuthSessionRepository,
		@Inject(CUSTOMER_AUTH_REPOSITORY) private readonly customerAuth: CustomerAuthRepository,
		@Inject(ADMIN_USER_AUTH_REPOSITORY) private readonly adminAuth: AdminUserAuthRepository,
		@Inject(TRANSACTION_MANAGER) private readonly transactions: TransactionManagerPort,
	) {}

	/**
	 * Hashes an opaque token with the server pepper.
	 *
	 * HMAC, not a plain digest: without the server-side key, a database dump alone does
	 * not let an attacker verify guesses offline. Opaque tokens carry 256 bits of entropy,
	 * so no slow KDF is needed — there is nothing to brute force.
	 */
	hashOpaqueToken(value: string): string {
		return this.tokens.hash(value);
	}

	private hash(value: string): string {
		return this.hashOpaqueToken(value);
	}

	private tokenHasher?: TokenHasher;

	/** The current token key, and the previous one for 30 days after a planned change. */
	private get tokens(): TokenHasher {
		return (this.tokenHasher ??= new TokenHasher(this.config));
	}

	/** The session a refresh token belongs to, under the current or the previous token key. */
	private async sessionByRefreshToken(presented: string): Promise<{ session: AuthSession; hash: string } | null> {
		const hit = await this.tokens.find(presented, (hash) => this.sessions.findByRefreshTokenHash(hash));
		return hit ? { session: hit.found, hash: hit.hash } : null;
	}

	/** 256 bits of CSPRNG entropy — refresh tokens are opaque, never JWTs. */
	private opaqueToken(): string {
		return randomBytes(32).toString('base64url');
	}

	/**
	 * Fail-closed liveness check for an AuthSession row.
	 *
	 * Missing, revoked, idle-expired, absolute-expired, or identity-mismatched sessions
	 * are all rejected. Callers must not fall open when this returns false.
	 */
	isLiveSession(session: AuthSession | null | undefined, expected?: LiveSessionExpectation): session is AuthSession {
		if (!session) return false;
		if (session.revokedAt) return false;
		const nowMs = Date.now();
		if (new Date(session.expiresAt).getTime() <= nowMs) return false;
		if (new Date(session.absoluteExpiresAt).getTime() <= nowMs) return false;
		if (expected?.userId && session.userId !== expected.userId) return false;
		if (expected?.audience && session.audience !== expected.audience) return false;
		return true;
	}

	/**
	 * The idle expiry a rotation writes. For an admin session it counts from the operator's last
	 * real activity, not from the refresh: a locked tab that keeps its cookies fresh in the
	 * background must still be signed out an hour after anyone last used it.
	 */
	private nextIdleExpiry(current: AuthSession, nowMs: number): string {
		const fromNow = nowMs + idleTtlSeconds(current.audience, current.persistent) * 1000;
		if (current.audience !== 'admin' || !current.lastActiveAt) return new Date(fromNow).toISOString();
		const fromActivity = Date.parse(current.lastActiveAt) + ADMIN_IDLE_TTL_SECONDS * 1000;
		return new Date(Math.min(fromNow, Number.isFinite(fromActivity) ? fromActivity : fromNow)).toISOString();
	}

	/** Puts the admin lock up for this session (idempotent: an earlier lock time is kept). */
	async lockAdminSession(session: AuthSession): Promise<void> {
		if (session.lockedAt) return;
		await this.sessions.setLock(session.id, new Date().toISOString());
	}

	/** Clears the lock after the PIN or password, and counts the proof as activity. */
	async unlockAdminSession(sessionId: string): Promise<void> {
		await this.sessions.setLock(sessionId, null, new Date().toISOString());
	}

	/** The operator is present (the admin's activity signal). */
	async markAdminActive(sessionId: string): Promise<void> {
		await this.sessions.markActive(sessionId, new Date().toISOString());
	}

	async findLiveById(sessionId: string, expected?: LiveSessionExpectation): Promise<AuthSession | null> {
		const session = await this.sessions.findById(sessionId);
		return this.isLiveSession(session, expected) ? session : null;
	}

	/**
	 * Resolves the live AuthSession for CSRF/session binding.
	 *
	 * Prefer the access-cookie `sid` (authenticated identity) so CSRF is bound to the
	 * session the access token claims, not whichever refresh cookie happens to resolve.
	 * Fall back to the refresh cookie when the access JWT is absent or unverifiable
	 * (refresh / logout paths).
	 */
	async resolveLiveSessionFromRequest(request: FastifyRequest): Promise<AuthSession | null> {
		const names = cookieNames(this.config, requestCookieAudience(request));
		const access = this.readCookie(request, names.access);
		if (access) {
			try {
				const claims = (await this.auth.verifyToken(access)) as unknown as Record<string, unknown>;
				const sessionId = String(claims.sid ?? '');
				const userId = String(claims.sub ?? '');
				const audience = claims.aud as SessionAudience | undefined;
				if (sessionId && userId && audience) {
					return this.findLiveById(sessionId, { userId, audience });
				}
			} catch {
				// Access JWT expired/invalid — refresh may still identify a live session.
			}
		}

		const refresh = this.readCookie(request, names.refresh);
		if (!refresh) return null;
		const session = (await this.sessionByRefreshToken(refresh))?.session ?? null;
		return this.isLiveSession(session) ? session : null;
	}

	/**
	 * Issues or preserves a CSRF token.
	 *
	 * Policy B (active session): do not replace a still-valid session-bound token on GET —
	 * cross-site top-level navigations send SameSite=lax cookies and must not become a
	 * session DoS primitive. If the cookie is missing or no longer matches the
	 * stored hash, recover by atomically rotating `csrfSecretHash` and issuing the new
	 * value. Anonymous callers still receive an unbound pre-session token.
	 */
	async issueCsrfToken(request: FastifyRequest, reply: FastifyReply): Promise<string> {
		// The browser app reads this token from the response, so a cached copy would be a stale one.
		void reply.header('Cache-Control', 'no-store');

		const names = cookieNames(this.config, requestCookieAudience(request));
		const session = await this.resolveLiveSessionFromRequest(request);
		const presented = this.readCookie(request, names.csrf);

		if (session) {
			if (presented && this.verifyCsrfForSession(session, presented)) {
				void reply.setCookie(names.csrf, presented, csrfCookieOptions(this.config));
				return presented;
			}

			const csrfToken = this.opaqueToken();
			const updated = await this.sessions.updateCsrfSecretHash(session.id, this.hash(csrfToken));
			if (!updated) {
				throw new UnauthorizedException('Session is no longer valid');
			}
			void reply.setCookie(names.csrf, csrfToken, csrfCookieOptions(this.config));
			return csrfToken;
		}

		const csrfToken = this.opaqueToken();
		void reply.setCookie(names.csrf, csrfToken, csrfCookieOptions(this.config));
		return csrfToken;
	}

	/**
	 * Issues a brand-new session: a fresh refresh family, a session-bound CSRF secret, and
	 * cookies. This is the ONLY place a session is born, so audience, lifetimes, and cookie
	 * attributes cannot drift between login paths.
	 *
	 * The session is saved in a step that looks at the account again and holds it (`holdForSignIn`): an account that was
	 * switched off or deleted, or got a new password, since `input.user` was read opens no session. Whoever changed it
	 * ended the sessions there were, so one saved a moment later would outlive the change. It is refused as a wrong
	 * password is, whatever the way in.
	 */
	async establish(input: {
		user: SessionUser;
		audience: SessionAudience;
		reply: FastifyReply;
		request: FastifyRequest;
		/**
		 * "Remember me". Defaults to FALSE — the safe reading of an absent answer is that
		 * nobody asked to stay signed in, so a caller that forgets to pass it gets a session
		 * cookie rather than a month on someone else's machine.
		 */
		persistent?: boolean;
		/** What the sign-in also writes, saved with the session or not at all. */
		alongside?: () => Promise<void>;
	}): Promise<EstablishedSession> {
		const nowMs = Date.now();
		const persistent = input.persistent ?? false;
		const refreshToken = this.opaqueToken();
		const csrfToken = this.opaqueToken();

		const wanted: AuthSession = {
			id: `sess_${randomUUID()}`,
			userId: input.user.id,
			audience: input.audience,
			roleAtLogin: input.user.role,
			refreshTokenHash: this.hash(refreshToken),
			refreshFamilyId: `fam_${randomUUID()}`,
			rotationCounter: 0,
			previousRefreshTokenHash: null,
			replacedBySessionId: null,
			csrfSecretHash: this.hash(csrfToken),
			device: (() => {
				const userAgentHeader = input.request.headers['user-agent'];
				const userAgent = Array.isArray(userAgentHeader) ? userAgentHeader[0] : userAgentHeader;
				const userAgentHash = this.hashHeader(userAgent);
				return {
					userAgentHash,
					ipHash: this.hashHeader(input.request.ip),
					country: null,
					label: labelFromUserAgent(userAgent, userAgentHash),
				};
			})(),
			persistent,
			createdAt: new Date(nowMs).toISOString(),
			lastSeenAt: new Date(nowMs).toISOString(),
			expiresAt: new Date(nowMs + idleTtlSeconds(input.audience, persistent) * 1000).toISOString(),
			absoluteExpiresAt: new Date(nowMs + ABSOLUTE_TTL_SECONDS[input.audience] * 1000).toISOString(),
			revokedAt: null,
			revokeReason: null,
			// Signing in is presence: an admin session starts active and unlocked.
			lastActiveAt: input.audience === 'admin' ? new Date(nowMs).toISOString() : null,
			lockedAt: null,
		};

		const opened = await this.transactions.withTransaction(async (context) => {
			const user = await this.asProved(input.user, input.audience, context);
			if (!user) return null;
			const session = await this.sessions.create({ ...wanted, roleAtLogin: user.role });
			await input.alongside?.();
			return { session, user };
		});
		if (!opened) throw new UnauthorizedException('Invalid credentials');
		await this.writeCookies({ ...opened, refreshToken, csrfToken, reply: input.reply });
		return { session: opened.session, csrfToken };
	}

	/** The account of a sign-in as it is now, held for the running step; null when the proof no longer counts. */
	private async asProved(
		user: SessionUser,
		audience: SessionAudience,
		context: TransactionContext,
	): Promise<SessionUser | null> {
		if (audience === 'admin') {
			const held = await this.adminAuth.holdForSignIn(user.id, user.tokenVersion, context);
			return held && { ...user, ...held };
		}
		return (await this.customerAuth.holdForSignIn(user.id, user.tokenVersion, context)) ? user : null;
	}

	/**
	 * Rotates a refresh token, with reuse detection.
	 *
	 * Three outcomes:
	 *  - the token matches a live session       → rotate and re-issue;
	 *  - the token matches a session's PREVIOUS hash → it was already rotated away, so it
	 *    leaked: revoke the entire family and refuse. This is the whole point of storing
	 *    the previous hash;
	 *  - no match → refuse.
	 *
	 * The conditional update in the repository is what makes two concurrent refreshes with
	 * the same token safe: one wins, the loser is treated as reuse.
	 */
	/**
	 * Revokes the whole refresh family when the presented token was already rotated away.
	 *
	 * Separated from `refresh()` so it can run BEFORE the CSRF check rather than after it.
	 * Presenting a token that a previous rotation replaced is proof of compromise regardless
	 * of how the request is shaped: only someone who captured that value can produce it,
	 * because the browser holds the current one. Deciding that behind CSRF meant an attacker
	 * with a stolen refresh cookie and no CSRF token received a quiet 403 while the
	 * legitimate session carried on and nothing was recorded — the block held, the alarm did
	 * not sound.
	 *
	 * This cannot be turned into a denial-of-service by a cross-site page: such a request
	 * carries whatever cookie the browser currently holds, which is the CURRENT token, and a
	 * current token is not a previous one. Reaching this branch requires a 256-bit value that
	 * matches a stored previous-token hash.
	 *
	 * Returns `true` when reuse was detected and the family revoked; the caller decides how
	 * to answer. Cookies are cleared either way, because the browser holding them is either
	 * compromised or hopelessly stale.
	 */
	async revokeFamilyIfRefreshReused(request: FastifyRequest, reply: FastifyReply): Promise<boolean> {
		const presented = this.readCookie(request, cookieNames(this.config, requestCookieAudience(request)).refresh);
		if (!presented) return false;

		const compromised =
			(await this.tokens.find(presented, (hash) => this.sessions.findByPreviousRefreshTokenHash(hash)))?.found ??
			null;
		if (!compromised) return false;

		const revoked = await this.sessions.revokeFamily(
			compromised.refreshFamilyId,
			'reuse_detected',
			new Date().toISOString(),
		);
		this.logger.warn(
			`Refresh token reuse detected for session ${compromised.id}; revoked ${revoked} session(s) in family ${compromised.refreshFamilyId}`,
		);
		this.clearEndedSession(reply);
		return true;
	}

	async refresh(input: {
		request: FastifyRequest;
		reply: FastifyReply;
		audience: SessionAudience;
	}): Promise<EstablishedSession> {
		const names = cookieNames(this.config, input.audience);
		const presented = this.readCookie(input.request, names.refresh);
		if (!presented) throw new UnauthorizedException('No refresh token');

		// Normally already handled by `RefreshReuseGuard` before CSRF ran. Kept here so the
		// use case is safe on its own terms: a caller that reaches this method by another
		// path must not be able to rotate with a token that was already replaced.
		if (await this.revokeFamilyIfRefreshReused(input.request, input.reply)) {
			throw new UnauthorizedException('Session revoked');
		}

		// Found under the current or the previous token key; the rotation below stores the new
		// token under the current key, which moves a session off the previous key on its next refresh.
		const hit = await this.sessionByRefreshToken(presented);
		const current = hit?.session;
		const presentedHash = hit?.hash ?? this.hash(presented);
		if (!current || current.revokedAt || current.audience !== input.audience) {
			this.clearEndedSession(input.reply);
			throw new UnauthorizedException('Invalid session');
		}

		const nowMs = Date.now();
		if (new Date(current.absoluteExpiresAt).getTime() <= nowMs || new Date(current.expiresAt).getTime() <= nowMs) {
			await this.sessions.revoke(current.id, 'logout', new Date(nowMs).toISOString());
			this.clearEndedSession(input.reply);
			throw new UnauthorizedException('Session expired');
		}

		const nextRefresh = this.opaqueToken();
		const csrfToken = this.opaqueToken();
		const rotated = await this.sessions.rotate({
			sessionId: current.id,
			nextRefreshTokenHash: this.hash(nextRefresh),
			previousRefreshTokenHash: presentedHash,
			// Rotated in the same update as the refresh token, so cookie and stored hash
			// can never drift apart.
			nextCsrfSecretHash: this.hash(csrfToken),
			// Carries the original choice forward: rotating must never quietly upgrade a
			// browser-session login into a remembered one.
			expiresAt: this.nextIdleExpiry(current, nowMs),
			lastSeenAt: new Date(nowMs).toISOString(),
		});

		if (!rotated) {
			// Lost the race: another request already rotated this token, so this one is a replay.
			await this.sessions.revokeFamily(current.refreshFamilyId, 'reuse_detected', new Date(nowMs).toISOString());
			this.clearEndedSession(input.reply);
			throw new UnauthorizedException('Session revoked');
		}

		/**
		 * Re-read the user on every refresh. A refresh is the moment to notice that an
		 * account was disabled or its versions were bumped — minting a new token from stale
		 * in-memory values would let a revoked account keep renewing itself indefinitely.
		 */
		const sessionUser = await this.sessionUserForAudience(rotated.userId, rotated.audience);
		if (!sessionUser) {
			await this.sessions.revokeAllForUser(rotated.userId, 'disabled_user', new Date(nowMs).toISOString());
			this.clearEndedSession(input.reply);
			throw new UnauthorizedException('Account is not active');
		}

		const userAgentHeader = input.request.headers['user-agent'];
		const userAgent = Array.isArray(userAgentHeader) ? userAgentHeader[0] : userAgentHeader;
		const ua = typeof userAgent === 'string' ? userAgent : '';
		let sessionForCookies = rotated;
		if (shouldBackfillDeviceLabel(rotated.device.label, ua)) {
			const nextLabel = labelFromUserAgent(ua, rotated.device.userAgentHash);
			await this.sessions.updateDeviceLabel(rotated.id, nextLabel);
			sessionForCookies = {
				...rotated,
				device: { ...rotated.device, label: nextLabel },
			};
		}

		await this.writeCookies({
			session: sessionForCookies,
			refreshToken: nextRefresh,
			csrfToken,
			user: sessionUser,
			reply: input.reply,
		});
		return { session: sessionForCookies, csrfToken };
	}

	/** Revokes the request's session; the person it belonged to, when known (brief 26 N10's sign-out record). */
	async revoke(
		request: FastifyRequest,
		reply: FastifyReply,
		reason: SessionRevokeReason = 'logout',
	): Promise<string | null> {
		let userId: string | null = null;
		const presented = this.readCookie(request, cookieNames(this.config, requestCookieAudience(request)).refresh);
		if (presented) {
			const session = (await this.sessionByRefreshToken(presented))?.session;
			if (session) {
				await this.sessions.revoke(session.id, reason, new Date().toISOString());
				userId = session.userId;
			}
		} else {
			// Access-only logout: still revoke the sid so the access JWT dies immediately.
			const access = this.readCookie(request, cookieNames(this.config, requestCookieAudience(request)).access);
			if (access) {
				try {
					const claims = (await this.auth.verifyToken(access)) as unknown as Record<string, unknown>;
					const sessionId = String(claims.sid ?? '');
					if (sessionId) await this.sessions.revoke(sessionId, reason, new Date().toISOString());
					userId = typeof claims.sub === 'string' ? claims.sub : null;
				} catch {
					// Invalid access token — nothing left to revoke server-side.
				}
			}
		}
		this.clearCookies(reply);
		return userId;
	}

	/** Revokes every session a user holds — used by password change, disable, and logout-all. */
	/**
	 * How many sessions this account currently has live.
	 *
	 * Exposed as a COUNT rather than the session rows: Security Settings needs to tell an
	 * operator "you are signed in on three devices", and handing a controller the rows would
	 * put device fingerprints and token hashes one careless serialization away from a screen.
	 */
	async countActiveForUser(userId: string, audience?: SessionAudience): Promise<number> {
		return (await this.sessions.listActiveForUser(userId, audience)).length;
	}

	async revokeAllForUser(userId: string, reason: SessionRevokeReason): Promise<number> {
		return this.sessions.revokeAllForUser(userId, reason, new Date().toISOString());
	}

	/**
	 * The caller's own live sessions, newest first, projected onto the read model.
	 *
	 * Scoped by audience as well as by user, deliberately: the same human may hold a storefront
	 * session and an admin session, and showing one surface's devices on the other would leak
	 * the existence of back-office access to a shop account that has no business knowing about
	 * it. A device list is also an ownership surface, so it is derived from the PRINCIPAL and
	 * never from an id the caller supplies.
	 */
	async listOwnSessions(principal: AuthenticatedPrincipal): Promise<SessionListResponse> {
		const sessions = await this.sessions.listActiveForUser(principal.userId, principal.audience);
		const items = sessions
			.slice()
			.sort((left, right) => Date.parse(right.createdAt) - Date.parse(left.createdAt))
			.map((session) =>
				toSessionSummary(
					{
						...session,
						device: {
							...session.device,
							// Older sessions were stored with label:null — still distinguish devices
							// via the UA hash suffix without inventing hardware IDs.
							label: session.device.label ?? labelFromUserAgent(undefined, session.device.userAgentHash),
						},
					},
					principal.sessionId,
				),
			);

		return { items };
	}

	/**
	 * Ends one named session belonging to the caller.
	 *
	 * A session that is not the caller's answers **404**, never 403, which is the locked
	 * ownership rule: a 403 would confirm the id exists and turn this into a probe for other
	 * people's session ids. The same 404 covers an id that never existed, one already revoked,
	 * and one belonging to the caller's OTHER audience.
	 *
	 * Revoking the current session is allowed and is not a special case — it is what "sign this
	 * device out" means when the device is this one. The cookies are cleared by the caller, so
	 * the operator is not left holding credentials for a session that no longer exists.
	 */
	async revokeOwnSession(principal: AuthenticatedPrincipal, sessionId: string): Promise<{ wasCurrent: boolean }> {
		const session = await this.sessions.findById(sessionId);
		const owned =
			session &&
			!session.revokedAt &&
			session.userId === principal.userId &&
			session.audience === principal.audience;

		if (!owned) throw new NotFoundException('Resource not found');

		await this.sessions.revoke(session.id, 'logout', new Date().toISOString());
		return { wasCurrent: session.id === principal.sessionId };
	}

	/**
	 * Ends every OTHER session, keeping the caller signed in where they are.
	 *
	 * This is the "I think somebody else is signed in as me" control, so the one thing it must
	 * not do is sign the person using it out — that would leave them re-authenticating on a
	 * device they already trust while whatever prompted the panic is still live elsewhere.
	 */
	revokeOtherSessions({ sessionId, userId, audience }: AuthenticatedPrincipal): Promise<number> {
		return this.sessions.revokeOthers({ id: sessionId, userId, audience }, 'logout_all', new Date().toISOString());
	}

	/**
	 * Verifies that a presented CSRF token belongs to THIS session.
	 *
	 * The Chunk C guard only proved cookie and header agreed, which stops a cross-site
	 * forgery but not a token lifted from another session. Comparing against the session's
	 * stored secret hash closes that.
	 */
	verifyCsrfForSession(session: Pick<AuthSession, 'csrfSecretHash'>, presentedToken: string): boolean {
		return this.tokens.matches(presentedToken, session.csrfSecretHash);
	}

	/**
	 * The day everyone was signed out after a key leak, when this browser still holds a session that
	 * no longer matches and it happened within 30 days; otherwise null. The sign-in pages show it.
	 */
	async signedOutNotice(request: FastifyRequest): Promise<string | null> {
		const day = recentSessionReset(this.config.cookies.sessionsResetAt);
		if (!day) return null;
		const presented = this.readCookie(request, cookieNames(this.config, requestCookieAudience(request)).refresh);
		if (!presented) return null;
		return (await this.sessionByRefreshToken(presented)) ? null : day;
	}

	async findByRefreshCookie(request: FastifyRequest): Promise<AuthSession | null> {
		const presented = this.readCookie(request, cookieNames(this.config, requestCookieAudience(request)).refresh);
		return presented ? ((await this.sessionByRefreshToken(presented))?.session ?? null) : null;
	}

	private async sessionUserForAudience(userId: string, audience: SessionAudience): Promise<SessionUser | null> {
		if (audience === 'admin') {
			const user = await this.adminAuth.findAuthStateById(userId);
			if (!user || user.status !== 'active') return null;
			return {
				id: user.id,
				role: user.role,
				tokenVersion: user.tokenVersion,
				permissionsVersion: user.permissionsVersion,
			};
		}

		const user = await this.customerAuth.findAuthStateById(userId);
		if (!user || user.status !== 'active') return null;
		return {
			id: user.id,
			role: null,
			tokenVersion: user.tokenVersion,
			permissionsVersion: 0,
		};
	}

	private hashHeader(value: string | undefined): string | null {
		return value ? this.hash(value) : null;
	}

	private readCookie(request: FastifyRequest, name: string): string | undefined {
		return (request as FastifyRequest & { cookies?: Record<string, string> }).cookies?.[name];
	}

	/**
	 * Writes the access, refresh, and CSRF cookies.
	 *
	 * The access token is a short-lived JWT carrying `sid`, `tokenVersion`, and
	 * `permissionsVersion`. SessionGuard still loads the AuthSession by `sid` so logout
	 * and family revocation take effect immediately without bumping every other session's
	 * tokenVersion.
	 */
	private async writeCookies(input: {
		session: AuthSession;
		refreshToken: string;
		csrfToken: string;
		user: SessionUser;
		reply: FastifyReply;
	}): Promise<void> {
		// The session's own audience, not the route's: the cookies always match the session.
		const names = cookieNames(this.config, input.session.audience);
		const claims: Omit<AccessTokenClaims, 'iat' | 'exp'> = {
			iss: 'saha-textile-api',
			aud: input.session.audience,
			sub: input.session.userId,
			sid: input.session.id,
			role: input.session.roleAtLogin,
			tokenVersion: input.user.tokenVersion,
			permissionsVersion: input.user.permissionsVersion,
			jti: randomUUID(),
		};

		const accessToken = await this.auth.signAccessToken(
			claims as unknown as Parameters<AuthPort['signAccessToken']>[0],
		);
		const maxAgeSeconds = sessionCookieSeconds(input.session);

		void input.reply
			.setCookie(names.access, accessToken, sessionCookieOptions(this.config, maxAgeSeconds))
			.setCookie(names.refresh, input.refreshToken, sessionCookieOptions(this.config, maxAgeSeconds))
			.setCookie(names.csrf, input.csrfToken, csrfCookieOptions(this.config));
	}

	/**
	 * What a browser loses when its renewal finds the session ended: the session's own cookies, and with a shop session
	 * the guest's bag that could not join the account (`st_guest`). That bag may name the person a gift card is for, with
	 * their email and mobile, so it never waits there for whoever uses the browser next. Only an answer of the store
	 * that the session is over comes here: a store that did not answer throws before it, and clears nothing.
	 */
	private clearEndedSession(reply: FastifyReply): void {
		this.clearCookies(reply);
		if (requestCookieAudience(reply.request) !== 'storefront') return;
		void reply.setCookie(cookieNames(this.config).guest, '', sessionCookieOptions(this.config, 0));
	}

	clearCookies(reply: FastifyReply): void {
		// Only the cookies of the audience this request is about; the other session is untouched.
		const names = cookieNames(this.config, requestCookieAudience(reply.request));
		const options = sessionCookieOptions(this.config, 0);
		void reply
			.setCookie(names.access, '', options)
			.setCookie(names.refresh, '', options)
			.setCookie(names.csrf, '', csrfCookieOptions(this.config));
	}
}
