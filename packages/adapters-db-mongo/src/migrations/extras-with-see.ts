import { randomUUID } from 'node:crypto';

import { PERMISSION_CODES, PERMISSIONS_NOT_IN_USE, PermissionCode } from '@saha-textile/contracts';
import { extrasWithSee, isWithinTier } from '@saha-textile/core-domain';
import type { ClientSession } from 'mongoose';

import {
	AdminUserExtraPermissionModel,
	AdminUserModel,
	AdminUserRoleAssignmentModel,
	AuditLogModel,
	RoleModel,
	type AdminUserDoc,
	type RoleDoc,
} from '../models/index';
import { MongoTransactionManager, sessionFrom } from '../transaction-manager';

const plural = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;

/**
 * Gives one See as an extra with no giver, on the live row the database keeps unique per person and permission.
 * True only when this step wrote it: a row already there counts as not added.
 */
async function giveSee(userId: string, code: PermissionCode, at: Date, session?: ClientSession): Promise<boolean> {
	const result = await AdminUserExtraPermissionModel.updateOne(
		{ userId, code, takenAwayAt: null },
		{ $setOnInsert: { _id: `xp_${randomUUID()}`, givenByUserId: null, givenAt: at, takenAwayByUserId: null } },
		{ upsert: true, session },
	).exec();
	return result.upsertedCount > 0;
}

/** One person's missing Sees, their permission version and the audit row, in the step given; the Sees added. */
async function giveSeesTo(userId: string, now: Date, session?: ClientSession): Promise<PermissionCode[]> {
	const person = await AdminUserModel.findById(userId, { role: 1 }, { session })
		.lean<Pick<AdminUserDoc, '_id' | 'role'>>()
		.exec();
	if (!person) return [];
	const extras = await AdminUserExtraPermissionModel.find({ userId, takenAwayAt: null }, { code: 1 }, { session })
		.lean<{ code: string }[]>()
		.exec();
	const codes = extras.flatMap(({ code }) => {
		const parsed = PermissionCode.safeParse(code);
		return parsed.success && !PERMISSIONS_NOT_IN_USE.includes(parsed.data) ? [parsed.data] : [];
	});
	const assignments = await AdminUserRoleAssignmentModel.find({ userId, revokedAt: null }, { roleId: 1 }, { session })
		.lean<{ roleId: string }[]>()
		.exec();
	const roles = await RoleModel.find(
		{ _id: { $in: assignments.map((assignment) => assignment.roleId) } },
		{ permissions: 1, baseRole: 1 },
		{ session },
	)
		.lean<Pick<RoleDoc, '_id' | 'permissions' | 'baseRole'>[]>()
		.exec();
	const fromRoles = roles.flatMap((role) => (isWithinTier(role.baseRole, person.role) ? role.permissions : []));
	const missing = extrasWithSee(codes, [...fromRoles, ...codes], PERMISSION_CODES, PERMISSIONS_NOT_IN_USE).filter(
		(code) => !codes.includes(code),
	);
	const added: PermissionCode[] = [];
	for (const code of missing) if (await giveSee(userId, code, now, session)) added.push(code);
	if (!added.length) return [];
	// Their next request reads what they hold again.
	await AdminUserModel.updateOne({ _id: userId }, { $inc: { permissionsVersion: 1 } }, { session }).exec();
	await AuditLogModel.create(
		[
			{
				_id: `audit_${randomUUID()}`,
				actorUserId: null,
				targetUserId: userId,
				audience: 'admin',
				action: 'admin.user.extra.give',
				entityType: 'adminUserRoleAssignment',
				entityId: null,
				severity: 'warn',
				retentionTier: 'financial_security',
				diffs: [{ field: 'extras', before: [...codes].sort(), after: [...codes, ...added].sort() }],
				metadata: { reason: 'see_comes_with_an_extra', by: 'release', sees: added },
				requestId: null,
				ipHash: null,
				userAgentHash: null,
				createdAt: now,
			},
		],
		{ session },
	);
	return added;
}

/**
 * An extra permission comes with its module's See (owner, 24 Dec 2026). The server gives the See with every extra
 * (core `extrasWithSee`); this step does the same for the extras given before: each person who holds an extra whose
 * module's See neither their role nor another extra gives is given that See as an extra of its own, with no giver
 * (it is the release's), and one audit row per person names the Sees given and the extras they came for.
 *
 * The See is a record of its own from here on: it stays until someone takes it away on Edit user, which the server
 * refuses while an extra of that module still needs it. It follows nothing afterwards (kept as given on purpose,
 * like every extra).
 *
 * What a person holds is worked out as the server works it out: their live roles that are within their level, and
 * their live extras. A code that has left the registry, or that nothing uses yet, opens nothing and brings no See.
 * Nobody loses anything. Safe to run twice, and with two runners at once: each person is one transaction (the Sees, on
 * the live row the database keeps unique per person and permission, their permission version and the audit row), and
 * is written only when this run really added a See.
 */
export async function giveSeeWithExtras(): Promise<string> {
	const people = await AdminUserExtraPermissionModel.distinct('userId', { takenAwayAt: null }).exec();
	if (!people.length) return 'nobody holds an extra permission';
	const transactions = new MongoTransactionManager();
	const now = new Date();
	const given: string[] = [];
	for (const userId of people) {
		const added = await transactions.withTransaction((step) => giveSeesTo(userId, now, sessionFrom(step)));
		if (added.length) given.push(`${userId} (${added.join(', ')})`);
	}
	return given.length
		? `${plural(given.length, 'person', 'people')} given the See of a module they held an extra of: ${given.join('; ')}`
		: 'every extra permission already has its module’s See';
}
