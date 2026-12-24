import type { AdminRole, Role } from '@saha-textile/contracts';

import { SUPER_ADMIN_ROLE_KEY } from '../media/library';
import { isWithinTier } from './effective-permissions';

/**
 * The grant rules (Users and Roles, approved 22 Dec 2026, with the review of 23 Dec). One set of rules for every
 * way authority is handed out: giving a role, giving an extra permission, making or editing a role, sending and
 * accepting an invitation, and setting where a person works.
 *
 *   - you can give only what you hold yourself;
 *   - never a role above your own level;
 *   - an Administrator can give anything;
 *   - a permission nothing uses yet is given by nobody;
 *   - you cannot change, strip or switch off a person who holds more than you do;
 *   - the last active Administrator is never removed, switched off or demoted.
 *
 * Pure: the API reads the facts, these functions decide, and the same answer is given wherever the question is
 * asked. Each returns the first reason for refusing, or null.
 */

/** The person doing the giving, as worked out by `resolveEffectivePermissions` and `isAdministrator`. */
export interface Giver {
	administrator: boolean;
	/** The giver's own level. */
	level: AdminRole;
	/** Everything the giver holds: role plus extras. */
	permissions: ReadonlySet<string> | readonly string[];
}

export type GrantRefusal =
	/** A permission the giver does not hold. */
	| 'grant_beyond_own'
	/** A role above the giver's own level. */
	| 'grant_above_own_level'
	/** A permission no screen or server check uses yet. */
	| 'permission_not_in_use'
	/** The Administrator role, by someone who is not an Administrator. */
	| 'administrator_role_by_administrator_only'
	/** A system role cannot be edited or deleted. */
	| 'system_role_closed'
	/** The person holds more than the one acting on them. */
	| 'person_above_you'
	/** It would leave no active Administrator. */
	| 'last_administrator'
	/** A module's See, while the person holds an extra of that module that opens nothing without it. */
	| 'see_needed_by_extra';

const holds = (giver: Giver, code: string): boolean =>
	giver.permissions instanceof Set
		? giver.permissions.has(code)
		: (giver.permissions as readonly string[]).includes(code);

/** Giving permissions one by one (extras, or the permissions added to a role). */
export function mayGivePermissions(
	giver: Giver,
	codes: readonly string[],
	notInUse: readonly string[],
): GrantRefusal | null {
	if (codes.some((code) => notInUse.includes(code))) return 'permission_not_in_use';
	if (giver.administrator) return null;
	return codes.every((code) => holds(giver, code)) ? null : 'grant_beyond_own';
}

/**
 * The See of a permission's module: `<resource>.index`, the code that opens the module's lists and pages. Null for
 * a See itself, and for a resource whose See is not in the registry or not in use (its actions stand alone).
 */
export function seeOf<C extends string>(code: string, registry: readonly C[], notInUse: readonly string[]): C | null {
	const see = `${code.slice(0, code.indexOf('.'))}.index`;
	if (code === see || notInUse.includes(see)) return null;
	return registry.find((known) => known === see) ?? null;
}

/**
 * An extra permission comes with its module's See (owner, 24 Dec 2026: an extra given alone opened a page whose own
 * list the server refused). The codes to give so that none stands alone: the ones asked for, then each See the
 * person does not hold yet, once. `held` is everything they hold already, by role or as an extra. The role page
 * ticks See with any other tick of a module in the same way.
 */
export function extrasWithSee<C extends string>(
	codes: readonly C[],
	held: ReadonlySet<string> | readonly string[],
	registry: readonly C[],
	notInUse: readonly string[],
): C[] {
	const has: ReadonlySet<string> = held instanceof Set ? held : new Set(held);
	const out = [...new Set(codes)];
	for (const code of codes) {
		const see = seeOf(code, registry, notInUse);
		if (see && !has.has(see) && !out.includes(see)) out.push(see);
	}
	return out;
}

/**
 * The extras a person would be left holding without their module's See if the See `code` were taken away as an
 * extra: none when `code` is not a See, or when their role gives it anyway.
 */
export function extrasNeedingSee<C extends string>(
	code: string,
	extras: readonly C[],
	rolePermissions: readonly string[],
	registry: readonly string[],
	notInUse: readonly string[],
): C[] {
	if (rolePermissions.includes(code)) return [];
	return extras.filter((extra) => seeOf(extra, registry, notInUse) === code);
}

/**
 * The Sees a person keeps when what their role gives changes (the role is given, taken away or edited): each See
 * they held before, would not hold after, and that one of their extras needs. `before` and `after` are what the roles
 * give, or all the person holds. A See they did not hold before is never among them, so nobody gains anything.
 */
export function seesToKeep<C extends string>(
	extras: readonly C[],
	before: readonly string[],
	after: readonly string[],
	registry: readonly C[],
	notInUse: readonly string[],
): C[] {
	return extrasWithSee(extras, [...after, ...extras], registry, notInUse).filter(
		(code) => !extras.includes(code) && before.includes(code),
	);
}

/** Whether a role is the system Administrator role. */
export const isAdministratorRole = (role: Pick<Role, 'key' | 'isSystem'>): boolean =>
	role.isSystem && role.key === SUPER_ADMIN_ROLE_KEY;

/**
 * Giving a role to a person, on Edit user or with an invitation. The role's level must be within the giver's own and
 * every permission in it must be one the giver holds. The Administrator role carries steps no permission names, so
 * only an Administrator gives it. Not-in-use codes inside an older role are not a reason to refuse: they open
 * nothing, and the release step takes them out.
 */
export function mayGiveRole(
	giver: Giver,
	role: Pick<Role, 'key' | 'isSystem' | 'baseRole' | 'permissions'>,
): GrantRefusal | null {
	if (giver.administrator) return null;
	if (isAdministratorRole(role)) return 'administrator_role_by_administrator_only';
	if (!isWithinTier(role.baseRole, giver.level)) return 'grant_above_own_level';
	return role.permissions.every((code) => holds(giver, code)) ? null : 'grant_beyond_own';
}

/**
 * Making a role, or changing one. The permissions ADDED must be ones the giver holds, in use, and the role's level
 * within the giver's; taking permissions off a role is not held back. System roles stay closed. `before` is null for
 * a new role.
 */
export function mayWriteRole(
	giver: Giver,
	before: Pick<Role, 'isSystem' | 'permissions'> | null,
	after: Pick<Role, 'baseRole' | 'permissions'>,
	notInUse: readonly string[],
): GrantRefusal | null {
	if (before?.isSystem) return 'system_role_closed';
	if (!giver.administrator && !isWithinTier(after.baseRole, giver.level)) return 'grant_above_own_level';
	const had = new Set<string>(before?.permissions ?? []);
	return mayGivePermissions(
		giver,
		after.permissions.filter((code) => !had.has(code)),
		notInUse,
	);
}

/** A person someone is about to change: what they hold now. */
export interface PersonHeld {
	administrator: boolean;
	level: AdminRole;
	permissions: readonly string[];
}

/**
 * Changing a person: their role, an extra taken away, their name, their places, switching them off. Refused when the
 * person holds more than the one acting: a higher level, or any permission the actor lacks. An Administrator may
 * change anyone; nobody else changes an Administrator.
 */
export function mayActOnPerson(actor: Giver, person: PersonHeld): GrantRefusal | null {
	if (actor.administrator) return null;
	if (person.administrator) return 'person_above_you';
	if (!isWithinTier(person.level, actor.level)) return 'person_above_you';
	return person.permissions.every((code) => holds(actor, code)) ? null : 'person_above_you';
}

/**
 * The last-Administrator rule. `activeAdministratorIds` are the ACTIVE accounts that hold the Administrator role,
 * read inside the same transaction that makes the change; `leaving` is the account about to stop being one (its role
 * changes or it is switched off). Refused when nobody would be left.
 */
export function wouldLeaveNoAdministrator(activeAdministratorIds: readonly string[], leaving: string): boolean {
	return !activeAdministratorIds.some((id) => id !== leaving);
}
