import { randomUUID } from 'node:crypto';

import { BadRequestException, Inject, Injectable } from '@nestjs/common';
import type {
	AdminRole,
	AdminUserExtraPermission,
	AdminUserLocations,
	AdminUserRoleAssignment,
	AdminUserStatus,
	PermissionCode,
	Role,
} from '@saha-textile/contracts';
import {
	type AdminUserAuthRepository,
	type AdminUserExtraPermissionRepository,
	type AdminUserRoleAssignmentRepository,
	ExtraAlreadyGivenError,
	type Giver,
	type GrantRefusal,
	isAdministrator,
	isAdministratorRole,
	liveRoles,
	type LocationRepository,
	type PersonHeld,
	type PlaceReach,
	placeReach,
	type PlacesRefusal,
	resolveEffectivePermissions,
	type RoleRepository,
	type TransactionContext,
	wouldLeaveNoAdministrator,
} from '@saha-textile/core-domain';

import { codedRefusal } from '../common/coded-refusal';
import {
	ADMIN_USER_AUTH_REPOSITORY,
	ADMIN_USER_ROLE_ASSIGNMENT_REPOSITORY,
	LOCATION_REPOSITORY,
	ROLE_REPOSITORY,
} from '../infra/tokens';
import { EXTRA_PERMISSION_REPOSITORY } from './access.tokens';

/** Everything the server knows about what one person may do, worked out once. */
export interface PersonAccess {
	userId: string;
	/** The account's level; it comes from the person's role. */
	level: AdminRole;
	status: AdminUserStatus;
	/** The live assignments, and the roles among them that count (still defined, not above the level). */
	assignments: AdminUserRoleAssignment[];
	roles: Role[];
	/** The extra permissions in force. */
	extras: AdminUserExtraPermission[];
	/** Role plus extras: the one answer every check reads. */
	permissions: string[];
	/** An active account holding the Administrator role. */
	administrator: boolean;
}

/** The words a refused grant answers with; the code travels in `issues[].code` for the screens. */
const GRANT_WORDS: Readonly<Record<GrantRefusal | PlacesRefusal, string>> = {
	grant_beyond_own: 'You can give only the permissions you hold yourself.',
	grant_above_own_level: 'You cannot give a role above your own level.',
	permission_not_in_use: 'That permission is not in use yet, so it cannot be given.',
	administrator_role_by_administrator_only: 'Only an Administrator can give the Administrator role.',
	system_role_closed: 'This role is built in and cannot be changed or deleted.',
	person_above_you: 'This person holds more than you do, so you cannot change their access.',
	last_administrator: 'This is the last Administrator. Make someone else an Administrator first.',
	see_needed_by_extra:
		'This person holds another extra permission of the same module, which opens nothing without its See. Take that one away first.',
	location_unknown: 'One of the locations does not exist or is switched off.',
	home_location_not_worked_at: 'Home must be one of the locations the person works at.',
	place_marked_twice: 'A location can be "Works here" or "Can only look", not both.',
	places_beyond_own: 'You can give only the locations you have yourself.',
	works_everywhere_by_administrator_only: 'Only an Administrator can give "works at every location".',
};

/** What a refused grant was about, so a form with several parts shows the reason at the right one. */
export type PersonPart = 'name' | 'role' | 'places' | 'status';

/**
 * Refuses a grant in words, with its code in `issues[].code`: the one channel on which a stable code reaches the
 * screen, so Edit user can say why a role or a location could not be given. `part` is the part of the person it was
 * about; without one it is about the whole request.
 */
export function refuseGrant(reason: GrantRefusal | PlacesRefusal, part: PersonPart | 'request' = 'request'): never {
	throw new BadRequestException(codedRefusal(reason, GRANT_WORDS[reason], part));
}

/**
 * Runs a change that gives extras, and once more when another request gave one of them at the same moment and
 * committed first: the second run reads what is there now and gives only what is still missing.
 */
export async function onceMoreIfGiven<T>(change: () => Promise<T>): Promise<T> {
	try {
		return await change();
	} catch (error) {
		if (!(error instanceof ExtraAlreadyGivenError)) throw error;
		return change();
	}
}

/**
 * The one place the API works out what a person holds (Users and Roles, 23 Dec 2026): their permissions (role plus
 * extras, by core's `resolveEffectivePermissions`), whether they are an Administrator, and where they may look and
 * act. The session guard calls it for every admin request; the grant rules, the Users screens and the invitation
 * read the same answer, so no screen or check can disagree with what the guard enforces.
 *
 * A caller inside a transaction passes its context, and every read then happens inside that transaction.
 */
@Injectable()
export class AccessService {
	constructor(
		@Inject(ROLE_REPOSITORY) private readonly roles: RoleRepository,
		@Inject(ADMIN_USER_ROLE_ASSIGNMENT_REPOSITORY) private readonly assignments: AdminUserRoleAssignmentRepository,
		@Inject(EXTRA_PERMISSION_REPOSITORY) private readonly extras: AdminUserExtraPermissionRepository,
		@Inject(ADMIN_USER_AUTH_REPOSITORY) private readonly users: AdminUserAuthRepository,
		@Inject(LOCATION_REPOSITORY) private readonly locations: LocationRepository,
	) {}

	/** What a person holds, from their level and status as already read (the guard has both from the session check). */
	async resolve(
		person: { id: string; role: AdminRole; status: AdminUserStatus },
		context?: TransactionContext,
	): Promise<PersonAccess> {
		// One after another, never together: inside a transaction they share its session.
		const assignments = await this.assignments.listActiveForUser(person.id, context);
		const all = assignments.length ? await this.roles.listAll(context) : [];
		const extras = await this.extras.listLiveForUser(person.id, context);
		const input = { role: person.role, assignments, roles: all, extras };
		return {
			userId: person.id,
			level: person.role,
			status: person.status,
			assignments,
			roles: liveRoles(input),
			extras,
			permissions: resolveEffectivePermissions(input),
			administrator: isAdministrator({ ...input, status: person.status }),
		};
	}

	/** What a person holds; null when there is no such account. */
	async of(userId: string, context?: TransactionContext): Promise<PersonAccess | null> {
		const standing = await this.users.findStanding(userId, context);
		return standing ? this.resolve(standing, context) : null;
	}

	/** The one "is this person an Administrator" (the role AND an active account). */
	async isAdministrator(userId: string | null | undefined, context?: TransactionContext): Promise<boolean> {
		return userId ? ((await this.of(userId, context))?.administrator ?? false) : false;
	}

	/**
	 * Everyone who holds a permission in effect, by their role or as an extra (Users and Roles, the reviews of 23 Dec
	 * 2026: "who may approve" asked which ROLE holds a permission, so a person given it as an extra was never
	 * offered). The candidates are the people on a role that lists the code and the people holding it as an extra; each
	 * is then worked out by the same `of` every check reads, so a switched-off account, a role above the person's
	 * level or an extra taken away never counts. `roleLabel` is the name of the role they hold, for the screens that
	 * name an approver with their role.
	 */
	async holdersOf(
		code: PermissionCode,
	): Promise<{ userId: string; administrator: boolean; roleLabel: string | null }[]> {
		const candidates = new Set<string>();
		for (const role of (await this.roles.listAll()).filter((r) => r.permissions.includes(code)))
			for (const held of await this.assignments.listActiveForRole(role.id)) candidates.add(held.userId);
		for (const extra of await this.extras.listLiveForCode(code)) candidates.add(extra.userId);
		const holders: { userId: string; administrator: boolean; roleLabel: string | null }[] = [];
		for (const userId of candidates) {
			const access = await this.of(userId);
			if (!access || access.status !== 'active' || !access.permissions.includes(code)) continue;
			holders.push({ userId, administrator: access.administrator, roleLabel: access.roles[0]?.label ?? null });
		}
		return holders;
	}

	/** The live extras of several people, by person; someone with none is not in the answer. */
	async extrasOf(userIds: readonly string[], context?: TransactionContext): Promise<Map<string, PermissionCode[]>> {
		const held = new Map<string, PermissionCode[]>();
		for (const extra of await this.extras.listLiveForUsers(userIds, context))
			held.set(extra.userId, [...(held.get(extra.userId) ?? []), extra.code]);
		return held;
	}

	/**
	 * Writes the Sees a person keeps after a change to their role (core `seesToKeep`) as extras of theirs, inside the
	 * change's own transaction. Each is an extra of its own from then on, kept as given on purpose: it does not follow
	 * the role or the extra it came for. The caller writes the audit row and the person's permission version.
	 */
	async giveKeptSees(
		input: { userId: string; sees: readonly PermissionCode[]; actorUserId: string },
		context: TransactionContext,
	): Promise<void> {
		const at = new Date().toISOString();
		for (const code of input.sees)
			await this.extras.give(
				{
					id: `xp_${randomUUID()}`,
					userId: input.userId,
					code,
					givenByUserId: input.actorUserId,
					givenAt: at,
					takenAwayAt: null,
					takenAwayByUserId: null,
				},
				context,
			);
	}

	/** A person as the one giving, for the grant rules. */
	giver(access: PersonAccess): Giver {
		return { administrator: access.administrator, level: access.level, permissions: new Set(access.permissions) };
	}

	/** A person as the one being changed, for the grant rules. */
	held(access: PersonAccess): PersonHeld {
		return { administrator: access.administrator, level: access.level, permissions: access.permissions };
	}

	/** Where a person may look and act, from their marks alone. */
	async reach(
		access: Pick<PersonAccess, 'userId' | 'administrator'>,
		context?: TransactionContext,
	): Promise<{ reach: PlaceReach; places: AdminUserLocations | null; activeIds: string[] }> {
		const places = await this.locations.adminUserLocations(access.userId, context);
		const activeIds = (await this.locations.list(context)).filter((l) => l.active).map((l) => l.id);
		return { reach: placeReach(places, { administrator: access.administrator, activeIds }), places, activeIds };
	}

	/** The system Administrator role, or null on a database where it was never seeded. */
	async administratorRole(context?: TransactionContext): Promise<Role | null> {
		return (await this.roles.listAll(context)).find(isAdministratorRole) ?? null;
	}

	/**
	 * The last-Administrator rule, as a guarded write (Users and Roles, the review of 23 Dec 2026). Call it INSIDE the
	 * transaction that takes the Administrator role from `leavingUserId` or switches that account off, before the
	 * change is written.
	 *
	 * It first writes to the Administrator role's own record. Every such change does, so two of them made at the same
	 * moment (two Administrators each removing the other, on two API copies) both write the same record: the database
	 * lets one commit and the transaction manager runs the other again, which then reads one Administrator fewer and
	 * is refused. Only then does it count: ACTIVE accounts holding the role, read inside the transaction.
	 */
	async assertAdministratorRemains(
		leavingUserId: string,
		context: TransactionContext,
		part?: PersonPart,
	): Promise<void> {
		const role = await this.administratorRole(context);
		if (!role) return;
		await this.roles.markHoldersChanging(role.id, context);
		const holders = await this.assignments.listActiveForRole(role.id, context);
		const active = await this.users.activeAmong(
			holders.map((holder) => holder.userId),
			context,
		);
		if (wouldLeaveNoAdministrator(active, leavingUserId)) refuseGrant('last_administrator', part);
	}
}
