import { z } from 'zod';

import { AdminUser } from './admin-auth';
import { AdminRole, AdminUserId, AdminUserStatus } from './admin-role';
import { Id, IsoDateTime, MAX_PAGE_SIZE, paginated } from './common';
import { AdminUserLocationsUpdate, EveryPlace } from './locations';
import { PermissionCode, PermissionGrant } from './permission';
import { Role } from './role';

/**
 * Grant a role to an operator (`POST /admin/users/:userId/roles`).
 *
 * Only the role is named. Which permissions that confers is the ROLE's business, not the
 * grant's: letting a caller attach permissions here would reintroduce the free-form privilege
 * strings the registry exists to abolish, and would make two users holding "the same role"
 * mean different things.
 *
 * This surface administers operators only (`DEC-ACCOUNT-SEPARATION` D3).
 */
export const AssignRoleRequest = z.object({
	roleId: Id,
});
export type AssignRoleRequest = z.infer<typeof AssignRoleRequest>;

/**
 * Change an operator account's lifecycle status (`PATCH /admin/users/:userId/status`).
 *
 * `deleted` is not offered. Offboarding is `disabled`: the row survives so the audit trail
 * keeps its subject, and the email stays claimed rather than becoming re-registerable by
 * somebody else.
 */
export const AdminUserStatusRequest = z.object({
	status: AdminUserStatus,
	reason: z.string().min(1).max(200).optional(),
});
export type AdminUserStatusRequest = z.infer<typeof AdminUserStatusRequest>;

/** One role an operator currently holds, as the administration surface sees it. */
export const AdminUserRoleSummary = z.object({
	roleId: Id,
	key: z.string().min(1),
	label: z.string().min(1),
	baseRole: AdminRole,
	assignedAt: IsoDateTime,
	assignedByUserId: Id.nullable(),
});
export type AdminUserRoleSummary = z.infer<typeof AdminUserRoleSummary>;

/** One extra permission a person holds (Users and Roles, picture 4: "Extra: Approve write-offs", who gave it, when). */
export const AdminUserExtraSummary = z.object({
	code: PermissionCode,
	givenAt: IsoDateTime,
	givenByUserId: Id.nullable(),
	/** The giver's name as it is today; null for an extra carried over at release. */
	givenByName: z.string().nullable(),
});
export type AdminUserExtraSummary = z.infer<typeof AdminUserExtraSummary>;

/** A person's places, as the Users list and the person's page show them. */
export const AdminUserPlacesSummary = z.object({
	everyPlace: EveryPlace,
	worksAt: z.array(Id),
	looksAt: z.array(Id),
	homeLocationId: Id.nullable(),
});
export type AdminUserPlacesSummary = z.infer<typeof AdminUserPlacesSummary>;

/** One person's places with the copy they are: what Edit user's Save names, null before anybody has saved them. */
export const AdminUserPlacesCopy = AdminUserPlacesSummary.extend({ updatedAt: IsoDateTime.nullable().default(null) });
export type AdminUserPlacesCopy = z.infer<typeof AdminUserPlacesCopy>;

/**
 * An operator's authority, as one answer.
 *
 * `effectivePermissions` is the RESOLVED set — the union of the roles above and any embedded
 * grants, capped at the account's own tier. Returning the roles without it would leave the
 * screen to re-implement the resolution rules, which is exactly how a UI ends up disagreeing
 * with the server about what somebody can do.
 */
export const AdminUserAuthorityResponse = z.object({
	userId: AdminUserId,
	role: AdminRole,
	status: AdminUserStatus,
	/** One role for a person set up since the Users and Roles build; an older account may still hold several. */
	roles: z.array(AdminUserRoleSummary),
	effectivePermissions: z.array(PermissionCode),
	/** The staff ID (pamo4004), or null while the account waits for a first name and surname. */
	staffId: z.string().nullable().default(null),
	firstName: z.string().nullable().default(null),
	surname: z.string().nullable().default(null),
	displayName: z.string().nullable().default(null),
	email: z.string().nullable().default(null),
	/** Holds the Administrator role on an active account: everything, at every location. */
	administrator: z.boolean().default(false),
	/** The extra permissions in force, each with who gave it and when. */
	extras: z.array(AdminUserExtraSummary).default([]),
	/** Where the person works and where they can only look. */
	places: AdminUserPlacesCopy.nullable().default(null),
	/** The account's last change, which Edit user's Save names. Signing in is no change. */
	updatedAt: IsoDateTime.nullable().default(null),
});
export type AdminUserAuthorityResponse = z.infer<typeof AdminUserAuthorityResponse>;

/**
 * Audit F-02 (option a): a live role held above its holder's own tier. It was given before such a grant was refused
 * (`role_above_user_tier`) and grants nothing, since a role above the account's tier is dropped when permissions are
 * resolved. Read-only, `GET /admin/users/roles-above-tier`, so each can be removed.
 */
export const AdminUserRoleAboveTier = AdminUserRoleSummary.extend({
	userId: AdminUserId,
	email: z.string().nullable(),
	/** The holder's own tier, which the role is above. */
	userRole: AdminRole,
	userStatus: AdminUserStatus,
});
export type AdminUserRoleAboveTier = z.infer<typeof AdminUserRoleAboveTier>;

export const AdminUserRolesAboveTierResponse = z.object({ items: z.array(AdminUserRoleAboveTier) });
export type AdminUserRolesAboveTierResponse = z.infer<typeof AdminUserRolesAboveTierResponse>;

/**
 * Query for `GET /admin/users` — coerces string query params from HTTP. The filters are the Users list's three
 * boxes and its search (Users and Roles, picture 1): a role, a location the person works at or looks at, a status,
 * and words found in the name, email or staff ID.
 */
export const AdminUserListQuery = z.object({
	page: z.coerce.number().int().positive().default(1),
	pageSize: z.coerce.number().int().positive().max(MAX_PAGE_SIZE).default(24),
	search: z.string().trim().max(120).optional(),
	status: AdminUserStatus.optional(),
	roleId: Id.optional(),
	locationId: Id.optional(),
});
export type AdminUserListQuery = z.infer<typeof AdminUserListQuery>;

/** One person on the Users list: the sanitized account, its role, how many extras, and its places. */
export const AdminUserDirectoryRow = AdminUser.extend({
	roles: z.array(z.object({ roleId: Id, key: z.string(), label: z.string(), baseRole: AdminRole })).default([]),
	extras: z.number().int().nonnegative().default(0),
	places: AdminUserPlacesSummary.nullable().default(null),
});
export type AdminUserDirectoryRow = z.infer<typeof AdminUserDirectoryRow>;

/** Paginated operator list (`GET /admin/users`): sanitized rows only. */
export const AdminUserListResponse = paginated(AdminUserDirectoryRow);
export type AdminUserListResponse = z.infer<typeof AdminUserListResponse>;

/** Give a person extra permissions (`POST /admin/users/:userId/extras`). Only codes the giver holds, and in use. */
export const GiveExtraPermissionsRequest = z.object({
	codes: PermissionGrant.refine((codes) => codes.length > 0, { message: 'at least one permission' }),
});
export type GiveExtraPermissionsRequest = z.infer<typeof GiveExtraPermissionsRequest>;

/** A person's first name or surname: trimmed, never blank. */
export const PersonName = z.string().trim().min(1).max(60);

/**
 * A person's first name and surname (audit B-22). The staff ID is made from them the first time and never changes after.
 * The surname may be empty: a person with a one-word name has none, and their staff ID is made from the one name.
 */
export const AdminUserName = z.object({
	firstName: PersonName,
	surname: z.string().trim().max(60).default(''),
});
export type AdminUserName = z.infer<typeof AdminUserName>;

/**
 * Edit user's Save (`PUT /admin/users/:userId`): what was changed of a person's names, role, locations and on or off, as
 * one step on the server. All of it is saved with its own lines in the audit trail, or none of it. A part that isn't sent
 * stays as it is.
 *
 * `expectedUpdatedAt` is the account's `updatedAt` of the copy the form was filled from. The locations are a record of
 * their own and name their own copy.
 */
export const AdminUserUpdate = z.object({
	expectedUpdatedAt: IsoDateTime.nullable(),
	name: AdminUserName.optional(),
	/** One role (Users and Roles Q1 and Q4): the one held ends, this one starts, and the account's level follows it. */
	roleId: Id.optional(),
	places: AdminUserLocationsUpdate.optional(),
	status: AdminUserStatus.extract(['active', 'disabled']).optional(),
});
export type AdminUserUpdate = z.infer<typeof AdminUserUpdate>;

/**
 * What the signed-in person may give to someone else (`GET /admin/users/givable`; Users and Roles: you can give only
 * what you hold). Add user and Edit user read it for the role list and the Extra permissions pop-up, so a person who
 * may give roles needs no right to see the Roles pages. Worked out by the same core grant rules the server applies
 * when the role or the extra is given, so the list and the refusal cannot disagree.
 */
export const AdminGivableResponse = z.object({
	/** The roles this person may give: within their level, holding nothing they do not hold themselves. */
	roles: z.array(Role),
	/** The permissions this person may give as extras: the ones they hold that are in use. */
	extras: PermissionGrant,
	/** An Administrator may give any role and any permission in use. */
	administrator: z.boolean(),
});
export type AdminGivableResponse = z.infer<typeof AdminGivableResponse>;
