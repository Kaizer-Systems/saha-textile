import { randomUUID } from 'node:crypto';

import { ConflictException, ForbiddenException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import {
	type AuditLog,
	PERMISSIONS_NOT_IN_USE,
	type Role,
	type RoleCreateRequest,
	type RoleUpdateRequest,
} from '@saha-textile/contracts';
import {
	type AdminUserAuthRepository,
	type AdminUserRoleAssignmentRepository,
	type AuditLogRepository,
	mayWriteRole,
	type RoleRepository,
	type TransactionContext,
	type TransactionManagerPort,
} from '@saha-textile/core-domain';

import { codedRefusal } from '../common/coded-refusal';
import { AccessService, refuseGrant } from '../access/access.service';
import { domainRefusal } from '../auth/domain-refusal';
import {
	ADMIN_USER_AUTH_REPOSITORY,
	ADMIN_USER_ROLE_ASSIGNMENT_REPOSITORY,
	AUDIT_LOG_REPOSITORY,
	ROLE_REPOSITORY,
	TRANSACTION_MANAGER,
} from '../infra/tokens';

/** What a mutation reports back, so the controller need not re-read to describe what happened. */
export interface RoleMutationResult {
	role: Role;
	/** How many live holders had their permission version bumped. */
	invalidatedSessions: number;
}

/**
 * Role definitions (Users and Roles, approved 22 Dec 2026, built to the review of 23 Dec).
 *
 * Making or changing a role is a grant like any other: whoever may change roles could otherwise add any permission
 * to the role they hold themselves. So the permissions ADDED must be ones the actor holds and that are in use, and
 * the role's level within the actor's own (core's `mayWriteRole`); taking permissions off is not held back, and an
 * Administrator may write anything. Each change reads the actor and the role inside one transaction and writes the
 * role, its holders' permission versions and the audit row in it.
 */
@Injectable()
export class RolesService {
	constructor(
		@Inject(ROLE_REPOSITORY) private readonly roles: RoleRepository,
		@Inject(ADMIN_USER_ROLE_ASSIGNMENT_REPOSITORY) private readonly assignments: AdminUserRoleAssignmentRepository,
		@Inject(ADMIN_USER_AUTH_REPOSITORY) private readonly users: AdminUserAuthRepository,
		@Inject(AUDIT_LOG_REPOSITORY) private readonly audit: AuditLogRepository,
		@Inject(TRANSACTION_MANAGER) private readonly transactions: TransactionManagerPort,
		private readonly access: AccessService,
	) {}

	list(): Promise<Role[]> {
		return this.roles.listAll();
	}

	async get(roleId: string): Promise<Role> {
		const role = await this.roles.findById(roleId);
		if (!role) throw new NotFoundException('Role not found');
		return role;
	}

	async create(actorUserId: string, request: RoleCreateRequest, requestId: string | null): Promise<Role> {
		const now = new Date().toISOString();
		const role: Role = {
			id: `role_${randomUUID()}`,
			key: request.key,
			label: request.label,
			description: request.description ?? null,
			baseRole: request.baseRole,
			permissions: request.permissions,
			// Never from the request: a caller must not be able to mint a role the
			// administration surface then refuses to delete.
			isSystem: false,
			createdAt: now,
			updatedAt: now,
		};
		return this.transactions.withTransaction(async (context) => {
			const giver = await this.giver(actorUserId, context);
			const refusal = mayWriteRole(giver, null, role, PERMISSIONS_NOT_IN_USE);
			if (refusal) refuseGrant(refusal);
			// Read inside the transaction so the caller gets `409 conflict` in words. The unique index on the key is still
			// what decides when two requests make the same key together: the second one's insert is refused.
			if (await this.roles.findByKey(request.key, context)) {
				throw new ConflictException(
					codedRefusal('role_key_taken', 'A role with that key already exists', 'key'),
				);
			}
			const created = await this.roles.create(role, context);
			await this.audit.append(
				this.entry(actorUserId, 'admin.role.create', created, requestId, [
					{ field: 'key', after: created.key },
					{ field: 'baseRole', after: created.baseRole },
					{ field: 'permissions', after: created.permissions },
				]),
				context,
			);
			return created;
		});
	}

	/**
	 * Edits the mutable half of a role.
	 *
	 * The permission version of every LIVE holder is bumped, in the same transaction, but only when the permission
	 * set actually changed. A rename must not force everyone holding the role through a token rotation for a
	 * cosmetic edit — and conversely, a permission change that did NOT invalidate would leave the admin screens of
	 * its holders showing what they could do a moment ago.
	 */
	async update(
		actorUserId: string,
		roleId: string,
		request: RoleUpdateRequest,
		requestId: string | null,
	): Promise<RoleMutationResult> {
		return this.transactions.withTransaction(async (context) => {
			const giver = await this.giver(actorUserId, context);
			const before = await this.roles.findById(roleId, context);
			if (!before) throw new NotFoundException('Role not found');
			const refusal = mayWriteRole(
				giver,
				before,
				{ baseRole: before.baseRole, permissions: request.permissions ?? before.permissions },
				PERMISSIONS_NOT_IN_USE,
			);
			if (refusal) refuseGrant(refusal);

			const updated = await this.roles.update(
				roleId,
				{
					...(request.label === undefined ? {} : { label: request.label }),
					...(request.description === undefined ? {} : { description: request.description }),
					...(request.permissions === undefined ? {} : { permissions: request.permissions }),
				},
				context,
			);
			if (!updated) throw new NotFoundException('Role not found');

			const permissionsChanged =
				request.permissions !== undefined && !sameCodes(before.permissions, updated.permissions);
			const invalidated = permissionsChanged ? await this.invalidateHolders(roleId, context) : 0;

			await this.audit.append(
				this.entry(actorUserId, 'admin.role.update', updated, requestId, [
					{ field: 'label', before: before.label, after: updated.label },
					{ field: 'permissions', before: before.permissions, after: updated.permissions },
				]),
				context,
			);
			return { role: updated, invalidatedSessions: invalidated };
		});
	}

	/**
	 * Deletes a role nobody holds (Users and Roles: "Delete roles: only a role nobody holds"). With one role per
	 * person, deleting a role in use would leave its holders with none. The holders are counted inside the
	 * transaction, after a write to the role's own record: giving the role writes that record too, so a role cannot
	 * be given to someone and deleted in the same moment.
	 */
	async remove(
		actorUserId: string,
		roleId: string,
		requestId: string | null,
	): Promise<{ invalidatedSessions: number }> {
		return this.transactions.withTransaction(async (context) => {
			const giver = await this.giver(actorUserId, context);
			const role = await this.roles.findById(roleId, context);
			if (!role) throw new NotFoundException('Role not found');
			// The same rule as an edit that adds nothing: system roles are closed, and a role above the actor's own level is
			// not theirs to remove.
			const refusal = mayWriteRole(
				giver,
				role,
				{ baseRole: role.baseRole, permissions: [] },
				PERMISSIONS_NOT_IN_USE,
			);
			if (refusal) refuseGrant(refusal);

			await this.roles.markHoldersChanging(roleId, context);
			const holders = await this.assignments.listActiveForRole(roleId, context);
			if (holders.length > 0) {
				throw domainRefusal(
					'role_in_use',
					'People still hold this role. Give each of them another role first, then delete it.',
				);
			}
			const deleted = await this.roles.deleteById(roleId, context);
			if (!deleted) throw new NotFoundException('Role not found');

			await this.audit.append(
				this.entry(actorUserId, 'admin.role.delete', role, requestId, [
					{ field: 'key', before: role.key },
					{ field: 'permissions', before: role.permissions },
				]),
				context,
			);
			return { invalidatedSessions: 0 };
		});
	}

	/** The actor as the grant rules see them, read inside the transaction. */
	private async giver(actorUserId: string, context: TransactionContext) {
		const actor = await this.access.of(actorUserId, context);
		if (!actor || actor.status !== 'active') throw new ForbiddenException('Your account is not active');
		return this.access.giver(actor);
	}

	/** Every live holder re-reads what they hold on their next request: one write, in the role's transaction. */
	private async invalidateHolders(roleId: string, context: TransactionContext): Promise<number> {
		const holders = await this.assignments.listActiveForRole(roleId, context);
		return this.users.bumpPermissionsVersions(
			holders.map((holder) => holder.userId),
			context,
		);
	}

	private entry(
		actorUserId: string,
		action: string,
		role: Role,
		requestId: string | null,
		diffs: AuditLog['diffs'],
	): AuditLog {
		return {
			id: `audit_${randomUUID()}`,
			actorUserId,
			targetUserId: null,
			audience: 'admin',
			action,
			entityType: 'role',
			entityId: role.id,
			// Authority changes are security events, not catalogue edits.
			severity: 'warn',
			retentionTier: 'financial_security',
			diffs,
			metadata: {},
			requestId,
			ipHash: null,
			userAgentHash: null,
			createdAt: new Date().toISOString(),
		};
	}
}

/** Order-insensitive comparison. Grants are normalized, but a caller may still resend one. */
function sameCodes(a: readonly string[], b: readonly string[]): boolean {
	if (a.length !== b.length) return false;
	const left = [...a].sort();
	const right = [...b].sort();
	return left.every((code, index) => code === right[index]);
}
