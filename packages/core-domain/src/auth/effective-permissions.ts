import type { AdminRole, AdminUserExtraPermission, AdminUserRoleAssignment, Role } from '@saha-textile/contracts';

import { SUPER_ADMIN_ROLE_KEY } from '../media/library';

/**
 * Coarse operator tier ordering (`DEC-ACCOUNT-SEPARATION` D2 / D7).
 *
 * Customers have no role. `staff` < `admin`. Comparing tiers by this table rather than by
 * string comparison is deliberate: alphabetically the order would not match the hierarchy.
 */
const TIER_RANK: Readonly<Record<AdminRole, number>> = { staff: 1, admin: 2 };

/** True when `role` sits at or below `ceiling` in the coarse operator hierarchy. */
export function isWithinTier(role: AdminRole, ceiling: AdminRole): boolean {
	return (TIER_RANK[role] ?? 0) <= (TIER_RANK[ceiling] ?? 0);
}

/** What the one function needs to know about a person. */
export interface AccessInput {
	/** The account's level (Staff or Admin). It comes from the person's role and caps what a role may contribute. */
	role: AdminRole;
	assignments: readonly AdminUserRoleAssignment[];
	/** Role definitions for the assignments above. Missing roles contribute nothing. */
	roles: readonly Role[];
	/** The person's extra permissions; rows taken away are ignored here too. */
	extras: readonly Pick<AdminUserExtraPermission, 'code' | 'takenAwayAt'>[];
}

/** The roles of a person that count right now: live, still defined, and not above the person's own level. */
export function liveRoles(input: Pick<AccessInput, 'role' | 'assignments' | 'roles'>): Role[] {
	const byId = new Map(input.roles.map((role) => [role.id, role]));
	const live: Role[] = [];
	for (const assignment of input.assignments) {
		if (assignment.revokedAt !== null) continue;
		const role = byId.get(assignment.roleId);
		// A dangling assignment grants nothing. Silently ignoring it is right: the alternative
		// is failing a request because of a deleted role, which would lock people out.
		if (!role) continue;
		if (!isWithinTier(role.baseRole, input.role)) continue;
		if (!live.includes(role)) live.push(role);
	}
	return live;
}

/**
 * The permissions an operator actually holds right now: their role plus their extras (Users and Roles Q1 and Q2,
 * approved 22 Dec 2026). The ONE place this is worked out; the session guard calls it for every admin request, and
 * every screen that shows what a person can do shows its answer.
 *
 * ## A union that only adds
 *
 * An extra can add a permission and never take one away, so the answer is a plain union. A take-away list is where
 * access bugs hide: a check that forgets it fails open.
 *
 * ## The level ceiling
 *
 * A role contributes nothing if its `baseRole` sits above the holder's own level. Since the build the level is
 * written from the role in the same step that gives it, so the two agree; the ceiling stays for accounts from
 * before, where a role given above the person's level has always granted nothing and must not start to at release.
 *
 * ## Revoked rows
 *
 * Filtered here as well as in the repository query. The repository is the fast path; this is
 * the correct one. A caller that passes every row — an audit view, a test fixture, a
 * future bulk read — must not accidentally grant revoked authority because it used the wrong
 * finder.
 *
 * ## The person's old permission list
 *
 * Not an input. Nothing ever wrote it, routes with no permission mark read only it, and it cannot say who gave a
 * permission or when. Extras are their own records.
 *
 * ## Unknown codes
 *
 * Not filtered against the registry, and they do not need to be. A required permission is
 * always a registry code, so a string outside the registry can never match one and is inert.
 * Filtering here would also mean importing the registry as a VALUE, which core-domain may not
 * do (G-CORE-CONTRACTS: `import type` only).
 */
export function resolveEffectivePermissions(input: AccessInput): string[] {
	const effective = new Set<string>();
	for (const role of liveRoles(input)) for (const permission of role.permissions) effective.add(permission);
	for (const extra of input.extras) if (extra.takenAwayAt === null) effective.add(extra.code);
	return [...effective].sort((a, b) => a.localeCompare(b));
}

/**
 * Whether a person is an Administrator: an ACTIVE account holding the system Administrator role (its key is
 * `SUPER_ADMIN_ROLE_KEY`), live and within its level. One definition for the session guard, the grant rules and the last-Administrator check; a switched-off
 * account that still holds the role is not one.
 */
export function isAdministrator(
	input: Pick<AccessInput, 'role' | 'assignments' | 'roles'> & { status: string },
): boolean {
	if (input.status !== 'active') return false;
	return liveRoles(input).some((role) => role.isSystem && role.key === SUPER_ADMIN_ROLE_KEY);
}
