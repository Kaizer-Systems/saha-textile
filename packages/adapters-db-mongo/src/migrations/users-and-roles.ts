import { randomInt, randomUUID } from 'node:crypto';

import {
	PERMISSION_SPLITS,
	PERMISSIONS_NOT_IN_USE,
	PermissionCode,
	type PermissionSplit,
} from '@saha-textile/contracts';
import { isWithinTier, STAFF_ID_TRIES, staffIdCandidate, staffIdLetters } from '@saha-textile/core-domain';

import {
	AdminInviteModel,
	AdminUserExtraPermissionModel,
	AdminUserModel,
	AdminUserRoleAssignmentModel,
	AuditLogModel,
	RoleModel,
	type AdminUserDoc,
	type RoleDoc,
} from '../models/index';
import { MongoStaffIdReservationRepository } from '../repositories/admin-user.repository';
import { STARTING_ROLES, type StartingRole } from '../seed/starting-roles';
import { MongoTransactionManager, sessionFrom } from '../transaction-manager';

const plural = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;

/**
 * Carries each permission split to the roles that existed before it (Users and Roles round 2; owner, 23 Dec 2026:
 * "Roles that hold 'Close and lock months' today keep both new approval powers"). A non-system role that holds every
 * code of a split's `from` gains its `gains`; every non-system role is then marked with the split's id, whether it
 * gained or not. So a second run adds nothing, a permission the owner later takes off a role stays off, and a role
 * that only later gets the old permission is not given the new ones behind the owner's back. The Administrator role
 * holds every code by the system-roles step; the Staff role is left as it is.
 *
 * Each role is one conditional write (not yet marked, and holding `from`), so two runners cannot add twice. Exported
 * with its list so a later release that splits another permission runs the same step with its own entries.
 */
export async function carryPermissionSplits(splits: readonly PermissionSplit[] = PERMISSION_SPLITS): Promise<string> {
	const gained = new Map<string, Set<string>>();
	for (const split of splits) {
		const holders = await RoleModel.find(
			{ isSystem: false, splitsApplied: { $ne: split.id }, permissions: { $all: [...split.from] } },
			{ _id: 1, key: 1 },
		)
			.lean<Pick<RoleDoc, '_id' | 'key'>[]>()
			.exec();
		for (const role of holders) {
			const result = await RoleModel.updateOne(
				{
					_id: role._id,
					isSystem: false,
					splitsApplied: { $ne: split.id },
					permissions: { $all: [...split.from] },
				},
				{ $addToSet: { permissions: { $each: [...split.gains] }, splitsApplied: split.id } },
			).exec();
			if (result.modifiedCount) gained.set(role.key, new Set([...(gained.get(role.key) ?? []), ...split.gains]));
		}
		await RoleModel.updateMany(
			{ isSystem: false, splitsApplied: { $ne: split.id } },
			{ $addToSet: { splitsApplied: split.id } },
		).exec();
	}
	if (!gained.size) return 'no role held a permission that was split';
	const lines = [...gained].map(([key, codes]) => `${key} (+${[...codes].sort().join(', ')})`);
	return `${plural(gained.size, 'role')} kept the steps split from a permission they hold: ${lines.join('; ')}`;
}

/**
 * Takes the permissions nothing uses yet (Users and Roles Q5) out of every non-system role, so a page that gains a
 * server part later is not already open to a role nobody decided to give it to. Nothing reads these codes, so nobody
 * loses a step; on the Taxes, Points and Refund demo pages, which have no server part, the menu entry goes for those
 * roles. Safe to run twice: the second run finds none.
 */
export async function removePermissionsNotInUse(): Promise<string> {
	const codes = [...PERMISSIONS_NOT_IN_USE];
	const roles = await RoleModel.find({ isSystem: false, permissions: { $in: codes } }, { key: 1 })
		.lean<Pick<RoleDoc, '_id' | 'key'>[]>()
		.exec();
	await RoleModel.updateMany(
		{ isSystem: false, permissions: { $in: codes } },
		{ $pull: { permissions: { $in: codes } } },
	).exec();
	return roles.length
		? `permissions not in use taken out of ${plural(roles.length, 'role')}: ${roles.map((role) => role.key).join(', ')}`
		: 'no role held a permission that is not in use';
}

/**
 * Inserts each starting role by its key only when no role has that key, and never touches one that exists: a role
 * the owner made by hand under the same key (the local "store-manager"), or a starting role they have since changed,
 * is left exactly as it is. The upsert's filter is the unique key, so two runners end with one role each.
 */
export async function insertStartingRoles(roles: readonly StartingRole[] = STARTING_ROLES): Promise<string> {
	const now = new Date();
	const added: string[] = [];
	const kept: string[] = [];
	for (const role of roles) {
		const result = await RoleModel.updateOne(
			{ key: role.key },
			{
				$setOnInsert: {
					_id: `role_${randomUUID()}`,
					label: role.label,
					description: role.description,
					baseRole: role.baseRole,
					permissions: [...role.permissions],
					isSystem: false,
					holdersRevision: 0,
					// Made with the new permissions already in them: no split is ever carried to these.
					splitsApplied: PERMISSION_SPLITS.map((split) => split.id),
					createdAt: now,
					updatedAt: now,
				},
			},
			{ upsert: true, timestamps: false },
		).exec();
		(result.upsertedCount ? added : kept).push(role.key);
	}
	return [
		added.length ? `starting roles added: ${added.join(', ')}` : 'no starting role added',
		...(kept.length ? [`already there and left as they are: ${kept.join(', ')}`] : []),
	].join('; ');
}

/** Migration 0043: what the roles need before the Users and Roles screens and rules are used. */
export async function prepareRolesForUsersAndRoles(): Promise<string> {
	// The split first, so a role keeps its steps; then the unused codes go; the starting roles are written last and
	// already hold exactly what they should.
	const split = await carryPermissionSplits();
	const unused = await removePermissionsNotInUse();
	const starting = await insertStartingRoles();
	return [split, unused, starting].join('. ');
}

/**
 * A person's old permission list becomes extras (Users and Roles: extras are their own records). Nothing ever wrote
 * the list, so this normally finds none; where a database does hold one, each code in the registry becomes a live
 * extra with no giver (carried over at release), and the list is emptied. The person's permissions are the same
 * before and after: the list used to count, and the extras count now. The extras are the record from here on and
 * do not follow the old list, which is emptied in the next write; a run stopped between the two finishes both when it
 * runs again (the upsert's filter is the unique live row).
 */
export async function moveOwnPermissionListsToExtras(): Promise<string> {
	const people = await AdminUserModel.find({ 'permissions.0': { $exists: true } }, { permissions: 1 })
		.lean<Pick<AdminUserDoc, '_id' | 'permissions'>[]>()
		.exec();
	const now = new Date();
	let moved = 0;
	for (const person of people) {
		for (const code of person.permissions.filter((value) => PermissionCode.safeParse(value).success)) {
			const result = await AdminUserExtraPermissionModel.updateOne(
				{ userId: person._id, code, takenAwayAt: null },
				{
					$setOnInsert: {
						_id: `xp_${randomUUID()}`,
						givenByUserId: null,
						givenAt: now,
						takenAwayByUserId: null,
					},
				},
				{ upsert: true },
			).exec();
			moved += result.upsertedCount;
		}
		await AdminUserModel.updateOne({ _id: person._id }, { $set: { permissions: [] } }).exec();
	}
	return people.length
		? `${plural(moved, 'permission')} of ${plural(people.length, 'account')} moved from the old own list to extras`
		: 'no account had permissions of its own to move';
}

/**
 * The level comes from the role (Users and Roles Q4), for people with exactly one live role. Nobody gains anything
 * here: a level is only ever written DOWN to its role's (an Admin-level account whose one role is a Staff-level
 * role). A role held above the person's level has always granted nothing, so raising the level would hand them the
 * role's permissions at release; those accounts, and accounts with no role or several, are listed for the owner to
 * settle on Edit user, where a role change writes role and level together.
 */
export async function takeLevelsFromRoles(): Promise<string> {
	const people = await AdminUserModel.find({}, { role: 1 }).lean<Pick<AdminUserDoc, '_id' | 'role'>[]>().exec();
	const roles = new Map(
		(await RoleModel.find({}, { baseRole: 1 }).lean<Pick<RoleDoc, '_id' | 'baseRole'>[]>().exec()).map((role) => [
			role._id,
			role.baseRole,
		]),
	);
	const live = await AdminUserRoleAssignmentModel.find({ revokedAt: null }, { userId: 1, roleId: 1 })
		.lean<{ userId: string; roleId: string }[]>()
		.exec();
	const held = new Map<string, string[]>();
	for (const row of live)
		if (roles.has(row.roleId)) held.set(row.userId, [...(held.get(row.userId) ?? []), row.roleId]);

	const lowered: string[] = [];
	const none: string[] = [];
	const several: string[] = [];
	const above: string[] = [];
	for (const person of people) {
		const own = held.get(person._id) ?? [];
		if (own.length === 0) none.push(person._id);
		else if (own.length > 1) several.push(person._id);
		else {
			const level = roles.get(own[0] as string) as RoleDoc['baseRole'];
			if (level === person.role) continue;
			if (!isWithinTier(level, person.role)) above.push(person._id);
			else {
				// Only while the level is still what was read, and the permission version moves with it.
				const result = await AdminUserModel.updateOne(
					{ _id: person._id, role: person.role },
					{ $set: { role: level }, $inc: { permissionsVersion: 1 } },
				).exec();
				if (result.modifiedCount) lowered.push(person._id);
			}
		}
	}
	const list = (label: string, ids: string[]) => (ids.length ? [`${label}: ${ids.join(', ')}`] : []);
	return [
		`${plural(lowered.length, 'account')} took the level of their role`,
		...list('no role (left as they are)', none),
		...list('several roles (left as they are, to settle on Edit user)', several),
		...list('a role above their level, which gives them nothing (left as they are)', above),
	].join('; ');
}

/**
 * Staff IDs for the accounts that have none (Users and Roles R3). An ID is made only from a first name and a surname
 * someone typed for that purpose, never from the one free-text display name an older account has (it may be a nickname,
 * and an ID never changes): such accounts are listed as waiting, and get their ID the moment an Administrator saves
 * their names on Edit user. Each ID is claimed through the same reservation invitations use, then written to the
 * account only while it has none, so a second run, or two runners, give nobody a second ID.
 */
export async function giveStaffIdsToAccounts(): Promise<string> {
	const reservations = new MongoStaffIdReservationRepository();
	const people = await AdminUserModel.find(
		{ $or: [{ staffId: null }, { staffId: { $exists: false } }] },
		{ firstName: 1, surname: 1 },
	)
		.lean<Pick<AdminUserDoc, '_id' | 'firstName' | 'surname'>[]>()
		.exec();
	const waiting: string[] = [];
	const noneFree: string[] = [];
	let given = 0;
	for (const person of people) {
		const letters =
			// A surname saved as empty is a person with a one-word name; one never typed (null) still waits.
			person.firstName?.trim() && person.surname != null
				? staffIdLetters(person.firstName, person.surname)
				: null;
		if (!letters) {
			waiting.push(person._id);
			continue;
		}
		let staffId: string | null = null;
		for (let attempt = 0; attempt < STAFF_ID_TRIES && !staffId; attempt += 1) {
			const candidate = staffIdCandidate(letters, randomInt);
			if (await reservations.signInNameTaken(candidate)) continue;
			if (
				await reservations.reserve({
					staffId: candidate,
					reservedFor: 'account',
					refId: person._id,
					at: new Date().toISOString(),
				})
			)
				staffId = candidate;
		}
		if (!staffId) {
			noneFree.push(person._id);
			continue;
		}
		const result = await AdminUserModel.updateOne(
			{ _id: person._id, $or: [{ staffId: null }, { staffId: { $exists: false } }] },
			{ $set: { staffId } },
		).exec();
		given += result.modifiedCount;
	}
	return [
		`${plural(given, 'account')} given a staff ID`,
		...(waiting.length ? [`waiting for a first name and surname on Edit user: ${waiting.join(', ')}`] : []),
		...(noneFree.length
			? [
					`no free staff ID found in ${STAFF_ID_TRIES} tries, to be given one by saving their names on Edit user: ${noneFree.join(', ')}`,
				]
			: []),
	].join('; ');
}

/**
 * Invitations sent before the build carry a level and no role, so accepting one would make an account that can do
 * nothing. Each one still waiting is withdrawn with its audit row, in one transaction, and its address is listed so the
 * owner can send it again from Add user. The write is conditional (still waiting, no role) and the audit row comes only
 * with it, so a second run writes nothing.
 */
export async function withdrawInvitesWithoutRole(): Promise<string> {
	const waiting = await AdminInviteModel.find(
		{ acceptedAt: null, revokedAt: null, $or: [{ roleId: null }, { roleId: { $exists: false } }] },
		{ emailNormalized: 1, role: 1 },
	)
		.lean<{ _id: string; emailNormalized: string; role: string }[]>()
		.exec();
	const transactions = new MongoTransactionManager();
	const withdrawn: string[] = [];
	for (const invite of waiting) {
		const now = new Date();
		const done = await transactions.withTransaction(async (step) => {
			const session = sessionFrom(step);
			const result = await AdminInviteModel.updateOne(
				{
					_id: invite._id,
					acceptedAt: null,
					revokedAt: null,
					$or: [{ roleId: null }, { roleId: { $exists: false } }],
				},
				{ $set: { revokedAt: now } },
				{ session },
			).exec();
			if (!result.modifiedCount) return false;
			await AuditLogModel.create(
				[
					{
						_id: `audit_${randomUUID()}`,
						actorUserId: null,
						targetUserId: null,
						audience: 'admin',
						action: 'admin.invite.revoke',
						entityType: 'adminInvite',
						entityId: invite._id,
						severity: 'warn',
						retentionTier: 'financial_security',
						diffs: [
							{ field: 'emailNormalized', before: invite.emailNormalized },
							{ field: 'role', before: invite.role },
						],
						metadata: { reason: 'sent_before_roles_build', by: 'release' },
						requestId: null,
						ipHash: null,
						userAgentHash: null,
						createdAt: now,
					},
				],
				{ session },
			);
			return true;
		});
		if (done) withdrawn.push(invite.emailNormalized);
	}
	return withdrawn.length
		? `${plural(withdrawn.length, 'invitation')} sent before the roles build withdrawn, to send again from Add user: ${withdrawn.join(', ')}`
		: 'no invitation from before the roles build was waiting';
}

/** Migration 0044: what the people need before the Users and Roles screens and rules are used. */
export async function preparePeopleForUsersAndRoles(): Promise<string> {
	const extras = await moveOwnPermissionListsToExtras();
	const levels = await takeLevelsFromRoles();
	const ids = await giveStaffIdsToAccounts();
	const invites = await withdrawInvitesWithoutRole();
	return [extras, levels, ids, invites].join('. ');
}
