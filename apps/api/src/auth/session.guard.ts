import {
	type CanActivate,
	type ExecutionContext,
	ForbiddenException,
	Inject,
	Injectable,
	SetMetadata,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type {
	AdminRole,
	AdminUserAuthState,
	CustomerAuthState,
	PermissionCode,
	SessionAudience,
} from '@saha-textile/contracts';
import type { AdminUserAuthRepository, AuthPort, CustomerAuthRepository, PlaceReach } from '@saha-textile/core-domain';
import type { FastifyRequest } from 'fastify';

import { AccessService } from '../access/access.service';
import { cookieNames, requestCookieAudience } from '../common/cookies';
import { APP_CONFIG, type AppConfig } from '../config/app-config';
import { ADMIN_USER_AUTH_REPOSITORY, AUTH_PORT, CUSTOMER_AUTH_REPOSITORY } from '../infra/tokens';
import { SessionRefusal } from './session-refusal';
import { isAdminSessionLocked, SessionService } from './session.service';

export const PUBLIC_ROUTE_KEY = 'auth:public';
/** `GET /me`-style identity probe: a true guest is 200, not 401. */
export const IDENTITY_PROBE_KEY = 'auth:identity-probe';
export const AUDIENCE_KEY = 'auth:audience';
export const ROLES_KEY = 'auth:roles';
export const PERMISSIONS_KEY = 'auth:permissions';

/** Marks a route as reachable without a session. */
export const Public = () => SetMetadata(PUBLIC_ROUTE_KEY, true);

export const ALLOW_WHILE_LOCKED_KEY = 'auth:allow-while-locked';
/**
 * The few admin routes that work behind the 15-minute lock: who am I (so a reload can show the lock),
 * resume (the PIN or password), and lock itself. Everything else answers `session_locked`.
 */
export const AllowWhileLocked = () => SetMetadata(ALLOW_WHILE_LOCKED_KEY, true);

/**
 * Identity probe (`GET /me`): "who is this visitor?", not "prove you may see this page".
 *
 * A true guest — no access cookie and no refresh cookie — is allowed through with no
 * principal so the handler can answer 200 `{ user: null }`. A refresh cookie without
 * access still 401s, because that is the recoverable "access lapsed" case the browser
 * interceptor must rotate. Do not mark the route `@Public()`: an expired-but-still-sent
 * access cookie must keep failing closed so rotation still runs.
 */
export const IdentityProbe = () => SetMetadata(IDENTITY_PROBE_KEY, true);

export const BINDS_TO_PERSON_KEY = 'auth:binds-to-person';
/**
 * A route anyone may use that binds what it reads or writes to the signed-in person when there is one: the bag, the
 * cookie choices, a product question, the newsletter box. Put it beside `@Public()`.
 *
 * Without it, a signed-in shopper whose short-lived access token has run out is let through as a guest: what they add
 * goes to a guest bag they cannot see, while checkout charges the account's bag. With it, a request that carries a
 * refresh cookie but no usable access token is refused as `session_expired`, exactly as a protected route would
 * refuse it, so the browser rotates the session and asks again as the person. A visitor with no refresh cookie is a
 * guest and passes, as before. One whose session has ended (revoked, account off) is refused as expired too, while the
 * refresh cookie is there: the rotation that follows is refused and clears the dead session's cookies, with the
 * guest's bag it may have left behind, so whoever uses the browser next asks again as a new guest.
 */
export const BindsToPerson = () => SetMetadata(BINDS_TO_PERSON_KEY, true);

/** Restricts a route to one browser audience. Admin cookies must never drive storefront flows. */
export const Audience = (audience: SessionAudience) => SetMetadata(AUDIENCE_KEY, audience);

export const RequireRoles = (...roles: AdminRole[]) => SetMetadata(ROLES_KEY, roles);

/**
 * Restricts a route to holders of specific permissions.
 *
 * Typed to the canonical registry rather than `string[]`, so `@RequirePermissions('prodcut.index')`
 * fails to COMPILE. A mistyped permission is otherwise the worst kind of bug in this position:
 * the route keeps working for nobody, or — if the typo lands in the grant instead — for
 * everybody, and neither shows up in a passing test suite.
 *
 * Each argument must be held. An argument that is a list is met by any one of its codes: Payroll › Attendance is
 * read with `attendance.index` (the stores in one's charge, asking for changes) or `attendance.export` (read only,
 * for payroll; AC A, owner 5 Dec 2026), so its reads take `['attendance.index', 'attendance.export']`.
 */
export type PermissionNeed = PermissionCode | readonly PermissionCode[];
export const RequirePermissions = (...permissions: PermissionNeed[]) => SetMetadata(PERMISSIONS_KEY, permissions);

/** Whether `held` meets one route's need: the code itself, or any one code of a list. */
export const meets = (need: PermissionNeed, held: readonly string[]): boolean =>
	typeof need === 'string' ? held.includes(need) : need.some((code) => held.includes(code));

export const RESOLVE_PERMISSIONS_KEY = 'auth:resolve-permissions';

/**
 * Kept for the routes that carry it (the worklist, the bell): it says the handler reads the person's permissions
 * without asking for one. Since the Users and Roles build the guard works out the full permissions (role plus
 * extras) for EVERY admin request, marked or not, so the mark no longer changes anything; before, a route without
 * it saw only the person's old own list, which was empty for everyone whose access came from a role.
 */
export const ResolvePermissions = () => SetMetadata(RESOLVE_PERMISSIONS_KEY, true);

/** What the guard attaches to the request for downstream handlers. */
export interface AuthenticatedPrincipal {
	userId: string;
	sessionId: string;
	audience: SessionAudience;
	role: AdminRole | null;
	/** Everything the person holds, role plus extras, worked out for this request. Empty for a shopper. */
	permissions: string[];
	/**
	 * An active account holding the Administrator role (set by the guard for every admin request). The one answer to
	 * "is this person an Administrator": the level (`role`) is not authority, a store manager has Admin level too.
	 */
	administrator?: boolean;
	/**
	 * Where the person may look and where they may act, as the place guard worked it out for this request
	 * (`LocationReachGuard`; set on every admin route that carries a place mark other than "not place-bound"). A
	 * service that limits a list reads it from here (`seeList`), so the handler and the guard cannot disagree.
	 */
	reach?: PlaceReach;
}

/** `@fastify/cookie` adds `cookies`; the session guard adds `principal`. */
export type RequestWithPrincipal = FastifyRequest & {
	principal?: AuthenticatedPrincipal;
	cookies?: Record<string, string>;
};

/**
 * Cookie-session authentication.
 *
 * The access token is a short-lived JWT read from an httpOnly cookie — never from a
 * request body and never from a browser-supplied Authorization header. It carries
 * `tokenVersion` and `permissionsVersion`, which are compared against the user's CURRENT
 * values so a password change or role change invalidates every token immediately.
 *
 * Logout and refresh-family revocation do NOT bump `tokenVersion` (that would kill every
 * other device). Instead this guard loads the AuthSession identified by JWT `sid` and
 * fail-closes when the session is missing, revoked, expired, or identity-mismatched —
 * so reuse revocation and single-session logout take effect immediately.
 *
 * The audience check is the isolation the owner lock requires — an admin session cookie
 * cannot authorize a storefront-only route, and vice versa, even for the same person.
 */
@Injectable()
export class SessionGuard implements CanActivate {
	constructor(
		private readonly reflector: Reflector,
		@Inject(APP_CONFIG) private readonly config: AppConfig,
		@Inject(AUTH_PORT) private readonly auth: AuthPort,
		@Inject(CUSTOMER_AUTH_REPOSITORY) private readonly customerAuth: CustomerAuthRepository,
		@Inject(ADMIN_USER_AUTH_REPOSITORY) private readonly adminAuth: AdminUserAuthRepository,
		private readonly access: AccessService,
		private readonly sessions: SessionService,
	) {}

	async canActivate(context: ExecutionContext): Promise<boolean> {
		const isPublic = this.reflector.getAllAndOverride<boolean | undefined>(PUBLIC_ROUTE_KEY, [
			context.getHandler(),
			context.getClass(),
		]);

		const request = context.switchToHttp().getRequest<RequestWithPrincipal>();
		const names = cookieNames(this.config, requestCookieAudience(request));
		const token = request.cookies?.[names.access];
		const isIdentityProbe = this.reflector.getAllAndOverride<boolean | undefined>(IDENTITY_PROBE_KEY, [
			context.getHandler(),
			context.getClass(),
		]);

		// A public route that binds to the signed-in person must not treat a lapsed access token as "a guest" while the
		// browser still holds a refresh cookie: it answers "expired", and the browser rotates and asks again.
		const lapsedIsExpired =
			Boolean(request.cookies?.[names.refresh]) &&
			Boolean(
				this.reflector.getAllAndOverride<boolean | undefined>(BINDS_TO_PERSON_KEY, [
					context.getHandler(),
					context.getClass(),
				]),
			);

		// Public routes remain reachable anonymously, but when an access cookie IS present
		// we still resolve the principal so ownership checks (cart, consent) can bind to it.
		if (!token) {
			if (lapsedIsExpired) throw new SessionRefusal('session_expired', 'Invalid or expired session');
			if (isPublic) return true;
			if (isIdentityProbe && !request.cookies?.[names.refresh]) return true;
			throw new SessionRefusal(
				isIdentityProbe ? 'session_expired' : 'session_missing',
				'Authentication required',
			);
		}

		let claims: Record<string, unknown>;
		try {
			claims = (await this.auth.verifyToken(token)) as unknown as Record<string, unknown>;
		} catch {
			if (isPublic && !lapsedIsExpired) return true;
			throw new SessionRefusal('session_expired', 'Invalid or expired session');
		}

		const userId = String(claims.sub ?? '');
		const sessionId = String(claims.sid ?? '');
		const audience = claims.aud as SessionAudience | undefined;
		if (!userId || !sessionId || !audience) {
			if (isPublic) return true;
			throw new SessionRefusal('session_expired', 'Malformed session');
		}

		const requiredAudience = this.reflector.getAllAndOverride<SessionAudience | undefined>(AUDIENCE_KEY, [
			context.getHandler(),
			context.getClass(),
		]);
		if (requiredAudience && audience !== requiredAudience) {
			if (isPublic) return true;
			// Not a 403, and deliberately the SAME refusal as presenting no cookie at all: an
			// admin session must not be able to detect that a storefront surface exists, or
			// vice versa. Giving this its own reason would rebuild exactly that probe.
			throw new SessionRefusal('session_missing', 'Authentication required');
		}

		const session = await this.sessions.findLiveById(sessionId, { userId, audience });
		if (!session) {
			if (lapsedIsExpired) throw new SessionRefusal('session_expired', 'Session is no longer valid');
			if (isPublic) return true;
			throw new SessionRefusal('session_revoked', 'Session is no longer valid');
		}

		const authState = await this.authStateForAudience(userId, audience);
		if (!authState || authState.status !== 'active') {
			if (lapsedIsExpired) throw new SessionRefusal('session_expired', 'Account is not active');
			if (isPublic) return true;
			throw new SessionRefusal('account_inactive', 'Account is not active');
		}

		// Stale-token rejection. A bumped counter invalidates every token minted before it.
		if (Number(claims.tokenVersion ?? -1) !== authState.tokenVersion) {
			if (lapsedIsExpired) throw new SessionRefusal('session_expired', 'Session is no longer valid');
			if (isPublic) return true;
			throw new SessionRefusal('session_revoked', 'Session is no longer valid');
		}
		if (
			audience === 'admin' &&
			Number(claims.permissionsVersion ?? -1) !== (authState as AdminUserAuthState).permissionsVersion
		) {
			if (isPublic) return true;
			throw new SessionRefusal('permissions_changed', 'Permissions changed; re-authentication required');
		}

		// A public route answers whoever asks, so nothing below refuses it: behind the lock screen nobody is signed in
		// for it either, and what it keeps for staff (a share link for admins only) stays closed until the unlock.
		const locked = audience === 'admin' && isAdminSessionLocked(session);
		if (isPublic && locked) return true;

		// The person's permissions are their role plus their extras, worked out by the one core function for EVERY admin
		// request, whether or not the route asks for a permission. A handler that reads `principal.permissions` (an
		// ownership check, the bell, the worklist) therefore reads the same answer a permission mark is checked
		// against, never the person's old own list. If it cannot be worked out the request fails: it never fails open.
		const access = audience === 'admin' ? await this.access.resolve(authState as AdminUserAuthState) : null;
		const principal: AuthenticatedPrincipal = {
			userId,
			sessionId,
			audience,
			role: audience === 'admin' ? (authState as AdminUserAuthState).role : null,
			permissions: access?.permissions ?? [],
			...(access ? { administrator: access.administrator } : {}),
		};
		request.principal = principal;

		if (isPublic) return true;

		// The 15-minute lock is the server's, so a reload or a new tab cannot skip it. A lock that
		// came from inactivity alone is written down, so the next activity signal cannot undo it.
		if (locked) {
			const allowWhileLocked = this.reflector.getAllAndOverride<boolean | undefined>(ALLOW_WHILE_LOCKED_KEY, [
				context.getHandler(),
				context.getClass(),
			]);
			if (!session.lockedAt) await this.sessions.lockAdminSession(session);
			if (!allowWhileLocked) throw new SessionRefusal('session_locked', 'Session is locked');
		}

		const requiredRoles = this.reflector.getAllAndOverride<AdminRole[] | undefined>(ROLES_KEY, [
			context.getHandler(),
			context.getClass(),
		]);
		if (requiredRoles?.length && (!principal.role || !requiredRoles.includes(principal.role))) {
			throw new ForbiddenException('Insufficient role');
		}

		const requiredPermissions = this.reflector.getAllAndOverride<PermissionNeed[] | undefined>(PERMISSIONS_KEY, [
			context.getHandler(),
			context.getClass(),
		]);
		const missing = (requiredPermissions ?? []).filter((need) => !meets(need, principal.permissions));
		// An Admin level does not imply every permission: the role and the extras are what count.
		if (missing.length > 0) throw new ForbiddenException('Insufficient permissions');

		return true;
	}

	private authStateForAudience(
		userId: string,
		audience: SessionAudience,
	): Promise<CustomerAuthState | AdminUserAuthState | null> {
		return audience === 'admin'
			? this.adminAuth.findAuthStateById(userId)
			: this.customerAuth.findAuthStateById(userId);
	}
}
