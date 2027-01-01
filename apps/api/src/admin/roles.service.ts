import { randomUUID } from 'node:crypto';

import { ConflictException, ForbiddenException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import {
	type AccessChangeReason,
	type AuditLog,
	PERMISSION_CODES,
	type PermissionCode,
	PERMISSIONS_NOT_IN_USE,
	type Role,
	type RoleCreateRequest,
	type RoleSeeKeptResponse,
	type RoleUpdateRequest,
} from '@saha-textile/contracts';
import {
	type AdminUserAuthRepository,
	type AdminUserRoleAssignmentRepository,
	type AuditLogRepository,
	mayWriteRole,
	type RoleRepository,
	seesToKeep,
	type TransactionContext,
	type TransactionManagerPort,
} from '@saha-textile/core-domain';

import { codedRefusal, refuseOlderCopy } from '../common/coded-refusal';
import { AccessService, onceMoreIfGiven, refuseGrant } from '../access/access.service';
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

/** How many of a role's holders are read and written at a time, so a role held by many is never one long list. */
const HOLDERS_A_PAGE = 100;

/** One holder who keeps a See the edited role no longer gives. */
interface SeeKeeper {
	userId: string;
	extras: PermissionCode[];
	sees: PermissionCode[];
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
		if (!role) throw new NotFoundException(codedRefusal('role_not_found', 'Role not found', 'role'));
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
	 *
	 * A See taken out of the role stays with each holder whose extra permission needs it, as an extra of theirs
	 * (`reachHolders`), so an extra never opens a page whose own list the server refuses.
	 */
	async update(
		actorUserId: string,
		roleId: string,
		request: RoleUpdateRequest,
		requestId: string | null,
	): Promise<RoleMutationResult> {
		const change = () =>
			this.transactions.withTransaction(async (context) => {
				const giver = await this.giver(actorUserId, context);
				const before = await this.roles.findById(roleId, context);
				if (!before) throw new NotFoundException(codedRefusal('role_not_found', 'Role not found', 'role'));
				// Before what it may give: an older form still holds what was taken away, which nobody is adding.
				refuseOlderCopy(request.expectedUpdatedAt, before.updatedAt);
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
				if (!updated) throw new NotFoundException(codedRefusal('role_not_found', 'Role not found', 'role'));

				const permissionsChanged =
					request.permissions !== undefined && !sameCodes(before.permissions, updated.permissions);
				const reached = permissionsChanged
					? await this.reachHolders(actorUserId, before, updated.permissions, requestId, context)
					: { invalidated: 0, keptSee: 0 };

				await this.audit.append(
					{
						...this.entry(actorUserId, 'admin.role.update', updated, requestId, [
							{ field: 'label', before: before.label, after: updated.label },
							{ field: 'permissions', before: before.permissions, after: updated.permissions },
						]),
						metadata: reached.keptSee ? { peopleKeepingSee: reached.keptSee } : {},
					},
					context,
				);
				return { role: updated, invalidatedSessions: reached.invalidated };
			});
		return onceMoreIfGiven(change);
	}

	/**
	 * How many people would keep a See if the role were saved without these permissions: what the role page says before
	 * the save. A forecast only; the save works it out again inside its own transaction.
	 */
	async seeKept(roleId: string, without: readonly PermissionCode[]): Promise<RoleSeeKeptResponse> {
		const role = await this.get(roleId);
		const next = role.permissions.filter((code) => !without.includes(code));
		let people = 0;
		for await (const userIds of this.holdersByPage(roleId))
			people += (await this.seeKeepers(userIds, role, next)).length;
		return { people };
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
			if (!role) throw new NotFoundException(codedRefusal('role_not_found', 'Role not found', 'role'));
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
			if (!deleted) throw new NotFoundException(codedRefusal('role_not_found', 'Role not found', 'role'));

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

	/** The ids of a role's live holders, a page at a time. */
	private async *holdersByPage(roleId: string, context?: TransactionContext): AsyncGenerator<string[]> {
		let afterId: string | null = null;
		for (;;) {
			const page = await this.assignments.pageActiveForRole(roleId, { afterId, limit: HOLDERS_A_PAGE }, context);
			const last = page.at(-1);
			if (!last) return;
			yield page.map((row) => row.userId);
			afterId = last.id;
		}
	}

	/**
	 * Carries a role's new permissions to its live holders, in the role's own transaction, a page at a time.
	 *
	 * Each page's people re-read what they hold on their next request (their permission version moves). That write comes
	 * first, and giving, taking away or changing anything a person holds writes the same record, so such a change
	 * made at the same moment cannot cross this one: the database runs the later of the two again on what the first
	 * left. Then each person whose extra needs a See this edit takes out is given that See as an extra, with an audit
	 * row of their own that says why. Only what they held through this role is kept, so nobody gains anything.
	 */
	private async reachHolders(
		actorUserId: string,
		role: Role,
		next: readonly PermissionCode[],
		requestId: string | null,
		context: TransactionContext,
	): Promise<{ invalidated: number; keptSee: number }> {
		let invalidated = 0;
		let keptSee = 0;
		for await (const userIds of this.holdersByPage(role.id, context)) {
			invalidated += await this.users.bumpPermissionsVersions(userIds, context);
			for (const { userId, extras, sees } of await this.seeKeepers(userIds, role, next, context)) {
				await this.access.giveKeptSees({ userId, sees, actorUserId }, context);
				await this.audit.append(
					{
						...this.entry(actorUserId, 'admin.user.extra.give', role, requestId, [
							{ field: 'extras', before: [...extras].sort(), after: [...extras, ...sees].sort() },
						]),
						targetUserId: userId,
						entityType: 'adminUserRoleAssignment',
						metadata: {
							reason: 'see_kept_for_extras' satisfies AccessChangeReason,
							sees,
							roleKey: role.key,
						},
					},
					context,
				);
				keptSee += 1;
			}
		}
		return { invalidated, keptSee };
	}

	/**
	 * Which of these people keep a See when `role` gives `next` in place of what it gives now, and which Sees. What a
	 * person holds is read as every check reads it (`AccessService`), so a role above their level counts for nothing;
	 * only someone whose extras need a See this edit takes out is read in full.
	 */
	private async seeKeepers(
		userIds: readonly string[],
		role: Role,
		next: readonly PermissionCode[],
		context?: TransactionContext,
	): Promise<SeeKeeper[]> {
		const keepers: SeeKeeper[] = [];
		const kept = (extras: readonly PermissionCode[], before: readonly string[], after: readonly string[]) =>
			seesToKeep(extras, before, after, PERMISSION_CODES, PERMISSIONS_NOT_IN_USE);
		for (const [userId, extras] of await this.access.extrasOf(userIds, context)) {
			if (!kept(extras, role.permissions, next).length) continue;
			const roles = (await this.access.of(userId, context))?.roles ?? [];
			const sees = kept(
				extras,
				roles.flatMap((held) => (held.id === role.id ? role.permissions : held.permissions)),
				roles.flatMap((held) => (held.id === role.id ? next : held.permissions)),
			);
			if (sees.length) keepers.push({ userId, extras, sees });
		}
		return keepers;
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
