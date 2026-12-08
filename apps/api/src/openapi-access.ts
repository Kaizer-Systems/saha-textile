import { GUARDS_METADATA } from '@nestjs/common/constants';
import { Reflector } from '@nestjs/core';
import type { AdminRole, SessionAudience } from '@saha-textile/contracts';

import {
	AUDIENCE_KEY,
	IDENTITY_PROBE_KEY,
	PERMISSIONS_KEY,
	PUBLIC_ROUTE_KEY,
	ROLES_KEY,
	type PermissionNeed,
} from './auth/session.guard';
import type { RouteHandler } from './openapi-routes';
import { OpsTokenGuard } from './ops/ops-token.guard';

/** The security scheme a shop session satisfies (the `st_access` cookie). */
export const SHOP_SESSION_SCHEME = 'sessionCookie';
/** The security scheme an admin session satisfies (the `st_admin_access` cookie). */
export const ADMIN_SESSION_SCHEME = 'adminSessionCookie';

/**
 * Who may call one route, as its decorators say (portal brief A3), published on each operation as
 * `x-saha-textile-access`:
 *
 * - `signIn`: `required`, `optional` (an identity probe such as `GET /me`: a guest gets an empty
 *   answer), `none` (`@Public`) or `opsKey` (the operations address and its own key).
 * - `audience`: whose session (`admin` or `storefront`, the shop). A route without `@Audience`
 *   reads the shop's cookies.
 * - `permissions` and `roles`: what the session must also hold; a need met by any one of several codes reads
 *   "attendance.index or attendance.export".
 * - `csrf`: the method changes state, so a request carrying a session cookie must echo the
 *   double-submit token in `x-csrf-token`.
 */
export interface RouteAccess {
	signIn: 'required' | 'optional' | 'none' | 'opsKey';
	audience: SessionAudience;
	permissions: string[];
	roles: AdminRole[];
	csrf: boolean;
}

const SAFE_METHODS = new Set(['get', 'head', 'options']);
const reflector = new Reflector();

function read<T>(key: string, { controller, handler }: RouteHandler): T | undefined {
	return reflector.getAllAndOverride<T | undefined>(key, [handler, controller]);
}

function guardsOf({ controller, handler }: RouteHandler): unknown[] {
	return [
		...((Reflect.getMetadata(GUARDS_METADATA, controller) ?? []) as unknown[]),
		...((Reflect.getMetadata(GUARDS_METADATA, handler) ?? []) as unknown[]),
	];
}

/** The access rule of one route, from the same metadata the guards read at run time. */
export function routeAccess(route: RouteHandler, method: string): RouteAccess {
	const signIn: RouteAccess['signIn'] = guardsOf(route).includes(OpsTokenGuard)
		? 'opsKey'
		: read<boolean>(PUBLIC_ROUTE_KEY, route)
			? 'none'
			: read<boolean>(IDENTITY_PROBE_KEY, route)
				? 'optional'
				: 'required';
	return {
		signIn,
		audience: read<SessionAudience>(AUDIENCE_KEY, route) ?? 'storefront',
		permissions: (read<PermissionNeed[]>(PERMISSIONS_KEY, route) ?? []).map((need) =>
			typeof need === 'string' ? need : need.join(' or '),
		),
		roles: read<AdminRole[]>(ROLES_KEY, route) ?? [],
		csrf: !SAFE_METHODS.has(method.toLowerCase()),
	};
}

/** The OpenAPI security requirement for an access rule: which session cookie, if any. */
export function accessSecurity(access: RouteAccess): Array<Record<string, string[]>> {
	const scheme = access.audience === 'admin' ? ADMIN_SESSION_SCHEME : SHOP_SESSION_SCHEME;
	if (access.signIn === 'required') return [{ [scheme]: [] }];
	if (access.signIn === 'optional') return [{}, { [scheme]: [] }];
	return [];
}

/**
 * The badges Scalar shows beside an operation's title: sign-in and audience, then permissions or roles. An admin
 * route reads "Signed in · staff", as the approved picture of the reference draws it.
 */
export function accessBadges(access: RouteAccess): Array<{ name: string; position: 'after' }> {
	const who = access.audience === 'admin' ? 'staff' : 'shop';
	const names = [
		{
			required: `Signed in · ${who}`,
			optional: `Sign-in optional · ${who}`,
			none: 'No sign-in',
			opsKey: 'Operations key',
		}[access.signIn],
		...access.permissions.map((code) => `Permission ${code}`),
		...(access.permissions.length === 0 && access.roles.length > 0 ? [`Role ${access.roles.join(' or ')}`] : []),
	];
	return names.map((name) => ({ name, position: 'after' as const }));
}
