import { AdminRole } from '@saha-textile/contracts';
import { type Model, Schema, model, models } from 'mongoose';

import { COLLECTION_NAMES } from '../collection-names';

/** Reusable role definition (`roles`). */
export interface RoleDoc {
	_id: string;
	key: string;
	label: string;
	description: string | null;
	baseRole: 'staff' | 'admin';
	permissions: string[];
	isSystem: boolean;
	/** Raised by every change to who holds the role (`markHoldersChanging`), so two such changes cannot cross. */
	holdersRevision?: number;
	/** The permission splits already carried to this role (`PERMISSION_SPLITS` ids), so a second run adds nothing. */
	splitsApplied?: string[];
	createdAt: Date;
	updatedAt: Date;
}

const RoleSchema = new Schema<RoleDoc>(
	{
		_id: { type: String, required: true },
		key: { type: String, required: true },
		label: { type: String, required: true },
		description: { type: String, default: null },
		baseRole: { type: String, enum: AdminRole.options, required: true },
		/**
		 * Stored as plain strings, validated against the canonical registry at the contract
		 * boundary. Deliberately not a Mongoose enum: a role written before a code was retired
		 * must still READ, and a schema-level enum would make that document unloadable.
		 */
		permissions: { type: [String], default: [] },
		isSystem: { type: Boolean, default: false },
		holdersRevision: { type: Number, default: 0 },
		splitsApplied: { type: [String], default: [] },
	},
	{ collection: COLLECTION_NAMES.Role, timestamps: true },
);

/** The machine key is the stable identifier operators and seeds refer to. */
RoleSchema.index({ key: 1 }, { unique: true });
/** Listing the roles that may be assigned within a coarse tier. */
RoleSchema.index({ baseRole: 1 });

export const RoleModel: Model<RoleDoc> = (models.Role as Model<RoleDoc>) ?? model<RoleDoc>('Role', RoleSchema);

/** Explicit user-to-role assignment (`adminUserRoleAssignments`). */
export interface AdminUserRoleAssignmentDoc {
	_id: string;
	userId: string;
	roleId: string;
	assignedByUserId: string | null;
	assignedAt: Date;
	revokedAt: Date | null;
	revokedByUserId: string | null;
	revokeReason: string | null;
}

const AdminUserRoleAssignmentSchema = new Schema<AdminUserRoleAssignmentDoc>(
	{
		_id: { type: String, required: true },
		userId: { type: String, required: true },
		roleId: { type: String, required: true },
		assignedByUserId: { type: String, default: null },
		assignedAt: { type: Date, required: true },
		revokedAt: { type: Date, default: null },
		revokedByUserId: { type: String, default: null },
		revokeReason: { type: String, default: null },
	},
	{ collection: COLLECTION_NAMES.AdminUserRoleAssignment, timestamps: false },
);

/**
 * The unique ACTIVE assignment constraint.
 *
 * A user may hold a role once at a time, and may hold it again after it is revoked. A plain
 * unique index on `(userId, roleId)` would enforce the first half and permanently break the
 * second: once revoked, the row still exists, so re-granting would collide with a record that
 * no longer confers anything. The partial filter restricts uniqueness to LIVE rows, which is
 * the constraint the auth architecture actually states.
 *
 * It is enforced here rather than in application code on purpose. A read-then-write check
 * loses to a concurrent request — two grants racing both read "no active assignment" and both
 * insert. Only the database can decide that, and it does so by rejecting the second write
 * with a duplicate-key error.
 */
AdminUserRoleAssignmentSchema.index(
	{ userId: 1, roleId: 1 },
	{ unique: true, partialFilterExpression: { revokedAt: null } },
);
/** Resolving a principal's authority: every live assignment for one user. */
AdminUserRoleAssignmentSchema.index({ userId: 1, revokedAt: 1 });
/** Answering "who holds this role", and the last-admin check that 5c will need. */
AdminUserRoleAssignmentSchema.index({ roleId: 1, revokedAt: 1 });

export const AdminUserRoleAssignmentModel: Model<AdminUserRoleAssignmentDoc> =
	(models.AdminUserRoleAssignment as Model<AdminUserRoleAssignmentDoc>) ??
	model<AdminUserRoleAssignmentDoc>('AdminUserRoleAssignment', AdminUserRoleAssignmentSchema);

/** An extra permission given to one person (`adminUserExtraPermissions`). */
export interface AdminUserExtraPermissionDoc {
	_id: string;
	userId: string;
	code: string;
	givenByUserId: string | null;
	givenAt: Date;
	takenAwayAt: Date | null;
	takenAwayByUserId: string | null;
}

const AdminUserExtraPermissionSchema = new Schema<AdminUserExtraPermissionDoc>(
	{
		_id: { type: String, required: true },
		userId: { type: String, required: true },
		// A plain string, like a role's permissions: a row written before a code was retired must still read.
		code: { type: String, required: true },
		givenByUserId: { type: String, default: null },
		givenAt: { type: Date, required: true },
		takenAwayAt: { type: Date, default: null },
		takenAwayByUserId: { type: String, default: null },
	},
	{ collection: COLLECTION_NAMES.AdminUserExtraPermission, timestamps: false },
);

/**
 * One LIVE extra per person and permission (`once-per.ts`): a person may be given a permission again after it was
 * taken away, so the rule is on live rows only, and two requests giving the same extra end with one row.
 */
export const LIVE_EXTRA_KEY = {
	key: { userId: 1, code: 1 },
	partialFilterExpression: { takenAwayAt: null },
} as const;
AdminUserExtraPermissionSchema.index(LIVE_EXTRA_KEY.key, {
	unique: true,
	partialFilterExpression: LIVE_EXTRA_KEY.partialFilterExpression,
});
/** "Who holds this permission as an extra" (approver lookups). */
AdminUserExtraPermissionSchema.index({ code: 1, takenAwayAt: 1 });

export const AdminUserExtraPermissionModel: Model<AdminUserExtraPermissionDoc> =
	(models.AdminUserExtraPermission as Model<AdminUserExtraPermissionDoc>) ??
	model<AdminUserExtraPermissionDoc>('AdminUserExtraPermission', AdminUserExtraPermissionSchema);
