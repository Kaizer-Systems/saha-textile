import { z } from 'zod';

import { AdminRole } from './admin-role';
import { Id, IsoDateTime } from './common';
import { PermissionCode, PermissionGrant } from './permission';

/**
 * Reusable role definitions (`roles`) — Schema Nebula node, auth §7.10.
 *
 * ## Why a collection rather than the enum we already have
 *
 * `AdminRole` (`staff` | `admin`) is the COARSE tier on operators only
 * (`DEC-ACCOUNT-SEPARATION` D2 / D7). Customers have no role. This collection is the
 * fine-grained half — named, reusable bundles of permissions that an operator can define
 * without a deployment. An assignment carries a role whose `baseRole` says which coarse
 * tier it belongs to, so a role can never grant an audience its tier does not allow.
 *
 * ## `isSystem`
 *
 * System roles are seeded, not authored, and must not be edited or deleted through the admin
 * surface — otherwise the last route back into a locked-out back office can be removed by the
 * very UI that needs it. The flag is what a 5c route will refuse on.
 */
export const Role = z.object({
	id: Id,
	/** Stable machine key, e.g. `catalog-editor`. Immutable once created; the label is what changes. */
	key: z
		.string()
		.min(2)
		.max(64)
		.regex(/^[a-z][a-z0-9-]*$/, 'must be lowercase kebab-case'),
	label: z.string().min(1).max(120),
	description: z.string().max(500).nullable().default(null),
	/** The coarse operator tier this role belongs to. A role cannot lift someone above its own tier. */
	baseRole: AdminRole,
	/** Validated against the canonical registry, so a role cannot bundle a code that does not exist. */
	permissions: PermissionGrant.default([]),
	/** Seeded roles are not editable or deletable through the admin surface. */
	isSystem: z.boolean().default(false),
	createdAt: IsoDateTime,
	updatedAt: IsoDateTime,
});
export type Role = z.infer<typeof Role>;

/**
 * Explicit operator-to-role assignment (`adminUserRoleAssignments`) — Schema Nebula node, auth §7.10.
 *
 * ## Why assignments are their own documents
 *
 * Embedding a role list on the operator makes "who was an administrator in March" unanswerable.
 * The graph asks for lifecycle and auditability, so an assignment is a record with a
 * beginning and an end: revoking sets `revokedAt` and keeps the row, which is what lets an
 * audit reconstruct authority as it stood at any moment. Nothing here is ever hard-deleted.
 *
 * ## The uniqueness rule
 *
 * An operator may hold a role once at a time, and may hold it again after revocation. That is a
 * constraint on the ACTIVE rows only — a plain unique index on `(userId, roleId)` would make
 * re-granting a previously revoked role impossible forever. The adapter expresses it as a
 * partial unique index over documents where `revokedAt` is null.
 *
 * `userId` stays a generic `Id` until Pass 5b rewrites legacy `user_…` rows to `adm_…`.
 */
export const AdminUserRoleAssignment = z.object({
	id: Id,
	userId: Id,
	roleId: Id,
	/** Who granted it. Null only for assignments created by system seeding. */
	assignedByUserId: Id.nullable().default(null),
	assignedAt: IsoDateTime,
	/** Null while the assignment is live; set on revocation, never unset. */
	revokedAt: IsoDateTime.nullable().default(null),
	revokedByUserId: Id.nullable().default(null),
	revokeReason: z.string().max(200).nullable().default(null),
});
export type AdminUserRoleAssignment = z.infer<typeof AdminUserRoleAssignment>;

/** True when the assignment is currently in force. The single definition of "active". */
export function isAssignmentActive(assignment: Pick<AdminUserRoleAssignment, 'revokedAt'>): boolean {
	return assignment.revokedAt === null;
}

/**
 * Create a role (`POST /admin/roles`).
 *
 * `isSystem` is absent by design: a caller must never be able to mint a role the
 * administration surface then refuses to delete, which is how an undeletable rogue role would
 * be created through the very screen meant to control them. System roles come from seeding.
 */
export const RoleCreateRequest = z.object({
	key: Role.shape.key,
	label: Role.shape.label,
	description: z.string().max(500).nullable().optional(),
	baseRole: AdminRole,
	permissions: PermissionGrant.default([]),
});
export type RoleCreateRequest = z.infer<typeof RoleCreateRequest>;

/**
 * Edit a role (`PATCH /admin/roles/:id`).
 *
 * Neither `key` nor `baseRole` may change. The key is the stable identity seeds and operators
 * refer to. `baseRole` is the tier ceiling that stops a role granting above its holder's own
 * rank — editing it would silently re-rank everyone already holding the role, which is an
 * escalation dressed as an edit. Retiring a role and granting a new one is the honest path.
 */
export const RoleUpdateRequest = z
	.object({
		label: Role.shape.label.optional(),
		description: z.string().max(500).nullable().optional(),
		permissions: PermissionGrant.optional(),
	})
	.refine((value) => Object.keys(value).length > 0, { message: 'at least one field must be provided' });
export type RoleUpdateRequest = z.infer<typeof RoleUpdateRequest>;

/** A role as returned to the administration surface. */
export const RoleResponse = Role;
export type RoleResponse = z.infer<typeof RoleResponse>;

export const RoleListResponse = z.object({ items: z.array(Role) });
export type RoleListResponse = z.infer<typeof RoleListResponse>;

/**
 * How many people keep a See when a role is saved without it (`GET /admin/roles/:id/see-kept?without=a.index,b.index`):
 * those whose extra permission needs it. The role page says it before the save; the save works it out again.
 */
export const RoleSeeKeptQuery = z.object({
	without: z.preprocess(
		(value) => (typeof value === 'string' ? value.split(',').filter(Boolean) : value),
		z.array(PermissionCode).min(1).max(PermissionCode.options.length),
	),
});
export type RoleSeeKeptQuery = z.infer<typeof RoleSeeKeptQuery>;
export const RoleSeeKeptResponse = z.object({ people: z.number().int().nonnegative() });
export type RoleSeeKeptResponse = z.infer<typeof RoleSeeKeptResponse>;

/**
 * Permissions nothing uses yet (Users and Roles Q5, approved 22 Dec 2026): no screen and no server check reads them,
 * so the role page shows them greyed and the server refuses to add one to a role, to a person as an extra or to an
 * invitation. A code leaves this list in the change that starts using it. Roles made before the list existed lose
 * these codes at release (migration 0043), so a page that gains a server part later is not already open to them.
 */
export const PERMISSIONS_NOT_IN_USE: readonly PermissionCode[] = [
	'currency.create',
	'currency.destroy',
	'page_builder.draft_home',
	'page_builder.go_live_home',
	'page.create',
	'page.destroy',
	'point.credit',
	'point.debit',
	'point.index',
	'question_and_answer.create',
	'refund.create',
	'refund.index',
	'review.create',
	'review.destroy',
	'tax.create',
	'tax.destroy',
	'tax.edit',
	'tax.index',
	'withdraw_request.action',
];

/**
 * A permission split out of older ones (Users and Roles round 2, and the two approvals of 23 Dec 2026). A role made
 * before the split that holds every code of `from` is given `gains` once, at release, and marked with `id`, so the
 * people holding it keep each step they could do when that step moves to its new permission. A second run adds
 * nothing, and a permission the owner later takes back off the role stays off.
 *
 * A step that moves between permissions with no new code (an order's e-invoice to "Make e-invoices") is not here:
 * that is a narrowing the owner chose.
 */
export interface PermissionSplit {
	/** Kept on each role it was applied to; never renamed. */
	readonly id: string;
	/** The role must hold all of these. */
	readonly from: readonly PermissionCode[];
	readonly gains: readonly PermissionCode[];
}

export const PERMISSION_SPLITS: readonly PermissionSplit[] = [
	// Checking pieces, the invoice, parcels and the Cancelled step all asked for "Change order status".
	{
		id: '2026-12-order-update',
		from: ['order.update'],
		gains: ['order.check', 'order.invoice', 'order.ship', 'order.cancel'],
	},
	// Returns, the price adjustment and "undelivered / lost" on a parcel asked for "Edit orders".
	{ id: '2026-12-order-edit', from: ['order.edit'], gains: ['order.return', 'order.adjust', 'order.ship'] },
	// Cancel and refund asked for "Edit orders" together with "Give money back".
	{ id: '2026-12-order-cancel-refund', from: ['order.edit', 'refund.action'], gains: ['order.cancel'] },
	{ id: '2026-12-product-edit', from: ['product.edit'], gains: ['product.price', 'product.publish'] },
	// Payroll pages opened with the books' permissions.
	{ id: '2026-12-accounts-index', from: ['accounts.index'], gains: ['payroll.index'] },
	{ id: '2026-12-accounts-edit', from: ['accounts.edit'], gains: ['payroll.edit', 'expense_bill.create'] },
	{ id: '2026-12-accounts-post', from: ['accounts.post'], gains: ['payroll.post'] },
	// Owner, 23 Dec 2026: roles that hold "Close and lock months" keep both approvals.
	{ id: '2026-12-accounts-lock', from: ['accounts.lock'], gains: ['payroll.approve', 'gst_return.approve'] },
	{ id: '2026-12-attachment-edit', from: ['attachment.edit'], gains: ['attachment.share'] },
	// An order's e-invoice and e-way bill (raise, or type by hand) asked for "Edit orders".
	{ id: '2026-12-order-edit-edocs', from: ['order.edit'], gains: ['edocs.generate'] },
	// A counter sale and a counter exchange asked only for the cash sheet (audit D-02): a role that sells at the
	// till keeps both. Money back on an exchange also asks for "Give money back", which no split gives: the release
	// step lists the roles that lack it (migration 0047), because giving money back is the owner's to hand out.
	{ id: '2026-12-cash-count-counter', from: ['cash.count'], gains: ['order.create', 'order.return'] },
	// A new product's price, and the draft product made from a purchase line, asked only for "Add products".
	{ id: '2026-12-product-create-price', from: ['product.create'], gains: ['product.price'] },
];

/**
 * An extra permission given to one person (`adminUserExtraPermissions`; Users and Roles Q1 and Q2: one role plus
 * extras, and an extra only adds). Its own record, never the person's old permission list, so it says who gave it
 * and when, and stays readable after it is taken away. One live row per person and permission.
 */
export const AdminUserExtraPermission = z.object({
	id: Id,
	userId: Id,
	code: PermissionCode,
	/** Null only for a row a release step carried over from the person's old permission list. */
	givenByUserId: Id.nullable().default(null),
	givenAt: IsoDateTime,
	/** Null while it is in force; set when taken away, never unset. */
	takenAwayAt: IsoDateTime.nullable().default(null),
	takenAwayByUserId: Id.nullable().default(null),
});
export type AdminUserExtraPermission = z.infer<typeof AdminUserExtraPermission>;
