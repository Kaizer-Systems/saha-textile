import { randomUUID } from 'node:crypto';

import {
	Body,
	Controller,
	Delete,
	Get,
	HttpCode,
	HttpStatus,
	Inject,
	Optional,
	Param,
	Patch,
	Post,
	Req,
	Res,
	UnauthorizedException,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import {
	AdminInviteAcceptRequest,
	AdminInviteRequest,
	AdminLoginRequest,
	type AdminMeResponse,
	type AdminUser,
	AdminPasswordForgotRequest,
	AdminPasswordResetRequest,
	AdminPinLoginRequest,
	AdminResumeRequest,
	AdminPinSetupRequest,
	AdminSelfProfileUpdateRequest,
	type AdminUserAuthState,
	type GenericAcceptedResponse,
	type MessageWent,
	AdminPasswordChangeRequest,
	AdminPinRemovalRequest,
	type AdminInviteListResponse,
	type AdminInviteView,
	type AdminSecuritySettingsResponse,
	type SessionInfo,
	type SessionListResponse,
	type SessionRevokeResponse,
	type SignInRefusal,
} from '@saha-textile/contracts';
import { financialYearOfDay, istDay, rateLimitClientScope } from '@saha-textile/core-domain';
import type { AuditLogRepository, CompanyRepository, TransactionManagerPort } from '@saha-textile/core-domain';

type AdminAuthSessionResponse = { user: AdminUser; session: SessionInfo };
import type { CsrfTokenResponse, SessionNoticeResponse } from '@saha-textile/contracts';
import type { FastifyReply, FastifyRequest } from 'fastify';

import { ChangeSignals } from '../infra/cluster/change-signals';
import { STAFF_NAMES_TOPIC } from '../common/change-topics';
import { yearStartMonthOf } from '../common/company-year';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { AccessService } from '../access/access.service';
import { APP_CONFIG, type AppConfig } from '../config/app-config';
import { AUDIT_LOG_REPOSITORY, COMPANY_REPOSITORY, TRANSACTION_MANAGER } from '../infra/tokens';
import { isStaffDevice, knownDevice, passwordBudget, passwordTryOf, rememberDevice } from './known-device';
import { SignInAuditService, type SignInEvent } from './sign-in-audit';
import { AdminInviteService, type SentInvite } from './admin-invite.service';
import { AdminSecurityService } from './admin-security.service';
import { AuthService } from './auth.service';
import { domainRefusal } from './domain-refusal';
import { Principal } from './ownership';
import { tooManyRequests } from './rate-limit-response';
import { RotatesSession } from './refresh-reuse.guard';
import {
	type AuthenticatedPrincipal,
	AllowWhileLocked,
	Audience,
	Public,
	RequirePermissions,
	RequireRoles,
} from './session.guard';
import { isAdminSessionLocked, SessionService } from './session.service';
import { API_TAGS } from '../openapi-tags';
import { NotPlaceBound } from '../locations/place.decorator';

/**
 * Admin authentication.
 *
 * `@Audience('admin')` is the isolation the owner lock requires: a storefront session
 * cookie can never satisfy these routes, and the admin session this issues can never
 * satisfy a storefront-only one — even for the same person holding both.
 */
/**
 * The one response admin recovery ever returns.
 *
 * Held as a constant so no future edit can accidentally make one branch answer differently
 * from another — that difference is the whole enumeration risk.
 */
const ADMIN_RECOVERY_ACCEPTED: GenericAcceptedResponse = {
	message: 'If the details are correct, we have sent you an email.',
};

@ApiTags(API_TAGS.auth)
@NotPlaceBound('a person’s own sign-in, sessions, PIN and profile, and invitations, which follow the grant rules')
@Controller('auth/admin')
@Audience('admin')
export class AdminAuthController {
	constructor(
		private readonly auth: AuthService,
		private readonly sessions: SessionService,
		private readonly adminInvites: AdminInviteService,
		private readonly security: AdminSecurityService,
		private readonly access: AccessService,
		@Inject(APP_CONFIG) private readonly config: AppConfig,
		@Inject(TRANSACTION_MANAGER) private readonly transactions: TransactionManagerPort,
		@Inject(AUDIT_LOG_REPOSITORY) private readonly audit: AuditLogRepository,
		// Brief 26 N10: sign-ins, failures, lock-outs and sign-outs in the audit trail (optional for older setups).
		@Optional() @Inject(SignInAuditService) private readonly signIns: SignInAuditService | null = null,
		// Owner lock (12 Dec 2026): the company's books year for every admin screen (optional for older setups).
		@Optional()
		@Inject(COMPANY_REPOSITORY)
		private readonly company: Pick<CompanyRepository, 'getProfile'> | null = null,
		// Every API copy drops the staff names it keeps when one person's name changes.
		@Optional() @Inject(ChangeSignals) private readonly signals: ChangeSignals | null = null,
	) {}

	/**
	 * N10: one sign-in record for this request. A try that was refused without being checked (past a limit, or a PIN
	 * from a new device) is recorded once per person, or per network when nobody is known, and window: such tries cost
	 * whoever sends them nothing, and one row for each would fill a log kept for years.
	 */
	private async signIn(
		request: FastifyRequest,
		event: SignInEvent,
		userId: string | null,
		method: 'password' | 'pin' | null,
		reason?: SignInRefusal,
	): Promise<void> {
		const unchecked = event === 'locked' || reason === 'new_device_needs_password';
		if (unchecked) {
			const who = userId ?? `network:${rateLimitClientScope(request.ip)}`;
			if (!(await this.auth.firstRefusalOf(`sign-in:${method}:${reason}:${who}`))) return;
		}
		await this.signIns?.record(event, {
			userId,
			method,
			...(reason ? { reason } : {}),
			userAgent: request.headers['user-agent'],
			ip: request.ip,
		});
	}

	/**
	 * Opens the session of a person whose password or PIN was right. The time of it, the end of a PIN lock and the line in
	 * the audit trail are saved with it. An account that got a new password or was switched off since the check opens
	 * nothing, its PIN stays suspended, and the try is recorded as a failed one.
	 */
	private async open(
		user: AdminUserAuthState,
		by: 'password' | 'pin',
		request: FastifyRequest,
		reply: FastifyReply,
	): Promise<AdminAuthSessionResponse> {
		const { session } = await this.sessions
			.establish({
				user: {
					id: user.id,
					role: user.role,
					tokenVersion: user.tokenVersion,
					permissionsVersion: user.permissionsVersion,
				},
				audience: 'admin',
				request,
				reply,
				// Operators get no "remember me": the hour-long idle TTL bounds the session either
				// way, and a dated cookie is what admin had before the flag existed. Stated so this
				// is a decision rather than a default nobody looked at.
				persistent: true,
				alongside: async () => {
					await this.auth.adminAuthRepository.recordSuccessfulLogin(user.id, new Date().toISOString(), by);
					await this.signIn(request, 'success', user.id, by);
				},
			})
			.catch(async (error: unknown) => {
				if (error instanceof UnauthorizedException) await this.signIn(request, 'failed', user.id, by);
				throw error;
			});
		rememberDevice(request, reply, this.config, user.id);

		return {
			user: await this.auth.publicAdminUser(user.id),
			session: {
				audience: session.audience,
				expiresAt: session.expiresAt,
				refreshExpiresAt: session.absoluteExpiresAt,
			},
		};
	}

	/**
	 * The admin's CSRF token. Same policy as `GET /auth/csrf`, but bound to the admin session's
	 * own cookie (`st_admin_csrf`), so a storefront session in the same browser never replaces it.
	 */
	@Get('csrf')
	@Public()
	@ApiOperation({ operationId: 'issueAdminCsrfToken', summary: "Issue the admin session's double-submit CSRF token" })
	async issueCsrfToken(
		@Req() request: FastifyRequest,
		@Res({ passthrough: true }) reply: FastifyReply,
	): Promise<CsrfTokenResponse> {
		return { csrfToken: await this.sessions.issueCsrfToken(request, reply) };
	}

	/** The sign-in page's "we signed everyone out on …" line (Release Path brief, 2026-11-23). */
	@Get('session-notice')
	@Public()
	@ApiOperation({
		operationId: 'getAdminSessionNotice',
		summary: 'Whether this browser was signed out when everyone was, after a key leak',
	})
	async sessionNotice(@Req() request: FastifyRequest): Promise<SessionNoticeResponse> {
		return { signedOutAt: await this.sessions.signedOutNotice(request) };
	}

	@Post('login')
	@Public()
	@HttpCode(HttpStatus.OK)
	@ApiOperation({
		operationId: 'loginAdminWithPassword',
		summary: 'Admin password login by email, staff ID or username',
	})
	async login(
		@Body(new ZodValidationPipe(AdminLoginRequest)) body: AdminLoginRequest,
		@Req() request: FastifyRequest,
		@Res({ passthrough: true }) reply: FastifyReply,
	): Promise<AdminAuthSessionResponse> {
		// A bucket of its own, separate from the storefront's. They shared one, so a burst of
		// customer traffic could exhaust the budget the back office depends on — staff locked
		// out of admin by shoppers on the same office address.
		const typed = body.identifier.toLowerCase();
		const limit = await this.auth.checkRateLimit('admin_login', { ip: request.ip });
		// The network's limit is for strangers behind it. A browser staff have signed in on has a stricter count of its
		// own for each of them, so the wrong guesses of others on the same network do not keep them out.
		const user =
			limit.allowed || isStaffDevice(request, this.config)
				? await this.auth.findAuthUserByIdentifier(body.identifier)
				: null;
		const device = user ? knownDevice(request, this.config, user.id) : null;
		if (!limit.allowed && !device) {
			await this.signIn(request, 'locked', null, 'password', 'too_many_attempts');
			throw tooManyRequests(limit, reply);
		}

		// Counted per ACCOUNT, not per name typed: an account has one budget whether its email, its staff ID or an older
		// username is used. A name no account answers to is counted under what was typed. A browser that has signed in as
		// this person before has a count of its own, which a stranger's guesses never use up. The attempt is reserved
		// before the password is looked at, in one atomic step, so guesses sent together get the limit between them;
		// a correct password gives the whole budget back below.
		const budget = passwordBudget(user?.id ?? typed, device);
		const reserved = await this.auth.reserveRateLimitAttempt(budget.action, budget.identifier);
		// Spent or not, one password hash is computed, so the answer takes as long either way.
		const valid = (await this.auth.verifyPassword(user, body.password)) && reserved;

		// A customer account must not be able to open an admin session, and the refusal
		// looks identical to a wrong password.
		if (!user || !valid || user.status !== 'active') {
			await this.auth.recordRateLimitFailure('admin_login', { ip: request.ip });
			await this.signIn(
				request,
				reserved ? 'failed' : 'locked',
				user?.id ?? null,
				'password',
				!reserved ? 'too_many_attempts' : !user ? 'no_such_login' : !valid ? 'wrong_password' : 'account_off',
			);
			throw new UnauthorizedException('Invalid credentials');
		}

		await this.auth.clearRateLimitIdentifier(budget.action, budget.identifier);
		// The right password ends a PIN lock, this browser's own as well as the shared one.
		if (device) await this.auth.clearDevicePinTries(user.id, device);

		return this.open(user, 'password', request, reply);
	}

	@Post('login/pin')
	@Public()
	@HttpCode(HttpStatus.OK)
	@ApiOperation({
		operationId: 'loginAdminWithPin',
		summary: 'Admin PIN login (5 failures lock PIN use for 15 minutes; a staff ID needs a known device)',
	})
	async pinLogin(
		@Body(new ZodValidationPipe(AdminPinLoginRequest)) body: AdminPinLoginRequest,
		@Req() request: FastifyRequest,
		@Res({ passthrough: true }) reply: FastifyReply,
	): Promise<AdminAuthSessionResponse> {
		// The owner-locked control is five failed attempts locking the PIN for fifteen minutes,
		// and that is per ACCOUNT (`pinLockedUntil`). This address ceiling only makes
		// distributed guessing expensive, and is deliberately far looser: the previous
		// per-address five let any five failures lock PIN login for every operator sharing a
		// carrier-grade NAT address.
		const limit = await this.auth.checkRateLimit('admin_pin_login', { ip: request.ip });
		const typed = body.identifier.trim().toLowerCase();
		const found =
			limit.allowed || isStaffDevice(request, this.config)
				? await this.auth.findAuthUserByIdentifier(body.identifier)
				: null;
		// This browser's own id for the person, when they have signed in on it: its tries are counted apart, so neither
		// a stranger's wrong PINs nor the network's limit keeps the person out here (see `login`).
		const device = found ? knownDevice(request, this.config, found.id) : null;
		if (!limit.allowed && !device) {
			await this.signIn(request, 'locked', null, 'pin', 'too_many_attempts');
			throw tooManyRequests(limit, reply);
		}

		/**
		 * Every failure answers the same words after the same work (Users and Roles R2, the review of 23 Dec 2026). An
		 * unknown name, an account switched off, no PIN, a locked PIN and a wrong PIN are all "Invalid credentials", and
		 * each computes exactly one PIN hash (`verifyAdminPin`), so neither the words nor the time say whether a sign-in
		 * name exists or its PIN is locked. Before, a locked or suspended PIN had its own message and an unknown name
		 * answered without the hash.
		 *
		 * A person learns their PIN is locked from Security Settings after signing in with the password, and from the
		 * audit trail; they are told PIN use is suspended only after typing the CORRECT PIN.
		 */
		const user = found?.status === 'active' ? found : null;
		// A staff ID is short and guessable, so with a PIN it works only on a device that has signed in as that person
		// before; anywhere else the password is asked for. The PIN is then not checked and no attempt is counted
		// against the person, so an outsider who knows a staff ID cannot keep that person's PIN locked.
		const mayUsePin = !!user && (typed !== user.staffId || device !== null);
		const outcome = await this.auth.verifyAdminPin(user, body.pin, mayUsePin, device);
		if (!user || outcome !== 'ok') {
			if (user && outcome === 'revalidation_required') {
				// Only reached with the correct PIN: the person may be told why it did not sign them in.
				await this.signIn(request, 'failed', user.id, 'pin', 'pin_suspended');
				throw new UnauthorizedException('PIN use is suspended; sign in with your password to re-enable it');
			}
			await this.auth.recordRateLimitFailure('admin_pin_login', { ip: request.ip });
			await this.signIn(
				request,
				outcome === 'locked' ? 'locked' : 'failed',
				found?.id ?? null,
				'pin',
				!found
					? 'no_such_login'
					: !user
						? 'account_off'
						: !mayUsePin
							? 'new_device_needs_password'
							: outcome === 'locked'
								? 'pin_locked'
								: 'wrong_pin',
			);
			throw new UnauthorizedException('Invalid credentials');
		}

		return this.open(user, 'pin', request, reply);
	}

	@Post('pin')
	@RequireRoles('staff', 'admin')
	@HttpCode(HttpStatus.NO_CONTENT)
	@ApiOperation({
		operationId: 'setAdminPin',
		summary: 'Set or change the admin PIN (requires password proof; weak PINs are refused)',
	})
	async setPin(
		@Body(new ZodValidationPipe(AdminPinSetupRequest)) body: AdminPinSetupRequest,
		@Principal() principal: AuthenticatedPrincipal | undefined,
		@Req() request: FastifyRequest,
	): Promise<void> {
		if (!principal) throw new UnauthorizedException('Authentication required');

		// Password proof and auditing both live in the service, so setting a PIN and removing
		// one cannot drift apart on either.
		await this.security.setPin(principal.userId, body, passwordTryOf(request, this.config, principal));
	}

	/**
	 * What Security Settings renders.
	 *
	 * Reports that a PIN EXISTS and why it may currently be refused; never the PIN, its
	 * length, or its hash. A screen needs "change" versus "set", and an explanation for a
	 * lock — none of which requires the credential.
	 */
	@Get('security')
	@RequireRoles('staff', 'admin')
	@ApiOperation({ operationId: 'getAdminSecuritySettings', summary: 'Credential state for Security Settings' })
	securitySettings(
		@Principal() principal: AuthenticatedPrincipal | undefined,
	): Promise<AdminSecuritySettingsResponse> {
		if (!principal) throw new UnauthorizedException('Authentication required');
		return this.security.settings(principal.userId);
	}

	/**
	 * Removes the PIN.
	 *
	 * A POST rather than a DELETE because it carries the password proof, and a bodyless
	 * DELETE cannot. Removing a credential is as sensitive as adding one: an attacker able to
	 * clear the PIN could set their own through the endpoint above.
	 */
	@Post('pin/remove')
	@RequireRoles('staff', 'admin')
	@HttpCode(HttpStatus.NO_CONTENT)
	@ApiOperation({ operationId: 'removeAdminPin', summary: 'Remove the admin PIN (requires password proof)' })
	async removePin(
		@Body(new ZodValidationPipe(AdminPinRemovalRequest)) body: AdminPinRemovalRequest,
		@Principal() principal: AuthenticatedPrincipal | undefined,
		@Req() request: FastifyRequest,
	): Promise<void> {
		if (!principal) throw new UnauthorizedException('Authentication required');
		await this.security.removePin(
			principal.userId,
			body.currentPassword,
			passwordTryOf(request, this.config, principal),
		);
	}

	/**
	 * Changes the password and ends every session, including this one.
	 *
	 * Distinct from the reset flow below, which is for somebody who CANNOT sign in and is
	 * authorized by an emailed token instead. Here the old password is the authorization.
	 *
	 * ## Why the cookies must be cleared here, and what happened when they were not
	 *
	 * Revoking the sessions server-side is only half the operation. Without clearing the
	 * reply cookies the browser keeps its httpOnly access and refresh cookies, and they now
	 * point at sessions that no longer exist — which LOCKS THE OPERATOR OUT of the very
	 * account they just re-credentialed.
	 *
	 * The mechanism is `CsrfGuard` behaving exactly as designed. It enforces only when a
	 * session cookie is PRESENT, and a stale cookie is present; it then fails closed because
	 * no live session resolves. So the next unsafe request — including the login POST itself —
	 * is refused `403` before any credential is read, which is why `failedLoginAttempts` stays
	 * at zero while the operator watches their correct password be rejected. A page reload
	 * does not help; the tab stays wedged until the cookies expire or are cleared by hand.
	 *
	 * The guard is not the bug. The incomplete response was. `resetPassword` below has always
	 * done this correctly, which is what made the omission here easy to miss: the same
	 * `revokeAllForUser` call sits in both, and only one of them finished the job.
	 */
	@Post('password/change')
	@RequireRoles('staff', 'admin')
	@HttpCode(HttpStatus.NO_CONTENT)
	@ApiOperation({
		operationId: 'changeAdminPassword',
		summary: 'Change the password; every session is revoked (audited)',
	})
	async changePassword(
		@Body(new ZodValidationPipe(AdminPasswordChangeRequest)) body: AdminPasswordChangeRequest,
		@Principal() principal: AuthenticatedPrincipal | undefined,
		@Req() request: FastifyRequest,
		@Res({ passthrough: true }) reply: FastifyReply,
	): Promise<void> {
		if (!principal) throw new UnauthorizedException('Authentication required');
		await this.security.changePassword(principal.userId, body, passwordTryOf(request, this.config, principal));
		this.sessions.clearCookies(reply);
	}

	/**
	 * Starts admin password recovery.
	 *
	 * Public because an operator who cannot sign in has no session to authenticate with —
	 * the emailed single-use token is the authorization for the reset that follows.
	 *
	 * The response is byte-identical for a known admin, an unknown identifier, a customer
	 * account and a disabled one. Anything that varied here would turn this endpoint into a
	 * directory of back-office accounts, which is worth more to an attacker than it is to a
	 * forgetful administrator.
	 *
	 * This is recovery, never a login method: no session is issued and no OTP is involved.
	 */
	@Post('password/forgot')
	@Public()
	@HttpCode(HttpStatus.ACCEPTED)
	@ApiOperation({
		operationId: 'requestAdminPasswordReset',
		summary: 'Start admin password recovery (always answers generically)',
	})
	async forgotPassword(
		@Body(new ZodValidationPipe(AdminPasswordForgotRequest)) body: AdminPasswordForgotRequest,
		@Req() request: FastifyRequest,
	): Promise<GenericAcceptedResponse> {
		const identifier = body.identifier.trim().toLowerCase();
		// Reset links that cannot go to anybody are said before the name is looked up: the same answer for every one.
		if (!(await this.auth.canSend('password_reset', 'email')))
			throw domainRefusal('email_not_sent', 'The email could not be sent');
		// Limited by identifier AND source address: one throttles targeting a single
		// administrator, the other throttles sweeping many. Exceeding either still returns
		// the same accepted body, so probing the limiter reveals nothing either.
		const limit = await this.auth.consumeRateLimit('password_reset', { identifier, ip: request.ip });
		// The account is looked up, and the email sent, after this request is answered (audit N-1): the request does
		// the same work for a name that exists and one that does not, so its timing says nothing either.
		if (limit.allowed) await this.auth.queueAdminPasswordReset(identifier);

		return ADMIN_RECOVERY_ACCEPTED;
	}

	/**
	 * Completes admin password recovery.
	 *
	 * Three things happen together because a reset answers a suspected compromise, and any
	 * one of them alone would leave a way back in:
	 *
	 * 1. the token is consumed atomically and must carry the `admin` audience, so a
	 *    storefront recovery link cannot reset a back-office password;
	 * 2. `setPasswordHash` bumps `tokenVersion` and every admin session is revoked, so an
	 *    attacker holding a live session loses it immediately;
	 * 3. PIN use is suspended until the administrator signs in once with the new password —
	 *    otherwise a known PIN would still open the account the reset was meant to secure.
	 *
	 * The PIN hash is kept. Deleting it silently would destroy the operator's second login
	 * method with no record; the suspension is explicit and its transitions are auditable.
	 */
	@Post('password/reset')
	@Public()
	@HttpCode(HttpStatus.NO_CONTENT)
	@ApiOperation({
		operationId: 'resetAdminPassword',
		summary: 'Complete admin recovery; revokes sessions and suspends PIN use',
	})
	async resetPassword(
		@Body(new ZodValidationPipe(AdminPasswordResetRequest)) body: AdminPasswordResetRequest,
		@Res({ passthrough: true }) reply: FastifyReply,
	): Promise<void> {
		const result = await this.auth.completePasswordReset(body.token, body.newPassword, 'admin');
		// Expired, already-used, unknown and wrong-audience tokens fail identically.
		if (!result) throw new UnauthorizedException('Invalid or expired reset token');

		this.sessions.clearCookies(reply);
	}

	@Post('refresh')
	@Public()
	@RotatesSession()
	@HttpCode(HttpStatus.OK)
	@ApiOperation({ operationId: 'refreshAdminSession', summary: 'Rotate the admin session' })
	async refresh(
		@Req() request: FastifyRequest,
		@Res({ passthrough: true }) reply: FastifyReply,
	): Promise<AdminAuthSessionResponse> {
		const { session } = await this.sessions.refresh({ request, reply, audience: 'admin' });
		return {
			user: await this.auth.publicAdminUser(session.userId),
			session: {
				audience: session.audience,
				expiresAt: session.expiresAt,
				refreshExpiresAt: session.absoluteExpiresAt,
			},
		};
	}

	@Post('logout')
	@Public()
	@HttpCode(HttpStatus.NO_CONTENT)
	@ApiOperation({ operationId: 'logoutAdmin', summary: 'Revoke the admin session' })
	async logout(@Req() request: FastifyRequest, @Res({ passthrough: true }) reply: FastifyReply): Promise<void> {
		await this.transactions.withTransaction(async () => {
			const userId = await this.sessions.revoke(request, reply, 'logout');
			await this.signIn(request, 'signout', userId, null);
		});
	}

	@Get('me')
	@RequireRoles('staff', 'admin')
	@AllowWhileLocked()
	@ApiOperation({
		operationId: 'getCurrentAdmin',
		summary: 'Current admin profile — sanitized, never credential material',
	})
	async me(@Principal() principal: AuthenticatedPrincipal | undefined): Promise<AdminMeResponse> {
		if (!principal) throw new UnauthorizedException('Authentication required');

		const authState = await this.auth.adminAuthRepository.findAuthStateById(principal.userId);
		if (!authState) throw new UnauthorizedException('Account not found');

		const live = await this.sessions.findLiveById(principal.sessionId, {
			userId: principal.userId,
			audience: 'admin',
		});

		// Worked out by the one resolver the session guard uses (role plus extras), read again here so a route reached
		// while locked answers the same. The screens gate on exactly what the server enforces.
		const { permissions, administrator } = await this.access.resolve(authState);
		// The books year: Settings › Company's start month (its own default until saved), never read from permissions.
		const startMonth = yearStartMonthOf((await this.company?.getProfile()) ?? null);

		return {
			user: await this.auth.publicAdminUser(principal.userId),
			permissions,
			administrator,
			financialYear: { startMonth, current: financialYearOfDay(istDay(new Date()), startMonth) },
			session: {
				audience: 'admin',
				expiresAt: live?.expiresAt ?? new Date(Date.now() + 15 * 60 * 1000).toISOString(),
				refreshExpiresAt: live?.absoluteExpiresAt ?? new Date(Date.now() + 12 * 60 * 60 * 1000).toISOString(),
				// Held by the server: a reload or a new tab shows the lock until the PIN or password.
				locked: live ? isAdminSessionLocked(live) : false,
			},
		};
	}

	/**
	 * Puts the 15-minute lock up for this session, from the admin's own idle timer. Works while
	 * locked (it is idempotent), so every open tab can call it safely.
	 */
	@Post('lock')
	@RequireRoles('staff', 'admin')
	@AllowWhileLocked()
	@HttpCode(HttpStatus.NO_CONTENT)
	@ApiOperation({ operationId: 'lockAdminSession', summary: 'Lock the admin session until the PIN or password' })
	async lock(@Principal() principal: AuthenticatedPrincipal | undefined): Promise<void> {
		if (!principal) throw new UnauthorizedException('Authentication required');
		const live = await this.sessions.findLiveById(principal.sessionId, {
			userId: principal.userId,
			audience: 'admin',
		});
		if (live) await this.sessions.lockAdminSession(live);
	}

	/**
	 * The operator is present: sent by the admin at most once a minute while someone types, clicks or
	 * scrolls. Refused with `session_locked` behind the lock, so it can never undo one.
	 */
	@Post('activity')
	@RequireRoles('staff', 'admin')
	@HttpCode(HttpStatus.NO_CONTENT)
	@ApiOperation({ operationId: 'markAdminActivity', summary: 'Record that the operator is present' })
	async activity(@Principal() principal: AuthenticatedPrincipal | undefined): Promise<void> {
		if (!principal) throw new UnauthorizedException('Authentication required');
		await this.sessions.markAdminActive(principal.sessionId);
	}

	@Patch('profile')
	@RequireRoles('staff', 'admin')
	@ApiOperation({
		operationId: 'updateAdminSelfProfile',
		summary: 'Update the signed-in operator’s display name and phone',
	})
	async updateProfile(
		@Principal() principal: AuthenticatedPrincipal | undefined,
		@Body(new ZodValidationPipe(AdminSelfProfileUpdateRequest)) body: AdminSelfProfileUpdateRequest,
	): Promise<AdminUser> {
		if (!principal) throw new UnauthorizedException('Authentication required');
		// Only the two profile fields are written (a save of the whole record from a copy read earlier could switch a
		// person just switched off back on), and a changed name is written to the audit trail in the same transaction
		// (audit B-22). The first name and surname, which the staff ID was made from, are changed on Edit user by someone
		// allowed to edit users; names already stamped on approvals and papers are kept as issued on purpose.
		const saved = await this.transactions.withTransaction(async (context) => {
			const before = await this.auth.adminAuthRepository.findStanding(principal.userId, context);
			if (!before || before.status !== 'active') throw new UnauthorizedException('Account is not active');
			const user = await this.auth.adminUserRepository.setProfile(
				principal.userId,
				{ displayName: body.displayName, ...(body.phone !== undefined ? { phone: body.phone } : {}) },
				context,
			);
			if (!user) throw new UnauthorizedException('Account is not active');
			if (before.displayName !== body.displayName) {
				await this.audit.append(
					{
						id: `audit_${randomUUID()}`,
						actorUserId: principal.userId,
						targetUserId: principal.userId,
						audience: 'admin',
						action: 'admin.user.name.change',
						entityType: 'adminUser',
						entityId: principal.userId,
						severity: 'warn',
						retentionTier: 'financial_security',
						diffs: [{ field: 'displayName', before: before.displayName, after: body.displayName }],
						metadata: { by: 'self' },
						requestId: null,
						ipHash: null,
						userAgentHash: null,
						createdAt: new Date().toISOString(),
					},
					context,
				);
			}
			return user;
		});
		await this.signals?.bump(STAFF_NAMES_TOPIC);
		return saved;
	}

	/**
	 * The caller's own live sessions.
	 *
	 * "Where am I signed in?" is a security control, not a convenience: it is how somebody
	 * discovers a session they do not recognise. The rows are sanitized by
	 * `toSessionSummary` — no refresh fingerprint, no CSRF secret, no device hashes — because
	 * a device list that leaked the material reuse detection depends on would be worse than no
	 * device list at all.
	 */
	@Get('sessions')
	@RequireRoles('staff', 'admin')
	@ApiOperation({ operationId: 'listAdminSessions', summary: 'List the caller’s own live sessions' })
	listSessions(@Principal() principal: AuthenticatedPrincipal | undefined): Promise<SessionListResponse> {
		if (!principal) throw new UnauthorizedException('Authentication required');
		return this.sessions.listOwnSessions(principal);
	}

	/**
	 * Ends one named session belonging to the caller.
	 *
	 * A session that is not theirs answers **404**, never 403 — the locked ownership rule, so
	 * an id cannot be probed for existence. Revoking the CURRENT session is allowed and clears
	 * this browser's cookies in the same response, because leaving a browser holding
	 * credentials for a session that no longer exists is what wedged the password-change flow.
	 */
	@Delete('sessions/:id')
	@RequireRoles('staff', 'admin')
	@HttpCode(HttpStatus.NO_CONTENT)
	@ApiOperation({ operationId: 'revokeAdminSession', summary: 'Revoke one of the caller’s own sessions' })
	async revokeSession(
		@Param('id') id: string,
		@Principal() principal: AuthenticatedPrincipal | undefined,
		@Res({ passthrough: true }) reply: FastifyReply,
	): Promise<void> {
		if (!principal) throw new UnauthorizedException('Authentication required');

		const { wasCurrent } = await this.sessions.revokeOwnSession(principal, id);
		if (wasCurrent) this.sessions.clearCookies(reply);
	}

	/**
	 * Ends every OTHER session, keeping this one alive.
	 *
	 * The "somebody else is signed in as me" control. It deliberately does not end the calling
	 * session: signing the person out of the device they trust, while the suspected intruder
	 * is what prompted the action, is precisely backwards.
	 */
	@Post('sessions/revoke-others')
	@RequireRoles('staff', 'admin')
	@HttpCode(HttpStatus.OK)
	@ApiOperation({ operationId: 'revokeOtherAdminSessions', summary: 'Revoke every session except this one' })
	async revokeOtherSessions(
		@Principal() principal: AuthenticatedPrincipal | undefined,
	): Promise<SessionRevokeResponse> {
		if (!principal) throw new UnauthorizedException('Authentication required');
		return { revoked: await this.sessions.revokeOtherSessions(principal) };
	}

	/**
	 * An invitation gives a role (and may give extras and places), so sending one asks for the permission to invite
	 * AND the permission to give a role; places on it also need "set where people work", checked in the service with
	 * the grant rules.
	 */
	@Post('invites')
	@RequirePermissions('admin_user.create', 'admin_user_role.assign')
	@HttpCode(HttpStatus.CREATED)
	@ApiOperation({
		operationId: 'createAdminInvite',
		summary:
			'Invite a person with their role, extras and places (admin_user.create + admin_user_role.assign; audited)',
	})
	async createInvite(
		@Body(new ZodValidationPipe(AdminInviteRequest)) body: AdminInviteRequest,
		@Principal() principal: AuthenticatedPrincipal | undefined,
		@Req() request: FastifyRequest,
	): Promise<
		Pick<SentInvite, 'id' | 'emailNormalized' | 'role' | 'expiresAt' | 'emailStatus'> & { staffId: string | null }
	> {
		if (!principal) throw new UnauthorizedException('Authentication required');

		const invite = await this.adminInvites.create({
			request: body,
			invitedByUserId: principal.userId,
			requestId: typeof request.id === 'string' ? request.id : null,
		});

		// The token is NOT returned: it exists only in the invitation email.
		return {
			id: invite.id,
			emailNormalized: invite.emailNormalized,
			role: invite.role,
			staffId: invite.staffId,
			expiresAt: invite.expiresAt,
			emailStatus: invite.emailStatus,
		};
	}

	@Get('invites')
	@RequirePermissions('admin_user.create')
	@ApiOperation({
		operationId: 'listAdminInvites',
		summary: 'List outstanding invites with their names, staff ID, role and places (admin_user.create)',
	})
	async listInvites(): Promise<AdminInviteListResponse> {
		return { items: await this.adminInvites.listPending() };
	}

	@Post('invites/:id/resend')
	@RequirePermissions('admin_user.create', 'admin_user_role.assign')
	@HttpCode(HttpStatus.OK)
	@ApiOperation({
		operationId: 'resendAdminInvite',
		summary: 'Send an invitation again: the old link ends and a new one starts in one step (audited)',
	})
	async resendInvite(
		@Param('id') inviteId: string,
		@Principal() principal: AuthenticatedPrincipal | undefined,
		@Req() request: FastifyRequest,
	): Promise<{
		sent: boolean;
		emailStatus: MessageWent;
		invite: Pick<AdminInviteView, 'id' | 'emailNormalized' | 'expiresAt'> | null;
	}> {
		if (!principal) throw new UnauthorizedException('Authentication required');
		const invite = await this.adminInvites.resend(
			inviteId,
			principal.userId,
			typeof request.id === 'string' ? request.id : null,
		);
		return {
			sent: invite !== null,
			emailStatus: invite?.emailStatus ?? 'not_sent',
			invite: invite
				? { id: invite.id, emailNormalized: invite.emailNormalized, expiresAt: invite.expiresAt }
				: null,
		};
	}

	@Delete('invites/:id')
	@RequirePermissions('admin_user.create')
	@HttpCode(HttpStatus.NO_CONTENT)
	@ApiOperation({
		operationId: 'revokeAdminInvite',
		summary: 'Revoke an outstanding invite (admin_user.create; audited)',
	})
	async revokeInvite(
		@Param('id') inviteId: string,
		@Principal() principal: AuthenticatedPrincipal | undefined,
		@Req() request: FastifyRequest,
	): Promise<void> {
		if (!principal) throw new UnauthorizedException('Authentication required');
		await this.adminInvites.revoke(inviteId, principal.userId, typeof request.id === 'string' ? request.id : null);
	}

	/**
	 * Accepts an invite and creates the account. Public because the invitee has no session
	 * yet; the single-use token IS the authorization, and consuming it is atomic so two
	 * people racing the same link cannot both create an account.
	 */
	@Post('invites/accept')
	@Public()
	@HttpCode(HttpStatus.CREATED)
	@ApiOperation({
		operationId: 'acceptAdminInvite',
		summary: 'Accept an admin invitation and set credentials (optional PIN; weak PINs are refused)',
	})
	async acceptInvite(
		@Body(new ZodValidationPipe(AdminInviteAcceptRequest)) body: AdminInviteAcceptRequest,
	): Promise<{ userId: string; role: string; staffId: string | null }> {
		const user = await this.adminInvites.accept(body);
		// No session is issued here: the new admin signs in explicitly, which exercises the
		// credential they just set rather than trusting the invite link twice. The staff ID is
		// returned so the acceptance page can show the person their sign-in name.
		return { userId: user.id, role: user.role, staffId: user.staffId ?? null };
	}

	/**
	 * Idle quick-resume.
	 *
	 * After the 15-minute soft lock the session still EXISTS — the operator just has to
	 * prove presence again. This re-verifies the PIN for the current session's own user and
	 * extends that session, rather than issuing a new one, which is what lets the admin UI
	 * keep its mounted route and form state (owner lock 2026-07-23).
	 */
	@Post('resume')
	@RequireRoles('staff', 'admin')
	@AllowWhileLocked()
	@HttpCode(HttpStatus.OK)
	@ApiOperation({
		operationId: 'resumeAdminSession',
		summary: 'Quick-resume an idle admin session with PIN or password',
	})
	async resume(
		@Body(new ZodValidationPipe(AdminResumeRequest)) body: AdminResumeRequest,
		@Principal() principal: AuthenticatedPrincipal | undefined,
		@Req() request: FastifyRequest,
		@Res({ passthrough: true }) reply: FastifyReply,
	): Promise<AdminAuthSessionResponse> {
		if (!principal) throw new UnauthorizedException('Authentication required');

		const user = await this.auth.adminAuthRepository.findAuthStateById(principal.userId);
		if (!user || user.status !== 'active') {
			throw new UnauthorizedException('Account is not active');
		}

		// This browser signed in as this person, so its tries are its own: guesses made anywhere else, or by others on
		// the same network, never keep the person from unlocking their screen. Wrong ones are in the audit log like
		// those of the sign-in page, and count against the network there.
		const { device } = passwordTryOf(request, this.config, principal);
		if ('pin' in body) {
			// The session is this person's own, so there is no name to give away here: the lock and the suspension are
			// said in words. The attempt is still reserved before the PIN is checked (`verifyAdminPin`).
			const outcome = await this.auth.verifyAdminPin(user, body.pin, true, device);
			if (outcome !== 'ok') {
				await this.signIn(
					request,
					outcome === 'locked' ? 'locked' : 'failed',
					user.id,
					'pin',
					({ locked: 'pin_locked', revalidation_required: 'pin_suspended', invalid: 'wrong_pin' } as const)[
						outcome
					],
				);
			}
			if (outcome === 'revalidation_required') {
				throw new UnauthorizedException('PIN use is suspended; sign in with your password to re-enable it');
			}
			if (outcome === 'locked') {
				throw new UnauthorizedException('PIN is temporarily locked; sign in with your password');
			}
			if (outcome !== 'ok') {
				await this.auth.recordRateLimitFailure('admin_pin_login', { ip: request.ip });
				throw new UnauthorizedException('Invalid credentials');
			}
		} else {
			// The count this browser signs in with, reserved before the password is checked in one atomic step: a
			// locked screen is no way to guess the password past it. A spent budget answers as a wrong password does; a
			// right one gives the budget back.
			const budget = passwordBudget(user.id, device);
			const reserved = await this.auth.reserveRateLimitAttempt(budget.action, budget.identifier);
			const ok = (await this.auth.verifyPassword(user, body.password)) && reserved;
			if (!ok) {
				await this.auth.recordRateLimitFailure('admin_login', { ip: request.ip });
				await this.signIn(
					request,
					reserved ? 'failed' : 'locked',
					user.id,
					'password',
					reserved ? 'wrong_password' : 'too_many_attempts',
				);
				throw new UnauthorizedException('Invalid credentials');
			}
			await this.auth.clearRateLimitIdentifier(budget.action, budget.identifier);
			await this.auth.clearDevicePinTries(user.id, device);
		}

		// Presence is proven: the lock comes down first, so the rotation below counts from now.
		await this.sessions.unlockAdminSession(principal.sessionId);
		// Rotates the refresh token and extends the idle window on the SAME session.
		const { session } = await this.sessions.refresh({ request, reply, audience: 'admin' });
		return {
			user: await this.auth.publicAdminUser(user.id),
			session: {
				audience: session.audience,
				expiresAt: session.expiresAt,
				refreshExpiresAt: session.absoluteExpiresAt,
			},
		};
	}
}
