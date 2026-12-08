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
	Role,
	SessionAudience,
} from '@saha-textile/contracts';
import type {
	AdminUserAuthRepository,
	AuthPort,
	CustomerAuthRepository,
	RoleRepository,
	AdminUserRoleAssignmentRepository,
} from '@saha-textile/core-domain';
import { resolveEffectivePermissions } from '@saha-textile/core-domain';
import type { FastifyRequest } from 'fastify';

import { cookieNames, requestCookieAudience } from '../common/cookies';
import { APP_CONFIG, type AppConfig } from '../config/app-config';
import {
	ADMIN_USER_AUTH_REPOSITORY,
	AUTH_PORT,
	CUSTOMER_AUTH_REPOSITORY,
	ROLE_REPOSITORY,
	ADMIN_USER_ROLE_ASSIGNMENT_REPOSITORY,
} from '../infra/tokens';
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
 * No route uses this yet. `SessionGuard` holds that grants are authoritative and a role
 * implies nothing, so requiring a permission before one can be granted would 403 every
 * administrator out of the back office (auth pass 5a; enforcement lands in 5c).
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
 * For a route that reads the person's permissions without asking for one (the worklist shows each person what waits
 * on them by what they may do): the guard works out their full permissions, role assignments included, as it does for
 * `RequirePermissions`. Without it such a route sees only the grants embedded on the user record, which for someone
 * whose access comes from a role is none.
 */
export const ResolvePermissions = () => SetMetadata(RESOLVE_PERMISSIONS_KEY, true);

/** What the guard attaches to the request for downstream handlers. */
export interface AuthenticatedPrincipal {
	userId: string;
	sessionId: string;
	audience: SessionAudience;
	role: AdminRole | null;
	permissions: string[];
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
		@Inject(ROLE_REPOSITORY) private readonly roles: RoleRepository,
		@Inject(ADMIN_USER_ROLE_ASSIGNMENT_REPOSITORY) private readonly assignments: AdminUserRoleAssignmentRepository,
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

		// Public routes remain reachable anonymously, but when an access cookie IS present
		// we still resolve the principal so ownership checks (cart, consent) can bind to it.
		if (!token) {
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
			if (isPublic) return true;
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
			if (isPublic) return true;
			throw new SessionRefusal('session_revoked', 'Session is no longer valid');
		}

		const authState = await this.authStateForAudience(userId, audience);
		if (!authState || authState.status !== 'active') {
			if (isPublic) return true;
			throw new SessionRefusal('account_inactive', 'Account is not active');
		}

		// Stale-token rejection. A bumped counter invalidates every token minted before it.
		if (Number(claims.tokenVersion ?? -1) !== authState.tokenVersion) {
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

		const principal: AuthenticatedPrincipal = {
			userId,
			sessionId,
			audience,
			role: audience === 'admin' ? (authState as AdminUserAuthState).role : null,
			permissions: audience === 'admin' ? (authState as AdminUserAuthState).permissions : [],
		};
		request.principal = principal;

		if (isPublic) return true;

		// The 15-minute lock is the server's, so a reload or a new tab cannot skip it. A lock that
		// came from inactivity alone is written down, so the next activity signal cannot undo it.
		if (audience === 'admin' && isAdminSessionLocked(session)) {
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
		const resolve = this.reflector.getAllAndOverride<boolean | undefined>(RESOLVE_PERMISSIONS_KEY, [
			context.getHandler(),
			context.getClass(),
		]);
		if (requiredPermissions?.length || resolve) {
			// Resolved ONLY when a route asks for a permission, or says it reads them. Every authenticated request
			// would otherwise pay two extra queries to answer a question nobody asked, so the common path stays as
			// cheap as it was.
			const effective = await this.effectivePermissionsFor(authState as AdminUserAuthState);
			principal.permissions = effective;

			const missing = (requiredPermissions ?? []).filter((need) => !meets(need, effective));
			// An admin role does not imply every permission — the grant list is authoritative.
			if (missing.length > 0) throw new ForbiddenException('Insufficient permissions');
		}

		return true;
	}

	/**
	 * The union of the user's embedded grants and the roles behind their ACTIVE assignments.
	 *
	 * Union, not replacement: the embedded array is transitional, and preferring assignments
	 * over it would silently revoke working access the moment somebody received their first
	 * assignment. `resolveEffectivePermissions` also caps each role at the holder's own coarse
	 * tier, so a surviving admin-tier assignment cannot restore authority after a demotion.
	 *
	 * A failure to read assignments must not fail OPEN. If the roles cannot be resolved the
	 * caller keeps only what the user document already granted, which is the smaller set.
	 */
	private authStateForAudience(
		userId: string,
		audience: SessionAudience,
	): Promise<CustomerAuthState | AdminUserAuthState | null> {
		return audience === 'admin'
			? this.adminAuth.findAuthStateById(userId)
			: this.customerAuth.findAuthStateById(userId);
	}

	private async effectivePermissionsFor(user: {
		id: string;
		role: AdminRole;
		permissions: string[];
	}): Promise<string[]> {
		const assignments = await this.assignments.listActiveForUser(user.id);
		if (assignments.length === 0) return user.permissions;

		const roles = (await Promise.all(assignments.map((a) => this.roles.findById(a.roleId)))).filter(
			(role): role is Role => role !== null,
		);

		return resolveEffectivePermissions({
			role: user.role,
			embedded: user.permissions,
			assignments,
			roles,
		});
	}
}
