import { randomUUID } from 'node:crypto';

import { ForbiddenException, Inject, Injectable, NotFoundException, Optional } from '@nestjs/common';
import {
	type AccessChangeReason,
	type AdminGivableResponse,
	type AdminUser,
	type AdminUserAuthorityResponse,
	type AdminUserAuthState,
	type AdminUserListQuery,
	type AdminUserListResponse,
	type AdminUserLocations,
	type AdminUserPlacesSummary,
	type AdminUserRolesAboveTierResponse,
	type AdminUserName,
	type AdminUserStatus,
	type AdminUserUpdate,
	type AuditLog,
	type PermissionCode,
	PERMISSION_CODES,
	PERMISSIONS_NOT_IN_USE,
	type Role,
} from '@saha-textile/contracts';
import {
	type AdminInviteRepository,
	type AdminUserAuthRepository,
	type AdminUserExtraPermissionRepository,
	type AdminUserRepository,
	type AdminUserRoleAssignmentRepository,
	type AdminUserStanding,
	type AuditLogRepository,
	type AuthSessionRepository,
	everyPlaceOf,
	extrasNeedingSee,
	extrasWithSee,
	isAdministratorRole,
	isWithinTier,
	type LocationRepository,
	mayActOnPerson,
	mayGivePermissions,
	mayGiveRole,
	type RoleRepository,
	seesToKeep,
	type TransactionContext,
	type TransactionManagerPort,
} from '@saha-textile/core-domain';

import { codedRefusal, refuseOlderCopy } from '../common/coded-refusal';
import {
	AccessService,
	onceMoreIfGiven,
	type PersonAccess,
	type PersonPart,
	refuseGrant,
} from '../access/access.service';
import { EXTRA_PERMISSION_REPOSITORY } from '../access/access.tokens';
import { PeoplePlacesService } from '../access/people-places.service';
import { StaffIdService } from '../access/staff-id.service';
import { STAFF_NAMES_TOPIC } from '../common/change-topics';
import { ChangeSignals } from '../infra/cluster/change-signals';
import {
	ADMIN_INVITE_REPOSITORY,
	ADMIN_USER_AUTH_REPOSITORY,
	ADMIN_USER_REPOSITORY,
	ADMIN_USER_ROLE_ASSIGNMENT_REPOSITORY,
	AUDIT_LOG_REPOSITORY,
	AUTH_SESSION_REPOSITORY,
	LOCATION_REPOSITORY,
	ROLE_REPOSITORY,
	TRANSACTION_MANAGER,
} from '../infra/tokens';

const placesOf = (places: AdminUserLocations): AdminUserPlacesSummary => ({
	everyPlace: everyPlaceOf(places),
	worksAt: places.worksAt,
	looksAt: places.looksAt,
	homeLocationId: places.homeLocationId,
});

/** A change to one person as its step sees it. */
interface PersonStep {
	/** Who makes the change, with what they held when it was asked for. */
	actor: PersonAccess;
	/** The person as they are now: read again after a part of the step that changed what they hold. */
	target: PersonAccess;
	/** The person's account as the step found it. */
	standing: AdminUserStanding;
	/** The copy of the account the form was made from; absent when the request names none. */
	expectedUpdatedAt?: string | null;
	requestId: string | null;
	context: TransactionContext;
}

/**
 * People in the admin: who they are, what they hold, and every change to it (Users and Roles, approved 22 Dec 2026,
 * built to the review of 23 Dec).
 *
 * ## One transaction per change
 *
 * Every change here (a role, an extra, a status, a name) reads the actor and the person INSIDE its transaction,
 * decides by core's grant rules, writes, and writes its audit row, all in that one transaction. Nothing read before
 * the transaction is trusted inside it, and the audit row cannot be missing for a change that happened. A change
 * that is already in place (a double click, a retry, the same request reaching a second API copy) finds it so on
 * its read and writes nothing: one change, one audit row.
 *
 * Edit user's Save changes several things of one person, and is one transaction too (`save`): each part is held to its
 * own checks and writes its own audit row, and a refused one takes the others back with it.
 *
 * ## The grant rules
 *
 * You can give only what you hold; never a role above your own level; an Administrator can give anything; you cannot
 * change a person who holds more than you; the last active Administrator is never removed, demoted or switched off.
 * The rules are core's (`grant-rules.ts`); this service only gathers the facts they need.
 */
@Injectable()
export class AdminUsersService {
	constructor(
		@Inject(ROLE_REPOSITORY) private readonly roles: RoleRepository,
		@Inject(ADMIN_USER_ROLE_ASSIGNMENT_REPOSITORY) private readonly assignments: AdminUserRoleAssignmentRepository,
		@Inject(ADMIN_USER_AUTH_REPOSITORY) private readonly users: AdminUserAuthRepository,
		@Inject(ADMIN_USER_REPOSITORY) private readonly adminUsers: AdminUserRepository,
		@Inject(AUTH_SESSION_REPOSITORY) private readonly sessions: AuthSessionRepository,
		@Inject(AUDIT_LOG_REPOSITORY) private readonly audit: AuditLogRepository,
		@Inject(EXTRA_PERMISSION_REPOSITORY) private readonly extras: AdminUserExtraPermissionRepository,
		@Inject(ADMIN_INVITE_REPOSITORY) private readonly invites: AdminInviteRepository,
		@Inject(LOCATION_REPOSITORY) private readonly locations: LocationRepository,
		@Inject(TRANSACTION_MANAGER) private readonly transactions: TransactionManagerPort,
		private readonly access: AccessService,
		private readonly staffIds: StaffIdService,
		private readonly places: PeoplePlacesService,
		// Every API copy drops the staff names it keeps when one person's name changes.
		@Optional() @Inject(ChangeSignals) private readonly signals: ChangeSignals | null = null,
	) {}

	/**
	 * The Users list: the sanitized account with its role, how many extras, and its places. The role box and the
	 * location box are turned into the people they name first, so the page and its count are of the filtered list.
	 */
	async list(query: AdminUserListQuery): Promise<AdminUserListResponse> {
		const everyonesPlaces = await this.locations.allAdminUserLocations();
		let ids: Set<string> | null = null;
		const narrow = (next: string[]) => {
			ids = ids ? new Set(next.filter((id) => (ids as Set<string>).has(id))) : new Set(next);
		};
		if (query.roleId) narrow((await this.assignments.listActiveForRole(query.roleId)).map((row) => row.userId));
		if (query.locationId) {
			const at = query.locationId;
			narrow(
				everyonesPlaces
					.filter((p) => everyPlaceOf(p) !== 'none' || p.worksAt.includes(at) || p.looksAt.includes(at))
					.map((p) => p.userId),
			);
		}
		const page = await this.adminUsers.list({
			page: query.page,
			pageSize: query.pageSize,
			...(query.search ? { search: query.search } : {}),
			...(query.status ? { status: query.status } : {}),
			...(ids ? { ids: [...(ids as Set<string>)] } : {}),
		});
		const shown = page.items.map((user) => user.id);
		const held = await this.assignments.listActiveForUsers(shown);
		const roles = new Map((held.length ? await this.roles.listAll() : []).map((role) => [role.id, role]));
		const extras = await this.extras.listLiveForUsers(shown);
		const places = new Map(everyonesPlaces.map((p) => [p.userId, placesOf(p)]));
		return {
			...page,
			items: page.items.map((user) => ({
				...user,
				roles: held
					.filter((row) => row.userId === user.id)
					.flatMap((row) => {
						const role = roles.get(row.roleId);
						return role
							? [{ roleId: role.id, key: role.key, label: role.label, baseRole: role.baseRole }]
							: [];
					}),
				extras: extras.filter((extra) => extra.userId === user.id).length,
				places: places.get(user.id) ?? null,
			})),
		};
	}

	/**
	 * What the signed-in person may give: the roles and the extra permissions that pass the same core grant rules the
	 * server applies when one is given (`mayGiveRole`, `mayGivePermissions`). For the role list of Add user and Edit
	 * user and the Extra permissions pop-up, so giving roles does not need the right to see the Roles pages.
	 */
	async givable(actorUserId: string): Promise<AdminGivableResponse> {
		const actor = await this.access.of(actorUserId);
		if (!actor || actor.status !== 'active') return { roles: [], extras: [], administrator: false };
		const giver = this.access.giver(actor);
		const roles = (await this.roles.listAll()).filter((role) => mayGiveRole(giver, role) === null);
		const extras = PERMISSION_CODES.filter(
			(code) => mayGivePermissions(giver, [code], PERMISSIONS_NOT_IN_USE) === null,
		);
		return { roles, extras, administrator: actor.administrator };
	}

	/** Accounts still waiting for a first name and surname, so for their staff ID (Users and Roles R3). */
	withoutStaffId(): Promise<AdminUser[]> {
		return this.adminUsers.listWithoutStaffId();
	}

	/**
	 * Audit F-02 (option a): every live role held above its holder's own level, given before such a grant was refused.
	 * Such a role grants nothing (`resolveEffectivePermissions` drops it), so the list is for settling them on Edit
	 * user, where giving a role writes the level with it. Read-only.
	 */
	async rolesAboveTier(): Promise<AdminUserRolesAboveTierResponse> {
		const holders = new Map<string, AdminUserAuthState | null>();
		const items: AdminUserRolesAboveTierResponse['items'] = [];
		for (const role of await this.roles.listAll()) {
			for (const assignment of await this.assignments.listActiveForRole(role.id)) {
				if (!holders.has(assignment.userId))
					holders.set(assignment.userId, await this.users.findAuthStateById(assignment.userId));
				const user = holders.get(assignment.userId);
				if (!user || isWithinTier(role.baseRole, user.role)) continue;
				items.push({
					roleId: role.id,
					key: role.key,
					label: role.label,
					baseRole: role.baseRole,
					assignedAt: assignment.assignedAt,
					assignedByUserId: assignment.assignedByUserId,
					userId: user.id,
					email: user.email,
					userRole: user.role,
					userStatus: user.status,
				});
			}
		}
		return { items };
	}

	/**
	 * A person's role, extras, places and the RESOLVED permission set, so a screen never re-derives the rules: it is
	 * the same answer the session guard enforces for that person.
	 */
	async authority(userId: string): Promise<AdminUserAuthorityResponse> {
		// Read before everything else the answer holds: a change made meanwhile makes the copy an older one, never a newer.
		const standing = await this.users.findStanding(userId);
		const user = standing ? await this.adminUsers.findById(userId) : null;
		if (!standing || !user) throw new NotFoundException(codedRefusal('user_not_found', 'User not found', 'user'));
		const access = await this.access.resolve(standing);
		const places = await this.locations.adminUserLocations(userId);
		const byId = new Map(access.roles.map((role) => [role.id, role]));
		const givers = await this.adminUsers.namesOf(
			access.extras.flatMap((extra) => (extra.givenByUserId ? [extra.givenByUserId] : [])),
		);
		return {
			userId,
			role: access.level,
			status: access.status,
			roles: access.assignments.flatMap((assignment) => {
				const role = byId.get(assignment.roleId);
				return role
					? [
							{
								roleId: role.id,
								key: role.key,
								label: role.label,
								baseRole: role.baseRole,
								assignedAt: assignment.assignedAt,
								assignedByUserId: assignment.assignedByUserId,
							},
						]
					: [];
			}),
			effectivePermissions: access.permissions as PermissionCode[],
			staffId: user.staffId ?? null,
			firstName: user.firstName ?? null,
			surname: user.surname ?? null,
			displayName: user.displayName ?? null,
			email: user.email,
			administrator: access.administrator,
			extras: access.extras.map((extra) => ({
				code: extra.code,
				givenAt: extra.givenAt,
				givenByUserId: extra.givenByUserId,
				givenByName: extra.givenByUserId ? (givers.get(extra.givenByUserId) ?? null) : null,
			})),
			places: places && { ...placesOf(places), updatedAt: places.updatedAt },
			updatedAt: standing.updatedAt,
		};
	}

	/**
	 * Edit user's Save: what was changed of the names, the role, the locations and on or off, in one step. Each part is
	 * held to the checks it has by itself, in this order, and writes its own row in the audit trail. One that is refused
	 * says at which part (`issues[].path`), and nothing of the others is saved.
	 *
	 * What the actor holds is read once, and judges every part: somebody who changes their own role and their own
	 * locations in one press is not held to the new role half-way. A form made from an older copy of the account is
	 * refused, but only when it would change something: the same press twice is one change and no refusal.
	 */
	async save(
		actorUserId: string,
		targetUserId: string,
		change: AdminUserUpdate,
		requestId: string | null,
	): Promise<AdminUserAuthorityResponse> {
		const { name, roleId, places, status } = change;
		if (status) this.notYourself(actorUserId, targetUserId, status);
		const staffId = name ? await this.idForNames(actorUserId, targetUserId, name) : null;
		const saveAll = () =>
			this.transactions.withTransaction(async (context) => {
				const step: PersonStep = {
					...(await this.parties(actorUserId, targetUserId, context)),
					expectedUpdatedAt: change.expectedUpdatedAt,
					requestId,
					context,
				};
				if (name || status) this.needs(step.actor, 'admin_user.update');
				if (roleId) this.needs(step.actor, 'admin_user_role.assign');
				if (places) this.needs(step.actor, 'location.edit');

				if (name) await this.rename(step, name, staffId);
				if (roleId) {
					await this.giveRole(step, roleId);
					step.target = (await this.parties(actorUserId, targetUserId, context)).target;
				}
				if (places) {
					this.allow(mayActOnPerson(this.access.giver(step.actor), this.held(step.target)), 'places');
					await this.places.saveWith(step.actor, targetUserId, places, requestId, context);
				}
				if (status) await this.switchAccount(step, status, null);
			});
		await onceMoreIfGiven(saveAll);
		if (name) await this.signals?.bump(STAFF_NAMES_TOPIC);
		return this.authority(targetUserId);
	}

	/**
	 * Gives a person their role (Users and Roles Q1, Q4): one role per person, and the level comes from the role.
	 *
	 * One indivisible step: every role the person held ends, this one starts, the account's level becomes the role's
	 * (with the permission version, so their next request re-reads what they hold), and the audit row is written,
	 * together or not at all. A crash can no longer leave a person with no role, or a grant with no audit row.
	 *
	 * The role must be one the actor may give (within their level, nothing they do not hold; the Administrator role
	 * only by an Administrator), the person one they may change, and an Administrator is never the last one demoted.
	 */
	async setRole(
		actorUserId: string,
		targetUserId: string,
		roleId: string,
		requestId: string | null,
	): Promise<AdminUserAuthorityResponse> {
		await onceMoreIfGiven(() =>
			this.transactions.withTransaction(async (context) =>
				this.giveRole(
					{ ...(await this.parties(actorUserId, targetUserId, context)), requestId, context },
					roleId,
				),
			),
		);
		return this.authority(targetUserId);
	}

	/** The role as a part of its step: by itself (`setRole`), or with the rest of Edit user's Save. */
	private async giveRole(step: PersonStep, roleId: string): Promise<void> {
		const { actor, target, requestId, context } = step;
		const role = await this.roles.findById(roleId, context);
		if (!role) throw new NotFoundException(codedRefusal('role_not_found', 'Role not found', 'role'));
		this.allow(mayActOnPerson(this.access.giver(actor), this.held(target)), 'role');
		this.allow(mayGiveRole(this.access.giver(actor), role), 'role');

		const alreadyTheirs =
			target.assignments.length === 1 &&
			target.assignments[0]?.roleId === role.id &&
			target.level === role.baseRole;
		if (alreadyTheirs) return;
		this.sameCopy(step);

		// The role's own record is written first: giving a role and deleting it, or two changes of who holds the
		// Administrator role, can then never both commit on what each read.
		if (!(await this.roles.markHoldersChanging(role.id, context)))
			throw new NotFoundException(codedRefusal('role_not_found', 'Role not found', 'role'));
		if (target.roles.some(isAdministratorRole) && !isAdministratorRole(role))
			await this.access.assertAdministratorRemains(target.userId, context, 'role');

		const at = new Date().toISOString();
		const ended = await this.assignments.revokeAllForUser(
			{ userId: target.userId, revokedByUserId: actor.userId, reason: 'role_changed', revokedAt: at },
			context,
		);
		await this.assignments.assign(
			{
				id: `ura_${randomUUID()}`,
				userId: target.userId,
				roleId: role.id,
				assignedByUserId: actor.userId,
				assignedAt: at,
				revokedAt: null,
				revokedByUserId: null,
				revokeReason: null,
			},
			context,
		);
		await this.users.setLevel(target.userId, role.baseRole, context);
		const before = this.roleKeys(
			target.roles,
			ended.map((row) => row.roleId),
		);
		await this.audit.append(
			this.entry(actor.userId, target.userId, 'admin.user.role.assign', role.id, requestId, [
				{ field: 'roleKey', before: before.length ? before.join(', ') : null, after: role.key },
				{ field: 'baseRole', before: target.level, after: role.baseRole },
			]),
			context,
		);
		// The new role may not give a See the old one gave: each extra keeps its module's See.
		await this.keepSee(actor.userId, target, role.permissions, requestId, context);
	}

	/**
	 * Takes a role away, leaving the person with none (their extras stay). Their level is left as it is: it follows a
	 * role when one is given.
	 */
	async revokeRole(
		actorUserId: string,
		targetUserId: string,
		roleId: string,
		requestId: string | null,
	): Promise<AdminUserAuthorityResponse> {
		const change = () =>
			this.transactions.withTransaction(async (context) => {
				const { actor, target } = await this.parties(actorUserId, targetUserId, context);
				const role = await this.roles.findById(roleId, context);
				if (!role) throw new NotFoundException(codedRefusal('role_not_found', 'Role not found', 'role'));
				this.allow(mayActOnPerson(this.access.giver(actor), this.held(target)));

				await this.roles.markHoldersChanging(role.id, context);
				if (isAdministratorRole(role) && target.roles.some(isAdministratorRole))
					await this.access.assertAdministratorRemains(targetUserId, context);

				const revoked = await this.assignments.revoke(
					{
						userId: targetUserId,
						roleId,
						revokedByUserId: actorUserId,
						reason: 'admin_revoked',
						revokedAt: new Date().toISOString(),
					},
					context,
				);
				if (!revoked)
					throw new NotFoundException(
						codedRefusal('role_not_held', 'That role is not assigned to this user', 'role'),
					);
				await this.users.bumpPermissionsVersion(targetUserId, context);
				await this.audit.append(
					this.entry(actorUserId, targetUserId, 'admin.user.role.revoke', roleId, requestId, [
						{ field: 'roleKey', before: role.key },
					]),
					context,
				);
				// What the role gave goes with it: each extra keeps its module's See.
				const left = target.roles.filter((held) => held.id !== roleId).flatMap((held) => held.permissions);
				await this.keepSee(actorUserId, target, left, requestId, context);
			});
		await onceMoreIfGiven(change);
		return this.authority(targetUserId);
	}

	/**
	 * Gives extra permissions (Users and Roles Q1, Q2: extras only add). Each code must be one the actor holds and in
	 * use. A code the person already holds as an extra is left alone, so sending the same request twice gives it once
	 * and writes one audit row: one live row per person and permission is the database's own rule.
	 */
	async giveExtras(
		actorUserId: string,
		targetUserId: string,
		codes: readonly PermissionCode[],
		requestId: string | null,
	): Promise<AdminUserAuthorityResponse> {
		const give = () =>
			this.transactions.withTransaction(async (context) => {
				const { actor, target } = await this.parties(actorUserId, targetUserId, context);
				// An extra comes with its module's See: each See the person does not hold yet is given with it, and
				// is checked against the giver like any other code.
				const asked = extrasWithSee(codes, target.permissions, PERMISSION_CODES, PERMISSIONS_NOT_IN_USE);
				this.allow(mayGivePermissions(this.access.giver(actor), asked, PERMISSIONS_NOT_IN_USE));
				const has = new Set<string>(target.extras.map((extra) => extra.code));
				const added = asked.filter((code) => !has.has(code));
				if (!added.length) return;
				const cameAlong = added.filter((code) => !codes.includes(code));
				const at = new Date().toISOString();
				for (const code of added) {
					await this.extras.give(
						{
							id: `xp_${randomUUID()}`,
							userId: targetUserId,
							code,
							givenByUserId: actorUserId,
							givenAt: at,
							takenAwayAt: null,
							takenAwayByUserId: null,
						},
						context,
					);
				}
				await this.users.bumpPermissionsVersion(targetUserId, context);
				const entry = this.entry(actorUserId, targetUserId, 'admin.user.extra.give', null, requestId, [
					{ field: 'extras', before: [...has].sort(), after: [...has, ...added].sort() },
				]);
				// The row says which codes were not asked for but came with an extra, as its module's See.
				await this.audit.append(
					cameAlong.length
						? {
								...entry,
								metadata: {
									reason: 'see_comes_with_an_extra' satisfies AccessChangeReason,
									sees: cameAlong,
								},
							}
						: entry,
					context,
				);
			});
		await onceMoreIfGiven(give);
		return this.authority(targetUserId);
	}

	/** Takes one extra away. The row is kept, marked with who took it and when. */
	async takeExtraAway(
		actorUserId: string,
		targetUserId: string,
		code: string,
		requestId: string | null,
	): Promise<AdminUserAuthorityResponse> {
		await this.transactions.withTransaction(async (context) => {
			const { actor, target } = await this.parties(actorUserId, targetUserId, context);
			this.allow(mayActOnPerson(this.access.giver(actor), this.held(target)));
			// A See stays while another extra of its module needs it (unless the person's role gives it anyway).
			const needing = extrasNeedingSee(
				code,
				target.extras.map((extra) => extra.code),
				target.roles.flatMap((role) => role.permissions),
				PERMISSION_CODES,
				PERMISSIONS_NOT_IN_USE,
			);
			if (needing.length) this.allow('see_needed_by_extra');
			const taken = await this.extras.takeAway(
				{ userId: targetUserId, code, takenAwayByUserId: actorUserId, takenAwayAt: new Date().toISOString() },
				context,
			);
			if (!taken)
				throw new NotFoundException(
					codedRefusal(
						'extra_permission_not_held',
						'This person does not hold that extra permission',
						'permission',
					),
				);
			await this.users.bumpPermissionsVersion(targetUserId, context);
			const before = target.extras.map((extra) => extra.code).sort();
			await this.audit.append(
				this.entry(actorUserId, targetUserId, 'admin.user.extra.take_away', null, requestId, [
					{ field: 'extras', before, after: before.filter((held) => held !== code) },
				]),
				context,
			);
		});
		return this.authority(targetUserId);
	}

	/**
	 * Changes an account's lifecycle status — the offboarding path.
	 *
	 * Switching a person off also withdraws the invitations they sent that still wait (an invitation is that
	 * person's grant, and is checked against them again when it is accepted), bumps their token version, and ends
	 * every session outright in the same transaction, so none of them is there when the account is switched on again.
	 */
	async setStatus(
		actorUserId: string,
		targetUserId: string,
		status: AdminUserStatus,
		reason: string | null,
		requestId: string | null,
	): Promise<AdminUserAuthorityResponse> {
		this.notYourself(actorUserId, targetUserId, status);
		await this.transactions.withTransaction(async (context) =>
			this.switchAccount(
				{ ...(await this.parties(actorUserId, targetUserId, context)), requestId, context },
				status,
				reason,
			),
		);
		return this.authority(targetUserId);
	}

	/**
	 * Self-disabling is the one action from which an operator cannot recover through this surface: the very next request
	 * would fail the account-active check.
	 */
	private notYourself(actorUserId: string, targetUserId: string, status: AdminUserStatus): void {
		if (actorUserId === targetUserId && status !== 'active')
			throw new ForbiddenException(codedRefusal('own_account', 'You cannot disable your own account', 'status'));
	}

	/** On or off as a part of its step: by itself (`setStatus`), or with the rest of Edit user's Save. */
	private async switchAccount(step: PersonStep, status: AdminUserStatus, reason: string | null): Promise<void> {
		const { actor, target, requestId, context } = step;
		this.allow(mayActOnPerson(this.access.giver(actor), this.held(target)), 'status');
		if (target.status === status) return;
		this.sameCopy(step);
		if (status !== 'active' && target.administrator)
			await this.access.assertAdministratorRemains(target.userId, context, 'status');
		// Only while the status is still the one read in this transaction.
		if (!(await this.users.changeStatus(target.userId, target.status, status, context))) return;

		const at = new Date().toISOString();
		if (status !== 'active') {
			await this.users.bumpTokenVersion(target.userId, context);
			await this.sessions.revokeAllForUser(target.userId, 'disabled_user', at);
			for (const invite of await this.invites.listPending(context)) {
				if (invite.invitedByUserId !== target.userId) continue;
				if (!(await this.invites.revoke(invite.id, at, context))) continue;
				await this.audit.append(
					{
						...this.entry(actor.userId, null, 'admin.invite.revoke', invite.id, requestId, [
							{ field: 'emailNormalized', before: invite.emailNormalized },
						]),
						entityType: 'adminInvite',
						metadata: {
							reason: 'inviter_switched_off' satisfies AccessChangeReason,
							inviterUserId: target.userId,
						},
					},
					context,
				);
			}
		}
		await this.audit.append(
			this.entry(actor.userId, target.userId, 'admin.user.status.change', null, requestId, [
				{ field: 'status', before: target.status, after: status },
				...(reason ? [{ field: 'reason', after: reason }] : []),
			]),
			context,
		);
	}

	/**
	 * A person's first name and surname (audit B-22: a name is changed by someone allowed to edit users, under the grant
	 * rules, trimmed and written to the audit trail). The display name is made from the two. An account with no staff ID
	 * gets one with these names, once: an ID never changes when the name does. Names stamped on approvals and papers
	 * already issued are kept as issued on purpose; lists that show the name today read the account, and every API copy
	 * drops the names it keeps (the staff-names signal).
	 */
	private async rename(step: PersonStep, name: AdminUserName, staffId: string | null): Promise<void> {
		const { actor, target, standing, requestId, context } = step;
		this.allow(mayActOnPerson(this.access.giver(actor), this.held(target)), 'name');
		// A person with a one-word name has no surname: no trailing space.
		const displayName = `${name.firstName} ${name.surname}`.trim();
		const getsId = staffId !== null && !standing.staffId;
		const sameNames = standing.firstName === name.firstName && (standing.surname ?? '') === name.surname;
		if (sameNames && !getsId) return;
		this.sameCopy(step);
		await this.adminUsers.setName(target.userId, { ...name, displayName }, context);
		if (standing.displayName !== displayName)
			await this.audit.append(
				this.entry(actor.userId, target.userId, 'admin.user.name.change', null, requestId, [
					{ field: 'displayName', before: standing.displayName, after: displayName },
				]),
				context,
			);
		// Written only while the account has none.
		if (getsId && (await this.adminUsers.setStaffId(target.userId, staffId, context)))
			await this.audit.append(
				this.entry(actor.userId, target.userId, 'admin.user.staff_id.give', null, requestId, [
					{ field: 'staffId', before: null, after: staffId },
				]),
				context,
			);
	}

	/**
	 * The staff ID an account without one gets with its names. It is claimed before the step, because a claim is an insert
	 * that may be refused (`StaffIdService`), and written to the account inside it. Two requests for the same person each
	 * claim a number, one of them is written, and the other is never used. Somebody who may not change the person claims
	 * none; the step then says why.
	 */
	private async idForNames(actorUserId: string, targetUserId: string, name: AdminUserName): Promise<string | null> {
		const person = await this.users.findStanding(targetUserId);
		const actor = await this.access.of(actorUserId);
		if (!person || person.staffId || !actor?.permissions.includes('admin_user.update')) return null;
		const target = await this.access.resolve(person);
		if (mayActOnPerson(this.access.giver(actor), this.held(target))) return null;
		return this.staffIds.reserve({ ...name, reservedFor: 'account', refId: targetUserId });
	}

	/** The actor and the person, read inside the transaction. An actor no longer active acts on nobody. */
	private async parties(
		actorUserId: string,
		targetUserId: string,
		context: TransactionContext,
	): Promise<Pick<PersonStep, 'actor' | 'target' | 'standing'>> {
		const actor = await this.access.of(actorUserId, context);
		if (!actor || actor.status !== 'active') throw new ForbiddenException('Your account is not active');
		const standing = await this.users.findStanding(targetUserId, context);
		if (!standing) throw new NotFoundException(codedRefusal('user_not_found', 'User not found', 'user'));
		const target = actorUserId === targetUserId ? actor : await this.access.resolve(standing, context);
		return { actor, target, standing };
	}

	/** One part of a request asks for its own permission, in the words of the guard that reads the rest. */
	private needs(actor: PersonAccess, permission: PermissionCode): void {
		if (!actor.permissions.includes(permission)) throw new ForbiddenException('Insufficient permissions');
	}

	/** Before a part writes: a form that names an older copy of the account is refused. */
	private sameCopy(step: PersonStep): void {
		if (step.expectedUpdatedAt !== undefined) refuseOlderCopy(step.expectedUpdatedAt, step.standing.updatedAt);
	}

	/**
	 * Each extra a person holds keeps its module's See (core `seesToKeep`) after a change to their role: a
	 * See they held before the change (by the role they had) and that their new role no longer gives is given as an
	 * extra, in the same transaction, with its own audit row naming it. Only a See the person already held is kept,
	 * so nothing is opened wider than before, and the actor, who may act on the person, holds it too (the grant
	 * rules' "person above you"). Nothing is written when none is missing, so a second run changes nothing.
	 */
	private async keepSee(
		actorUserId: string,
		target: PersonAccess,
		rolePermissions: readonly string[],
		requestId: string | null,
		context: TransactionContext,
	): Promise<void> {
		const extras = target.extras.map((extra) => extra.code);
		const sees = seesToKeep(extras, target.permissions, rolePermissions, PERMISSION_CODES, PERMISSIONS_NOT_IN_USE);
		if (!sees.length) return;
		await this.access.giveKeptSees({ userId: target.userId, sees, actorUserId }, context);
		await this.users.bumpPermissionsVersion(target.userId, context);
		const entry = this.entry(actorUserId, target.userId, 'admin.user.extra.give', null, requestId, [
			{ field: 'extras', before: [...extras].sort(), after: [...extras, ...sees].sort() },
		]);
		await this.audit.append(
			{ ...entry, metadata: { reason: 'see_kept_for_extras' satisfies AccessChangeReason, sees } },
			context,
		);
	}

	/**
	 * The person as the grant rules see them. Whether they are an Administrator is read from their role, not from
	 * their status, so a switched-off Administrator is still not for a store manager to switch back on.
	 */
	private held(target: PersonAccess) {
		return { ...this.access.held(target), administrator: target.roles.some(isAdministratorRole) };
	}

	private allow(refusal: ReturnType<typeof mayActOnPerson>, part?: PersonPart): void {
		if (refusal) refuseGrant(refusal, part);
	}

	private roleKeys(roles: readonly Role[], ids: readonly string[]): string[] {
		return roles.filter((role) => ids.includes(role.id)).map((role) => role.key);
	}

	private entry(
		actorUserId: string,
		targetUserId: string | null,
		action: string,
		entityId: string | null,
		requestId: string | null,
		diffs: AuditLog['diffs'],
	): AuditLog {
		return {
			id: `audit_${randomUUID()}`,
			actorUserId,
			targetUserId,
			audience: 'admin',
			action,
			entityType: 'adminUserRoleAssignment',
			entityId,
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
