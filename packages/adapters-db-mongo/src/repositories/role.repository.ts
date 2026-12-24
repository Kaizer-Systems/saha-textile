import {
	PermissionCode,
	type AdminUserExtraPermission,
	type AdminUserRoleAssignment,
	type Role,
} from '@saha-textile/contracts';
import type {
	AdminUserExtraPermissionRepository,
	AdminUserRoleAssignmentRepository,
	RoleRepository,
	TransactionContext,
} from '@saha-textile/core-domain';
import { AssignmentAlreadyActiveError, ExtraAlreadyGivenError } from '@saha-textile/core-domain';

import {
	AdminUserExtraPermissionModel,
	AdminUserRoleAssignmentModel,
	RoleModel,
	type AdminUserExtraPermissionDoc,
	type AdminUserRoleAssignmentDoc,
	type RoleDoc,
} from '../models/index';
import { sessionFrom } from '../transaction-manager';

/**
 * A read or write joins a transaction only when the caller hands its context over, as the audit log's `append`
 * does: a grant passes it, so the role, the level, the permission version and the audit row commit together and
 * what the grant reads inside its transaction is what it writes on. A call without one runs by itself, as before,
 * whatever transaction happens to be open around it.
 */
const within = (context?: TransactionContext) => (context ? sessionFrom(context) : undefined);

/** MongoDB's duplicate-key error. The only collision the unique partial index can raise. */
const DUPLICATE_KEY = 11000;

const isDuplicateKey = (error: unknown): boolean =>
	typeof error === 'object' && error !== null && (error as { code?: unknown }).code === DUPLICATE_KEY;

const toRole = (doc: RoleDoc): Role => ({
	id: doc._id,
	key: doc.key,
	label: doc.label,
	description: doc.description ?? null,
	baseRole: doc.baseRole,
	// A code retired from the registry (the marketplace `store.*` set, 2026-11-08) is dropped on read,
	// so an older role stays editable instead of being refused on its next save.
	permissions: doc.permissions.filter((code): code is PermissionCode => PermissionCode.safeParse(code).success),
	isSystem: doc.isSystem,
	createdAt: new Date(doc.createdAt).toISOString(),
	updatedAt: new Date(doc.updatedAt).toISOString(),
});

const toAssignment = (doc: AdminUserRoleAssignmentDoc): AdminUserRoleAssignment => ({
	id: doc._id,
	userId: doc.userId,
	roleId: doc.roleId,
	assignedByUserId: doc.assignedByUserId ?? null,
	assignedAt: new Date(doc.assignedAt).toISOString(),
	revokedAt: doc.revokedAt ? new Date(doc.revokedAt).toISOString() : null,
	revokedByUserId: doc.revokedByUserId ?? null,
	revokeReason: doc.revokeReason ?? null,
});

export class MongoRoleRepository implements RoleRepository {
	async findById(roleId: string, context?: TransactionContext): Promise<Role | null> {
		const doc = await RoleModel.findById(roleId)
			.session(within(context) ?? null)
			.lean<RoleDoc>()
			.exec();
		return doc ? toRole(doc) : null;
	}

	async findByKey(key: string, context?: TransactionContext): Promise<Role | null> {
		const doc = await RoleModel.findOne({ key })
			.session(within(context) ?? null)
			.lean<RoleDoc>()
			.exec();
		return doc ? toRole(doc) : null;
	}

	async listAll(context?: TransactionContext): Promise<Role[]> {
		const docs = await RoleModel.find()
			.sort({ key: 1 })
			.session(within(context) ?? null)
			.lean<RoleDoc[]>()
			.exec();
		return docs.map(toRole);
	}

	async create(role: Role, context?: TransactionContext): Promise<Role> {
		const { id, createdAt, updatedAt, ...rest } = role;
		await RoleModel.create([{ _id: id, ...rest, createdAt: new Date(createdAt), updatedAt: new Date(updatedAt) }], {
			session: within(context),
		});
		return role;
	}

	/**
	 * Only the mutable half is accepted, and the filter refuses system roles in the QUERY
	 * rather than after a read. A read-then-check would let a concurrent write flip `isSystem`
	 * between the two, and it is one more round trip for the same answer.
	 */
	async update(
		roleId: string,
		changes: Partial<Pick<Role, 'label' | 'description' | 'permissions'>>,
		context?: TransactionContext,
	): Promise<Role | null> {
		const doc = await RoleModel.findOneAndUpdate(
			{ _id: roleId, isSystem: false },
			{ $set: changes },
			{ new: true, session: within(context) },
		)
			.lean<RoleDoc>()
			.exec();
		return doc ? toRole(doc) : null;
	}

	/** Refuses system roles the same way: they simply do not match the delete filter. */
	async deleteById(roleId: string, context?: TransactionContext): Promise<boolean> {
		const result = await RoleModel.deleteOne({ _id: roleId, isSystem: false }, { session: within(context) }).exec();
		return result.deletedCount === 1;
	}

	/**
	 * One write to the role's own record. Two transactions that both change who holds a role both write here, so the
	 * database refuses the second one's commit and the transaction manager runs it again on what the first one left.
	 * `updatedAt` is left alone: the Roles list's "Changed" date is about the role, not its holders.
	 */
	async markHoldersChanging(roleId: string, context?: TransactionContext): Promise<boolean> {
		const result = await RoleModel.updateOne(
			{ _id: roleId },
			{ $inc: { holdersRevision: 1 } },
			{ session: within(context), timestamps: false },
		).exec();
		return result.matchedCount === 1;
	}
}

export class MongoAdminUserRoleAssignmentRepository implements AdminUserRoleAssignmentRepository {
	async listActiveForUser(userId: string, context?: TransactionContext): Promise<AdminUserRoleAssignment[]> {
		const docs = await AdminUserRoleAssignmentModel.find({ userId, revokedAt: null })
			.sort({ assignedAt: 1 })
			.session(within(context) ?? null)
			.lean<AdminUserRoleAssignmentDoc[]>()
			.exec();
		return docs.map(toAssignment);
	}

	async listAllForUser(userId: string, context?: TransactionContext): Promise<AdminUserRoleAssignment[]> {
		const docs = await AdminUserRoleAssignmentModel.find({ userId })
			.sort({ assignedAt: 1 })
			.session(within(context) ?? null)
			.lean<AdminUserRoleAssignmentDoc[]>()
			.exec();
		return docs.map(toAssignment);
	}

	async listActiveForRole(roleId: string, context?: TransactionContext): Promise<AdminUserRoleAssignment[]> {
		const docs = await AdminUserRoleAssignmentModel.find({ roleId, revokedAt: null })
			.sort({ assignedAt: 1 })
			.session(within(context) ?? null)
			.lean<AdminUserRoleAssignmentDoc[]>()
			.exec();
		return docs.map(toAssignment);
	}

	async pageActiveForRole(
		roleId: string,
		page: { afterId: string | null; limit: number },
		context?: TransactionContext,
	): Promise<AdminUserRoleAssignment[]> {
		const docs = await AdminUserRoleAssignmentModel.find({
			roleId,
			revokedAt: null,
			...(page.afterId === null ? {} : { _id: { $gt: page.afterId } }),
		})
			.sort({ _id: 1 })
			.limit(page.limit)
			.session(within(context) ?? null)
			.lean<AdminUserRoleAssignmentDoc[]>()
			.exec();
		return docs.map(toAssignment);
	}

	async findActive(
		userId: string,
		roleId: string,
		context?: TransactionContext,
	): Promise<AdminUserRoleAssignment | null> {
		const doc = await AdminUserRoleAssignmentModel.findOne({ userId, roleId, revokedAt: null })
			.session(within(context) ?? null)
			.lean<AdminUserRoleAssignmentDoc>()
			.exec();
		return doc ? toAssignment(doc) : null;
	}

	/**
	 * The duplicate is caught from the INDEX, not from a preceding read.
	 *
	 * Two concurrent grants would both observe "no active assignment" and both insert; only
	 * the unique partial index can arbitrate that, and it does so by failing the second write.
	 * The driver's code 11000 is translated into a named domain error here so no layer above
	 * the adapter has to know what a MongoDB error code is.
	 */
	async assign(assignment: AdminUserRoleAssignment, context?: TransactionContext): Promise<AdminUserRoleAssignment> {
		const { id, assignedAt, revokedAt, ...rest } = assignment;
		try {
			await AdminUserRoleAssignmentModel.create(
				[
					{
						_id: id,
						...rest,
						assignedAt: new Date(assignedAt),
						revokedAt: revokedAt ? new Date(revokedAt) : null,
					},
				],
				{ session: within(context) },
			);
			return assignment;
		} catch (error) {
			if (isDuplicateKey(error)) throw new AssignmentAlreadyActiveError(assignment.userId, assignment.roleId);
			throw error;
		}
	}

	/**
	 * Revocation is a state change on the LIVE row, never a delete: the record is what makes
	 * "who held this authority, and when" answerable afterwards. `revokedAt: null` in the
	 * filter also makes the operation idempotent — revoking twice returns null the second
	 * time rather than rewriting the revocation timestamp and losing when it truly happened.
	 */
	async revoke(
		input: {
			userId: string;
			roleId: string;
			revokedByUserId: string | null;
			reason: string | null;
			revokedAt: string;
		},
		context?: TransactionContext,
	): Promise<AdminUserRoleAssignment | null> {
		const doc = await AdminUserRoleAssignmentModel.findOneAndUpdate(
			{ userId: input.userId, roleId: input.roleId, revokedAt: null },
			{
				$set: {
					revokedAt: new Date(input.revokedAt),
					revokedByUserId: input.revokedByUserId,
					revokeReason: input.reason,
				},
			},
			{ new: true, session: within(context) },
		)
			.lean<AdminUserRoleAssignmentDoc>()
			.exec();
		return doc ? toAssignment(doc) : null;
	}

	/** Read, then ended by id while still live, in the caller's transaction when it hands one over: the rows returned are the ones ended. */
	async revokeAllForUser(
		input: { userId: string; revokedByUserId: string | null; reason: string | null; revokedAt: string },
		context?: TransactionContext,
	): Promise<AdminUserRoleAssignment[]> {
		const live = await this.listActiveForUser(input.userId, context);
		if (!live.length) return [];
		await AdminUserRoleAssignmentModel.updateMany(
			{ _id: { $in: live.map((row) => row.id) }, revokedAt: null },
			{
				$set: {
					revokedAt: new Date(input.revokedAt),
					revokedByUserId: input.revokedByUserId,
					revokeReason: input.reason,
				},
			},
			{ session: within(context) },
		).exec();
		return live;
	}

	async listActiveForUsers(
		userIds: readonly string[],
		context?: TransactionContext,
	): Promise<AdminUserRoleAssignment[]> {
		if (!userIds.length) return [];
		const docs = await AdminUserRoleAssignmentModel.find({ userId: { $in: [...userIds] }, revokedAt: null })
			.sort({ assignedAt: 1 })
			.session(within(context) ?? null)
			.lean<AdminUserRoleAssignmentDoc[]>()
			.exec();
		return docs.map(toAssignment);
	}
}

const toExtra = (doc: AdminUserExtraPermissionDoc): AdminUserExtraPermission => ({
	id: doc._id,
	userId: doc.userId,
	code: doc.code as PermissionCode,
	givenByUserId: doc.givenByUserId ?? null,
	givenAt: new Date(doc.givenAt).toISOString(),
	takenAwayAt: doc.takenAwayAt ? new Date(doc.takenAwayAt).toISOString() : null,
	takenAwayByUserId: doc.takenAwayByUserId ?? null,
});

/** A code retired from the registry is dropped on read, as a role's is: it can match nothing. */
const known = (docs: AdminUserExtraPermissionDoc[]): AdminUserExtraPermission[] =>
	docs.filter((doc) => PermissionCode.safeParse(doc.code).success).map(toExtra);

export class MongoAdminUserExtraPermissionRepository implements AdminUserExtraPermissionRepository {
	async listLiveForUser(userId: string, context?: TransactionContext): Promise<AdminUserExtraPermission[]> {
		const docs = await AdminUserExtraPermissionModel.find({ userId, takenAwayAt: null })
			.sort({ code: 1 })
			.session(within(context) ?? null)
			.lean<AdminUserExtraPermissionDoc[]>()
			.exec();
		return known(docs);
	}

	async listLiveForUsers(
		userIds: readonly string[],
		context?: TransactionContext,
	): Promise<AdminUserExtraPermission[]> {
		if (!userIds.length) return [];
		const docs = await AdminUserExtraPermissionModel.find({ userId: { $in: [...userIds] }, takenAwayAt: null })
			.sort({ code: 1 })
			.session(within(context) ?? null)
			.lean<AdminUserExtraPermissionDoc[]>()
			.exec();
		return known(docs);
	}

	async listLiveForCode(code: string, context?: TransactionContext): Promise<AdminUserExtraPermission[]> {
		const docs = await AdminUserExtraPermissionModel.find({ code, takenAwayAt: null })
			.session(within(context) ?? null)
			.lean<AdminUserExtraPermissionDoc[]>()
			.exec();
		return known(docs);
	}

	async listAllForUser(userId: string, context?: TransactionContext): Promise<AdminUserExtraPermission[]> {
		const docs = await AdminUserExtraPermissionModel.find({ userId })
			.sort({ givenAt: 1 })
			.session(within(context) ?? null)
			.lean<AdminUserExtraPermissionDoc[]>()
			.exec();
		return docs.map(toExtra);
	}

	/** The duplicate is caught from the unique index on live rows, never from a read before the insert. */
	async give(extra: AdminUserExtraPermission, context?: TransactionContext): Promise<AdminUserExtraPermission> {
		const { id, givenAt, takenAwayAt, ...rest } = extra;
		try {
			await AdminUserExtraPermissionModel.create(
				[
					{
						_id: id,
						...rest,
						givenAt: new Date(givenAt),
						takenAwayAt: takenAwayAt ? new Date(takenAwayAt) : null,
					},
				],
				{ session: within(context) },
			);
			return extra;
		} catch (error) {
			if (isDuplicateKey(error)) throw new ExtraAlreadyGivenError(extra.userId, extra.code);
			throw error;
		}
	}

	/** A state change on the live row, never a delete; `takenAwayAt: null` in the filter makes a second call find nothing. */
	async takeAway(
		input: { userId: string; code: string; takenAwayByUserId: string | null; takenAwayAt: string },
		context?: TransactionContext,
	): Promise<AdminUserExtraPermission | null> {
		const doc = await AdminUserExtraPermissionModel.findOneAndUpdate(
			{ userId: input.userId, code: input.code, takenAwayAt: null },
			{ $set: { takenAwayAt: new Date(input.takenAwayAt), takenAwayByUserId: input.takenAwayByUserId } },
			{ new: true, session: within(context) },
		)
			.lean<AdminUserExtraPermissionDoc>()
			.exec();
		return doc ? toExtra(doc) : null;
	}
}
