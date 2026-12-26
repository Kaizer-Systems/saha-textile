import type { AdminUserExtraPermission, AdminUserRoleAssignment, Role } from '@saha-textile/contracts';

import type { TransactionContext } from './transaction-manager.port';

/**
 * Reusable role definitions (`roles`).
 *
 * A method given a transaction context runs inside that transaction (as the audit log's `append` does); without one
 * it runs by itself. A grant passes its context to everything it reads and writes, so nothing it decided on can have
 * changed by the time it commits.
 */
export interface RoleRepository {
	findById(roleId: string, context?: TransactionContext): Promise<Role | null>;
	/** The machine key is what seeds and operators refer to; it is unique. */
	findByKey(key: string, context?: TransactionContext): Promise<Role | null>;
	listAll(context?: TransactionContext): Promise<Role[]>;
	create(role: Role, context?: TransactionContext): Promise<Role>;
	/**
	 * Updates the mutable half of a role. `key`, `isSystem` and the timestamps are not
	 * accepted: the key is the stable identity other records point at, and a system role that
	 * could be edited through this path would let the admin surface remove the authority it
	 * needs to recover from a lockout.
	 */
	update(
		roleId: string,
		changes: Partial<Pick<Role, 'label' | 'description' | 'permissions'>>,
		context?: TransactionContext,
	): Promise<Role | null>;
	/** Refuses to delete a system role; returns false when the role is absent or protected. */
	deleteById(roleId: string, context?: TransactionContext): Promise<boolean>;
	/**
	 * Writes to the role's own record that its holders are changing, inside the caller's transaction (pass its context). Every change
	 * that gives the role, takes it away or switches a holder off calls it first, so two such changes made at the
	 * same moment (by two API copies, or a double click) cannot both commit on what each read: the second is run
	 * again on the first one's result. It is what makes "never the last Administrator" and "delete only a role nobody
	 * holds" hold as written. False when the role is not there.
	 */
	markHoldersChanging(roleId: string, context?: TransactionContext): Promise<boolean>;
}

/**
 * Explicit user-to-role assignments (`adminUserRoleAssignments`).
 *
 * Assignments are never hard-deleted. Revocation is a state change that keeps the row, which
 * is what makes "who held this authority, and when" answerable after the fact.
 */
export interface AdminUserRoleAssignmentRepository {
	/** Live assignments only — the set that actually confers authority right now. */
	listActiveForUser(userId: string, context?: TransactionContext): Promise<AdminUserRoleAssignment[]>;
	/** Everything ever granted to a user, revoked included. The audit view. */
	listAllForUser(userId: string): Promise<AdminUserRoleAssignment[]>;
	/** Live holders of a role. What a last-administrator check counts. */
	listActiveForRole(roleId: string, context?: TransactionContext): Promise<AdminUserRoleAssignment[]>;
	/**
	 * The live holders of a role a page at a time, in the order of the assignments' ids: the first `limit` after
	 * `afterId` (null: from the start). For a change that reaches every holder, however many there are.
	 */
	pageActiveForRole(
		roleId: string,
		page: { afterId: string | null; limit: number },
		context?: TransactionContext,
	): Promise<AdminUserRoleAssignment[]>;
	findActive(userId: string, roleId: string, context?: TransactionContext): Promise<AdminUserRoleAssignment | null>;
	/**
	 * Grants a role.
	 *
	 * Rejects a duplicate ACTIVE grant, and does so on the database's unique partial index
	 * rather than on a preceding read: two concurrent grants would both observe "no active
	 * assignment" and both insert. Implementations must surface that collision as
	 * `AssignmentAlreadyActiveError`, never as a raw driver error.
	 */
	assign(assignment: AdminUserRoleAssignment, context?: TransactionContext): Promise<AdminUserRoleAssignment>;
	/** Revokes a live assignment. Returns null when there was nothing live to revoke. */
	revoke(
		input: {
			userId: string;
			roleId: string;
			revokedByUserId: string | null;
			reason: string | null;
			revokedAt: string;
		},
		context?: TransactionContext,
	): Promise<AdminUserRoleAssignment | null>; /**
	 * Ends every live assignment of a person in one write (a role change ends what was held before it gives the new
	 * role). Returns the rows as they were while live, so the audit row can name them.
	 */
	revokeAllForUser(
		input: { userId: string; revokedByUserId: string | null; reason: string | null; revokedAt: string },
		context?: TransactionContext,
	): Promise<AdminUserRoleAssignment[]>;
	/** The live assignments of several people at once (the Users list's Role column). */
	listActiveForUsers(userIds: readonly string[], context?: TransactionContext): Promise<AdminUserRoleAssignment[]>;
}

/**
 * Extra permissions given to one person (`adminUserExtraPermissions`; Users and Roles Q1, Q2). Their own records,
 * never the person's old permission list: each says who gave it and when, and a row taken away is kept.
 *
 * A grant passes its transaction context, so an extra, the person's permission version and the audit row commit
 * together.
 */
export interface AdminUserExtraPermissionRepository {
	/** The extras in force for a person. */
	listLiveForUser(userId: string, context?: TransactionContext): Promise<AdminUserExtraPermission[]>;
	/** The extras in force for several people at once (the Users list's "+1 extra", a page of a role's holders). */
	listLiveForUsers(userIds: readonly string[], context?: TransactionContext): Promise<AdminUserExtraPermission[]>;
	/** Everyone who holds a permission as an extra right now: "who may approve" reads roles and this. */
	listLiveForCode(code: string): Promise<AdminUserExtraPermission[]>;
	/** Everything ever given to a person, taken away included. The audit view. */
	listAllForUser(userId: string): Promise<AdminUserExtraPermission[]>;
	/**
	 * Gives one extra. One live row per person and permission is the database's rule (a unique index), so two
	 * requests giving the same extra end with one row; the loser gets `ExtraAlreadyGivenError`.
	 */
	give(extra: AdminUserExtraPermission, context?: TransactionContext): Promise<AdminUserExtraPermission>;
	/** Takes a live extra away; null when the person does not hold it (or another request already took it). */
	takeAway(
		input: { userId: string; code: string; takenAwayByUserId: string | null; takenAwayAt: string },
		context?: TransactionContext,
	): Promise<AdminUserExtraPermission | null>;
}

/** A second live row for the same person and permission was refused by the database. */
export class ExtraAlreadyGivenError extends Error {
	constructor(
		readonly userId: string,
		readonly code: string,
	) {
		super(`Permission ${code} is already an extra of user ${userId}`);
		this.name = 'ExtraAlreadyGivenError';
	}
}

/**
 * Raised when a grant would create a second live assignment of the same role to the same user.
 *
 * A named error rather than a leaked duplicate-key exception: the caller needs to tell
 * "already granted" (harmless, answer 409) from "the write failed" (not harmless), and a
 * driver error code is not a contract any layer above the adapter should read.
 */
export class AssignmentAlreadyActiveError extends Error {
	constructor(
		readonly userId: string,
		readonly roleId: string,
	) {
		super(`Role ${roleId} is already actively assigned to user ${userId}`);
		this.name = 'AssignmentAlreadyActiveError';
	}
}
